import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MediaValidationService } from '../media/media-validation.service';
import { PostAccessService } from '../posts/post-access.service';
import { PostsService } from '../posts/posts.service';
import { POST_SELECT } from '../posts/posts.selects';
import { normalizeMedia } from '../posts/posts.mapper';
import {
  beforeCursor,
  decodeCursor,
  encodeCursor,
} from '../common/pagination/cursor';
import {
  CreateReelDto,
  REEL_MAX_OVERLAYS,
  REEL_MAX_SECONDS,
  REEL_MAX_SEGMENTS,
  RecordReelViewDto,
  ReelEditDto,
  ReelFeedQueryDto,
  ReelMineQueryDto,
  UpdateReelDto,
} from './dto/reel.dto';
import { ReelEditSpec, ReelOverlay, ReelSegment } from './reel.types';

const MAX_CAPTION = 2200;
const AUDIO_PAGE_LIMIT = 24;

function cleanTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const tag of raw) {
    const value = tag.trim().replace(/^#/, '').toLowerCase();
    if (!value) continue;
    if (!/^[a-z0-9_]{1,30}$/.test(value)) {
      throw new BadRequestException('Tags may only contain letters, numbers and underscores.');
    }
    seen.add(value);
  }
  return [...seen].slice(0, 10);
}

