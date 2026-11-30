import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  MessageEvent,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Observable, Subject, interval, merge } from 'rxjs';
import { finalize, map } from 'rxjs/operators';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ConversationListQueryDto,
  ConversationMessagesQueryDto,
  ConversationSettingsDto,
  CreateConversationDto,
  EditDirectMessageDto,
  MessageReactionDto,
  SendDirectMessageDto,
  TypingDto,
} from './dto/messages.dto';

/** How long a recent `lastActiveAt` still counts as online between SSE reconnects. */
const PRESENCE_GRACE_MS = 2 * 60 * 1000;

const MESSAGE_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isVip: true,
  isSuspended: true,
  allowMessagesFrom: true,
  showActivityStatus: true,
  lastActiveAt: true,
} satisfies Prisma.UserSelect;

const PUBLIC_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isVip: true,
} satisfies Prisma.UserSelect;

const REPLY_PREVIEW_SELECT = {
  id: true,
  senderId: true,
  type: true,
  content: true,
  mediaUrl: true,
  isDeleted: true,
  sender: { select: PUBLIC_USER_SELECT },
} satisfies Prisma.MessageSelect;

const MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  senderId: true,
  type: true,
  content: true,
  mediaUrl: true,
  mediaType: true,
  fileName: true,
  fileSize: true,
  durationSeconds: true,
  replyToId: true,
  replyTo: { select: REPLY_PREVIEW_SELECT },
  isEdited: true,
  isDeleted: true,
  reactions: true,
  clientKey: true,
  createdAt: true,
  updatedAt: true,
  sender: { select: MESSAGE_USER_SELECT },
} satisfies Prisma.MessageSelect;

const CONVERSATION_SELECT = {
  id: true,
  type: true,
  name: true,
  avatarUrl: true,
  createdAt: true,
  lastMessageAt: true,
  members: {
    select: {
      userId: true,
      lastReadAt: true,
      unreadCount: true,
      isMuted: true,
      isArchived: true,
      user: { select: MESSAGE_USER_SELECT },
    },
  },
  messages: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: MESSAGE_SELECT,
  },
} satisfies Prisma.ConversationSelect;

const TARGET_SELECT = {
  id: true,
  username: true,
  isSuspended: true,
  allowMessagesFrom: true,
} satisfies Prisma.UserSelect;

type ConversationRow = Prisma.ConversationGetPayload<{
  select: typeof CONVERSATION_SELECT;
}>;
type ConversationMemberRow = ConversationRow['members'][number];
type MessageRow = Prisma.MessageGetPayload<{ select: typeof MESSAGE_SELECT }>;
type MemberUser = ConversationMemberRow['user'];
type MessageTarget = Prisma.UserGetPayload<{ select: typeof TARGET_SELECT }>;

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}

function parseReactions(value: Prisma.JsonValue): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [emoji, users] of Object.entries(value)) {
    if (!Array.isArray(users)) continue;
    const ids = users.filter((entry): entry is string => typeof entry === 'string');
    if (ids.length > 0) result[emoji] = ids;
  }
  return result;
}

function previewOf(message: Pick<MessageRow, 'type' | 'content' | 'fileName'>) {
  if (message.content?.trim()) return message.content.trim().slice(0, 140);
  switch (message.type) {
    case 'IMAGE':
      return '📷 Photo';
    case 'VIDEO':
      return '🎥 Video';
    case 'AUDIO':
    case 'VOICE':
      return '🎤 Voice message';
    case 'FILE':
      return message.fileName ? `📎 ${message.fileName}` : '📎 Attachment';
    default:
      return 'New message';
  }
}

