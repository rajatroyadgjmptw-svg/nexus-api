import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AddListMemberDto, CreateListDto, ReplaceListMembersDto, UpdateListDto } from './dto/lists.dto';

const MAX_LISTS = 20;
const MAX_MEMBERS = 500;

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

const LIST_INCLUDE = {
  members: {
    orderBy: { addedAt: 'asc' },
    select: { addedAt: true, user: { select: MEMBER_SELECT } },
  },
} satisfies Prisma.UserListInclude;

type ListWithMembers = Prisma.UserListGetPayload<{ include: typeof LIST_INCLUDE }>;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class ListsService {
  constructor(private readonly prisma: PrismaService) {}

  async listMine(userId: string) {
    const lists = await this.prisma.userList.findMany({
      where: { ownerId: userId },
      include: LIST_INCLUDE,
      orderBy: [{ isCloseFriends: 'desc' }, { createdAt: 'desc' }],
    });
    return { items: lists.map((list) => this.toView(list)) };
  }

  async get(userId: string, listId: string) {
    const list = await this.prisma.userList.findFirst({
      where: { id: listId, ownerId: userId },
      include: LIST_INCLUDE,
    });
    if (!list) throw new NotFoundException('List not found.');
    return this.toView(list);
  }

  async getCloseFriends(userId: string) {
    const list = await this.prisma.userList.findFirst({
      where: { ownerId: userId, isCloseFriends: true },
      include: LIST_INCLUDE,
    });
    return list ? this.toView(list) : null;
  }

  async create(userId: string, dto: CreateListDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Give the list a name.');

    const count = await this.prisma.userList.count({ where: { ownerId: userId } });
    if (count >= MAX_LISTS) {
      throw new BadRequestException(`You can keep up to ${MAX_LISTS} lists.`);
    }
    if (dto.isCloseFriends) await this.assertNoCloseFriendsList(userId);

    try {
      const list = await this.prisma.userList.create({
        data: {
          ownerId: userId,
          name,
          description: dto.description?.trim() || null,
          isCloseFriends: Boolean(dto.isCloseFriends),
        },
        include: LIST_INCLUDE,
      });
      return this.toView(list);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('You already have a list with that name.');
      throw error;
    }
  }

  async update(userId: string, listId: string, dto: UpdateListDto) {
    const existing = await this.assertOwner(userId, listId);

    if (dto.isCloseFriends === true && !existing.isCloseFriends) {
      await this.assertNoCloseFriendsList(userId);
    }

    try {
      const list = await this.prisma.userList.update({
        where: { id: listId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description.trim() || null } : {}),
          ...(dto.isCloseFriends !== undefined ? { isCloseFriends: dto.isCloseFriends } : {}),
        },
        include: LIST_INCLUDE,
      });
      return this.toView(list);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('You already have a list with that name.');
      }
      throw error;
    }
  }

  async remove(userId: string, listId: string) {
    await this.assertOwner(userId, listId);
    await this.prisma.userList.delete({ where: { id: listId } });
    return { deleted: true, id: listId };
  }

  async addMember(userId: string, listId: string, dto: AddListMemberDto) {
    const list = await this.assertOwner(userId, listId);
    const target = await this.resolveUser(dto);
    await this.assertCanAdd(userId, list.isCloseFriends, target.id);

    if (list.memberCount >= MAX_MEMBERS) {
      throw new BadRequestException(`A list can hold up to ${MAX_MEMBERS} people.`);
    }

    let added = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.userListMember.create({ data: { listId, userId: target.id } });
        await tx.userList.update({
          where: { id: listId },
          data: { memberCount: { increment: 1 } },
        });
      });
      added = true;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }

    return {
      added,
      member: { ...target, addedAt: new Date().toISOString() },
      memberCount: await this.memberCount(listId),
    };
  }

  async replaceMembers(userId: string, listId: string, dto: ReplaceListMembersDto) {
    const list = await this.assertOwner(userId, listId);
    const ids = [...new Set(dto.userIds.filter(Boolean))];
    if (ids.length > MAX_MEMBERS) {
      throw new BadRequestException(`A list can hold up to ${MAX_MEMBERS} people.`);
    }
    if (ids.includes(userId)) throw new BadRequestException('You cannot add yourself to a list.');

    const users = await this.prisma.user.findMany({
      where: { id: { in: ids }, isSuspended: false },
      select: { id: true },
    });
    if (users.length !== ids.length) throw new NotFoundException('One or more accounts were not found.');

    if (list.isCloseFriends) {
      const following = await this.prisma.follow.findMany({
        where: { followerId: userId, followingId: { in: ids } },
        select: { followingId: true },
      });
      if (following.length !== ids.length) {
        throw new BadRequestException('Close friends must be accounts you follow.');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.userListMember.deleteMany({ where: { listId } });
      if (ids.length > 0) {
        await tx.userListMember.createMany({
          data: ids.map((memberId) => ({ listId, userId: memberId })),
          skipDuplicates: true,
        });
      }
      await tx.userList.update({ where: { id: listId }, data: { memberCount: ids.length } });
    });

    return this.get(userId, listId);
  }

  async removeMember(userId: string, listId: string, memberId: string) {
    await this.assertOwner(userId, listId);
    const result = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.userListMember.deleteMany({ where: { listId, userId: memberId } });
      if (removed.count > 0) {
        await tx.userList.updateMany({
          where: { id: listId, memberCount: { gt: 0 } },
          data: { memberCount: { decrement: 1 } },
        });
      }
      return removed.count;
    });
    return { removed: result > 0, memberCount: await this.memberCount(listId) };
  }

  private async assertOwner(userId: string, listId: string) {
    const list = await this.prisma.userList.findUnique({
      where: { id: listId },
      select: { id: true, ownerId: true, isCloseFriends: true, memberCount: true },
    });
    if (!list) throw new NotFoundException('List not found.');
    if (list.ownerId !== userId) throw new ForbiddenException('This list belongs to another account.');
    return list;
  }

  private async assertNoCloseFriendsList(userId: string) {
    const existing = await this.prisma.userList.findFirst({
      where: { ownerId: userId, isCloseFriends: true },
      select: { id: true },
    });
    if (existing) throw new ConflictException('You already have a close friends list.');
  }

  private async resolveUser(dto: AddListMemberDto) {
    if (!dto.userId && !dto.username) {
      throw new BadRequestException('Provide a userId or username.');
    }
    const user = await this.prisma.user.findFirst({
      where: dto.userId
        ? { id: dto.userId, isSuspended: false }
        : { username: dto.username!.toLowerCase(), isSuspended: false },
      select: MEMBER_SELECT,
    });
    if (!user) throw new NotFoundException('Account not found.');
    return user;
  }

  private async assertCanAdd(ownerId: string, isCloseFriends: boolean, memberId: string) {
    if (memberId === ownerId) throw new BadRequestException('You cannot add yourself to a list.');

    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: ownerId, blockedId: memberId },
          { blockerId: memberId, blockedId: ownerId },
        ],
      },
      select: { blockerId: true },
    });
    if (block) throw new BadRequestException('You cannot add a blocked account.');

    if (isCloseFriends) {
      const following = await this.prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: ownerId, followingId: memberId } },
        select: { followerId: true },
      });
      if (!following) {
        throw new BadRequestException('Close friends must be accounts you follow.');
      }
    }
  }

  private async memberCount(listId: string) {
    return this.prisma.userListMember.count({ where: { listId } });
  }

  private toView(list: ListWithMembers) {
    return {
      id: list.id,
      name: list.name,
      description: list.description,
      isCloseFriends: list.isCloseFriends,
      memberCount: list.memberCount,
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
      members: list.members.map((member) => ({
        ...member.user,
        addedAt: member.addedAt,
      })),
    };
  }
}
