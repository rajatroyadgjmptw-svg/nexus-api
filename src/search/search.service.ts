import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PostsService } from '../posts/posts.service';
import { UsersService } from '../users/users.service';
import { POST_SELECT } from '../posts/posts.selects';
import { beforeCursor, decodeCursor, encodeCursor } from '../common/pagination/cursor';
import { SearchQueryDto, TagFeedQueryDto } from './dto/search-query.dto';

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
  owner: {
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      isVerified: true,
    },
  },
} satisfies Prisma.GroupSelect;

type GroupCard = Prisma.GroupGetPayload<{ select: typeof GROUP_CARD_SELECT }>;

function normalizeTag(value: string): string {
  return value.trim().replace(/^#/, '').toLowerCase().slice(0, 50);
}

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: PostsService,
    private readonly users: UsersService,
  ) {}

  async search(viewerId: string | undefined, dto: SearchQueryDto) {
    const query = (dto.q ?? '').trim().slice(0, 80);
    const type = dto.type ?? 'all';
    const limit = dto.limit ?? 12;

    const empty = {
      query,
      type,
      people: { items: [], total: 0 },
      posts: { items: [], total: 0 },
      tags: [] as Array<{ tag: string; count: number }>,
      groups: { items: [], total: 0 },
    };
    if (!query) return empty;

    if (viewerId) await this.record(viewerId, query);

    const perSection = type === 'all' ? Math.min(limit, 8) : limit;
    const [people, postsResult, tags, groups] = await Promise.all([
      type === 'all' || type === 'people'
        ? this.users.searchUsers(query, viewerId, perSection)
        : Promise.resolve({ items: [], total: 0 }),
      type === 'all' || type === 'posts'
        ? this.searchPosts(query, viewerId, perSection)
        : Promise.resolve({ items: [], total: 0 }),
      type === 'all' || type === 'tags'
        ? this.searchTags(query, perSection)
        : Promise.resolve([]),
      type === 'all' || type === 'groups'
        ? this.searchGroups(query, viewerId, perSection)
        : Promise.resolve({ items: [], total: 0 }),
    ]);

    return {
      query,
      type,
      people: { items: people.items, total: people.total },
      posts: { items: postsResult.items, total: postsResult.total },
      tags,
      groups: { items: groups.items, total: groups.total },
    };
  }

  async suggestions(viewerId: string | undefined, rawQuery?: string) {
    const query = (rawQuery ?? '').trim().slice(0, 80);

    if (!query) {
      const [tags, recent] = await Promise.all([
        this.trendingTags(6),
        viewerId ? this.recentSearches(viewerId, 6) : Promise.resolve([]),
      ]);
      return { query, people: [], tags, groups: [], recent };
    }

    const [people, tags, groups] = await Promise.all([
      this.users.searchUsers(query, viewerId, 5),
      this.searchTags(query, 5),
      this.searchGroups(query, viewerId, 4),
    ]);

    return {
      query,
      people: people.items,
      tags,
      groups: groups.items,
      recent: [] as string[],
    };
  }

  async trending(viewerId: string | undefined) {
    const [tags, queries, recent] = await Promise.all([
      this.trendingTags(10),
      this.trendingQueries(8),
      viewerId ? this.recentSearches(viewerId, 8) : Promise.resolve([]),
    ]);
    return { tags, queries, recent };
  }

  async tagFeed(tagRaw: string, viewerId: string | undefined, query: TagFeedQueryDto) {
    const tag = normalizeTag(tagRaw);
    if (!tag) return { tag, items: [], nextCursor: null, total: 0 };

    const limit = query.limit ?? 20;
    const cursor = decodeCursor(query.cursor);
    const blockedIds = await this.blockedIds(viewerId);
    const cursorWhere = beforeCursor('publishedAt', cursor);

    const where: Prisma.PostWhereInput = {
      isStory: false,
      isDraft: false,
      groupId: null,
      visibility: 'PUBLIC',
      publishedAt: { lte: new Date() },
      hashtags: { array_contains: [tag] },
      author: { isSuspended: false, profileMode: { not: 'PRIVATE' } },
      ...(blockedIds.length ? { authorId: { notIn: blockedIds } } : {}),
      ...(cursorWhere ?? {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        select: POST_SELECT,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
      }),
      this.prisma.post.count({ where }),
    ]);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      tag,
      items: await this.posts.decorateMany(page, viewerId),
      nextCursor:
        rows.length > limit && last?.publishedAt
          ? encodeCursor(last.publishedAt, last.id)
          : null,
      total,
    };
  }

  private async searchPosts(query: string, viewerId: string | undefined, limit: number) {
    const blockedIds = await this.blockedIds(viewerId);
    const where: Prisma.PostWhereInput = {
      isStory: false,
      isDraft: false,
      groupId: null,
      visibility: 'PUBLIC',
      publishedAt: { lte: new Date() },
      author: { isSuspended: false, profileMode: { not: 'PRIVATE' } },
      ...(blockedIds.length ? { authorId: { notIn: blockedIds } } : {}),
      OR: [
        { caption: { contains: query, mode: 'insensitive' } },
        { hashtags: { array_contains: [normalizeTag(query)] } },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        select: POST_SELECT,
        orderBy: [{ likeCount: 'desc' }, { publishedAt: 'desc' }],
        take: limit,
      }),
      this.prisma.post.count({ where }),
    ]);

    return { items: await this.posts.decorateMany(rows, viewerId), total };
  }

  private async searchGroups(query: string, viewerId: string | undefined, limit: number) {
    const where: Prisma.GroupWhereInput = {
      OR: [
        { name: { contains: query, mode: 'insensitive' } },
        { description: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.group.findMany({
        where,
        select: GROUP_CARD_SELECT,
        orderBy: [{ memberCount: 'desc' }, { createdAt: 'desc' }],
        take: limit,
      }),
      this.prisma.group.count({ where }),
    ]);

    return { items: await this.decorateGroups(rows, viewerId), total };
  }

  private async searchTags(query: string, limit: number) {
    return this.tagCounts(`%${query.replace(/^#/, '')}%`, null, limit);
  }

  private trendingTags(limit: number) {
    return this.tagCounts('%', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), limit);
  }

  private async tagCounts(pattern: string, since: Date | null, limit: number) {
    const sinceFilter = since ? Prisma.sql`AND p."publishedAt" >= ${since}` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Array<{ tag: string; count: number }>>(Prisma.sql`
      SELECT tag, COUNT(*)::int AS count
      FROM "posts" p
      CROSS JOIN LATERAL jsonb_array_elements_text(p.hashtags) AS tag
      WHERE p."isStory" = false
        AND p."isDraft" = false
        AND p."groupId" IS NULL
        AND p.visibility = 'PUBLIC'
        AND p."publishedAt" IS NOT NULL
        AND p."publishedAt" <= now()
        AND tag ILIKE ${pattern}
        ${sinceFilter}
      GROUP BY tag
      ORDER BY count DESC, tag ASC
      LIMIT ${limit}
    `);
    return rows.map((row) => ({ tag: row.tag, count: Number(row.count) }));
  }

  private async trendingQueries(limit: number) {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const rows = await this.prisma.searchQuery.groupBy({
      by: ['query'],
      where: { createdAt: { gte: since } },
      _count: { query: true },
      orderBy: { _count: { query: 'desc' } },
      take: limit,
    });
    return rows.map((row) => ({ query: row.query, count: row._count.query }));
  }

  private async recentSearches(userId: string, limit: number) {
    const rows = await this.prisma.searchQuery.findMany({
      where: { userId },
      select: { query: true },
      distinct: ['query'],
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((row) => row.query);
  }

  private async record(userId: string, query: string) {
    await this.prisma.searchQuery.create({ data: { userId, query } }).catch(() => undefined);
  }

  private async blockedIds(viewerId: string | undefined) {
    if (!viewerId) return [];
    const blocks = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
      select: { blockerId: true, blockedId: true },
    });
    return blocks.map((row) => (row.blockerId === viewerId ? row.blockedId : row.blockerId));
  }

  private async decorateGroups(groups: GroupCard[], viewerId: string | undefined) {
    if (!viewerId || groups.length === 0) {
      return groups.map((group) => ({ ...group, viewerRole: null as string | null }));
    }
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId: viewerId, groupId: { in: groups.map((group) => group.id) } },
      select: { groupId: true, role: true },
    });
    const roles = new Map(memberships.map((row) => [row.groupId, row.role]));
    return groups.map((group) => ({ ...group, viewerRole: roles.get(group.id) ?? null }));
  }
}