@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);
  private readonly channels = new Map<string, Set<Subject<MessageEvent>>>();
  private readonly connections = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Inbox ─────────────────────────────────────────────────────────────────

  async list(userId: string, query: ConversationListQueryDto = {}) {
    const filter = query.filter ?? 'all';
    const q = query.q?.trim() ?? '';
    const blocked = await this.blockedIds(userId);

    const memberships = await this.prisma.conversationMember.findMany({
      where: {
        userId,
        isArchived: filter === 'archived',
        ...(filter === 'unread' ? { unreadCount: { gt: 0 } } : {}),
        conversation: {
          type: 'DIRECT',
          ...(q
            ? {
                members: {
                  some: {
                    userId: { not: userId },
                    user: {
                      OR: [
                        { username: { contains: q, mode: 'insensitive' } },
                        { displayName: { contains: q, mode: 'insensitive' } },
                      ],
                    },
                  },
                },
              }
            : {}),
        },
      },
      select: { conversationId: true, unreadCount: true },
      take: 200,
    });

    const ids = memberships.map((membership) => membership.conversationId);
    if (ids.length === 0) {
      return { items: [], serverTime: new Date().toISOString() };
    }

    const conversations = await this.prisma.conversation.findMany({
      where: { id: { in: ids }, type: 'DIRECT' },
      select: CONVERSATION_SELECT,
      orderBy: [
        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
      take: 100,
    });

    const unread = new Map(
      memberships.map((membership) => [
        membership.conversationId,
        membership.unreadCount,
      ]),
    );

    const visible = conversations.filter((conversation) => {
      const peer = this.peerMember(conversation, userId);
      return peer ? !blocked.has(peer.userId) : false;
    });

    return {
      items: visible.map((conversation) =>
        this.summary(
          conversation,
          userId,
          unread.get(conversation.id) ?? 0,
        ),
      ),
      serverTime: new Date().toISOString(),
    };
  }

  async start(userId: string, dto: CreateConversationDto) {
    if (dto.userId === userId) {
      throw new BadRequestException('You cannot message yourself.');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: TARGET_SELECT,
    });
    if (!target || target.isSuspended) {
      throw new NotFoundException('Account not found.');
    }

    await this.assertNoBlock(userId, target.id);
    await this.ensureContact(userId, target.id, userId);

    const directKey = [userId, target.id].sort().join(':');
    const conversation = await this.prisma.conversation.findUnique({
      where: { directKey },
      select: CONVERSATION_SELECT,
    });
    if (!conversation) throw new NotFoundException('Conversation not found.');

    return this.summary(conversation, userId, this.membership(conversation, userId)?.unreadCount ?? 0);
  }

  /**
   * Idempotently creates the shared direct conversation for two people without
   * posting a message. Called whenever either person follows the other, and by
   * `start` when someone opens a chat from a profile.
   */
  async ensureContact(
    userA: string,
    userB: string,
    createdById: string = userA,
  ): Promise<{ id: string } | null> {
    if (userA === userB) return null;
    if (await this.hasBlock(userA, userB)) return null;

    const directKey = [userA, userB].sort().join(':');
    let conversation = await this.prisma.conversation.findUnique({
      where: { directKey },
      select: { id: true },
    });

    if (!conversation) {
      try {
        conversation = await this.prisma.conversation.create({
          data: {
            type: 'DIRECT',
            createdById,
            directKey,
            members: {
              create: [{ userId: userA }, { userId: userB }],
            },
          },
          select: { id: true },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        conversation = await this.prisma.conversation.findUnique({
          where: { directKey },
          select: { id: true },
        });
      }
    }

    if (!conversation) return null;

    // Repair rare legacy rows that predate automatic membership creation.
    await this.prisma.conversationMember
      .createMany({
        data: [
          { conversationId: conversation.id, userId: userA },
          { conversationId: conversation.id, userId: userB },
        ],
        skipDuplicates: true,
      })
      .catch((error) => {
        this.logger.error(
          `Failed to repair members for conversation ${conversation?.id}`,
          error instanceof Error ? error.stack : undefined,
        );
      });

    return conversation;
  }

  async get(userId: string, conversationId: string) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    return this.summary(
      conversation,
      userId,
      this.membership(conversation, userId)?.unreadCount ?? 0,
    );
  }

  async messages(
    userId: string,
    conversationId: string,
    query: ConversationMessagesQueryDto,
  ) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );

    if ((query.after || query.afterId) && query.before) {
      throw new BadRequestException('Use after or before, not both.');
    }
    if (query.after && query.afterId) {
      throw new BadRequestException('Use after or afterId, not both.');
    }

    const limit = query.limit ?? 30;
    const after = query.after ? new Date(query.after) : null;
    const before = query.before ? new Date(query.before) : null;
    if (after && Number.isNaN(after.getTime())) {
      throw new BadRequestException('Invalid after timestamp.');
    }
    if (before && Number.isNaN(before.getTime())) {
      throw new BadRequestException('Invalid before timestamp.');
    }

    const peer = this.peerMember(conversation, userId);
    const peerLastReadAt = peer?.lastReadAt ?? null;
    const baseWhere: Prisma.MessageWhereInput = {
      conversationId,
      isDeleted: false,
    };

    let afterFilter: Prisma.MessageWhereInput | null = null;
    if (query.afterId) {
      const anchor = await this.prisma.message.findFirst({
        where: { id: query.afterId, conversationId },
        select: { createdAt: true, id: true },
      });
      if (!anchor) throw new BadRequestException('Unknown message cursor.');
      afterFilter = {
        OR: [
          { createdAt: { gt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { gt: anchor.id } },
        ],
      };
    } else if (after) {
      afterFilter = { createdAt: { gt: after } };
    }

    if (afterFilter) {
      const rows = await this.prisma.message.findMany({
        where: { ...baseWhere, ...afterFilter },
        select: MESSAGE_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      });
      return {
        conversationId,
        items: rows
          .slice(0, limit)
          .map((message) => this.messageView(message, userId, peerLastReadAt)),
        hasMore: rows.length > limit,
        serverTime: new Date().toISOString(),
      };
    }

    const rows = await this.prisma.message.findMany({
      where: {
        ...baseWhere,
        ...(before ? { createdAt: { lt: before } } : {}),
      },
      select: MESSAGE_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    return {
      conversationId,
      items: rows
        .slice(0, limit)
        .reverse()
        .map((message) => this.messageView(message, userId, peerLastReadAt)),
      hasMore: rows.length > limit,
      serverTime: new Date().toISOString(),
    };
  }

  // ── Sending & reading ─────────────────────────────────────────────────────

  async send(
    userId: string,
    conversationId: string,
    dto: SendDirectMessageDto,
  ) {
    const { conversation, peer } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    await this.assertCanMessage(userId, peer.user);

    const content = (dto.content ?? '').trim();
    if (!content && !dto.mediaUrl) {
      throw new BadRequestException('Write a message or attach a file first.');
    }
    if (content.length > 2000) {
      throw new BadRequestException('Messages are limited to 2,000 characters.');
    }

    const type = dto.type ?? (dto.mediaUrl ? 'FILE' : 'TEXT');
    if (!dto.mediaUrl && type !== 'TEXT') {
      throw new BadRequestException('That message type needs an attachment.');
    }
    if (type === 'TEXT' && !content) {
      throw new BadRequestException('Write a message first.');
    }
    if (dto.mediaUrl) this.assertSafeMediaUrl(dto.mediaUrl, type, dto.mediaType);

    if (dto.replyToId) {
      const replied = await this.prisma.message.findFirst({
        where: {
          id: dto.replyToId,
          conversationId,
          isDeleted: false,
        },
        select: { id: true },
      });
      if (!replied) {
        throw new BadRequestException('The message you replied to is unavailable.');
      }
    }

    const clientKey = dto.clientKey ?? randomUUID();
    const existing = await this.prisma.message.findFirst({
      where: { conversationId, senderId: userId, clientKey },
      select: MESSAGE_SELECT,
    });
    if (existing) {
      return this.messageView(existing, userId, peer.lastReadAt);
    }

    const now = new Date();

    let message: MessageRow;
    try {
      message = await this.prisma.$transaction(async (tx) => {
        const created = await tx.message.create({
          data: {
            conversationId,
            senderId: userId,
            type,
            content: content || null,
            mediaUrl: dto.mediaUrl ?? null,
            mediaType: dto.mediaType ?? null,
            fileName: dto.fileName ?? null,
            fileSize: dto.fileSize ?? null,
            durationSeconds: dto.durationSeconds ?? null,
            replyToId: dto.replyToId ?? null,
            clientKey,
            createdAt: now,
          },
          select: MESSAGE_SELECT,
        });

        await tx.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: now },
        });
        await tx.conversationMember.update({
          where: { conversationId_userId: { conversationId, userId } },
          data: { lastReadAt: now, unreadCount: 0 },
        });
        await tx.conversationMember.updateMany({
          where: { conversationId, userId: { not: userId } },
          data: { unreadCount: { increment: 1 } },
        });

        return created;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const duplicate = await this.prisma.message.findFirst({
        where: { conversationId, senderId: userId, clientKey },
        select: MESSAGE_SELECT,
      });
      if (!duplicate) throw error;
      message = duplicate;
    }

    const view = this.messageView(message, userId, peer.lastReadAt);
    const memberIds = conversation.members.map((member) => member.userId);

    await this.broadcastMessage(message, view, conversation, userId);

    const recipient = conversation.members.find(
      (member) => member.userId !== userId,
    );
    if (recipient && !recipient.isMuted) {
      void this.notifications
        .createMessageNotification({
          userId: recipient.userId,
          actorId: userId,
          conversationId,
          message: previewOf(message),
        })
        .catch((error) => {
          this.logger.warn(
            `Message notification failed: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
        });
    }

    // Keep every device's unread total exact.
    void this.emitUnreadTotals(memberIds).catch(() => undefined);

    return view;
  }

  async read(userId: string, conversationId: string) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    const lastReadAt = new Date();

    await this.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { lastReadAt, unreadCount: 0 },
    });

    void this.notifications
      .markConversationRead(userId, conversationId)
      .catch(() => undefined);

    this.emitToMembers(conversation.members.map((member) => member.userId), {
      type: 'read',
      data: {
        conversationId,
        readerId: userId,
        readAt: lastReadAt.toISOString(),
      },
    });

    const totalUnread = await this.unreadTotalFor(userId);
    this.emitToUser(userId, {
      type: 'unread',
      data: { conversationId, unreadCount: 0, totalUnread },
    });

    return {
      lastReadAt: lastReadAt.toISOString(),
      unreadCount: 0,
      totalUnread,
    };
  }

  async edit(
    userId: string,
    conversationId: string,
    messageId: string,
    dto: EditDirectMessageDto,
  ) {
    const { conversation, peer } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    const existing = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId },
      select: { senderId: true, isDeleted: true, type: true },
    });
    if (!existing) throw new NotFoundException('Message not found.');
    if (existing.senderId !== userId) {
      throw new ForbiddenException('You can only edit your own messages.');
    }
    if (existing.isDeleted) {
      throw new BadRequestException('Deleted messages cannot be edited.');
    }
    if (existing.type !== 'TEXT') {
      throw new BadRequestException('Only text messages can be edited.');
    }

    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Write a message first.');

    const message = await this.prisma.message.update({
      where: { id: messageId },
      data: { content, isEdited: true },
      select: MESSAGE_SELECT,
    });
    const view = this.messageView(message, userId, peer.lastReadAt);

    this.emitToMembers(conversation.members.map((member) => member.userId), {
      type: 'message:update',
      data: { conversationId, message: view },
    });

    return view;
  }

  async remove(userId: string, conversationId: string, messageId: string) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    const existing = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId },
      select: { id: true, senderId: true, createdAt: true, isDeleted: true },
    });
    if (!existing) throw new NotFoundException('Message not found.');
    if (existing.senderId !== userId) {
      throw new ForbiddenException('You can only delete your own messages.');
    }
    if (existing.isDeleted) return { id: messageId, deleted: true };

    await this.prisma.$transaction(async (tx) => {
      await tx.message.update({
        where: { id: messageId },
        data: {
          isDeleted: true,
          content: null,
          mediaUrl: null,
          mediaType: null,
          fileName: null,
          fileSize: null,
          durationSeconds: null,
          reactions: {},
          isEdited: false,
        },
      });

      for (const member of conversation.members) {
        if (member.userId === userId) continue;
        const wasUnread =
          !member.lastReadAt || member.lastReadAt < existing.createdAt;
        if (!wasUnread) continue;
        await tx.conversationMember.updateMany({
          where: {
            conversationId,
            userId: member.userId,
            unreadCount: { gt: 0 },
          },
          data: { unreadCount: { decrement: 1 } },
        });
      }
    });

    this.emitToMembers(conversation.members.map((member) => member.userId), {
      type: 'message:update',
      data: {
        conversationId,
        deleted: true,
        message: {
          id: messageId,
          conversationId,
          senderId: userId,
          isDeleted: true,
        },
      },
    });
    void this.emitUnreadTotals(
      conversation.members
        .map((member) => member.userId)
        .filter((id) => id !== userId),
    ).catch(() => undefined);

    return { id: messageId, deleted: true };
  }

  async react(
    userId: string,
    conversationId: string,
    messageId: string,
    dto: MessageReactionDto,
  ) {
    const { conversation, peer } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );

    const updated = await this.prisma.$transaction(async (tx) => {
      const message = await tx.message.findFirst({
        where: { id: messageId, conversationId, isDeleted: false },
        select: { id: true, reactions: true },
      });
      if (!message) throw new NotFoundException('Message not found.');

      const reactions = parseReactions(message.reactions);
      const current = reactions[dto.emoji] ?? [];
      const hasReacted = current.includes(userId);
      const next = hasReacted
        ? current.filter((id) => id !== userId)
        : [...current, userId];

      if (next.length > 0) reactions[dto.emoji] = next;
      else delete reactions[dto.emoji];

      return tx.message.update({
        where: { id: messageId },
        data: { reactions: reactions as Prisma.InputJsonValue },
        select: MESSAGE_SELECT,
      });
    });

    const view = this.messageView(updated, userId, peer.lastReadAt);
    this.emitToMembers(conversation.members.map((member) => member.userId), {
      type: 'message:update',
      data: { conversationId, message: view },
    });
    return view;
  }

  async typing(userId: string, conversationId: string, dto: TypingDto) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    this.emitToMembers(
      conversation.members
        .map((member) => member.userId)
        .filter((id) => id !== userId),
      {
        type: 'typing',
        data: {
          conversationId,
          userId,
          typing: dto.typing,
        },
      },
    );
    return { ok: true };
  }

  async updateSettings(
    userId: string,
    conversationId: string,
    dto: ConversationSettingsDto,
  ) {
    await this.directConversationOrThrow(userId, conversationId);
    const member = await this.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: {
        ...(typeof dto.isMuted === 'boolean' ? { isMuted: dto.isMuted } : {}),
        ...(typeof dto.isArchived === 'boolean'
          ? { isArchived: dto.isArchived }
          : {}),
      },
      select: { isMuted: true, isArchived: true },
    });
    return { conversationId, ...member };
  }

  async unreadCount(userId: string) {
    return { count: await this.unreadTotalFor(userId) };
  }

  // ── Realtime ──────────────────────────────────────────────────────────────

  stream(userId: string): Observable<MessageEvent> {
    const subject = new Subject<MessageEvent>();
    const bucket = this.channels.get(userId) ?? new Set<Subject<MessageEvent>>();
    bucket.add(subject);
    this.channels.set(userId, bucket);
    this.connections.set(userId, (this.connections.get(userId) ?? 0) + 1);

    void this.prisma.user
      .update({ where: { id: userId }, data: { lastActiveAt: new Date() } })
      .catch(() => undefined);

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

        const remaining = Math.max(0, (this.connections.get(userId) ?? 1) - 1);
        if (remaining === 0) this.connections.delete(userId);
        else this.connections.set(userId, remaining);

        void this.prisma.user
          .update({ where: { id: userId }, data: { lastActiveAt: new Date() } })
          .catch(() => undefined);

        subject.complete();
      }),
    );
  }

  private emitToUser(userId: string, event: MessageEvent) {
    const bucket = this.channels.get(userId);
    if (!bucket) return;
    for (const subject of bucket) subject.next(event);
  }

  private emitToMembers(userIds: string[], event: MessageEvent) {
    for (const userId of new Set(userIds)) this.emitToUser(userId, event);
  }

  private async broadcastMessage(
    message: MessageRow,
    view: ReturnType<MessagesService['messageView']>,
    conversation: ConversationRow,
    senderId: string,
  ) {
    for (const member of conversation.members) {
      if (member.userId === senderId) {
        this.emitToUser(member.userId, {
          type: 'message',
          data: {
            conversationId: message.conversationId,
            message: view,
            unreadCount: 0,
          },
        });
        continue;
      }

      const fresh = await this.prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId: message.conversationId,
            userId: member.userId,
          },
        },
        select: { unreadCount: true },
      });

      this.emitToUser(member.userId, {
        type: 'message',
        data: {
          conversationId: message.conversationId,
          message: view,
          unreadCount: fresh?.unreadCount ?? member.unreadCount + 1,
        },
      });
    }
  }

  private async emitUnreadTotals(userIds: string[]) {
    for (const userId of new Set(userIds)) {
      const totalUnread = await this.unreadTotalFor(userId);
      this.emitToUser(userId, {
        type: 'unread',
        data: { totalUnread },
      });
    }
  }

  private async unreadTotalFor(userId: string) {
    const [memberships, blocked] = await Promise.all([
      this.prisma.conversationMember.findMany({
        where: {
          userId,
          isArchived: false,
          conversation: { type: 'DIRECT' },
        },
        select: {
          unreadCount: true,
          conversation: {
            select: { members: { select: { userId: true } } },
          },
        },
      }),
      this.blockedIds(userId),
    ]);

    let total = 0;
    for (const membership of memberships) {
      const peer = membership.conversation.members.find(
        (member) => member.userId !== userId,
      );
      if (!peer || blocked.has(peer.userId)) continue;
      total += membership.unreadCount;
    }
    return total;
  }

  // ── Serialisation ─────────────────────────────────────────────────────────

  private summary(
    conversation: ConversationRow,
    userId: string,
    unreadCount: number,
  ) {
    const ownMember = this.membership(conversation, userId);
    const peerMember = this.peerMember(conversation, userId);
    const last = conversation.messages[0];

    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      avatarUrl: conversation.avatarUrl,
      createdAt: conversation.createdAt,
      lastMessageAt: conversation.lastMessageAt,
      peer: peerMember ? this.publicUser(peerMember.user) : null,
      participants: conversation.members.map((member) =>
        this.publicUser(member.user),
      ),
      lastMessage: last
        ? this.messageView(last, userId, peerMember?.lastReadAt ?? null)
        : null,
      unreadCount,
      isMuted: ownMember?.isMuted ?? false,
      isArchived: ownMember?.isArchived ?? false,
      settings: {
        isMuted: ownMember?.isMuted ?? false,
        isArchived: ownMember?.isArchived ?? false,
      },
    };
  }

  private publicUser(user: MemberUser) {
    const visible = user.showActivityStatus;
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      isVerified: user.isVerified,
      isVip: user.isVip,
      isOnline: visible && this.isOnline(user.id, user.lastActiveAt),
      lastSeenAt: visible ? user.lastActiveAt : null,
    };
  }

  private messageView(
    message: MessageRow,
    viewerId: string,
    peerLastReadAt: Date | null,
  ) {
    const read =
      message.senderId === viewerId &&
      peerLastReadAt !== null &&
      peerLastReadAt >= message.createdAt;

    return {
      id: message.id,
      conversationId: message.conversationId,
      senderId: message.senderId,
      type: message.type,
      content: message.content,
      mediaUrl: message.mediaUrl,
      mediaType: message.mediaType,
      fileName: message.fileName,
      fileSize: message.fileSize,
      durationSeconds: message.durationSeconds,
      replyToId: message.replyToId,
      replyTo: message.replyTo
        ? {
            id: message.replyTo.id,
            senderId: message.replyTo.senderId,
            type: message.replyTo.type,
            content: message.replyTo.content,
            mediaUrl: message.replyTo.mediaUrl,
            isDeleted: message.replyTo.isDeleted,
            sender: message.replyTo.sender,
          }
        : null,
      isEdited: message.isEdited,
      isDeleted: message.isDeleted,
      reactions: parseReactions(message.reactions),
      clientKey: message.clientKey,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
      sender: this.publicUser(message.sender),
      readAt: read ? peerLastReadAt.toISOString() : null,
      status: message.senderId === viewerId ? (read ? 'READ' : 'DELIVERED') : null,
    };
  }

  private isOnline(userId: string, lastActiveAt: Date | null) {
    if ((this.connections.get(userId) ?? 0) > 0) return true;
    return Boolean(
      lastActiveAt && Date.now() - lastActiveAt.getTime() < PRESENCE_GRACE_MS,
    );
  }

  // ── Authorisation & lookup helpers ────────────────────────────────────────

  private async directConversationOrThrow(
    userId: string,
    conversationId: string,
  ): Promise<{
    conversation: ConversationRow;
    peer: ConversationMemberRow;
  }> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: CONVERSATION_SELECT,
    });

    if (
      !conversation ||
      conversation.type !== 'DIRECT' ||
      !conversation.members.some((member) => member.userId === userId)
    ) {
      throw new NotFoundException('Conversation not found.');
    }

    const peer = this.peerMember(conversation, userId);
    if (!peer) throw new NotFoundException('Conversation not found.');

    await this.assertNoBlock(userId, peer.userId);
    return { conversation, peer };
  }

  private membership(conversation: ConversationRow, userId: string) {
    return conversation.members.find((member) => member.userId === userId);
  }

  private peerMember(conversation: ConversationRow, userId: string) {
    return conversation.members.find((member) => member.userId !== userId);
  }

  private async assertCanMessage(userId: string, target: MemberUser) {
    if (target.isSuspended) {
      throw new ForbiddenException('This account is unavailable.');
    }
    if (target.allowMessagesFrom === 'nobody') {
      throw new ForbiddenException('This account is not accepting messages.');
    }

    if (
      target.allowMessagesFrom === 'followers' ||
      target.allowMessagesFrom === 'friends'
    ) {
      const outgoing = await this.prisma.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: userId,
            followingId: target.id,
          },
        },
        select: { followerId: true },
      });
      if (!outgoing) {
        throw new ForbiddenException(
          target.allowMessagesFrom === 'followers'
            ? 'This account only accepts messages from people who follow them.'
            : 'This account only accepts messages from friends.',
        );
      }
      if (target.allowMessagesFrom === 'friends') {
        const incoming = await this.prisma.follow.findUnique({
          where: {
            followerId_followingId: {
              followerId: target.id,
              followingId: userId,
            },
          },
          select: { followerId: true },
        });
        if (!incoming) {
          throw new ForbiddenException(
            'This account only accepts messages from friends.',
          );
        }
      }
    }
  }

  private assertSafeMediaUrl(
    value: string,
    type: string,
    mediaType: string | undefined,
  ) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new BadRequestException('That attachment URL is invalid.');
    }

    if (url.protocol !== 'https:') {
      throw new BadRequestException('Attachments must use HTTPS.');
    }

    const host = url.hostname.toLowerCase();
    const allowedHost =
      host === 'public.blob.vercel-storage.com' ||
      host.endsWith('.public.blob.vercel-storage.com');
    if (!allowedHost) {
      throw new BadRequestException('Attachments must be hosted on Nexus storage.');
    }

    if (mediaType) {
      const ok =
        (type === 'IMAGE' && mediaType.startsWith('image/')) ||
        (type === 'VIDEO' && mediaType.startsWith('video/')) ||
        ((type === 'AUDIO' || type === 'VOICE') &&
          mediaType.startsWith('audio/')) ||
        type === 'FILE';
      if (!ok) {
        throw new BadRequestException('The attachment type does not match.');
      }
    }
  }

  private async assertNoBlock(userId: string, peerId: string) {
    if (await this.hasBlock(userId, peerId)) {
      throw new ForbiddenException('You cannot message this account.');
    }
  }

  private async hasBlock(a: string, b: string) {
    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: a, blockedId: b },
          { blockerId: b, blockedId: a },
        ],
      },
      select: { blockerId: true },
    });
    return Boolean(block);
  }

  private async blockedIds(userId: string) {
    const blocks = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    return new Set(
      blocks.flatMap((block) => [block.blockerId, block.blockedId]),
    );
  }
}
