import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { GroupRole, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PostsService } from '../posts/posts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { POST_SELECT } from '../posts/posts.selects';
import { beforeCursor, decodeCursor, encodeCursor } from '../common/pagination/cursor';
import { CreatePostDto } from '../posts/dto/create-post.dto';
import { CursorQueryDto } from '../posts/dto/cursor-query.dto';
import {
  CreateGroupDto,
  CreateGroupEventDto,
  GroupListQueryDto,
  GroupMessagesQueryDto,
  ResolveJoinRequestDto,
  RsvpDto,
  SendGroupMessageDto,
  UpdateGroupDto,
  UpdateMemberRoleDto,
} from './dto/groups.dto';

const MEMBER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  bio: true,
  isVerified: true,
  isVip: true,
  isCreator: true,
  followerCount: true,
  profileMode: true,
} satisfies Prisma.UserSelect;

const SENDER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
} satisfies Prisma.UserSelect;

const GROUP_DETAIL_SELECT = {
  id: true,
  slug: true,
  name: true,
  description: true,
  avatarUrl: true,
  coverUrl: true,
  type: true,
  memberCount: true,
  postCount: true,
  rules: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: MEMBER_SELECT },
  conversation: { select: { id: true } },
} satisfies Prisma.GroupSelect;

const GROUP_CARD_SELECT = {
  id: true,
  slug: true,
  name: true,
  description: true,
  avatarUrl: true,
  coverUrl: true,
  type: true,
  memberCount: true,
  postCount: true,
  createdAt: true,
  owner: { select: SENDER_SELECT },
} satisfies Prisma.GroupSelect;

const EVENT_SELECT = {
  id: true,
  groupId: true,
  title: true,
  description: true,
  startsAt: true,
  endsAt: true,
  location: true,
  isOnline: true,
  createdAt: true,
  creator: { select: SENDER_SELECT },
} satisfies Prisma.GroupEventSelect;

const MESSAGE_SELECT = {
  id: true,
  conversationId: true,
  content: true,
  type: true,
  mediaUrl: true,
  createdAt: true,
  sender: { select: SENDER_SELECT },
} satisfies Prisma.MessageSelect;

type GroupDetail = Prisma.GroupGetPayload<{ select: typeof GROUP_DETAIL_SELECT }>;
type GroupCard = Prisma.GroupGetPayload<{ select: typeof GROUP_CARD_SELECT }>;
type EventRow = Prisma.GroupEventGetPayload<{ select: typeof EVENT_SELECT }>;

