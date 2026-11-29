import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ConversationMessagesQueryDto,
  CreateConversationDto,
  SendDirectMessageDto,
} from './dto/messages.dto';

const MESSAGE_USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isVip: true,
} satisfies Prisma.UserSelect;

const MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  senderId: true,
  type: true,
  content: true,
  isEdited: true,
  isDeleted: true,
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
      user: { select: MESSAGE_USER_SELECT },
    },
  },
  messages: {
    orderBy: { createdAt: 'desc' },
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
type MessageTarget = Prisma.UserGetPayload<{ select: typeof TARGET_SELECT }>;

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
  );
}

@Injectable()
export class MessagesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string) {
    const memberships = await this.prisma.conversationMember.findMany({
      where: { userId, conversation: { type: 'DIRECT' } },
      select: { conversationId: true },
    });

    const ids = memberships.map((membership) => membership.conversationId);
    if (ids.length === 0) {
      return { items: [], serverTime: new Date().toISOString() };
    }

    const [conversations, blockedIds] = await Promise.all([
      this.prisma.conversation.findMany({
        where: { id: { in: ids }, type: 'DIRECT' },
        select: CONVERSATION_SELECT,
        orderBy: [
          { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
        ],
        take: 50,
      }),
      this.blockedIds(userId),
    ]);

    const visible = conversations.filter((conversation) => {
      const peer = this.peerOf(conversation, userId);
      return peer ? !blockedIds.has(peer.id) : false;
    });

    const unread = await this.unreadCounts(
      userId,
      visible.map((conversation) => conversation.id),
    );

    return {
      items: visible.map((conversation) =>
        this.summary(conversation, userId, unread.get(conversation.id) ?? 0),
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

    const directKey = [userId, target.id].sort().join(':');
    let conversation = await this.prisma.conversation.findUnique({
      where: { directKey },
      select: CONVERSATION_SELECT,
    });

    if (!conversation) {
      await this.assertCanStart(userId, target);

      try {
        conversation = await this.prisma.conversation.create({
          data: {
            type: 'DIRECT',
            createdById: userId,
            directKey,
            members: {
              create: [{ userId }, { userId: target.id }],
            },
          },
          select: CONVERSATION_SELECT,
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        conversation = await this.prisma.conversation.findUnique({
          where: { directKey },
          select: CONVERSATION_SELECT,
        });
      }
    }

    if (!conversation) {
      throw new NotFoundException('Conversation not found.');
    }

    const unread = await this.unreadCounts(userId, [conversation.id]);
    return this.summary(conversation, userId, unread.get(conversation.id) ?? 0);
  }

  async get(userId: string, conversationId: string) {
    const { conversation } = await this.directConversationOrThrow(
      userId,
      conversationId,
    );
    const unread = await this.unreadCounts(userId, [conversation.id]);
    return this.summary(conversation, userId, unread.get(conversation.id) ?? 0);
  }

  async messages(
    userId: string,
    conversationId: string,
    query: ConversationMessagesQueryDto,
  ) {
    await this.directConversationOrThrow(userId, conversationId);

    if (query.after && query.before) {
      throw new BadRequestException('Use either after or before, not both.');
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

    const baseWhere: Prisma.MessageWhereInput = {
      conversationId,
      isDeleted: false,
    };

    if (after) {
      const rows = await this.prisma.message.findMany({
        where: { ...baseWhere, createdAt: { gt: after } },
        select: MESSAGE_SELECT,
        orderBy: { createdAt: 'asc' },
        take: limit + 1,
      });
      return {
        conversationId,
        items: rows.slice(0, limit),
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
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
    });

    return {
      conversationId,
      items: rows.slice(0, limit).reverse(),
      hasMore: rows.length > limit,
      serverTime: new Date().toISOString(),
    };
  }

  async send(
    userId: string,
    conversationId: string,
    dto: SendDirectMessageDto,
  ) {
    await this.directConversationOrThrow(userId, conversationId);

    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Write a message first.');

    const now = new Date();
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId,
          senderId: userId,
          content,
          type: 'TEXT',
          createdAt: now,
        },
        select: MESSAGE_SELECT,
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now },
      }),
      this.prisma.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId } },
        data: { lastReadAt: now },
      }),
    ]);

    return message;
  }

  async read(userId: string, conversationId: string) {
    await this.directConversationOrThrow(userId, conversationId);
    const lastReadAt = new Date();

    await this.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { lastReadAt },
    });

    return { lastReadAt: lastReadAt.toISOString(), unreadCount: 0 };
  }

  private async directConversationOrThrow(
    userId: string,
    conversationId: string,
  ): Promise<{ conversation: ConversationRow; peerId: string }> {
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

    const peer = this.peerOf(conversation, userId);
    if (!peer) throw new NotFoundException('Conversation not found.');

    await this.assertNoBlock(userId, peer.id);
    return { conversation, peerId: peer.id };
  }

  private peerOf(conversation: ConversationRow, userId: string) {
    return (
      conversation.members.find((member) => member.userId !== userId)?.user ??
      null
    );
  }

  private summary(
    conversation: ConversationRow,
    userId: string,
    unreadCount: number,
  ) {
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      avatarUrl: conversation.avatarUrl,
      createdAt: conversation.createdAt,
      lastMessageAt: conversation.lastMessageAt,
      peer: this.peerOf(conversation, userId),
      participants: conversation.members.map((member) => member.user),
      lastMessage: conversation.messages[0] ?? null,
      unreadCount,
    };
  }

  private async assertCanStart(userId: string, target: MessageTarget) {
    if (target.allowMessagesFrom === 'nobody') {
      throw new ForbiddenException('This account is not accepting messages.');
    }

    if (
      target.allowMessagesFrom === 'followers' ||
      target.allowMessagesFrom === 'friends'
    ) {
      const [outgoing, incoming] = await Promise.all([
        this.prisma.follow.findUnique({
          where: {
            followerId_followingId: {
              followerId: userId,
              followingId: target.id,
            },
          },
          select: { followerId: true },
        }),
        this.prisma.follow.findUnique({
          where: {
            followerId_followingId: {
              followerId: target.id,
              followingId: userId,
            },
          },
          select: { followerId: true },
        }),
      ]);

      if (!outgoing) {
        throw new ForbiddenException(
          target.allowMessagesFrom === 'followers'
            ? 'This account only accepts messages from people who follow them.'
            : 'This account only accepts messages from friends.',
        );
      }
      if (target.allowMessagesFrom === 'friends' && !incoming) {
        throw new ForbiddenException(
          'This account only accepts messages from friends.',
        );
      }
    }
  }

  private async assertNoBlock(userId: string, peerId: string) {
    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: peerId },
          { blockerId: peerId, blockedId: userId },
        ],
      },
      select: { blockerId: true },
    });
    if (block) {
      throw new ForbiddenException('You cannot message this account.');
    }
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

  private async unreadCounts(userId: string, conversationIds: string[]) {
    if (conversationIds.length === 0) return new Map<string, number>();

    const rows = await this.prisma.$queryRaw<
      Array<{ conversationId: string; count: bigint }>
    >(Prisma.sql`
      SELECT m."conversationId", COUNT(*)::bigint AS count
      FROM "messages" m
      JOIN "conversation_members" cm
        ON cm."conversationId" = m."conversationId"
       AND cm."userId" = ${userId}
      WHERE m."conversationId" IN (${Prisma.join(conversationIds)})
        AND m."senderId" <> ${userId}
        AND m."isDeleted" = false
        AND (cm."lastReadAt" IS NULL OR m."createdAt" > cm."lastReadAt")
      GROUP BY m."conversationId"
    `);

    return new Map(
      rows.map((row) => [row.conversationId, Number(row.count)]),
    );
  }
}
