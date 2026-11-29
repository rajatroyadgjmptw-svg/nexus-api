import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PostAccessService } from './post-access.service';
import { AUTHOR_SELECT } from './posts.selects';
import { CreateCommentDto, UpdateCommentDto } from './dto/comment.dto';
import { CursorQueryDto } from './dto/cursor-query.dto';
import { afterCursor, decodeCursor, encodeCursor } from '../common/pagination/cursor';

const COMMENT_SELECT = {
  id: true,
  postId: true,
  authorId: true,
  parentId: true,
  content: true,
  likeCount: true,
  editedAt: true,
  isDeleted: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: AUTHOR_SELECT },
} satisfies Prisma.CommentSelect;

type CommentRow = Prisma.CommentGetPayload<{ select: typeof COMMENT_SELECT }>;

const EDIT_WINDOW_MS = 15 * 60 * 1000;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PostAccessService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(postId: string, viewerId: string, query: CursorQueryDto) {
    const target = await this.resolvePost(postId, viewerId);
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const cursorWhere = afterCursor('createdAt', cursor);

    const [rows, total] = await Promise.all([
      this.prisma.comment.findMany({
        where: {
          postId: target.id,
          parentId: null,
          ...(cursorWhere ?? {}),
        },
        select: COMMENT_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      }),
      this.prisma.comment.count({ where: { postId: target.id, isDeleted: false } }),
    ]);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const replies = page.length
      ? await this.prisma.comment.findMany({
          where: { parentId: { in: page.map((row) => row.id) } },
          select: COMMENT_SELECT,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 200,
        })
      : [];

    const all = [...page, ...replies];
    const liked = await this.likedCommentIds(viewerId, all.map((row) => row.id));
    const repliesByParent = new Map<string, CommentRow[]>();
    for (const reply of replies) {
      if (!reply.parentId) continue;
      const bucket = repliesByParent.get(reply.parentId) ?? [];
      bucket.push(reply);
      repliesByParent.set(reply.parentId, bucket);
    }

    return {
      items: page.map((comment) => ({
        ...this.toView(comment, viewerId, target.authorId, liked),
        replies: (repliesByParent.get(comment.id) ?? []).map((reply) =>
          this.toView(reply, viewerId, target.authorId, liked),
        ),
      })),
      nextCursor:
        rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
      total,
    };
  }

  async create(userId: string, postId: string, dto: CreateCommentDto) {
    const target = await this.resolvePost(postId, userId);
    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Comment cannot be empty.');
    if (content.length > 1000) {
      throw new BadRequestException('Comments are limited to 1000 characters.');
    }

    let parent: { id: string; authorId: string } | null = null;
    if (dto.parentId) {
      const candidate = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, postId: target.id },
        select: { id: true, parentId: true, authorId: true, isDeleted: true },
      });
      if (!candidate) throw new NotFoundException('Parent comment not found.');
      if (candidate.parentId) {
        throw new BadRequestException('Replies are limited to one level.');
      }
      if (candidate.isDeleted) {
        throw new BadRequestException('You cannot reply to a deleted comment.');
      }
      parent = { id: candidate.id, authorId: candidate.authorId };
    }

    const comment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.comment.create({
        data: {
          postId: target.id,
          authorId: userId,
          parentId: parent?.id ?? null,
          content,
        },
        select: COMMENT_SELECT,
      });
      await tx.post.update({
        where: { id: target.id },
        data: { commentCount: { increment: 1 } },
      });
      return created;
    });

    const message = content.slice(0, 140);
    if (parent) {
      if (parent.authorId !== userId) {
        await this.notifications
          .create({
            userId: parent.authorId,
            actorId: userId,
            type: 'COMMENT_REPLY',
            targetId: target.id,
            targetType: 'POST',
            message,
          })
          .catch(() => undefined);
      }
      if (target.authorId !== userId && target.authorId !== parent.authorId) {
        await this.notifications
          .create({
            userId: target.authorId,
            actorId: userId,
            type: 'COMMENT',
            targetId: target.id,
            targetType: 'POST',
            message,
          })
          .catch(() => undefined);
      }
    } else if (target.authorId !== userId) {
      await this.notifications
        .create({
          userId: target.authorId,
          actorId: userId,
          type: 'COMMENT',
          targetId: target.id,
          targetType: 'POST',
          message,
        })
        .catch(() => undefined);
    }

    return this.toView(comment, userId, target.authorId, new Set());
  }

  async update(userId: string, commentId: string, dto: UpdateCommentDto) {
    const comment = await this.getComment(commentId);
    await this.access.getPostForViewer(comment.postId, userId);
    if (comment.authorId !== userId) {
      throw new ForbiddenException('You can only edit your own comments.');
    }
    if (comment.isDeleted) throw new BadRequestException('This comment was deleted.');
    if (Date.now() - comment.createdAt.getTime() > EDIT_WINDOW_MS) {
      throw new ForbiddenException('Comments can only be edited within 15 minutes.');
    }

    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Comment cannot be empty.');
    if (content.length > 1000) {
      throw new BadRequestException('Comments are limited to 1000 characters.');
    }

    const updated = await this.prisma.comment.update({
      where: { id: commentId },
      data: { content, editedAt: new Date() },
      select: COMMENT_SELECT,
    });
    return this.toView(updated, userId, comment.postAuthorId, new Set());
  }

  async remove(userId: string, commentId: string) {
    const comment = await this.getComment(commentId);
    const target = await this.access.getPostForViewer(comment.postId, userId);

    const canDelete = comment.authorId === userId || target.authorId === userId;
    if (!canDelete) {
      throw new ForbiddenException('You cannot delete this comment.');
    }
    if (comment.isDeleted) return { deleted: true, changed: false };

    await this.prisma.$transaction(async (tx) => {
      await tx.comment.update({
        where: { id: commentId },
        data: { isDeleted: true, content: '', deletedAt: new Date(), likeCount: 0 },
      });
      await tx.like.deleteMany({ where: { targetId: commentId, targetType: 'COMMENT' } });
      await tx.post.updateMany({
        where: { id: target.id, commentCount: { gt: 0 } },
        data: { commentCount: { decrement: 1 } },
      });
    });

    return { deleted: true, changed: true };
  }

  async like(userId: string, commentId: string) {
    const comment = await this.getComment(commentId);
    await this.access.getPostForViewer(comment.postId, userId);
    if (comment.isDeleted) throw new BadRequestException('This comment was deleted.');

    let changed = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.like.create({
          data: { userId, targetId: commentId, targetType: 'COMMENT' },
        });
        await tx.comment.update({
          where: { id: commentId },
          data: { likeCount: { increment: 1 } },
        });
      });
      changed = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    const counts = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: { likeCount: true },
    });
    return { liked: true, changed, likeCount: counts?.likeCount ?? 0 };
  }

  async unlike(userId: string, commentId: string) {
    const comment = await this.getComment(commentId);
    await this.access.getPostForViewer(comment.postId, userId);

    let changed = false;
    await this.prisma.$transaction(async (tx) => {
      const result = await tx.like.deleteMany({
        where: { userId, targetId: commentId, targetType: 'COMMENT' },
      });
      if (result.count > 0) {
        changed = true;
        await tx.comment.update({
          where: { id: commentId },
          data: { likeCount: { decrement: 1 } },
        });
      }
    });

    const counts = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: { likeCount: true },
    });
    return { liked: false, changed, likeCount: Math.max(0, counts?.likeCount ?? 0) };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** Comments always live on the original post, never on the repost row. */
  private async resolvePost(postId: string, viewerId: string) {
    const post = await this.access.getPostForViewer(postId, viewerId);
    if (!post.repostOfId) return post;
    return this.access.getPostForViewer(post.repostOfId, viewerId);
  }

  private async getComment(commentId: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: {
        ...COMMENT_SELECT,
        post: {
          select: {
            id: true,
            authorId: true,
            repostOfId: true,
          },
        },
      },
    });
    if (!comment) throw new NotFoundException('Comment not found.');

    let postAuthorId = comment.post.authorId;
    if (comment.post.repostOfId) {
      const original = await this.prisma.post.findUnique({
        where: { id: comment.post.repostOfId },
        select: { authorId: true },
      });
      if (original) postAuthorId = original.authorId;
    }
    return { ...comment, postAuthorId };
  }

  private async likedCommentIds(viewerId: string, ids: string[]) {
    if (!ids.length) return new Set<string>();
    const likes = await this.prisma.like.findMany({
      where: { userId: viewerId, targetType: 'COMMENT', targetId: { in: ids } },
      select: { targetId: true },
    });
    return new Set(likes.map((row) => row.targetId));
  }

  private toView(
    comment: CommentRow,
    viewerId: string,
    postAuthorId: string,
    liked: Set<string>,
  ) {
    const isOwner = comment.authorId === viewerId;
    return {
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      content: comment.isDeleted ? null : comment.content,
      isDeleted: comment.isDeleted,
      author: comment.isDeleted ? null : comment.author,
      likeCount: comment.isDeleted ? 0 : comment.likeCount,
      editedAt: comment.editedAt,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      viewer: {
        liked: liked.has(comment.id),
        isOwner,
        canDelete: isOwner || postAuthorId === viewerId,
      },
    };
  }
}