const ROLE_RANK: Record<GroupRole, number> = {
  MEMBER: 1,
  MODERATOR: 2,
  ADMIN: 3,
  OWNER: 4,
};

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function slugify(value: string): string {
  const base = value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return base || 'group';
}

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly postService: PostsService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Discovery & detail ───────────────────────────────────────────────────

  async list(viewerId: string, query: GroupListQueryDto) {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const tab = query.tab ?? 'discover';

    const where: Prisma.GroupWhereInput = {
      ...(query.type ? { type: query.type } : {}),
      ...(query.q?.trim()
        ? {
            OR: [
              { name: { contains: query.q.trim(), mode: 'insensitive' } },
              { description: { contains: query.q.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(tab === 'mine' ? { members: { some: { userId: viewerId } } } : {}),
      ...(tab === 'managed'
        ? { members: { some: { userId: viewerId, role: { in: ['OWNER', 'ADMIN', 'MODERATOR'] } } } }
        : {}),
    };

    const [groups, total] = await Promise.all([
      this.prisma.group.findMany({
        where,
        select: GROUP_CARD_SELECT,
        orderBy: [{ memberCount: 'desc' }, { createdAt: 'desc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.group.count({ where }),
    ]);

    return {
      items: await this.decorateGroups(groups, viewerId),
      total,
      limit,
      offset,
      tab,
    };
  }

  async get(slug: string, viewerId: string) {
    const group = await this.findGroup(slug);
    const [membership, request] = await Promise.all([
      this.prisma.groupMember.findUnique({
        where: { groupId_userId: { groupId: group.id, userId: viewerId } },
        select: { role: true, joinedAt: true },
      }),
      this.prisma.groupJoinRequest.findUnique({
        where: { groupId_userId: { groupId: group.id, userId: viewerId } },
        select: { status: true },
      }),
    ]);

    const role = membership?.role ?? null;
    const canManage = Boolean(role && ROLE_RANK[role] >= ROLE_RANK.MODERATOR);
    const canAdmin = Boolean(role && ROLE_RANK[role] >= ROLE_RANK.ADMIN);
    const pendingRequestCount = canManage
      ? await this.prisma.groupJoinRequest.count({
          where: { groupId: group.id, status: 'PENDING' },
        })
      : 0;

    return {
      ...group,
      conversationId: group.conversation?.id ?? null,
      conversation: undefined,
      viewer: {
        isMember: Boolean(membership),
        role,
        joinedAt: membership?.joinedAt ?? null,
        joinRequestStatus: request?.status ?? null,
        canManage,
        canAdmin,
        isOwner: role === 'OWNER',
        pendingRequestCount,
      },
    };
  }

  async create(userId: string, dto: CreateGroupDto) {
    const name = dto.name.trim();
    const base = slugify(name);
    let slug = base;

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const exists = await this.prisma.group.findUnique({ where: { slug }, select: { id: true } });
      if (!exists) break;
      slug = `${base}-${randomBytes(2).toString('hex')}`;
    }

    try {
      const group = await this.prisma.$transaction(async (tx) => {
        const created = await tx.group.create({
          data: {
            slug,
            name,
            description: dto.description?.trim() || null,
            type: dto.type ?? 'PUBLIC',
            rules: dto.rules?.trim() || null,
            avatarUrl: dto.avatarUrl?.trim() || null,
            coverUrl: dto.coverUrl?.trim() || null,
            ownerId: userId,
            memberCount: 1,
          },
          select: { id: true, slug: true },
        });
        await tx.groupMember.create({
          data: { groupId: created.id, userId, role: 'OWNER' },
        });
        await tx.conversation.create({
          data: {
            type: 'GROUP',
            name,
            createdById: userId,
            groupId: created.id,
          },
        });
        return created;
      });
      return this.get(group.slug, userId);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BadRequestException('That group name is already in use. Try another.');
      }
      throw error;
    }
  }

  async update(userId: string, slug: string, dto: UpdateGroupDto) {
    const group = await this.findGroup(slug);
    const role = await this.assertRole(group.id, userId, 'ADMIN');

    if ((dto.name !== undefined || dto.type !== undefined) && role !== 'OWNER') {
      throw new ForbiddenException('Only the owner can rename or change the group type.');
    }

    const name = dto.name?.trim();
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.group.update({
        where: { id: group.id },
        data: {
          ...(name ? { name } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description.trim() || null }
            : {}),
          ...(dto.type ? { type: dto.type } : {}),
          ...(dto.rules !== undefined ? { rules: dto.rules.trim() || null } : {}),
          ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl.trim() || null } : {}),
          ...(dto.coverUrl !== undefined ? { coverUrl: dto.coverUrl.trim() || null } : {}),
        },
        select: { id: true, slug: true },
      });
      if (name) {
        await tx.conversation.updateMany({
          where: { groupId: group.id },
          data: { name },
        });
      }
      return row;
    });

    return this.get(updated.slug, userId);
  }

  async remove(userId: string, slug: string) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'OWNER');
    await this.prisma.group.delete({ where: { id: group.id } });
    return { deleted: true, id: group.id };
  }

  // ── Membership ───────────────────────────────────────────────────────────

  async join(userId: string, slug: string) {
    const group = await this.prisma.group.findUnique({
      where: { slug },
      select: { id: true, name: true, type: true, ownerId: true },
    });
    if (!group) throw new NotFoundException('Group not found.');

    const existing = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId: group.id, userId } },
      select: { role: true },
    });
    if (existing) {
      return { status: 'member', changed: false, role: existing.role };
    }

    if (group.type === 'PUBLIC') {
      await this.prisma.$transaction(async (tx) => {
        await tx.groupMember.create({ data: { groupId: group.id, userId } });
        await tx.group.update({
          where: { id: group.id },
          data: { memberCount: { increment: 1 } },
        });
        await tx.groupJoinRequest.updateMany({
          where: { groupId: group.id, userId, status: 'PENDING' },
          data: { status: 'APPROVED' },
        });
      });
      return { status: 'member', changed: true, role: 'MEMBER' };
    }

    const request = await this.prisma.groupJoinRequest.upsert({
      where: { groupId_userId: { groupId: group.id, userId } },
      create: { groupId: group.id, userId, status: 'PENDING' },
      update: { status: 'PENDING' },
      select: { id: true, status: true },
    });

    await this.notifications
      .create({
        userId: group.ownerId,
        actorId: userId,
        type: 'GROUP_JOIN_REQUEST',
        targetId: group.id,
        targetType: 'GROUP',
        message: group.name,
      })
      .catch(() => undefined);

    return { status: 'requested', changed: true, requestId: request.id, role: null };
  }

  async leave(userId: string, slug: string) {
    const group = await this.findGroup(slug);
    const role = await this.membership(group.id, userId);
    if (!role) return { left: false, changed: false };
    if (role === 'OWNER') {
      throw new BadRequestException('Transfer ownership or delete the group before leaving.');
    }

    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.groupMember.deleteMany({ where: { groupId: group.id, userId } });
      if (removed.count > 0) {
        await tx.group.updateMany({
          where: { id: group.id, memberCount: { gt: 0 } },
          data: { memberCount: { decrement: 1 } },
        });
      }
    });

    return { left: true, changed: true };
  }

  async members(userId: string, slug: string, limit = 50, offset = 0) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');

    const [rows, total] = await Promise.all([
      this.prisma.groupMember.findMany({
        where: { groupId: group.id },
        select: { role: true, joinedAt: true, user: { select: MEMBER_SELECT } },
        orderBy: [{ role: 'desc' }, { joinedAt: 'asc' }],
        take: Math.min(Math.max(limit, 1), 100),
        skip: Math.max(offset, 0),
      }),
      this.prisma.groupMember.count({ where: { groupId: group.id } }),
    ]);

    return {
      items: rows.map((row) => ({ ...row.user, role: row.role, joinedAt: row.joinedAt })),
      total,
      limit,
      offset,
    };
  }

  async requests(userId: string, slug: string) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MODERATOR');

    const rows = await this.prisma.groupJoinRequest.findMany({
      where: { groupId: group.id, status: 'PENDING' },
      select: { id: true, createdAt: true, user: { select: MEMBER_SELECT } },
      orderBy: { createdAt: 'asc' },
    });

    return { items: rows.map((row) => ({ ...row.user, requestId: row.id, requestedAt: row.createdAt })) };
  }

  async resolveRequest(
    userId: string,
    slug: string,
    requestId: string,
    dto: ResolveJoinRequestDto,
  ) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MODERATOR');

    const request = await this.prisma.groupJoinRequest.findFirst({
      where: { id: requestId, groupId: group.id },
      select: { id: true, userId: true, status: true },
    });
    if (!request) throw new NotFoundException('Join request not found.');
    if (request.status !== 'PENDING') {
      throw new BadRequestException('This request has already been handled.');
    }

    if (dto.action === 'reject') {
      await this.prisma.groupJoinRequest.update({
        where: { id: request.id },
        data: { status: 'REJECTED' },
      });
      await this.notifications
        .create({
          userId: request.userId,
          actorId: userId,
          type: 'GROUP_JOIN_REJECTED',
          targetId: group.id,
          targetType: 'GROUP',
          message: group.name,
        })
        .catch(() => undefined);
      return { status: 'REJECTED' };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.groupJoinRequest.update({
        where: { id: request.id },
        data: { status: 'APPROVED' },
      });
      const existing = await tx.groupMember.findUnique({
        where: { groupId_userId: { groupId: group.id, userId: request.userId } },
        select: { userId: true },
      });
      if (!existing) {
        await tx.groupMember.create({
          data: { groupId: group.id, userId: request.userId },
        });
        await tx.group.update({
          where: { id: group.id },
          data: { memberCount: { increment: 1 } },
        });
      }
    });

    await this.notifications
      .create({
        userId: request.userId,
        actorId: userId,
        type: 'GROUP_JOIN_APPROVED',
        targetId: group.id,
        targetType: 'GROUP',
        message: group.name,
      })
      .catch(() => undefined);

    return { status: 'APPROVED' };
  }

  async updateMemberRole(
    userId: string,
    slug: string,
    memberId: string,
    dto: UpdateMemberRoleDto,
  ) {
    const group = await this.findGroup(slug);
    const actorRole = await this.assertRole(group.id, userId, 'ADMIN');
    const targetRole = await this.membership(group.id, memberId);
    if (!targetRole) throw new NotFoundException('Member not found.');
    if (targetRole === 'OWNER') throw new ForbiddenException('The owner role cannot be changed.');
    if (ROLE_RANK[targetRole] >= ROLE_RANK[actorRole]) {
      throw new ForbiddenException('You cannot change the role of an equal or higher member.');
    }
    if (dto.role === 'ADMIN' && actorRole !== 'OWNER') {
      throw new ForbiddenException('Only the owner can appoint admins.');
    }

    await this.prisma.groupMember.update({
      where: { groupId_userId: { groupId: group.id, userId: memberId } },
      data: { role: dto.role },
    });
    return { userId: memberId, role: dto.role };
  }

  async kick(userId: string, slug: string, memberId: string) {
    const group = await this.findGroup(slug);
    const actorRole = await this.assertRole(group.id, userId, 'MODERATOR');
    const targetRole = await this.membership(group.id, memberId);
    if (!targetRole) throw new NotFoundException('Member not found.');
    if (targetRole === 'OWNER') throw new ForbiddenException('The owner cannot be removed.');
    if (ROLE_RANK[targetRole] >= ROLE_RANK[actorRole]) {
      throw new ForbiddenException('You cannot remove an equal or higher member.');
    }

    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.groupMember.deleteMany({ where: { groupId: group.id, userId: memberId } });
      if (removed.count > 0) {
        await tx.group.updateMany({
          where: { id: group.id, memberCount: { gt: 0 } },
          data: { memberCount: { decrement: 1 } },
        });
      }
    });
    return { removed: true, userId: memberId };
  }

  // ── Group posts ──────────────────────────────────────────────────────────

  async posts(userId: string, slug: string, query: CursorQueryDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');

    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const cursorWhere = beforeCursor('publishedAt', cursor);

    const rows = await this.prisma.post.findMany({
      where: {
        groupId: group.id,
        isDraft: false,
        isStory: false,
        publishedAt: { lte: new Date() },
        OR: [{ type: { not: 'REEL' } }, { processingStatus: 'READY' }],
        ...(cursorWhere ?? {}),
      },
      select: POST_SELECT,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: await this.postService.decorateMany(page, userId),
      nextCursor:
        rows.length > limit && last?.publishedAt
          ? encodeCursor(last.publishedAt, last.id)
          : null,
    };
  }

  async createPost(userId: string, slug: string, dto: CreatePostDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');
    return this.postService.create(userId, { ...dto, groupId: group.id });
  }

  // ── Group chat (polling; sockets arrive in Phase 5) ──────────────────────

  async messages(userId: string, slug: string, query: GroupMessagesQueryDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');
    const conversation = await this.ensureConversation(group.id, group.name);

    const limit = query.limit ?? 50;
    const after = query.after ? new Date(query.after) : null;
    if (after && Number.isNaN(after.getTime())) {
      throw new BadRequestException('Invalid after timestamp.');
    }

    const rows = await this.prisma.message.findMany({
      where: {
        conversationId: conversation.id,
        isDeleted: false,
        ...(after ? { createdAt: { gt: after } } : {}),
      },
      select: MESSAGE_SELECT,
      orderBy: { createdAt: after ? 'asc' : 'desc' },
      take: limit,
    });

    return {
      conversationId: conversation.id,
      items: after ? rows : rows.reverse(),
      serverTime: new Date().toISOString(),
    };
  }

  async sendMessage(userId: string, slug: string, dto: SendGroupMessageDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');
    const conversation = await this.ensureConversation(group.id, group.name);

    const content = dto.content.trim();
    if (!content) throw new BadRequestException('Write a message first.');

    const message = await this.prisma.message.create({
      data: { conversationId: conversation.id, senderId: userId, content, type: 'TEXT' },
      select: MESSAGE_SELECT,
    });
    return message;
  }

  // ── Events ───────────────────────────────────────────────────────────────

  async events(userId: string, slug: string) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');

    const now = new Date();
    const [upcoming, past] = await Promise.all([
      this.prisma.groupEvent.findMany({
        where: { groupId: group.id, startsAt: { gte: now } },
        select: EVENT_SELECT,
        orderBy: { startsAt: 'asc' },
        take: 30,
      }),
      this.prisma.groupEvent.findMany({
        where: { groupId: group.id, startsAt: { lt: now } },
        select: EVENT_SELECT,
        orderBy: { startsAt: 'desc' },
        take: 20,
      }),
    ]);

    return {
      upcoming: await this.decorateEvents(upcoming, userId),
      past: await this.decorateEvents(past, userId),
    };
  }

  async createEvent(userId: string, slug: string, dto: CreateGroupEventDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MODERATOR');

    const startsAt = new Date(dto.startsAt);
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    if (Number.isNaN(startsAt.getTime())) throw new BadRequestException('Invalid start time.');
    if (endsAt && (Number.isNaN(endsAt.getTime()) || endsAt <= startsAt)) {
      throw new BadRequestException('The end time must be after the start time.');
    }

    const event = await this.prisma.groupEvent.create({
      data: {
        groupId: group.id,
        creatorId: userId,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        startsAt,
        endsAt,
        location: dto.location?.trim() || null,
        isOnline: Boolean(dto.isOnline),
      },
      select: EVENT_SELECT,
    });
    const [view] = await this.decorateEvents([event], userId);
    return view;
  }

  async rsvp(userId: string, slug: string, eventId: string, dto: RsvpDto) {
    const group = await this.findGroup(slug);
    await this.assertRole(group.id, userId, 'MEMBER');

    const event = await this.prisma.groupEvent.findFirst({
      where: { id: eventId, groupId: group.id },
      select: { id: true },
    });
    if (!event) throw new NotFoundException('Event not found.');

    await this.prisma.groupEventAttendee.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, status: dto.status },
      update: { status: dto.status },
    });

    const counts = await this.eventCounts([eventId]);
    return { eventId, viewerStatus: dto.status, counts: counts.get(eventId) };
  }

  async deleteEvent(userId: string, slug: string, eventId: string) {
    const group = await this.findGroup(slug);
    const role = await this.assertRole(group.id, userId, 'MEMBER');

    const event = await this.prisma.groupEvent.findFirst({
      where: { id: eventId, groupId: group.id },
      select: { id: true, creatorId: true },
    });
    if (!event) throw new NotFoundException('Event not found.');
    if (event.creatorId !== userId && ROLE_RANK[role] < ROLE_RANK.MODERATOR) {
      throw new ForbiddenException('Only the creator or a moderator can delete this event.');
    }

    await this.prisma.groupEvent.delete({ where: { id: event.id } });
    return { deleted: true, id: event.id };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async findGroup(slug: string): Promise<GroupDetail> {
    const group = await this.prisma.group.findUnique({
      where: { slug },
      select: GROUP_DETAIL_SELECT,
    });
    if (!group) throw new NotFoundException('Group not found.');
    return group;
  }

  private async membership(groupId: string, userId: string): Promise<GroupRole | null> {
    const row = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      select: { role: true },
    });
    return row?.role ?? null;
  }

  private async assertRole(
    groupId: string,
    userId: string,
    minimum: GroupRole,
  ): Promise<GroupRole> {
    const role = await this.membership(groupId, userId);
    if (!role) throw new ForbiddenException('Join this group to continue.');
    if (ROLE_RANK[role] < ROLE_RANK[minimum]) {
      throw new ForbiddenException('You do not have permission to do that.');
    }
    return role;
  }

  private async decorateGroups(groups: GroupCard[], viewerId: string) {
    if (groups.length === 0) return [];
    const ids = groups.map((group) => group.id);
    const [memberships, requests] = await Promise.all([
      this.prisma.groupMember.findMany({
        where: { userId: viewerId, groupId: { in: ids } },
        select: { groupId: true, role: true },
      }),
      this.prisma.groupJoinRequest.findMany({
        where: { userId: viewerId, groupId: { in: ids }, status: 'PENDING' },
        select: { groupId: true },
      }),
    ]);
    const roles = new Map(memberships.map((row) => [row.groupId, row.role]));
    const pending = new Set(requests.map((row) => row.groupId));

    return groups.map((group) => ({
      ...group,
      viewerRole: roles.get(group.id) ?? null,
      joinRequestPending: pending.has(group.id),
    }));
  }

  private async ensureConversation(groupId: string, name: string) {
    const existing = await this.prisma.conversation.findUnique({
      where: { groupId },
      select: { id: true, name: true },
    });
    if (existing) return existing;

    try {
      return await this.prisma.conversation.create({
        data: { type: 'GROUP', name, groupId },
        select: { id: true, name: true },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const race = await this.prisma.conversation.findUnique({
        where: { groupId },
        select: { id: true, name: true },
      });
      if (!race) throw error;
      return race;
    }
  }

  private async decorateEvents(events: EventRow[], viewerId: string) {
    if (events.length === 0) return [];
    const ids = events.map((event) => event.id);
    const [counts, rsvps] = await Promise.all([
      this.eventCounts(ids),
      this.prisma.groupEventAttendee.findMany({
        where: { userId: viewerId, eventId: { in: ids } },
        select: { eventId: true, status: true },
      }),
    ]);
    const rsvpMap = new Map(rsvps.map((row) => [row.eventId, row.status]));

    return events.map((event) => ({
      ...event,
      counts: counts.get(event.id) ?? { going: 0, interested: 0, notGoing: 0 },
      viewerStatus: rsvpMap.get(event.id) ?? null,
    }));
  }

  private async eventCounts(eventIds: string[]) {
    const rows = await this.prisma.groupEventAttendee.groupBy({
      by: ['eventId', 'status'],
      where: { eventId: { in: eventIds } },
      _count: { eventId: true },
    });
    const map = new Map<string, { going: number; interested: number; notGoing: number }>();
    for (const id of eventIds) map.set(id, { going: 0, interested: 0, notGoing: 0 });
    for (const row of rows) {
      const counts = map.get(row.eventId);
      if (!counts) continue;
      if (row.status === 'GOING') counts.going = row._count.eventId;
      if (row.status === 'INTERESTED') counts.interested = row._count.eventId;
      if (row.status === 'NOT_GOING') counts.notGoing = row._count.eventId;
    }
    return map;
  }
}
