import { Injectable, MessageEvent, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Observable, Subject, interval, merge } from 'rxjs';
import { finalize, map } from 'rxjs/operators';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationQueryDto } from './dto/notification-query.dto';
import { beforeCursor, decodeCursor, encodeCursor } from '../common/pagination/cursor';

export const NOTIFICATION_TYPES = [
  'POST_LIKE',
  'COMMENT',
  'COMMENT_REPLY',
  'FOLLOW',
  'FRIEND_REQUEST',
  'FRIEND_ACCEPT',
  'STORY_REACTION',
  'REPOST',
  'GROUP_JOIN_REQUEST',
  'GROUP_JOIN_APPROVED',
  'GROUP_JOIN_REJECTED',
  'MESSAGE',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface CreateNotificationInput {
  userId: string;
  actorId?: string | null;
  type: NotificationType;
  targetId?: string | null;
  targetType?: 'POST' | 'STORY' | 'USER' | 'GROUP' | 'CONVERSATION' | null;
  message?: string | null;
}

const ACTOR_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isVip: true,
  isCreator: true,
} satisfies Prisma.UserSelect;

const NOTIFICATION_SELECT = {
  id: true,
  userId: true,
  type: true,
  actorId: true,
  targetId: true,
  targetType: true,
  message: true,
  isRead: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

type NotificationRow = Prisma.NotificationGetPayload<{ select: typeof NOTIFICATION_SELECT }>;

function firstImage(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  for (const entry of raw) {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object' && typeof (entry as { url?: unknown }).url === 'string') {
      return (entry as { url: string }).url;
    }
  }
  return null;
}

@Injectable()
export class NotificationsService {
  private readonly channels = new Map<string, Set<Subject<MessageEvent>>>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Creates a notification unless an unread one already exists for the same
   * actor, type and target. Self-actions never notify.
   */
  async create(input: CreateNotificationInput) {
    if (!input.actorId || input.actorId === input.userId) return null;

    const existing = await this.prisma.notification.findFirst({
      where: {
        userId: input.userId,
        actorId: input.actorId,
        type: input.type,
        targetId: input.targetId ?? null,
        isRead: false,
      },
      select: { id: true },
    });
    if (existing) return null;

    const row = await this.prisma.notification.create({
      data: {
        userId: input.userId,
        actorId: input.actorId,
        type: input.type,
        targetId: input.targetId ?? null,
        targetType: input.targetType ?? null,
        message: input.message ?? null,
      },
      select: NOTIFICATION_SELECT,
    });

    const [view] = await this.toViews([row]);
    this.emit(input.userId, { type: 'notification', data: view });
    return view;
  }

  /**
   * One live notification per unread conversation. New messages refresh the
   * snippet instead of flooding the bell with one row per bubble.
   */
  async createMessageNotification(input: {
    userId: string;
    actorId: string;
    conversationId: string;
    message: string;
  }) {
    if (input.actorId === input.userId) return null;

    const existing = await this.prisma.notification.findFirst({
      where: {
        userId: input.userId,
        actorId: input.actorId,
        type: 'MESSAGE',
        targetType: 'CONVERSATION',
        targetId: input.conversationId,
        isRead: false,
      },
      select: { id: true },
    });

    const data = {
      userId: input.userId,
      actorId: input.actorId,
      type: 'MESSAGE',
      targetId: input.conversationId,
      targetType: 'CONVERSATION',
      message: input.message,
    };

    const row = existing
      ? await this.prisma.notification.update({
          where: { id: existing.id },
          data: { message: input.message, createdAt: new Date() },
          select: NOTIFICATION_SELECT,
        })
      : await this.prisma.notification.create({
          data,
          select: NOTIFICATION_SELECT,
        });

    const [view] = await this.toViews([row]);
    this.emit(input.userId, { type: 'notification', data: view });
    return view;
  }

  async markConversationRead(userId: string, conversationId: string) {
    const result = await this.prisma.notification.updateMany({
      where: {
        userId,
        type: 'MESSAGE',
        targetType: 'CONVERSATION',
        targetId: conversationId,
        isRead: false,
      },
      data: { isRead: true },
    });
    return { updated: result.count };
  }

