import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesService } from '../messages/messages.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PaginationDto } from './dto/pagination.dto';
import { CreateReportDto } from './dto/create-report.dto';

const PROFILE_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  coverUrl: true,
  bio: true,
  website: true,
  country: true,
  location: true,
  socialLinks: true,
  profileMode: true,
  isVerified: true,
  isVip: true,
  isCreator: true,
  followerCount: true,
  followingCount: true,
  friendCount: true,
  postCount: true,
  totalViews: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

const SELF_SELECT = {
  ...PROFILE_SELECT,
  email: true,
  phone: true,
  emailVerified: true,
  phoneVerified: true,
  twoFaEnabled: true,
  isAdmin: true,
  language: true,
  theme: true,
  showActivityStatus: true,
  allowFriendRequests: true,
  allowMessagesFrom: true,
  lastActiveAt: true,
  updatedAt: true,
  passwordHash: true,
  gender: true,
} satisfies Prisma.UserSelect;

const CARD_SELECT = {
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

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly messages: MessagesService,
  ) {}

  // ── Profiles ──────────────────────────────────────────────────────────────

  async getProfile(username: string, viewerId?: string) {
    const target = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), isSuspended: false },
      select: { ...PROFILE_SELECT, allowFriendRequests: true },
    });
    if (!target) throw new NotFoundException('User not found.');

    if (viewerId) await this.assertNotBlocked(viewerId, target.id);

    const isSelf = viewerId === target.id;
    let isFollowing = false;
    let followedByTarget = false;
    let friendRequestPending = false;

    if (viewerId && !isSelf) {
      const [following, followedBy, pending] = await Promise.all([
        this.prisma.follow.findUnique({
          where: { followerId_followingId: { followerId: viewerId, followingId: target.id } },
          select: { followerId: true },
        }),
        this.prisma.follow.findUnique({
          where: { followerId_followingId: { followerId: target.id, followingId: viewerId } },
          select: { followerId: true },
        }),
        this.prisma.friendRequest.findFirst({
          where: { senderId: viewerId, receiverId: target.id, status: 'PENDING' },
          select: { id: true },
        }),
      ]);
      isFollowing = Boolean(following);
      followedByTarget = Boolean(followedBy);
      friendRequestPending = Boolean(pending);
    }

    const canViewContent = isSelf || target.profileMode !== 'PRIVATE' || isFollowing;

    const base = {
      id: target.id,
      username: target.username,
      displayName: target.displayName,
      avatarUrl: target.avatarUrl,
      coverUrl: target.coverUrl,
      profileMode: target.profileMode,
      isVerified: target.isVerified,
      isVip: target.isVip,
      isCreator: target.isCreator,
      followerCount: target.followerCount,
      followingCount: target.followingCount,
      friendCount: target.friendCount,
      postCount: target.postCount,
      totalViews: target.totalViews,
      createdAt: target.createdAt,
      isSelf,
      isFollowing,
      isFriend: isFollowing && followedByTarget,
      isBlocked: false,
      canViewContent,
      friendRequestPending,
    };

    if (!canViewContent) return base;

    return {
      ...base,
      bio: target.bio,
      website: target.website,
      country: target.country,
      location: target.location,
      socialLinks: target.socialLinks,
    };
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: SELF_SELECT,
    });
    if (!user) throw new NotFoundException('User not found.');
    const { passwordHash, ...safe } = user;
    return { ...safe, hasPassword: Boolean(passwordHash) };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const data: Prisma.UserUpdateInput = {};

    if (dto.displayName !== undefined) data.displayName = dto.displayName.trim();
    if (dto.bio !== undefined) data.bio = dto.bio.trim();
    if (dto.website !== undefined) data.website = dto.website.trim();
    if (dto.country !== undefined) data.country = dto.country.toUpperCase();
    if (dto.location !== undefined) data.location = dto.location.trim();
    if (dto.gender !== undefined) data.gender = dto.gender;
    if (dto.avatarUrl !== undefined) data.avatarUrl = dto.avatarUrl;
    if (dto.coverUrl !== undefined) data.coverUrl = dto.coverUrl;
    if (dto.socialLinks !== undefined) {
      data.socialLinks = this.cleanSocialLinks(dto.socialLinks);
    }

    if (Object.keys(data).length > 0) {
      await this.prisma.user.update({ where: { id: userId }, data });
    }
    return this.getMe(userId);
  }

  async updateSettings(userId: string, dto: UpdateSettingsDto) {
    const data: Prisma.UserUpdateInput = {};
    if (dto.profileMode !== undefined) data.profileMode = dto.profileMode;
    if (dto.language !== undefined) data.language = dto.language;
    if (dto.theme !== undefined) data.theme = dto.theme;
    if (dto.showActivityStatus !== undefined) data.showActivityStatus = dto.showActivityStatus;
    if (dto.allowFriendRequests !== undefined) data.allowFriendRequests = dto.allowFriendRequests;
    if (dto.allowMessagesFrom !== undefined) data.allowMessagesFrom = dto.allowMessagesFrom;

    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
      select: {
        profileMode: true,
        language: true,
        theme: true,
        showActivityStatus: true,
        allowFriendRequests: true,
        allowMessagesFrom: true,
        updatedAt: true,
      },
    });
    return user;
  }

  async searchUsers(query: string, viewerId?: string, limitRaw: number | string = 20) {
    const limit = Math.min(Math.max(Number(limitRaw) || 20, 1), 50);
    const q = query.trim();
    if (!q) return { items: [], total: 0, limit, offset: 0 };

    const where: Prisma.UserWhereInput = {
      isSuspended: false,
      OR: [
        { username: { contains: q, mode: 'insensitive' } },
        { displayName: { contains: q, mode: 'insensitive' } },
      ],
    };

    if (viewerId) {
      where.NOT = [
        { id: viewerId },
        { blockedBy: { some: { blockerId: viewerId } } },
        { blockedUsers: { some: { blockedId: viewerId } } },
      ];
    }

    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: CARD_SELECT,
        orderBy: [{ followerCount: 'desc' }, { username: 'asc' }],
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return { items: await this.decoratePeople(items, viewerId), total, limit, offset: 0 };
  }

  async suggestedUsers(viewerId: string | undefined, limitRaw: number | string = 12) {
    const limit = Math.min(Math.max(Number(limitRaw) || 12, 1), 30);

    const excluded = new Set<string>();
    if (viewerId) {
      excluded.add(viewerId);
      const [blocks, following] = await Promise.all([
        this.prisma.block.findMany({
          where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
          select: { blockerId: true, blockedId: true },
        }),
        this.prisma.follow.findMany({
          where: { followerId: viewerId },
          select: { followingId: true },
        }),
      ]);
      for (const block of blocks) {
        excluded.add(block.blockerId === viewerId ? block.blockedId : block.blockerId);
      }
      for (const edge of following) excluded.add(edge.followingId);
    }

    const items = await this.prisma.user.findMany({
      where: {
        isSuspended: false,
        ...(excluded.size > 0 ? { id: { notIn: [...excluded] } } : {}),
      },
      select: CARD_SELECT,
      orderBy: [{ followerCount: 'desc' }, { createdAt: 'asc' }],
      take: Math.min(limit * 4, 80),
    });

    const decorated = await this.decoratePeople(items, viewerId);
    decorated.sort(
      (a, b) =>
        b.mutualFriends - a.mutualFriends ||
        b.followerCount - a.followerCount ||
        a.username.localeCompare(b.username),
    );

    return { items: decorated.slice(0, limit) };
  }

  /** Adds viewer-relative flags and mutual-friend counts to a page of cards. */
  private async decoratePeople<T extends { id: string; username: string; followerCount: number }>(
    items: T[],
    viewerId: string | undefined,
  ): Promise<Array<T & { isFollowing: boolean; mutualFriends: number }>> {
    if (!viewerId || items.length === 0) {
      return items.map((item) => ({ ...item, isFollowing: false, mutualFriends: 0 }));
    }

    const ids = items.map((item) => item.id);
    const friendEdges = await this.prisma.follow.findMany({
      where: {
        followerId: viewerId,
        following: { followers: { some: { followerId: viewerId } } },
      },
      select: { followingId: true },
    });
    const friendIds = friendEdges.map((edge) => edge.followingId);

    const [following, mutual] = await Promise.all([
      this.prisma.follow.findMany({
        where: { followerId: viewerId, followingId: { in: ids } },
        select: { followingId: true },
      }),
      friendIds.length
        ? this.prisma.follow.groupBy({
            by: ['followingId'],
            where: { followerId: { in: friendIds }, followingId: { in: ids } },
            _count: { followingId: true },
          })
        : Promise.resolve([] as Array<{ followingId: string; _count: { followingId: number } }>),
    ]);

    const followingSet = new Set(following.map((row) => row.followingId));
    const mutualMap = new Map(mutual.map((row) => [row.followingId, row._count.followingId]));

    return items.map((item) => ({
      ...item,
      isFollowing: followingSet.has(item.id),
      mutualFriends: mutualMap.get(item.id) ?? 0,
    }));
  }

  // ── Follow graph ──────────────────────────────────────────────────────────

  async follow(viewerId: string, username: string) {
    const target = await this.getTarget(username);
    if (target.id === viewerId) throw new BadRequestException('You cannot follow yourself.');
    await this.assertNotBlocked(viewerId, target.id);

    const existing = await this.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: target.id } },
      select: { followerId: true },
    });
    if (existing) {
      await this.messages
        .ensureContact(viewerId, target.id)
        .catch(() => undefined);
      return { status: 'following', changed: false, isFriend: await this.areFriends(viewerId, target.id) };
    }

    const targetFollowsViewer = await this.isFollowing(target.id, viewerId);

    if (target.profileMode === 'PRIVATE' && !targetFollowsViewer) {
      if (!target.allowFriendRequests) {
        throw new ForbiddenException('This account is not accepting follow requests.');
      }
      const request = await this.prisma.friendRequest.upsert({
        where: { senderId_receiverId: { senderId: viewerId, receiverId: target.id } },
        create: { senderId: viewerId, receiverId: target.id, status: 'PENDING' },
        update: { status: 'PENDING' },
        select: { id: true },
      });
      await this.notifications
        .create({
          userId: target.id,
          actorId: viewerId,
          type: 'FRIEND_REQUEST',
          targetId: viewerId,
          targetType: 'USER',
        })
        .catch(() => undefined);
      return { status: 'requested', requestId: request.id, changed: true, isFriend: false };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.follow.create({ data: { followerId: viewerId, followingId: target.id } });
      await tx.user.update({
        where: { id: target.id },
        data: { followerCount: { increment: 1 } },
      });
      await tx.user.update({
        where: { id: viewerId },
        data: { followingCount: { increment: 1 } },
      });

      if (targetFollowsViewer) {
        await tx.user.update({
          where: { id: target.id },
          data: { friendCount: { increment: 1 } },
        });
        await tx.user.update({
          where: { id: viewerId },
          data: { friendCount: { increment: 1 } },
        });
        await tx.friendRequest.updateMany({
          where: {
            status: 'PENDING',
            OR: [
              { senderId: target.id, receiverId: viewerId },
              { senderId: viewerId, receiverId: target.id },
            ],
          },
          data: { status: 'ACCEPTED' },
        });
      }
    });

    await this.messages
      .ensureContact(viewerId, target.id)
      .catch(() => undefined);

    await this.notifications
      .create({
        userId: target.id,
        actorId: viewerId,
        type: 'FOLLOW',
        targetId: viewerId,
        targetType: 'USER',
      })
      .catch(() => undefined);

    return { status: 'following', changed: true, isFriend: targetFollowsViewer };
  }

  async unfollow(viewerId: string, username: string) {
    const target = await this.getTarget(username);
    if (target.id === viewerId) throw new BadRequestException('You cannot unfollow yourself.');

    const existing = await this.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: viewerId, followingId: target.id } },
      select: { followerId: true },
    });
    if (!existing) return { status: 'not_following', changed: false };

    const mutual = await this.isFollowing(target.id, viewerId);

    await this.prisma.$transaction(async (tx) => {
      await tx.follow.delete({
        where: { followerId_followingId: { followerId: viewerId, followingId: target.id } },
      });
      await tx.user.update({
        where: { id: target.id },
        data: { followerCount: { decrement: 1 } },
      });
      await tx.user.update({
        where: { id: viewerId },
        data: { followingCount: { decrement: 1 } },
      });

      if (mutual) {
        await tx.user.update({
          where: { id: target.id },
          data: { friendCount: { decrement: 1 } },
        });
        await tx.user.update({
          where: { id: viewerId },
          data: { friendCount: { decrement: 1 } },
        });
      }
    });

    return { status: 'not_following', changed: true };
  }

  async listFollowers(username: string, viewerId: string | undefined, pagination: PaginationDto) {
    const target = await this.getTarget(username);
    await this.assertCanViewGraph(target.id, viewerId, target.profileMode);

    const limit = pagination.limit ?? 20;
    const offset = pagination.offset ?? 0;

    const [items, total] = await Promise.all([
      this.prisma.follow.findMany({
        where: { followingId: target.id },
        select: { follower: { select: CARD_SELECT } },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.follow.count({ where: { followingId: target.id } }),
    ]);

    return { items: items.map((row) => row.follower), total, limit, offset };
  }

  async listFollowing(username: string, viewerId: string | undefined, pagination: PaginationDto) {
    const target = await this.getTarget(username);
    await this.assertCanViewGraph(target.id, viewerId, target.profileMode);

    const limit = pagination.limit ?? 20;
    const offset = pagination.offset ?? 0;

    const [items, total] = await Promise.all([
      this.prisma.follow.findMany({
        where: { followerId: target.id },
        select: { following: { select: CARD_SELECT } },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.follow.count({ where: { followerId: target.id } }),
    ]);

    return { items: items.map((row) => row.following), total, limit, offset };
  }

  // ── Friend requests ───────────────────────────────────────────────────────

  async sendFriendRequest(viewerId: string, username: string) {
    const target = await this.getTarget(username);
    if (target.id === viewerId) throw new BadRequestException('You cannot add yourself.');
    await this.assertNotBlocked(viewerId, target.id);

    if (!target.allowFriendRequests) {
      throw new ForbiddenException('This account is not accepting friend requests.');
    }
    if (await this.areFriends(viewerId, target.id)) {
      throw new ConflictException('You are already friends.');
    }

    const request = await this.prisma.friendRequest.upsert({
      where: { senderId_receiverId: { senderId: viewerId, receiverId: target.id } },
      create: { senderId: viewerId, receiverId: target.id, status: 'PENDING' },
      update: { status: 'PENDING' },
      select: { id: true, status: true, createdAt: true },
    });

    await this.notifications
      .create({
        userId: target.id,
        actorId: viewerId,
        type: 'FRIEND_REQUEST',
        targetId: viewerId,
        targetType: 'USER',
      })
      .catch(() => undefined);

    return request;
  }

  async acceptFriendRequest(userId: string, requestId: string) {
    const request = await this.prisma.friendRequest.findUnique({
      where: { id: requestId },
      include: {
        sender: { select: CARD_SELECT },
      },
    });

    if (!request || request.receiverId !== userId) {
      throw new NotFoundException('Friend request not found.');
    }
    if (request.status !== 'PENDING') {
      throw new BadRequestException('This request has already been handled.');
    }

    const alreadyFriends = await this.areFriends(request.senderId, request.receiverId);

    await this.prisma.$transaction(async (tx) => {
      await tx.friendRequest.update({
        where: { id: request.id },
        data: { status: 'ACCEPTED' },
      });

      const senderFollowsReceiver = await tx.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: request.senderId,
            followingId: request.receiverId,
          },
        },
        select: { followerId: true },
      });
      if (!senderFollowsReceiver) {
        await tx.follow.create({
          data: { followerId: request.senderId, followingId: request.receiverId },
        });
        await tx.user.update({
          where: { id: request.receiverId },
          data: { followerCount: { increment: 1 } },
        });
        await tx.user.update({
          where: { id: request.senderId },
          data: { followingCount: { increment: 1 } },
        });
      }

      const receiverFollowsSender = await tx.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: request.receiverId,
            followingId: request.senderId,
          },
        },
        select: { followerId: true },
      });
      if (!receiverFollowsSender) {
        await tx.follow.create({
          data: { followerId: request.receiverId, followingId: request.senderId },
        });
        await tx.user.update({
          where: { id: request.senderId },
          data: { followerCount: { increment: 1 } },
        });
        await tx.user.update({
          where: { id: request.receiverId },
          data: { followingCount: { increment: 1 } },
        });
      }

      if (!alreadyFriends) {
        await tx.user.update({
          where: { id: request.senderId },
          data: { friendCount: { increment: 1 } },
        });
        await tx.user.update({
          where: { id: request.receiverId },
          data: { friendCount: { increment: 1 } },
        });
      }
    });

    await this.messages
      .ensureContact(userId, request.senderId)
      .catch(() => undefined);

    await this.notifications
      .create({
        userId: request.senderId,
        actorId: userId,
        type: 'FRIEND_ACCEPT',
        targetId: userId,
        targetType: 'USER',
      })
      .catch(() => undefined);

    return { status: 'accepted', friend: request.sender };
  }

  async rejectFriendRequest(userId: string, requestId: string) {
    const result = await this.prisma.friendRequest.updateMany({
      where: { id: requestId, receiverId: userId, status: 'PENDING' },
      data: { status: 'REJECTED' },
    });
    if (result.count === 0) throw new NotFoundException('Friend request not found.');
    return { status: 'rejected' };
  }

  async removeFriend(userId: string, username: string) {
    const target = await this.getTarget(username);
    if (target.id === userId) throw new BadRequestException('You cannot remove yourself.');

    const [a, b] = await Promise.all([
      this.isFollowing(userId, target.id),
      this.isFollowing(target.id, userId),
    ]);
    if (!a || !b) throw new BadRequestException('You are not friends with this account.');

    await this.prisma.$transaction(async (tx) => {
      await tx.follow.deleteMany({
        where: {
          OR: [
            { followerId: userId, followingId: target.id },
            { followerId: target.id, followingId: userId },
          ],
        },
      });
      await tx.user.update({
        where: { id: target.id },
        data: { followerCount: { decrement: 1 }, friendCount: { decrement: 1 } },
      });
      await tx.user.update({
        where: { id: userId },
        data: { followingCount: { decrement: 1 }, friendCount: { decrement: 1 } },
      });
      await tx.friendRequest.deleteMany({
        where: {
          OR: [
            { senderId: userId, receiverId: target.id },
            { senderId: target.id, receiverId: userId },
          ],
        },
      });
    });

    return { status: 'removed' };
  }

  async getFriendRequests(userId: string) {
    const [incoming, outgoing] = await Promise.all([
      this.prisma.friendRequest.findMany({
        where: { receiverId: userId, status: 'PENDING' },
        include: { sender: { select: CARD_SELECT } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      this.prisma.friendRequest.findMany({
        where: { senderId: userId, status: 'PENDING' },
        include: { receiver: { select: CARD_SELECT } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    return {
      incoming: incoming.map((r) => ({ id: r.id, createdAt: r.createdAt, user: r.sender })),
      outgoing: outgoing.map((r) => ({ id: r.id, createdAt: r.createdAt, user: r.receiver })),
    };
  }

  // ── Blocks ────────────────────────────────────────────────────────────────

  async blockUser(userId: string, username: string) {
    const target = await this.getTarget(username);
    if (target.id === userId) throw new BadRequestException('You cannot block yourself.');

    const [theyFollowYou, youFollowThem] = await Promise.all([
      this.isFollowing(target.id, userId),
      this.isFollowing(userId, target.id),
    ]);
    const wereFriends = theyFollowYou && youFollowThem;

    await this.prisma.$transaction(async (tx) => {
      await tx.block.upsert({
        where: { blockerId_blockedId: { blockerId: userId, blockedId: target.id } },
        create: { blockerId: userId, blockedId: target.id },
        update: {},
      });

      await tx.follow.deleteMany({
        where: {
          OR: [
            { followerId: userId, followingId: target.id },
            { followerId: target.id, followingId: userId },
          ],
        },
      });

      if (theyFollowYou) {
        await tx.user.update({
          where: { id: userId },
          data: { followerCount: { decrement: 1 } },
        });
        await tx.user.update({
          where: { id: target.id },
          data: { followingCount: { decrement: 1 } },
        });
      }
      if (youFollowThem) {
        await tx.user.update({
          where: { id: target.id },
          data: { followerCount: { decrement: 1 } },
        });
        await tx.user.update({
          where: { id: userId },
          data: { followingCount: { decrement: 1 } },
        });
      }
      if (wereFriends) {
        await tx.user.update({
          where: { id: userId },
          data: { friendCount: { decrement: 1 } },
        });
        await tx.user.update({
          where: { id: target.id },
          data: { friendCount: { decrement: 1 } },
        });
      }

      await tx.friendRequest.deleteMany({
        where: {
          OR: [
            { senderId: userId, receiverId: target.id },
            { senderId: target.id, receiverId: userId },
          ],
        },
      });
    });

    return { blocked: true };
  }

  async unblockUser(userId: string, username: string) {
    const target = await this.getTarget(username);
    const result = await this.prisma.block.deleteMany({
      where: { blockerId: userId, blockedId: target.id },
    });
    return { blocked: false, changed: result.count > 0 };
  }

  async reportUser(userId: string, username: string, dto: CreateReportDto) {
    const target = await this.getTarget(username);
    if (target.id === userId) {
      throw new BadRequestException('You cannot report yourself.');
    }

    const recent = await this.prisma.report.findFirst({
      where: {
        reporterId: userId,
        targetId: target.id,
        targetType: 'USER',
        createdAt: { gt: new Date(Date.now() - 10 * 60 * 1000) },
      },
      select: { id: true },
    });
    if (recent) {
      throw new ConflictException(
        'You already reported this account. Our team is reviewing it.',
      );
    }

    await this.prisma.report.create({
      data: {
        reporterId: userId,
        targetId: target.id,
        targetType: 'USER',
        reason: dto.reason,
        details: dto.details?.trim() || null,
      },
    });

    return { reported: true };
  }

  async listBlocked(userId: string) {
    const rows = await this.prisma.block.findMany({
      where: { blockerId: userId },
      select: { createdAt: true, blocked: { select: CARD_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.map((row) => ({ ...row.blocked, blockedAt: row.createdAt })),
    };
  }

  // ── Sessions & account ────────────────────────────────────────────────────

  async listSessions(userId: string) {
    return this.prisma.userSession.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        deviceName: true,
        deviceType: true,
        ipAddress: true,
        userAgent: true,
        lastActiveAt: true,
        createdAt: true,
        expiresAt: true,
      },
      orderBy: { lastActiveAt: 'desc' },
    });
  }

  async revokeSession(userId: string, sessionId: string) {
    const result = await this.prisma.userSession.deleteMany({
      where: { id: sessionId, userId },
    });
    if (result.count === 0) throw new NotFoundException('Session not found.');
    return { revoked: true };
  }

  async deleteAccount(userId: string, dto: DeleteAccountDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true },
    });
    if (!user) throw new NotFoundException('User not found.');

    if (user.passwordHash) {
      if (!dto.password) {
        throw new BadRequestException('Password is required to delete this account.');
      }
      const valid = await argon2.verify(user.passwordHash, dto.password);
      if (!valid) throw new UnauthorizedException('Incorrect password.');
    }

    await this.prisma.user.delete({ where: { id: userId } });
    return { deleted: true };
  }

  async exportAccount(userId: string) {
    const [account, posts, comments, messages, sessions, following, followers, friendRequests] =
      await Promise.all([
        this.prisma.user.findUnique({ where: { id: userId }, select: SELF_SELECT }),
        this.prisma.post.findMany({
          where: { authorId: userId },
          select: {
            id: true,
            type: true,
            caption: true,
            mediaUrls: true,
            visibility: true,
            likeCount: true,
            commentCount: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 1000,
        }),
        this.prisma.comment.findMany({
          where: { authorId: userId },
          select: { id: true, postId: true, content: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1000,
        }),
        this.prisma.message.findMany({
          where: { senderId: userId, isDeleted: false },
          select: { id: true, conversationId: true, type: true, content: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1000,
        }),
        this.prisma.userSession.findMany({
          where: { userId },
          select: {
            id: true,
            deviceName: true,
            deviceType: true,
            ipAddress: true,
            lastActiveAt: true,
            createdAt: true,
          },
        }),
        this.prisma.follow.findMany({
          where: { followerId: userId },
          select: { following: { select: CARD_SELECT } },
        }),
        this.prisma.follow.findMany({
          where: { followingId: userId },
          select: { follower: { select: CARD_SELECT } },
        }),
        this.prisma.friendRequest.findMany({
          where: { OR: [{ senderId: userId }, { receiverId: userId }] },
          select: { id: true, senderId: true, receiverId: true, status: true, createdAt: true },
        }),
      ]);

    if (!account) throw new NotFoundException('User not found.');

    return {
      exportedAt: new Date().toISOString(),
      account,
      posts,
      comments,
      messages,
      sessions,
      following: following.map((row) => row.following),
      followers: followers.map((row) => row.follower),
      friendRequests,
    };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async getTarget(username: string) {
    const target = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), isSuspended: false },
      select: {
        id: true,
        username: true,
        displayName: true,
        profileMode: true,
        allowFriendRequests: true,
      },
    });
    if (!target) throw new NotFoundException('User not found.');
    return target;
  }

  private async isFollowing(followerId: string, followingId: string) {
    const row = await this.prisma.follow.findUnique({
      where: { followerId_followingId: { followerId, followingId } },
      select: { followerId: true },
    });
    return Boolean(row);
  }

  private async areFriends(a: string, b: string) {
    const [aFollowsB, bFollowsA] = await Promise.all([
      this.isFollowing(a, b),
      this.isFollowing(b, a),
    ]);
    return aFollowsB && bFollowsA;
  }

  private async assertNotBlocked(viewerId: string, targetId: string) {
    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: viewerId, blockedId: targetId },
          { blockerId: targetId, blockedId: viewerId },
        ],
      },
      select: { blockerId: true },
    });
    if (block) throw new NotFoundException('User not found.');
  }

  private async assertCanViewGraph(
    targetId: string,
    viewerId: string | undefined,
    profileMode: string,
  ) {
    if (profileMode !== 'PRIVATE') return;
    if (!viewerId) throw new ForbiddenException('This account is private.');
    if (viewerId === targetId) return;
    const following = await this.isFollowing(viewerId, targetId);
    if (!following) throw new ForbiddenException('This account is private.');
  }

  private cleanSocialLinks(input: Record<string, string>): Prisma.InputJsonValue {
    const output: Record<string, string> = {};
    for (const [rawKey, rawValue] of Object.entries(input)) {
      const key = rawKey.toLowerCase().trim();
      if (!/^[a-z0-9_]{1,30}$/.test(key)) continue;
      if (typeof rawValue !== 'string') continue;
      const value = rawValue.trim();
      if (!/^https?:\/\//i.test(value) || value.length > 500) continue;
      output[key] = value;
      if (Object.keys(output).length >= 10) break;
    }
    return output;
  }
}
