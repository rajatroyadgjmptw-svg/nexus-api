import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MediaValidationService } from '../media/media-validation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PostAccessService } from '../posts/post-access.service';
import { AUTHOR_SELECT } from '../posts/posts.selects';
import { normalizeMedia } from '../posts/posts.mapper';
import { CreateStoryDto } from './dto/create-story.dto';
import {
  CreateHighlightDto,
  UpdateHighlightDto,
} from './dto/highlight.dto';

const STORY_AUTHOR_SELECT = { ...AUTHOR_SELECT, isSuspended: true } satisfies Prisma.UserSelect;

const STORY_SELECT = {
  id: true,
  authorId: true,
  type: true,
  caption: true,
  mediaUrls: true,
  thumbnailUrl: true,
  visibility: true,
  isStory: true,
  storyExpiresAt: true,
  location: true,
  viewCount: true,
  likeCount: true,
  durationSeconds: true,
  createdAt: true,
  publishedAt: true,
  author: { select: STORY_AUTHOR_SELECT },
} satisfies Prisma.PostSelect;

type StoryRow = Prisma.PostGetPayload<{ select: typeof STORY_SELECT }>;

const HIGHLIGHT_SELECT = {
  id: true,
  userId: true,
  title: true,
  coverUrl: true,
  storyIds: true,
  createdAt: true,
} satisfies Prisma.StoryHighlightSelect;

type HighlightRow = Prisma.StoryHighlightGetPayload<{ select: typeof HIGHLIGHT_SELECT }>;

const STORY_TTL_MS = 24 * 60 * 60 * 1000;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function parseStoryIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value): value is string => typeof value === 'string');
}

