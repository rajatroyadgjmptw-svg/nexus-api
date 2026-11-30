import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MediaValidationService, MediaItem } from '../media/media-validation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PostAccessService } from './post-access.service';
import { CreatePostDto } from './dto/create-post.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { CursorQueryDto, ProfilePostsQueryDto } from './dto/cursor-query.dto';
import { POST_SELECT, PostWithAuthor } from './posts.selects';
import {
  EMPTY_VIEWER_STATE,
  PostViewerState,
  normalizeMedia,
  toPostView,
} from './posts.mapper';
import {
  beforeCursor,
  decodeCursor,
  decodeOffsetCursor,
  encodeCursor,
  encodeOffsetCursor,
} from '../common/pagination/cursor';

const MAX_CAPTION = 2200;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class PostsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaValidationService,
    private readonly access: PostAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Create / read / update / delete ───────────────────────────────────────

  async create(userId: string, dto: CreatePostDto) {
    const media = this.media.normalize(dto.media ?? [], { max: 10 });
    const caption = (dto.caption ?? '').trim();
    if (!caption && media.length === 0) {
      throw new BadRequestException('Add a caption or at least one media item.');
    }
    if (caption.length > MAX_CAPTION) {
      throw new BadRequestException(`Captions are limited to ${MAX_CAPTION} characters.`);
    }
    if (dto.isDraft && dto.scheduledAt) {
      throw new BadRequestException('A post cannot be a draft and scheduled at the same time.');
    }

    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : null;
    if (scheduledAt && scheduledAt.getTime() <= Date.now()) {
      throw new BadRequestException('Scheduled time must be in the future.');
    }

    const type = this.resolveType(dto.type, media);
    const publishedAt = dto.isDraft || scheduledAt ? null : new Date();
    const groupId = dto.groupId?.trim() || null;
    const audio = await this.resolveAudio(dto.musicId, dto.audioTitle, dto.audioArtist);

    if (groupId) {
      const membership = await this.prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId, userId } },
        select: { userId: true },
      });
      if (!membership) throw new ForbiddenException('Join this group before posting.');
    }

    const post = await this.prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
        data: {
          authorId: userId,
          type,
          caption: caption || null,
          mediaUrls: media as unknown as Prisma.InputJsonValue,
          thumbnailUrl: media.find((item) => item.type === 'image')?.url ?? null,
          // Group posts are gated by membership, never by feed visibility.
          visibility: groupId ? 'PUBLIC' : (dto.visibility ?? 'PUBLIC'),
          location: dto.location?.trim() || null,
          tags: this.cleanTags(dto.tags),
          hashtags: this.extractHashtags(caption),
          durationSeconds: media.find((item) => item.type === 'video')?.durationSeconds ?? null,
          aspectRatio: this.aspectRatio(media),
          musicId: audio.musicId,
          audioTitle: audio.title,
          audioArtist: audio.artist,
          groupId,
          isDraft: Boolean(dto.isDraft),
          isScheduled: Boolean(scheduledAt),
          scheduledAt,
          publishedAt,
        },
        select: POST_SELECT,
      });
      if (publishedAt) {
        if (groupId) {
          await tx.group.update({
            where: { id: groupId },
            data: { postCount: { increment: 1 } },
          });
        } else {
          await tx.user.update({
            where: { id: userId },
            data: { postCount: { increment: 1 } },
          });
        }
      }
      return created;
    });

    return this.decorateOne(post, userId);
  }

  async get(postId: string, viewerId?: string) {
    const accessRow = await this.access.getPostForViewer(postId, viewerId);
    const targetId = accessRow.repostOfId ?? accessRow.id;
    if (accessRow.repostOfId) {
      await this.access.getPostForViewer(accessRow.repostOfId, viewerId);
    }

    if (viewerId && viewerId !== accessRow.authorId) {
      await this.prisma.post
        .update({ where: { id: targetId }, data: { viewCount: { increment: 1 } } })
        .catch(() => undefined);
    }

    const post = await this.prisma.post.findUnique({ where: { id: postId }, select: POST_SELECT });
    if (!post) throw new NotFoundException('Post not found.');
    return this.decorateOne(post, viewerId);
  }

  async update(userId: string, postId: string, dto: UpdatePostDto) {
    const existing = await this.access.assertPostAuthor(postId, userId);
    if (existing.isStory) throw new BadRequestException('Use the stories endpoints to edit a story.');
    if (existing.publishedAt && dto.scheduledAt) {
      throw new BadRequestException('Published posts cannot be rescheduled.');
    }

    const currentMedia = normalizeMedia(existing.mediaUrls);
    const media = dto.media !== undefined
      ? this.media.normalize(dto.media, { max: 10 })
      : currentMedia;
    const caption = dto.caption !== undefined ? dto.caption.trim() : (existing.caption ?? '');

    if (!caption && media.length === 0) {
      throw new BadRequestException('Add a caption or at least one media item.');
    }
    if (caption.length > MAX_CAPTION) {
      throw new BadRequestException(`Captions are limited to ${MAX_CAPTION} characters.`);
    }

    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : undefined;
    if (scheduledAt && scheduledAt.getTime() <= Date.now()) {
      throw new BadRequestException('Scheduled time must be in the future.');
    }

    const type = dto.media !== undefined ? this.resolveType(undefined, media) : existing.type;
    const audio =
      dto.musicId !== undefined || dto.audioTitle !== undefined || dto.audioArtist !== undefined
        ? await this.resolveAudio(
            dto.musicId !== undefined ? dto.musicId : existing.musicId,
            dto.audioTitle !== undefined ? dto.audioTitle : existing.audioTitle,
            dto.audioArtist !== undefined ? dto.audioArtist : existing.audioArtist,
          )
        : null;

    const post = await this.prisma.post.update({
      where: { id: postId },
      data: {
        type,
        caption: caption || null,
        mediaUrls: media as unknown as Prisma.InputJsonValue,
        thumbnailUrl: media.find((item) => item.type === 'image')?.url ?? null,
        durationSeconds: media.find((item) => item.type === 'video')?.durationSeconds ?? null,
        aspectRatio: this.aspectRatio(media),
        hashtags: this.extractHashtags(caption),
        editedAt: new Date(),
        ...(audio
          ? {
              musicId: audio.musicId,
              audioTitle: audio.title,
              audioArtist: audio.artist,
            }
          : {}),
        ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
        ...(dto.location !== undefined ? { location: dto.location.trim() || null } : {}),
        ...(dto.tags !== undefined ? { tags: this.cleanTags(dto.tags) } : {}),
        ...(scheduledAt
          ? { isScheduled: true, isDraft: false, scheduledAt, publishedAt: null }
          : {}),
      },
      select: POST_SELECT,
    });

    return this.decorateOne(post, userId);
  }

  async remove(userId: string, postId: string) {
    const existing = await this.access.assertPostAuthor(postId, userId);

    const reposterIds = existing.repostOfId
      ? []
      : (
          await this.prisma.post.findMany({
            where: { repostOfId: postId },
            select: { authorId: true },
          })
        ).map((row) => row.authorId);

    await this.prisma.$transaction(async (tx) => {
      // Likes are polymorphic (no FK on targetId), so clean post and comment
      // likes before the post delete cascades its comments away.
      const comments = await tx.comment.findMany({
        where: { postId },
        select: { id: true },
      });
      await tx.like.deleteMany({
        where: { targetId: { in: [postId, ...comments.map((comment) => comment.id)] } },
      });

      await tx.post.delete({ where: { id: postId } });
      if (existing.publishedAt && !existing.isStory) {
        if (existing.groupId) {
          await tx.group.updateMany({
            where: { id: existing.groupId, postCount: { gt: 0 } },
            data: { postCount: { decrement: 1 } },
          });
        } else {
          await tx.user.update({
            where: { id: userId },
            data: { postCount: { decrement: 1 } },
          });
        }
      }
      if (existing.repostOfId) {
        await tx.post.updateMany({
          where: { id: existing.repostOfId, repostCount: { gt: 0 } },
          data: { repostCount: { decrement: 1 } },
        });
      }
      for (const authorId of new Set(reposterIds)) {
        await tx.user.update({
          where: { id: authorId },
          data: { postCount: { decrement: 1 } },
        });
      }
    });

    return { deleted: true, id: postId };
  }

  async publish(userId: string, postId: string) {
    const existing = await this.access.assertPostAuthor(postId, userId);
    if (existing.isStory) throw new BadRequestException('Use the stories endpoints to publish a story.');

    if (!existing.publishedAt) {
      await this.prisma.$transaction(async (tx) => {
        const result = await tx.post.updateMany({
          where: { id: postId, publishedAt: null },
          data: {
            publishedAt: new Date(),
            isDraft: false,
            isScheduled: false,
            scheduledAt: null,
          },
        });
        if (result.count === 1) {
          if (existing.groupId) {
            await tx.group.update({
              where: { id: existing.groupId },
              data: { postCount: { increment: 1 } },
            });
          } else {
            await tx.user.update({
              where: { id: userId },
              data: { postCount: { increment: 1 } },
            });
          }
        }
      });
    }

    return this.get(postId, userId);
  }

  // ── Interactions ──────────────────────────────────────────────────────────

  async like(userId: string, postId: string) {
    const target = await this.access.getInteractionTarget(postId, userId);
    let changed = false;

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.like.create({
          data: { userId, targetId: target.id, targetType: 'POST' },
        });
        await tx.post.update({
          where: { id: target.id },
          data: { likeCount: { increment: 1 } },
        });
      });
      changed = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    if (changed && target.authorId !== userId) {
      await this.notifications
        .create({
          userId: target.authorId,
          actorId: userId,
          type: 'POST_LIKE',
          targetId: target.id,
          targetType: 'POST',
        })
        .catch(() => undefined);
    }

    const counts = await this.prisma.post.findUnique({
      where: { id: target.id },
      select: { likeCount: true },
    });
    return { liked: true, changed, likeCount: counts?.likeCount ?? 0 };
  }

  async unlike(userId: string, postId: string) {
    const target = await this.access.getInteractionTarget(postId, userId);
    let changed = false;

    await this.prisma.$transaction(async (tx) => {
      const result = await tx.like.deleteMany({
        where: { userId, targetId: target.id, targetType: 'POST' },
      });
      if (result.count > 0) {
        changed = true;
        await tx.post.update({
          where: { id: target.id },
          data: { likeCount: { decrement: 1 } },
        });
      }
    });

    const counts = await this.prisma.post.findUnique({
      where: { id: target.id },
      select: { likeCount: true },
    });
    return { liked: false, changed, likeCount: Math.max(0, counts?.likeCount ?? 0) };
  }

  async save(userId: string, postId: string, collectionId?: string) {
    const target = await this.access.getInteractionTarget(postId, userId);
    if (collectionId) {
      const collection = await this.prisma.bookmarkCollection.findFirst({
        where: { id: collectionId, userId },
        select: { id: true },
      });
      if (!collection) throw new NotFoundException('Collection not found.');
    }

    let changed = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.save.create({
          data: { userId, postId: target.id, collectionId: collectionId ?? null },
        });
        await tx.post.update({
          where: { id: target.id },
          data: { saveCount: { increment: 1 } },
        });
      });
      changed = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (collectionId) {
        await this.prisma.save.update({
          where: { userId_postId: { userId, postId: target.id } },
          data: { collectionId },
        });
      }
    }

    const counts = await this.prisma.post.findUnique({
      where: { id: target.id },
      select: { saveCount: true },
    });
    return { saved: true, changed, saveCount: counts?.saveCount ?? 0 };
  }

  async unsave(userId: string, postId: string) {
    const target = await this.access.getInteractionTarget(postId, userId);
    let changed = false;

    await this.prisma.$transaction(async (tx) => {
      const result = await tx.save.deleteMany({ where: { userId, postId: target.id } });
      if (result.count > 0) {
        changed = true;
        await tx.post.update({
          where: { id: target.id },
          data: { saveCount: { decrement: 1 } },
        });
      }
    });

    const counts = await this.prisma.post.findUnique({
      where: { id: target.id },
      select: { saveCount: true },
    });
    return { saved: false, changed, saveCount: Math.max(0, counts?.saveCount ?? 0) };
  }

  async share(userId: string, postId: string) {
    const target = await this.access.getInteractionTarget(postId, userId);
    const updated = await this.prisma.post.update({
      where: { id: target.id },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true },
    });
    return { shared: true, shareCount: updated.shareCount };
  }

  async repost(userId: string, postId: string) {
    const accessRow = await this.access.getPostForViewer(postId, userId);
    const targetId = accessRow.repostOfId ?? accessRow.id;
    const original = accessRow.repostOfId
      ? await this.access.getPostForViewer(targetId, userId)
      : accessRow;

    if (original.authorId === userId) {
      throw new BadRequestException('You cannot repost your own post.');
    }
    if (original.visibility !== 'PUBLIC' || original.isStory || original.groupId) {
      throw new BadRequestException('Only public posts can be reposted.');
    }

    let created = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.post.create({
          data: {
            authorId: userId,
            repostOfId: original.id,
            type: original.type,
            caption: null,
            mediaUrls: [],
            visibility: 'PUBLIC',
            publishedAt: new Date(),
            isDraft: false,
            isScheduled: false,
          },
        });
        await tx.post.update({
          where: { id: original.id },
          data: { repostCount: { increment: 1 } },
        });
        await tx.user.update({
          where: { id: userId },
          data: { postCount: { increment: 1 } },
        });
      });
      created = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    if (created && original.authorId !== userId) {
      await this.notifications
        .create({
          userId: original.authorId,
          actorId: userId,
          type: 'REPOST',
          targetId: original.id,
          targetType: 'POST',
        })
        .catch(() => undefined);
    }

    const repost = await this.prisma.post.findUnique({
      where: { authorId_repostOfId: { authorId: userId, repostOfId: original.id } },
      select: POST_SELECT,
    });
    const originalCounts = await this.prisma.post.findUnique({
      where: { id: original.id },
      select: { repostCount: true },
    });

    return {
      reposted: true,
      changed: created,
      repostCount: originalCounts?.repostCount ?? 0,
      post: repost ? await this.decorateOne(repost, userId) : null,
    };
  }

  async unrepost(userId: string, postId: string) {
    const accessRow = await this.access.getPostForViewer(postId, userId);
    const targetId = accessRow.repostOfId ?? accessRow.id;

    const existing = await this.prisma.post.findUnique({
      where: { authorId_repostOfId: { authorId: userId, repostOfId: targetId } },
      select: { id: true },
    });
    if (!existing) {
      const counts = await this.prisma.post.findUnique({
        where: { id: targetId },
        select: { repostCount: true },
      });
      return { reposted: false, changed: false, repostCount: counts?.repostCount ?? 0 };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.post.delete({ where: { id: existing.id } });
      await tx.post.updateMany({
        where: { id: targetId, repostCount: { gt: 0 } },
        data: { repostCount: { decrement: 1 } },
      });
      await tx.user.update({
        where: { id: userId },
        data: { postCount: { decrement: 1 } },
      });
    });

    const counts = await this.prisma.post.findUnique({
      where: { id: targetId },
      select: { repostCount: true },
    });
    return { reposted: false, changed: true, repostCount: counts?.repostCount ?? 0 };
  }

  // ── Feeds ─────────────────────────────────────────────────────────────────

  async homeFeed(viewerId: string, query: CursorQueryDto) {
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);

    const [following, blocks] = await Promise.all([
      this.prisma.follow.findMany({
        where: { followerId: viewerId },
        select: { followingId: true },
      }),
      this.prisma.block.findMany({
        where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
        select: { blockerId: true, blockedId: true },
      }),
    ]);

    const authorIds = [viewerId, ...following.map((row) => row.followingId)];
    const blockedIds = blocks.map((row) => (row.blockerId === viewerId ? row.blockedId : row.blockerId));

    const where: Prisma.PostWhereInput = {
      authorId: { in: authorIds, notIn: blockedIds },
      isStory: false,
      isDraft: false,
      groupId: null,
      publishedAt: { lte: new Date() },
      author: { isSuspended: false },
      AND: [
        {
          OR: [
            { authorId: viewerId },
            { visibility: 'PUBLIC' },
            { visibility: 'FOLLOWERS' },
            { visibility: 'FRIENDS', author: { following: { some: { followingId: viewerId } } } },
            {
              visibility: 'CLOSE_FRIENDS',
              author: {
                lists: {
                  some: {
                    isCloseFriends: true,
                    members: { some: { userId: viewerId } },
                  },
                },
              },
            },
          ],
        },
        { OR: [{ type: { not: 'REEL' } }, { processingStatus: 'READY' }] },
      ],
    };

    const cursorWhere = beforeCursor('publishedAt', cursor);
    if (cursorWhere) where.AND = [...(where.AND as Prisma.PostWhereInput[]), cursorWhere];

    const rows = await this.prisma.post.findMany({
      where,
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    return this.paginate(rows, limit, viewerId, 'publishedAt');
  }

  async exploreFeed(viewerId: string, query: CursorQueryDto) {
    const limit = query.limit ?? 20;
    const offset = decodeOffsetCursor(query.cursor);

    const blocks = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = blocks.map((row) => (row.blockerId === viewerId ? row.blockedId : row.blockerId));
    const blockedFilter = blockedIds.length
      ? Prisma.sql`AND p."authorId" NOT IN (${Prisma.join(blockedIds)})`
      : Prisma.empty;

    // Engagement decay ranking: interactions lift a post, age pushes it down.
    // Offset pagination is used because the score is computed, not stored.
    const ranked = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT p.id
      FROM "posts" p
      JOIN "users" u ON u.id = p."authorId"
      WHERE p."isStory" = false
        AND p."isDraft" = false
        AND p."repostOfId" IS NULL
        AND p."groupId" IS NULL
        AND p.visibility = 'PUBLIC'
        AND p."publishedAt" IS NOT NULL
        AND p."publishedAt" <= now()
        AND u."isSuspended" = false
        AND u."profileMode" <> 'PRIVATE'
        AND (p.type <> 'REEL' OR p."processingStatus" = 'READY')
        ${blockedFilter}
      ORDER BY (
        (
          p."likeCount" * 3
          + p."commentCount" * 4
          + p."repostCount" * 5
          + p."saveCount" * 2
          + LEAST(p."viewCount"::float, 10000) * 0.05
        ) / POWER(EXTRACT(EPOCH FROM (now() - p."publishedAt")) / 3600.0 + 2, 0.8)
      ) DESC, p."publishedAt" DESC, p.id DESC
      LIMIT ${limit + 1}
      OFFSET ${offset}
    `);

    const pageIds = ranked.slice(0, limit).map((row) => row.id);
    const rows = pageIds.length
      ? await this.prisma.post.findMany({
          where: { id: { in: pageIds } },
          select: POST_SELECT,
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = pageIds
      .map((id) => byId.get(id))
      .filter((row): row is PostWithAuthor => Boolean(row));

    return {
      items: await this.decorateMany(ordered, viewerId),
      nextCursor: ranked.length > limit ? encodeOffsetCursor(offset + limit) : null,
    };
  }

  async profilePosts(username: string, viewerId: string | undefined, query: ProfilePostsQueryDto) {
    const target = await this.access.assertUserContent(username, viewerId);
    const tab = query.tab ?? 'posts';
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);

    if (tab !== 'posts' && viewerId !== target.id) {
      throw new ForbiddenException(`You can only view your own ${tab}.`);
    }

    if (tab === 'drafts') {
      const cursorWhere = beforeCursor('createdAt', cursor);
      const rows = await this.prisma.post.findMany({
        where: {
          authorId: target.id,
          isDraft: true,
          isStory: false,
          ...(cursorWhere ?? {}),
        },
        select: POST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      });
      return { ...(await this.paginate(rows, limit, viewerId, 'createdAt')), tab };
    }

    if (tab === 'saved') {
      const rows = await this.prisma.save.findMany({
        where: { userId: target.id },
        select: { post: { select: POST_SELECT }, createdAt: true, postId: true },
        orderBy: [{ createdAt: 'desc' }, { postId: 'desc' }],
        take: limit + 1,
        ...(cursor
          ? {
              cursor: { userId_postId: { userId: target.id, postId: cursor.id } },
              skip: 1,
            }
          : {}),
      });
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        items: await this.decorateMany(page.map((row) => row.post), viewerId),
        nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.postId) : null,
        tab,
      };
    }

    const visibilityOr: Prisma.PostWhereInput[] = [{ visibility: 'PUBLIC' }];
    if (viewerId !== target.id) {
      if (target.relationship.following) visibilityOr.push({ visibility: 'FOLLOWERS' });
      if (target.relationship.following && target.relationship.followedBy) {
        visibilityOr.push({ visibility: 'FRIENDS' });
      }
      if (viewerId && target.relationship.closeFriend) {
        visibilityOr.push({ visibility: 'CLOSE_FRIENDS' });
      }
    }

    const cursorWhere = beforeCursor('publishedAt', cursor);
    const rows = await this.prisma.post.findMany({
      where: {
        authorId: target.id,
        isStory: false,
        isDraft: false,
        groupId: null,
        publishedAt: { lte: new Date() },
        ...(viewerId === target.id ? {} : { AND: [{ OR: visibilityOr }] }),
        OR: [{ type: { not: 'REEL' } }, { processingStatus: 'READY' }],
        ...(cursorWhere ?? {}),
      },
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    return { ...(await this.paginate(rows, limit, viewerId, 'publishedAt')), tab };
  }

  // ── Scheduled publishing ──────────────────────────────────────────────────

  @Cron(CronExpression.EVERY_MINUTE)
  async publishDuePosts() {
    const due = await this.prisma.post.findMany({
      where: {
        isScheduled: true,
        isDraft: false,
        isStory: false,
        publishedAt: null,
        scheduledAt: { lte: new Date() },
      },
      select: { id: true, authorId: true, groupId: true },
      orderBy: { scheduledAt: 'asc' },
      take: 50,
    });

    for (const post of due) {
      await this.prisma
        .$transaction(async (tx) => {
          const result = await tx.post.updateMany({
            where: { id: post.id, publishedAt: null, isScheduled: true },
            data: {
              publishedAt: new Date(),
              isScheduled: false,
            },
          });
          if (result.count === 1) {
            if (post.groupId) {
              await tx.group.update({
                where: { id: post.groupId },
                data: { postCount: { increment: 1 } },
              });
            } else {
              await tx.user.update({
                where: { id: post.authorId },
                data: { postCount: { increment: 1 } },
              });
            }
          }
        })
        .catch(() => undefined);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  async decorateOne(post: PostWithAuthor, viewerId?: string) {
    const [view] = await this.decorateMany([post], viewerId);
    return view;
  }

  async decorateMany(posts: PostWithAuthor[], viewerId?: string) {
    if (posts.length === 0) return [];

    const targetIds = [...new Set(posts.map((post) => post.repostOfId ?? post.id))];
    let liked = new Set<string>();
    let saved = new Set<string>();
    let reposted = new Set<string>();

    if (viewerId) {
      const [likes, saves, reposts] = await Promise.all([
        this.prisma.like.findMany({
          where: { userId: viewerId, targetType: 'POST', targetId: { in: targetIds } },
          select: { targetId: true },
        }),
        this.prisma.save.findMany({
          where: { userId: viewerId, postId: { in: targetIds } },
          select: { postId: true },
        }),
        this.prisma.post.findMany({
          where: { authorId: viewerId, repostOfId: { in: targetIds } },
          select: { repostOfId: true },
        }),
      ]);
      liked = new Set(likes.map((row) => row.targetId));
      saved = new Set(saves.map((row) => row.postId));
      reposted = new Set(reposts.map((row) => row.repostOfId).filter(Boolean) as string[]);
    }

    return posts.map((post) => {
      const targetId = post.repostOfId ?? post.id;
      const viewer: PostViewerState = viewerId
        ? {
            liked: liked.has(targetId),
            saved: saved.has(targetId),
            reposted: reposted.has(targetId),
            isOwner: post.authorId === viewerId,
          }
        : EMPTY_VIEWER_STATE;
      return toPostView(post, viewer, viewerId);
    });
  }

  private async paginate(
    rows: PostWithAuthor[],
    limit: number,
    viewerId: string | undefined,
    dateField: 'publishedAt' | 'createdAt',
  ) {
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const date = last?.[dateField] as Date | null | undefined;
    return {
      items: await this.decorateMany(page, viewerId),
      nextCursor:
        rows.length > limit && last && date ? encodeCursor(date, last.id) : null,
    };
  }

  private resolveType(
    requested: 'TEXT' | 'PHOTO' | 'VIDEO' | undefined,
    media: MediaItem[],
  ): 'TEXT' | 'PHOTO' | 'VIDEO' {
    const derived: 'TEXT' | 'PHOTO' | 'VIDEO' =
      media.length === 0 ? 'TEXT' : media.some((item) => item.type === 'video') ? 'VIDEO' : 'PHOTO';

    if (!requested) return derived;
    if (requested !== derived) {
      throw new BadRequestException(
        `Post type ${requested} does not match the attached media (${derived}).`,
      );
    }
    return derived;
  }

  private cleanTags(tags?: string[]): string[] {
    if (!tags?.length) return [];
    const output = new Set<string>();
    for (const raw of tags) {
      const tag = raw.trim().toLowerCase().replace(/^#/, '');
      if (/^[a-z0-9_]{1,30}$/.test(tag)) output.add(tag);
      if (output.size >= 10) break;
    }
    return [...output];
  }

  private extractHashtags(caption: string): string[] {
    const matches = caption.match(/#[\p{L}\p{N}_]{1,50}/gu) ?? [];
    const output = new Set<string>();
    for (const match of matches) {
      output.add(match.slice(1).toLowerCase());
      if (output.size >= 30) break;
    }
    return [...output];
  }

  private async resolveAudio(
    musicId?: string | null,
    audioTitle?: string | null,
    audioArtist?: string | null,
  ): Promise<{
    musicId: string | null;
    title: string | null;
    artist: string | null;
  }> {
    const title = audioTitle?.trim() || null;
    const artist = audioArtist?.trim() || null;
    const id = musicId?.trim() || null;

    if (!id) return { musicId: null, title, artist };

    const track = await this.prisma.musicTrack.findUnique({
      where: { id },
      select: { id: true, title: true, artist: true },
    });
    if (!track) throw new BadRequestException('That soundtrack could not be found.');

    return {
      musicId: track.id,
      title: title ?? track.title,
      artist: artist ?? track.artist,
    };
  }

  private aspectRatio(media: MediaItem[]): string | null {
    const first = media.find((item) => item.width && item.height);
    if (!first?.width || !first.height) return null;
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
    const divisor = gcd(first.width, first.height);
    const ratio = `${first.width / divisor}:${first.height / divisor}`;
    return ratio.length <= 20 ? ratio : null;
  }
}