  async list(userId: string, query: NotificationQueryDto) {
    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const cursorWhere = beforeCursor('createdAt', cursor);

    const rows = await this.prisma.notification.findMany({
      where: {
        userId,
        ...(query.unread ? { isRead: false } : {}),
        ...(cursorWhere ?? {}),
      },
      select: NOTIFICATION_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.toViews(page),
      nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  }

  async unreadCount(userId: string) {
    const count = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { count };
  }

  async markRead(userId: string, id: string) {
    const result = await this.prisma.notification.updateMany({
      where: { id, userId },
      data: { isRead: true },
    });
    if (result.count === 0) throw new NotFoundException('Notification not found.');
    return { id, isRead: true };
  }

  async markAllRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });
    return { updated: result.count };
  }

  async remove(userId: string, id: string) {
    const result = await this.prisma.notification.deleteMany({ where: { id, userId } });
    if (result.count === 0) throw new NotFoundException('Notification not found.');
    return { deleted: true, id };
  }

  /**
   * Authenticated SSE channel. Single-instance only; multi-instance fan-out
   * lands with the messaging gateway in Phase 5.
   */
  stream(userId: string): Observable<MessageEvent> {
    const subject = new Subject<MessageEvent>();
    const bucket = this.channels.get(userId) ?? new Set<Subject<MessageEvent>>();
    bucket.add(subject);
    this.channels.set(userId, bucket);

    const heartbeat = interval(25000).pipe(
      map(
        () =>
          ({
            type: 'heartbeat',
            data: { at: new Date().toISOString() },
          }) as MessageEvent,
      ),
    );

    return merge(subject.asObservable(), heartbeat).pipe(
      finalize(() => {
        bucket.delete(subject);
        if (bucket.size === 0) this.channels.delete(userId);
        subject.complete();
      }),
    );
  }

  private emit(userId: string, event: MessageEvent) {
    const bucket = this.channels.get(userId);
    if (!bucket) return;
    for (const subject of bucket) subject.next(event);
  }

  private async toViews(rows: NotificationRow[]) {
    if (rows.length === 0) return [];

    const actorIds = [...new Set(rows.map((row) => row.actorId).filter(Boolean) as string[])];
    const postIds = [
      ...new Set(
        rows
          .filter((row) => row.targetType === 'POST' || row.targetType === 'STORY')
          .map((row) => row.targetId)
          .filter(Boolean) as string[],
      ),
    ];
    const userIds = [
      ...new Set(
        rows
          .filter((row) => row.targetType === 'USER')
          .map((row) => row.targetId)
          .filter(Boolean) as string[],
      ),
    ];
    const groupIds = [
      ...new Set(
        rows
          .filter((row) => row.targetType === 'GROUP')
          .map((row) => row.targetId)
          .filter(Boolean) as string[],
      ),
    ];
    const conversationIds = [
      ...new Set(
        rows
          .filter((row) => row.targetType === 'CONVERSATION')
          .map((row) => row.targetId)
          .filter(Boolean) as string[],
      ),
    ];

    const [actors, posts, users, groups, conversations] = await Promise.all([
      actorIds.length
        ? this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: ACTOR_SELECT })
        : Promise.resolve([]),
      postIds.length
        ? this.prisma.post.findMany({
            where: { id: { in: postIds } },
            select: {
              id: true,
              type: true,
              caption: true,
              thumbnailUrl: true,
              mediaUrls: true,
            },
          })
        : Promise.resolve([]),
      userIds.length
        ? this.prisma.user.findMany({ where: { id: { in: userIds } }, select: ACTOR_SELECT })
        : Promise.resolve([]),
      groupIds.length
        ? this.prisma.group.findMany({
            where: { id: { in: groupIds } },
            select: { id: true, slug: true, name: true, avatarUrl: true },
          })
        : Promise.resolve([]),
      conversationIds.length
        ? this.prisma.conversation.findMany({
            where: { id: { in: conversationIds } },
            select: { id: true, name: true, avatarUrl: true },
          })
        : Promise.resolve([]),
    ]);

    const actorMap = new Map(actors.map((actor) => [actor.id, actor]));
    const postMap = new Map(posts.map((post) => [post.id, post]));
    const userMap = new Map(users.map((user) => [user.id, user]));
    const groupMap = new Map(groups.map((group) => [group.id, group]));
    const conversationMap = new Map(
      conversations.map((conversation) => [conversation.id, conversation]),
    );

    return rows.map((row) => {
      let target: Record<string, unknown> | null = null;
      if ((row.targetType === 'POST' || row.targetType === 'STORY') && row.targetId) {
        const post = postMap.get(row.targetId);
        if (post) {
          target = {
            kind: 'post',
            id: post.id,
            type: post.type,
            preview: (post.caption ?? '').slice(0, 120) || 'Post',
            thumbnailUrl: post.thumbnailUrl ?? firstImage(post.mediaUrls),
          };
        }
      } else if (row.targetType === 'USER' && row.targetId) {
        const user = userMap.get(row.targetId);
        if (user) {
          target = { kind: 'user', ...user };
        }
      } else if (row.targetType === 'GROUP' && row.targetId) {
        const group = groupMap.get(row.targetId);
        if (group) {
          target = { kind: 'group', ...group };
        }
      } else if (row.targetType === 'CONVERSATION' && row.targetId) {
        const conversation = conversationMap.get(row.targetId);
        if (conversation) {
          target = { kind: 'conversation', ...conversation };
        }
      }

      return {
        id: row.id,
        type: row.type,
        message: row.message,
        isRead: row.isRead,
        createdAt: row.createdAt,
        actor: row.actorId ? (actorMap.get(row.actorId) ?? null) : null,
        target,
      };
    });
  }
}