@Injectable()
export class StoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaValidationService,
    private readonly access: PostAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(userId: string, dto: CreateStoryDto) {
    const media = this.media.normalize(dto.media, { max: 1, required: true });
    const now = new Date();
    const row = await this.prisma.post.create({
      data: {
        authorId: userId,
        type: 'STORY',
        caption: dto.caption?.trim() || null,
        mediaUrls: media as unknown as Prisma.InputJsonValue,
        thumbnailUrl: media[0].type === 'image' ? media[0].url : null,
        visibility: dto.visibility ?? 'PUBLIC',
        isStory: true,
        storyExpiresAt: new Date(now.getTime() + STORY_TTL_MS),
        location: dto.location?.trim() || null,
        durationSeconds: media[0].durationSeconds ?? null,
        publishedAt: now,
      },
      select: STORY_SELECT,
    });

    return this.toStoryView(row, userId, new Set(), new Set());
  }

  async get(storyId: string, viewerId: string) {
    const accessRow = await this.access.getPostForViewer(storyId, viewerId);
    if (!accessRow.isStory) throw new NotFoundException('Story not found.');

    const row = await this.prisma.post.findUnique({ where: { id: storyId }, select: STORY_SELECT });
    if (!row) throw new NotFoundException('Story not found.');
    const state = await this.viewerState([storyId], viewerId);
    return this.toStoryView(row, viewerId, state.viewed, state.reacted);
  }

  async rail(viewerId: string) {
    const [follows, blocks] = await Promise.all([
      this.prisma.follow.findMany({
        where: { OR: [{ followerId: viewerId }, { followingId: viewerId }] },
        select: { followerId: true, followingId: true },
      }),
      this.prisma.block.findMany({
        where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
        select: { blockerId: true, blockedId: true },
      }),
    ]);

    const following = new Set(
      follows.filter((row) => row.followerId === viewerId).map((row) => row.followingId),
    );
    const followedBy = new Set(
      follows.filter((row) => row.followingId === viewerId).map((row) => row.followerId),
    );
    const blocked = blocks.map((row) =>
      row.blockerId === viewerId ? row.blockedId : row.blockerId,
    );

    const rows = await this.prisma.post.findMany({
      where: {
        authorId: { in: [viewerId, ...following], notIn: blocked },
        isStory: true,
        publishedAt: { lte: new Date() },
        storyExpiresAt: { gt: new Date() },
        author: { isSuspended: false },
      },
      select: STORY_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 200,
    });

    const visible = rows.filter((row) =>
      this.canViewStory(row, viewerId, following, followedBy),
    );
    const state = await this.viewerState(visible.map((row) => row.id), viewerId);

    const grouped = new Map<string, StoryRow[]>();
    for (const row of visible) {
      const bucket = grouped.get(row.authorId) ?? [];
      bucket.push(row);
      grouped.set(row.authorId, bucket);
    }

    const groups = [...grouped.entries()].map(([authorId, stories]) => {
      const views = stories.map((story) =>
        this.toStoryView(story, viewerId, state.viewed, state.reacted),
      );
      const lastCreatedAt = stories[stories.length - 1]?.createdAt.getTime() ?? 0;
      return {
        author: views[0].author,
        isSelf: authorId === viewerId,
        hasUnseen: views.some((story) => !story.viewer.viewed && !story.viewer.isOwner),
        lastCreatedAt,
        stories: views,
      };
    });

    groups.sort(
      (a, b) =>
        Number(b.isSelf) - Number(a.isSelf) ||
        Number(b.hasUnseen) - Number(a.hasUnseen) ||
        b.lastCreatedAt - a.lastCreatedAt,
    );

    return {
      groups: groups.map(({ lastCreatedAt, ...group }) => group),
    };
  }

  async userStories(username: string, viewerId?: string) {
    const target = await this.access.assertUserContent(username, viewerId);
    const rows = await this.prisma.post.findMany({
      where: {
        authorId: target.id,
        isStory: true,
        publishedAt: { lte: new Date() },
        storyExpiresAt: { gt: new Date() },
      },
      select: STORY_SELECT,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    const following = new Set<string>();
    const followedBy = new Set<string>();
    if (target.relationship.following) following.add(target.id);
    if (target.relationship.followedBy) followedBy.add(target.id);

    const visible = rows.filter((row) =>
      this.canViewStory(row, viewerId, following, followedBy),
    );
    const state = await this.viewerState(visible.map((row) => row.id), viewerId);
    return {
      items: visible.map((row) =>
        this.toStoryView(row, viewerId, state.viewed, state.reacted),
      ),
    };
  }

  async recordView(userId: string, storyId: string) {
    const accessRow = await this.access.getPostForViewer(storyId, userId);
    if (!accessRow.isStory) throw new NotFoundException('Story not found.');
    if (accessRow.authorId === userId) return { viewed: true, counted: false };

    const result = await this.prisma.storyView.createMany({
      data: [{ postId: storyId, userId }],
      skipDuplicates: true,
    });
    if (result.count > 0) {
      await this.prisma.post.update({
        where: { id: storyId },
        data: { viewCount: { increment: 1 } },
      });
    }
    return { viewed: true, counted: result.count > 0 };
  }

  async react(userId: string, storyId: string) {
    const accessRow = await this.access.getPostForViewer(storyId, userId);
    if (!accessRow.isStory) throw new NotFoundException('Story not found.');

    let changed = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.like.create({
          data: { userId, targetId: storyId, targetType: 'STORY' },
        });
        await tx.post.update({
          where: { id: storyId },
          data: { likeCount: { increment: 1 } },
        });
      });
      changed = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    if (changed && accessRow.authorId !== userId) {
      await this.notifications
        .create({
          userId: accessRow.authorId,
          actorId: userId,
          type: 'STORY_REACTION',
          targetId: storyId,
          targetType: 'STORY',
        })
        .catch(() => undefined);
    }

    const counts = await this.prisma.post.findUnique({
      where: { id: storyId },
      select: { likeCount: true },
    });
    return { reacted: true, changed, likeCount: counts?.likeCount ?? 0 };
  }

  async unreact(userId: string, storyId: string) {
    const accessRow = await this.access.getPostForViewer(storyId, userId);
    if (!accessRow.isStory) throw new NotFoundException('Story not found.');

    let changed = false;
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.like.deleteMany({
        where: { userId, targetId: storyId, targetType: 'STORY' },
      });
      if (result.count > 0) {
        changed = true;
        await tx.post.update({
          where: { id: storyId },
          data: { likeCount: { decrement: 1 } },
        });
      }
    });

    const counts = await this.prisma.post.findUnique({
      where: { id: storyId },
      select: { likeCount: true },
    });
    return { reacted: false, changed, likeCount: Math.max(0, counts?.likeCount ?? 0) };
  }

  // ── Highlights ────────────────────────────────────────────────────────────

  async createHighlight(userId: string, dto: CreateHighlightDto) {
    const ids = [...new Set(dto.storyIds)];
    const ordered = await this.ownedStories(userId, ids);
    const highlight = await this.prisma.storyHighlight.create({
      data: {
        userId,
        title: dto.title.trim(),
        coverUrl: this.resolveCover(dto.coverUrl, ordered),
        storyIds: ids as Prisma.InputJsonValue,
      },
      select: HIGHLIGHT_SELECT,
    });

    const state = await this.viewerState(ids, userId);
    return this.toHighlightView(highlight, ordered, userId, state);
  }

  async listHighlights(username: string, viewerId?: string) {
    const target = await this.access.assertUserContent(username, viewerId);
    const highlights = await this.prisma.storyHighlight.findMany({
      where: { userId: target.id },
      orderBy: { createdAt: 'desc' },
      select: HIGHLIGHT_SELECT,
    });

    const allIds = [...new Set(highlights.flatMap((row) => parseStoryIds(row.storyIds)))];
    const stories = allIds.length
      ? await this.prisma.post.findMany({
          where: { id: { in: allIds }, isStory: true },
          select: STORY_SELECT,
        })
      : [];
    const storyMap = new Map(stories.map((story) => [story.id, story]));

    const following = new Set<string>();
    const followedBy = new Set<string>();
    if (target.relationship.following) following.add(target.id);
    if (target.relationship.followedBy) followedBy.add(target.id);
    const state = await this.viewerState(allIds, viewerId);

    return {
      items: highlights.map((highlight) => {
        const ordered = parseStoryIds(highlight.storyIds)
          .map((id) => storyMap.get(id))
          .filter((story): story is StoryRow => Boolean(story))
          .filter((story) => this.canViewStory(story, viewerId, following, followedBy));
        return this.toHighlightView(highlight, ordered, viewerId, state);
      }),
    };
  }

  async updateHighlight(userId: string, highlightId: string, dto: UpdateHighlightDto) {
    const existing = await this.prisma.storyHighlight.findFirst({
      where: { id: highlightId, userId },
      select: HIGHLIGHT_SELECT,
    });
    if (!existing) throw new NotFoundException('Highlight not found.');

    let ids = parseStoryIds(existing.storyIds);
    let ordered: StoryRow[] | null = null;
    if (dto.storyIds) {
      ids = [...new Set(dto.storyIds)];
      ordered = await this.ownedStories(userId, ids);
    }

    const highlight = await this.prisma.storyHighlight.update({
      where: { id: highlightId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.storyIds ? { storyIds: ids as Prisma.InputJsonValue } : {}),
        ...(dto.coverUrl !== undefined
          ? { coverUrl: this.resolveCover(dto.coverUrl, ordered ?? []) }
          : {}),
      },
      select: HIGHLIGHT_SELECT,
    });

    if (!ordered) {
      const stories = ids.length
        ? await this.prisma.post.findMany({
            where: { id: { in: ids }, isStory: true },
            select: STORY_SELECT,
          })
        : [];
      const storyMap = new Map(stories.map((story) => [story.id, story]));
      ordered = ids
        .map((id) => storyMap.get(id))
        .filter((story): story is StoryRow => Boolean(story));
    }

    const state = await this.viewerState(ids, userId);
    return this.toHighlightView(highlight, ordered, userId, state);
  }

  async deleteHighlight(userId: string, highlightId: string) {
    const result = await this.prisma.storyHighlight.deleteMany({
      where: { id: highlightId, userId },
    });
    if (result.count === 0) throw new NotFoundException('Highlight not found.');
    return { deleted: true, id: highlightId };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async ownedStories(userId: string, ids: string[]) {
    const stories = await this.prisma.post.findMany({
      where: { id: { in: ids }, authorId: userId, isStory: true },
      select: STORY_SELECT,
    });
    if (stories.length !== ids.length) {
      throw new BadRequestException('Highlights can only contain your own stories.');
    }
    const storyMap = new Map(stories.map((story) => [story.id, story]));
    return ids
      .map((id) => storyMap.get(id))
      .filter((story): story is StoryRow => Boolean(story));
  }

  private resolveCover(coverUrl: string | null | undefined, stories: StoryRow[]): string | null {
    if (coverUrl === null) return null;
    if (coverUrl) {
      return this.media.normalize([{ url: coverUrl }], { max: 1 })[0].url;
    }
    const first = stories[0];
    if (!first) return null;
    return first.thumbnailUrl ?? normalizeMedia(first.mediaUrls)[0]?.url ?? null;
  }

  private canViewStory(
    story: StoryRow,
    viewerId: string | undefined,
    following: Set<string>,
    followedBy: Set<string>,
  ): boolean {
    if (story.authorId === viewerId) return true;
    if (story.author.isSuspended) return false;
    if (story.author.profileMode === 'PRIVATE' && !following.has(story.authorId)) {
      return false;
    }
    switch (story.visibility) {
      case 'PUBLIC':
        return true;
      case 'FOLLOWERS':
        return following.has(story.authorId);
      case 'FRIENDS':
        return following.has(story.authorId) && followedBy.has(story.authorId);
      case 'PRIVATE':
      default:
        return false;
    }
  }

  private async viewerState(ids: string[], viewerId: string | undefined) {
    if (!ids.length || !viewerId) {
      return { viewed: new Set<string>(), reacted: new Set<string>() };
    }
    const [views, reactions] = await Promise.all([
      this.prisma.storyView.findMany({
        where: { userId: viewerId, postId: { in: ids } },
        select: { postId: true },
      }),
      this.prisma.like.findMany({
        where: { userId: viewerId, targetType: 'STORY', targetId: { in: ids } },
        select: { targetId: true },
      }),
    ]);
    return {
      viewed: new Set(views.map((row) => row.postId)),
      reacted: new Set(reactions.map((row) => row.targetId)),
    };
  }

  private toStoryView(
    story: StoryRow,
    viewerId: string | undefined,
    viewed: Set<string>,
    reacted: Set<string>,
  ) {
    const { isSuspended, ...author } = story.author;
    const media = normalizeMedia(story.mediaUrls);
    return {
      id: story.id,
      authorId: story.authorId,
      author,
      type: story.type,
      caption: story.caption,
      media,
      mediaUrls: media.map((item) => item.url),
      thumbnailUrl: story.thumbnailUrl,
      visibility: story.visibility,
      isStory: true,
      location: story.location,
      durationSeconds: story.durationSeconds,
      viewCount: Number(story.viewCount),
      likeCount: story.likeCount,
      createdAt: story.createdAt,
      publishedAt: story.publishedAt,
      expiresAt: story.storyExpiresAt,
      isExpired: story.storyExpiresAt
        ? story.storyExpiresAt.getTime() <= Date.now()
        : false,
      viewer: {
        viewed: viewed.has(story.id),
        reacted: reacted.has(story.id),
        isOwner: story.authorId === viewerId,
      },
    };
  }

  private toHighlightView(
    highlight: HighlightRow,
    stories: StoryRow[],
    viewerId: string | undefined,
    state: { viewed: Set<string>; reacted: Set<string> },
  ) {
    const views = stories.map((story) =>
      this.toStoryView(story, viewerId, state.viewed, state.reacted),
    );
    return {
      id: highlight.id,
      userId: highlight.userId,
      title: highlight.title,
      coverUrl:
        highlight.coverUrl ?? views[0]?.thumbnailUrl ?? views[0]?.media[0]?.url ?? null,
      storyIds: parseStoryIds(highlight.storyIds),
      storyCount: views.length,
      createdAt: highlight.createdAt,
      stories: views,
    };
  }
}