function extractHashtags(caption: string): string[] {
  const matches = caption.match(/#[\p{L}\p{N}_]{1,30}/gu) ?? [];
  return [...new Set(matches.map((tag) => tag.slice(1).toLowerCase()))].slice(0, 30);
}

@Injectable()
export class ReelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaValidationService,
    private readonly access: PostAccessService,
    private readonly posts: PostsService,
  ) {}

  // ── Create / update / publish / delete ────────────────────────────────────

  async create(userId: string, dto: CreateReelDto) {
    const source = this.normalizeSource(
      dto.sourceUrl,
      dto.durationSeconds,
      dto.width,
      dto.height,
    );
    const edit = this.normalizeEdit(dto.edit, dto.durationSeconds, dto.voiceoverUrl ?? undefined);
    const music = dto.musicId ? await this.assertMusic(dto.musicId) : null;
    const remix = dto.remixOfId ? await this.assertRemix(dto.remixOfId, userId) : null;
    const author = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, displayName: true },
    });
    if (!author) throw new NotFoundException('User not found.');

    const caption = (dto.caption ?? '').trim();
    if (caption.length > MAX_CAPTION) {
      throw new BadRequestException(`Captions are limited to ${MAX_CAPTION} characters.`);
    }

    const isDraft = Boolean(dto.isDraft);
    const audio = this.audioAttribution(music, remix, author);

    const post = await this.prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
        data: {
          authorId: userId,
          type: 'REEL',
          caption: caption || null,
          mediaUrls: [source] as unknown as Prisma.InputJsonValue,
          thumbnailUrl: null,
          visibility: dto.visibility ?? 'PUBLIC',
          location: dto.location?.trim() || null,
          tags: cleanTags(dto.tags),
          hashtags: extractHashtags(caption),
          durationSeconds: Math.round(dto.durationSeconds),
          aspectRatio: '9:16',
          isDraft,
          isScheduled: false,
          publishedAt: isDraft ? null : new Date(),
          processingStatus: isDraft ? 'NONE' : 'QUEUED',
          musicId: music?.id ?? null,
          audioTitle: audio.title,
          audioArtist: audio.artist,
          remixOfId: remix?.id ?? null,
          editSpec: edit as unknown as Prisma.InputJsonValue,
        },
        select: POST_SELECT,
      });

      if (!isDraft) {
        await tx.user.update({
          where: { id: userId },
          data: { postCount: { increment: 1 } },
        });
        await tx.mediaJob.create({ data: { postId: created.id } });
      }
      return created;
    });

    return this.posts.decorateOne(post, userId);
  }

  async update(userId: string, reelId: string, dto: UpdateReelDto) {
    const existing = await this.prisma.post.findUnique({
      where: { id: reelId },
      select: {
        id: true,
        authorId: true,
        type: true,
        isDraft: true,
        caption: true,
        mediaUrls: true,
        durationSeconds: true,
        editSpec: true,
        musicId: true,
        audioTitle: true,
        audioArtist: true,
        remixOfId: true,
      },
    });
    if (!existing || existing.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (existing.authorId !== userId) {
      throw new BadRequestException('You can only edit your own reels.');
    }
    if (!existing.isDraft) {
      throw new BadRequestException('Only drafts can be edited here. Published reels can be updated from the post menu.');
    }

    const currentMedia = normalizeMedia(existing.mediaUrls);
    const currentDuration =
      dto.durationSeconds ?? existing.durationSeconds ?? currentMedia[0]?.durationSeconds ?? 1;
    const source = dto.sourceUrl
      ? this.normalizeSource(dto.sourceUrl, currentDuration)
      : currentMedia[0];
    if (!source || source.type !== 'video') {
      throw new BadRequestException('A reel needs one video source.');
    }

    const existingEdit = existing.editSpec as unknown as ReelEditSpec | null;
    const voiceoverUrl =
      dto.voiceoverUrl === undefined
        ? existingEdit?.voiceoverUrl ?? undefined
        : dto.voiceoverUrl || undefined;

    let edit: ReelEditSpec | null;
    if (dto.edit) {
      edit = this.normalizeEdit(dto.edit, currentDuration, voiceoverUrl);
    } else if (existingEdit) {
      edit = { ...existingEdit, voiceoverUrl: voiceoverUrl ?? null };
    } else {
      throw new BadRequestException('Reel edit instructions are missing.');
    }

    const music =
      dto.musicId === undefined
        ? existing.musicId
          ? await this.assertMusic(existing.musicId)
          : null
        : dto.musicId
          ? await this.assertMusic(dto.musicId)
          : null;

    const remix = existing.remixOfId
      ? await this.assertRemix(existing.remixOfId, userId)
      : null;
    const author = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, displayName: true },
    });
    if (!author) throw new NotFoundException('User not found.');

    const caption = dto.caption !== undefined ? dto.caption.trim() : (existing.caption ?? '');
    if (caption.length > MAX_CAPTION) {
      throw new BadRequestException(`Captions are limited to ${MAX_CAPTION} characters.`);
    }
    const audio = this.audioAttribution(music, remix, author);

    const post = await this.prisma.post.update({
      where: { id: reelId },
      data: {
        mediaUrls: [source] as unknown as Prisma.InputJsonValue,
        caption: caption || null,
        durationSeconds: Math.round(currentDuration),
        aspectRatio: '9:16',
        editSpec: edit as unknown as Prisma.InputJsonValue,
        musicId: music?.id ?? null,
        audioTitle: audio.title,
        audioArtist: audio.artist,
        hashtags: extractHashtags(caption),
        ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
        ...(dto.location !== undefined ? { location: dto.location.trim() || null } : {}),
        ...(dto.tags !== undefined ? { tags: cleanTags(dto.tags) } : {}),
      },
      select: POST_SELECT,
    });

    return this.posts.decorateOne(post, userId);
  }

  async publish(userId: string, reelId: string) {
    const existing = await this.prisma.post.findUnique({
      where: { id: reelId },
      select: {
        id: true,
        authorId: true,
        type: true,
        isDraft: true,
        publishedAt: true,
        processingStatus: true,
      },
    });
    if (!existing || existing.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (existing.authorId !== userId) {
      throw new BadRequestException('You can only publish your own reels.');
    }

    if (existing.processingStatus === 'PROCESSING') {
      throw new BadRequestException('This reel is already being processed.');
    }
    if (!existing.isDraft && existing.publishedAt && existing.processingStatus !== 'FAILED') {
      return this.get(reelId, userId);
    }

    const post = await this.prisma.$transaction(async (tx) => {
      await tx.mediaJob.deleteMany({
        where: { postId: reelId, status: { in: ['QUEUED', 'DONE'] } },
      });
      const updated = await tx.post.update({
        where: { id: reelId },
        data: {
          isDraft: false,
          isScheduled: false,
          scheduledAt: null,
          publishedAt: existing.publishedAt ?? new Date(),
          processingStatus: 'QUEUED',
          processingError: null,
          hlsUrl: null,
        },
        select: POST_SELECT,
      });
      if (existing.isDraft) {
        await tx.user.update({
          where: { id: userId },
          data: { postCount: { increment: 1 } },
        });
      }
      await tx.mediaJob.create({ data: { postId: reelId } });
      return updated;
    });

    return this.posts.decorateOne(post, userId);
  }

  async remove(userId: string, reelId: string) {
    const existing = await this.prisma.post.findUnique({
      where: { id: reelId },
      select: { id: true, authorId: true, type: true },
    });
    if (!existing || existing.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (existing.authorId !== userId) {
      throw new BadRequestException('You can only delete your own reels.');
    }
    return this.posts.remove(userId, reelId);
  }

  // ── Reads ─────────────────────────────────────────────────────────────────

  async get(reelId: string, viewerId?: string) {
    const post = await this.posts.get(reelId, viewerId);
    if (post.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (post.processingStatus !== 'READY' && viewerId !== post.authorId) {
      throw new NotFoundException('Reel not found.');
    }
    return post;
  }

  async status(userId: string, reelId: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: reelId },
      select: {
        id: true,
        authorId: true,
        type: true,
        processingStatus: true,
        processingError: true,
        hlsUrl: true,
        thumbnailUrl: true,
        durationSeconds: true,
        publishedAt: true,
      },
    });
    if (!post || post.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (post.authorId !== userId) throw new NotFoundException('Reel not found.');

    const job = await this.prisma.mediaJob.findFirst({
      where: { postId: reelId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        attempts: true,
        maxAttempts: true,
        error: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
      },
    });

    return {
      id: post.id,
      processingStatus: post.processingStatus,
      processingError: post.processingError,
      hlsUrl: post.hlsUrl,
      thumbnailUrl: post.thumbnailUrl,
      durationSeconds: post.durationSeconds,
      publishedAt: post.publishedAt,
      job,
    };
  }

  async mine(userId: string, query: ReelMineQueryDto) {
    const status = query.status ?? 'draft';
    const where: Prisma.PostWhereInput = {
      authorId: userId,
      type: 'REEL',
      isStory: false,
    };
    if (status === 'draft') where.isDraft = true;
    if (status === 'processing') {
      where.isDraft = false;
      where.processingStatus = { in: ['QUEUED', 'PROCESSING'] };
    }
    if (status === 'ready') {
      where.isDraft = false;
      where.processingStatus = 'READY';
    }
    if (status === 'failed') {
      where.isDraft = false;
      where.processingStatus = 'FAILED';
    }

    const rows = await this.prisma.post.findMany({
      where,
      select: POST_SELECT,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    return { items: await this.posts.decorateMany(rows, userId), status };
  }

  async feed(viewerId: string, query: ReelFeedQueryDto) {
    const limit = query.limit ?? 12;
    const cursor = decodeCursor(query.cursor);
    const scope = query.scope ?? 'for-you';

    const blocks = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = blocks.map((row) =>
      row.blockerId === viewerId ? row.blockedId : row.blockerId,
    );

    const where: Prisma.PostWhereInput = {
      type: 'REEL',
      isStory: false,
      isDraft: false,
      repostOfId: null,
      processingStatus: 'READY',
      publishedAt: { lte: new Date() },
      authorId: { notIn: blockedIds },
      author: { isSuspended: false },
    };

    if (scope === 'for-you') {
      where.visibility = 'PUBLIC';
      where.author = { isSuspended: false, profileMode: { not: 'PRIVATE' } };
    } else {
      const following = await this.prisma.follow.findMany({
        where: { followerId: viewerId },
        select: { followingId: true },
      });
      const authorIds = [viewerId, ...following.map((row) => row.followingId)];
      where.authorId = { in: authorIds, notIn: blockedIds };
      where.AND = [
        {
          OR: [
            { authorId: viewerId },
            { visibility: 'PUBLIC' },
            { visibility: 'FOLLOWERS' },
            { visibility: 'FRIENDS', author: { following: { some: { followingId: viewerId } } } },
          ],
        },
      ];
    }

    const cursorWhere = beforeCursor('publishedAt', cursor);
    if (cursorWhere) where.AND = [...((where.AND as Prisma.PostWhereInput[]) ?? []), cursorWhere];

    const rows = await this.prisma.post.findMany({
      where,
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.posts.decorateMany(page, viewerId),
      nextCursor:
        rows.length > limit && last?.publishedAt
          ? encodeCursor(last.publishedAt, last.id)
          : null,
      scope,
    };
  }

  async profileReels(username: string, viewerId: string | undefined, query: ReelFeedQueryDto) {
    const target = await this.access.assertUserContent(username, viewerId);
    const limit = query.limit ?? 18;
    const cursor = decodeCursor(query.cursor);

    const visibilityOr: Prisma.PostWhereInput[] = [{ visibility: 'PUBLIC' }];
    if (viewerId !== target.id) {
      if (target.relationship.following) visibilityOr.push({ visibility: 'FOLLOWERS' });
      if (target.relationship.following && target.relationship.followedBy) {
        visibilityOr.push({ visibility: 'FRIENDS' });
      }
    }

    const cursorWhere = beforeCursor('publishedAt', cursor);
    const rows = await this.prisma.post.findMany({
      where: {
        authorId: target.id,
        type: 'REEL',
        isStory: false,
        isDraft: false,
        processingStatus: 'READY',
        publishedAt: { lte: new Date() },
        ...(viewerId === target.id ? {} : { AND: [{ OR: visibilityOr }] }),
        ...(cursorWhere ?? {}),
      },
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.posts.decorateMany(page, viewerId),
      nextCursor:
        rows.length > limit && last?.publishedAt
          ? encodeCursor(last.publishedAt, last.id)
          : null,
    };
  }

  async music(query?: string) {
    const q = query?.trim();
    const items = await this.prisma.musicTrack.findMany({
      where: {
        isLicensed: true,
        streamUrl: { not: null },
        ...(q
          ? {
              OR: [
                { title: { contains: q, mode: 'insensitive' } },
                { artist: { contains: q, mode: 'insensitive' } },
                { genre: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ title: 'asc' }],
      take: 50,
      select: {
        id: true,
        title: true,
        artist: true,
        album: true,
        genre: true,
        durationSeconds: true,
        coverUrl: true,
        streamUrl: true,
      },
    });
    return { items };
  }

  async audio(key: string, viewerId?: string) {
    const match = /^(track|reel)-(.+)$/.exec(key);
    if (!match) throw new NotFoundException('Audio not found.');
    const [, kind, id] = match;

    if (kind === 'track') {
      const track = await this.prisma.musicTrack.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          artist: true,
          coverUrl: true,
          durationSeconds: true,
          streamUrl: true,
        },
      });
      if (!track) throw new NotFoundException('Audio not found.');
      const rows = await this.prisma.post.findMany({
        where: {
          type: 'REEL',
          musicId: track.id,
          isDraft: false,
          isStory: false,
          processingStatus: 'READY',
          visibility: 'PUBLIC',
          publishedAt: { lte: new Date() },
          author: { isSuspended: false, profileMode: { not: 'PRIVATE' } },
        },
        select: POST_SELECT,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: AUDIO_PAGE_LIMIT,
      });
      return {
        key,
        kind,
        title: track.title,
        artist: track.artist,
        coverUrl: track.coverUrl,
        durationSeconds: track.durationSeconds,
        streamUrl: track.streamUrl,
        total: rows.length,
        reels: await this.posts.decorateMany(rows, viewerId),
      };
    }

    const post = await this.access.getPostForViewer(id, viewerId);
    if (post.type !== 'REEL') throw new NotFoundException('Audio not found.');
    const rows = await this.prisma.post.findMany({
      where: {
        type: 'REEL',
        isDraft: false,
        isStory: false,
        processingStatus: 'READY',
        visibility: 'PUBLIC',
        publishedAt: { lte: new Date() },
        author: { isSuspended: false, profileMode: { not: 'PRIVATE' } },
        OR: [{ id: post.id }, { remixOfId: post.id }],
      },
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: AUDIO_PAGE_LIMIT,
    });
    return {
      key,
      kind,
      title: post.audioTitle ?? 'Original audio',
      artist: post.audioArtist ?? post.author.displayName,
      coverUrl: post.thumbnailUrl,
      durationSeconds: post.durationSeconds,
      streamUrl: null,
      total: rows.length,
      reels: await this.posts.decorateMany(rows, viewerId),
    };
  }

  async recordView(userId: string, reelId: string, dto: RecordReelViewDto) {
    const post = await this.access.getPostForViewer(reelId, userId);
    if (post.type !== 'REEL') throw new NotFoundException('Reel not found.');
    if (post.processingStatus !== 'READY') {
      throw new BadRequestException('This reel is still processing.');
    }
    if (post.authorId === userId) {
      return { recorded: false, counted: false };
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await this.prisma.reelView.findFirst({
      where: { postId: reelId, userId, createdAt: { gte: since } },
      select: { id: true },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.reelView.create({
        data: {
          postId: reelId,
          userId,
          watchMs: dto.watchMs,
          completed: Boolean(dto.completed),
        },
      });
      await tx.post.update({
        where: { id: reelId },
        data: {
          watchTimeMs: { increment: dto.watchMs },
          ...(recent ? {} : { viewCount: { increment: 1 } }),
        },
      });
      if (!recent) {
        await tx.user.update({
          where: { id: post.authorId },
          data: { totalViews: { increment: 1 } },
        });
      }
    });

    return { recorded: true, counted: !recent };
  }

  // ── Validation helpers ────────────────────────────────────────────────────

  private normalizeSource(
    url: string,
    durationSeconds: number,
    width?: number,
    height?: number,
  ) {
    const [source] = this.media.normalize(
      [{ url, type: 'video', durationSeconds, width, height }],
      { max: 1, required: true },
    );
    if (!source || source.type !== 'video') {
      throw new BadRequestException('A reel needs one uploaded video.');
    }
    return source;
  }

  private normalizeEdit(
    raw: ReelEditDto | undefined,
    durationSeconds: number,
    voiceoverUrl?: string,
  ): ReelEditSpec {
    const duration = Math.max(0.5, Math.min(durationSeconds, REEL_MAX_SECONDS));
    const inputSegments = raw?.segments?.length
      ? raw.segments
      : [{ start: 0, end: duration }];

    if (inputSegments.length > REEL_MAX_SEGMENTS) {
      throw new BadRequestException(`A reel can have at most ${REEL_MAX_SEGMENTS} segments.`);
    }

    const segments: ReelSegment[] = inputSegments.map((segment) => {
      const start = Number(segment.start);
      const end = Number(segment.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        throw new BadRequestException('Each reel segment needs an end after its start.');
      }
      if (end - start < 0.4) {
        throw new BadRequestException('Each reel segment must be at least 0.4 seconds.');
      }
      if (start < 0 || end > duration + 0.5) {
        throw new BadRequestException('A reel segment falls outside the video.');
      }
      return { start, end: Math.min(end, duration) };
    });

    const sourceLength = segments.reduce((total, segment) => total + segment.end - segment.start, 0);
    const speed = raw?.speed ?? 1;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
      throw new BadRequestException('Speed must be between 0.5× and 2×.');
    }
    if (sourceLength / speed > REEL_MAX_SECONDS) {
      throw new BadRequestException(`Reels are limited to ${REEL_MAX_SECONDS} seconds.`);
    }

    const overlays: ReelOverlay[] = (raw?.overlays ?? []).slice(0, REEL_MAX_OVERLAYS).map((overlay) => {
      const text = overlay.text.trim();
      if (!text) throw new BadRequestException('Overlay text cannot be empty.');
      const start = overlay.start ?? 0;
      const end = overlay.end ?? sourceLength;
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        throw new BadRequestException('Each overlay needs an end after its start.');
      }
      if (start < 0 || start > duration || end > duration + 0.5) {
        throw new BadRequestException('An overlay falls outside the video.');
      }
      return {
        text,
        x: Math.min(1, Math.max(0, overlay.x ?? 0.5)),
        y: Math.min(1, Math.max(0, overlay.y ?? 0.2)),
        start,
        end: Math.min(end, duration),
        size: overlay.size ?? 48,
        color: overlay.color ?? '#ffffff',
        background: overlay.background ?? true,
        font: overlay.font ?? 'sans',
      };
    });

    const coverTime = Math.min(Math.max(raw?.coverTime ?? 0, 0), duration);
    const musicVolume = Math.min(Math.max(raw?.musicVolume ?? 0.3, 0), 1);
    const voiceover = voiceoverUrl ? this.media.assertAssetUrl(voiceoverUrl) : null;
    const voiceoverStart = Math.min(Math.max(raw?.voiceoverStart ?? 0, 0), duration);

    return {
      segments,
      speed,
      filter: raw?.filter ?? 'none',
      crop: raw?.crop ?? 'cover',
      overlays,
      coverTime,
      keepOriginalAudio: raw?.keepOriginalAudio ?? true,
      musicVolume,
      voiceoverUrl: voiceover,
      voiceoverStart,
    };
  }

  private async assertMusic(musicId: string) {
    const track = await this.prisma.musicTrack.findUnique({
      where: { id: musicId },
      select: {
        id: true,
        title: true,
        artist: true,
        streamUrl: true,
        isLicensed: true,
      },
    });
    if (!track || !track.isLicensed) {
      throw new BadRequestException('That track is not available in the licensed catalogue.');
    }
    if (!track.streamUrl) {
      throw new BadRequestException('That track has no audio stream configured.');
    }
    return track;
  }

  private async assertRemix(reelId: string, viewerId: string) {
    const accessRow = await this.access.getPostForViewer(reelId, viewerId);
    if (accessRow.type !== 'REEL') throw new NotFoundException('Reel not found.');
    const remix = await this.prisma.post.findUnique({
      where: { id: reelId },
      select: {
        id: true,
        authorId: true,
        type: true,
        isDraft: true,
        publishedAt: true,
        processingStatus: true,
        visibility: true,
        musicId: true,
        audioTitle: true,
        audioArtist: true,
        mediaUrls: true,
        author: { select: { id: true, username: true, displayName: true } },
      },
    });
    if (
      !remix ||
      remix.type !== 'REEL' ||
      remix.isDraft ||
      !remix.publishedAt ||
      remix.processingStatus !== 'READY'
    ) {
      throw new BadRequestException('Only published, processed reels can be remixed.');
    }
    return remix;
  }

  private audioAttribution(
    music: { title: string; artist: string } | null,
    remix: { audioTitle: string | null; audioArtist: string | null; author: { username: string; displayName: string } } | null,
    author: { username: string; displayName: string },
  ) {
    if (music) return { title: music.title, artist: music.artist };
    if (remix) {
      return {
        title: remix.audioTitle ?? `Original audio · @${remix.author.username}`,
        artist: remix.audioArtist ?? remix.author.displayName,
      };
    }
    return {
      title: `Original audio · @${author.username}`,
      artist: author.displayName,
    };
  }
}
