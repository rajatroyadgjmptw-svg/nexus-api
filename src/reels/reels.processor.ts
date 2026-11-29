import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeMedia } from '../posts/posts.mapper';
import { ReelEditSpec } from './reel.types';
import { ReelRenderService } from './reel-render.service';

interface ClaimedJob {
  id: string;
  postId: string;
  attempts: number;
  maxAttempts: number;
}

const POLL_INTERVAL_MS = 5000;
const STALE_LOCK_MS = 15 * 60 * 1000;
const MAX_JOBS_PER_TICK = 3;

@Injectable()
export class ReelsProcessor implements OnModuleInit {
  private readonly logger = new Logger(ReelsProcessor.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly renderer: ReelRenderService,
  ) {}

  async onModuleInit() {
    const cutoff = new Date(Date.now() - STALE_LOCK_MS);
    const stale = await this.prisma.mediaJob.findMany({
      where: { status: 'PROCESSING', lockedAt: { lt: cutoff } },
      select: { id: true, postId: true },
    });
    if (stale.length === 0) return;

    await this.prisma.$transaction([
      this.prisma.mediaJob.updateMany({
        where: { id: { in: stale.map((job) => job.id) } },
        data: {
          status: 'QUEUED',
          lockedAt: null,
          runAfter: new Date(),
          error: 'The worker restarted while this job was running.',
        },
      }),
      this.prisma.post.updateMany({
        where: { id: { in: stale.map((job) => job.postId) } },
        data: { processingStatus: 'QUEUED' },
      }),
    ]);
    this.logger.warn(`Re-queued ${stale.length} stale reel job(s).`);
  }

  @Interval(POLL_INTERVAL_MS)
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (let index = 0; index < MAX_JOBS_PER_TICK; index += 1) {
        const job = await this.claim();
        if (!job) break;
        await this.process(job);
      }
    } catch (error) {
      this.logger.error(`Reel worker tick failed: ${this.message(error)}`);
    } finally {
      this.running = false;
    }
  }

  private async claim(): Promise<ClaimedJob | null> {
    const rows = await this.prisma.$queryRaw<ClaimedJob[]>(Prisma.sql`
      UPDATE "media_jobs"
      SET status = 'PROCESSING'::"MediaJobStatus",
          "lockedAt" = now(),
          "startedAt" = COALESCE("startedAt", now()),
          attempts = attempts + 1,
          "updatedAt" = now()
      WHERE id = (
        SELECT id
        FROM "media_jobs"
        WHERE status = 'QUEUED'::"MediaJobStatus"
          AND "runAfter" <= now()
        ORDER BY "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, "postId", attempts, "maxAttempts"
    `);
    return rows[0] ?? null;
  }

  private async process(job: ClaimedJob) {
    const post = await this.prisma.post.findUnique({
      where: { id: job.postId },
      select: {
        id: true,
        type: true,
        isDraft: true,
        mediaUrls: true,
        editSpec: true,
        music: { select: { streamUrl: true } },
        remixOf: { select: { mediaUrls: true } },
      },
    });

    try {
      if (!post || post.type !== 'REEL' || post.isDraft) {
        throw new Error('Reel is missing or still a draft.');
      }
      const source = normalizeMedia(post.mediaUrls)[0];
      if (!source || source.type !== 'video') {
        throw new Error('Reel source video is missing.');
      }
      const edit = post.editSpec as unknown as ReelEditSpec | null;
      if (!edit || !Array.isArray(edit.segments) || edit.segments.length === 0) {
        throw new Error('Reel edit instructions are missing.');
      }

      await this.prisma.post.update({
        where: { id: post.id },
        data: { processingStatus: 'PROCESSING', processingError: null },
      });

      const remixSource = post.remixOf ? normalizeMedia(post.remixOf.mediaUrls)[0] : null;
      const result = await this.renderer.render({
        postId: post.id,
        sourceUrl: source.url,
        edit,
        musicStreamUrl: post.music?.streamUrl ?? null,
        voiceoverUrl: edit.voiceoverUrl ?? null,
        remixSourceUrl: remixSource?.type === 'video' ? remixSource.url : null,
      });

      await this.prisma.$transaction([
        this.prisma.post.update({
          where: { id: post.id },
          data: {
            processingStatus: 'READY',
            processingError: null,
            hlsUrl: result.hlsUrl,
            thumbnailUrl: result.thumbnailUrl,
            durationSeconds: result.durationSeconds,
            aspectRatio: '9:16',
          },
        }),
        this.prisma.mediaJob.update({
          where: { id: job.id },
          data: {
            status: 'DONE',
            lockedAt: null,
            finishedAt: new Date(),
            error: null,
          },
        }),
      ]);
      this.logger.log(`Reel ${post.id} is ready.`);
    } catch (error) {
      const message = this.message(error).slice(0, 4000);
      const retry = job.attempts < job.maxAttempts;
      const delayMs = Math.min(5 * 60 * 1000, 30_000 * Math.max(1, job.attempts));
      await this.prisma.$transaction([
        this.prisma.mediaJob.update({
          where: { id: job.id },
          data: {
            status: retry ? 'QUEUED' : 'FAILED',
            lockedAt: null,
            runAfter: new Date(Date.now() + delayMs),
            error: message,
            ...(retry ? {} : { finishedAt: new Date() }),
          },
        }),
        this.prisma.post.updateMany({
          where: { id: job.postId },
          data: {
            processingStatus: retry ? 'QUEUED' : 'FAILED',
            processingError: message,
          },
        }),
      ]);
      this.logger.error(
        `Reel ${job.postId} failed (attempt ${job.attempts}/${job.maxAttempts}): ${message}`,
      );
    }
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
