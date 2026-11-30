import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { POST_ACCESS_SELECT, PostAccessRow } from './posts.selects';

export interface RelationshipState {
  blocked: boolean;
  following: boolean;
  followedBy: boolean;
  closeFriend: boolean;
}

const NO_RELATIONSHIP: RelationshipState = {
  blocked: false,
  following: false,
  followedBy: false,
  closeFriend: false,
};

@Injectable()
export class PostAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async relationships(viewerId: string | undefined, authorId: string): Promise<RelationshipState> {
    if (!viewerId || viewerId === authorId) return NO_RELATIONSHIP;

    const [block, following, followedBy, closeFriend] = await Promise.all([
      this.prisma.block.findFirst({
        where: {
          OR: [
            { blockerId: viewerId, blockedId: authorId },
            { blockerId: authorId, blockedId: viewerId },
          ],
        },
        select: { blockerId: true },
      }),
      this.prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: viewerId, followingId: authorId } },
        select: { followerId: true },
      }),
      this.prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: authorId, followingId: viewerId } },
        select: { followerId: true },
      }),
      this.prisma.userListMember.findFirst({
        where: {
          userId: viewerId,
          list: { ownerId: authorId, isCloseFriends: true },
        },
        select: { listId: true },
      }),
    ]);

    return {
      blocked: Boolean(block),
      following: Boolean(following),
      followedBy: Boolean(followedBy),
      closeFriend: Boolean(closeFriend),
    };
  }

  /** Group membership gates every group-scoped post, regardless of visibility. */
  async isGroupMember(groupId: string, userId: string | undefined): Promise<boolean> {
    if (!userId) return false;
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      select: { userId: true },
    });
    return Boolean(member);
  }

  /**
   * Single source of truth for post visibility. Blocks and private profiles
   * are treated as not-found so content existence never leaks.
   */
  canView(
    post: PostAccessRow,
    viewerId: string | undefined,
    rel: RelationshipState,
    groupMember = false,
  ): boolean {
    if (post.author.isSuspended) return false;
    if (viewerId === post.authorId) return true;
    if (rel.blocked) return false;

    const now = new Date();
    if (post.isDraft) return false;
    if (!post.publishedAt || post.publishedAt > now) return false;
    if (post.type === 'REEL' && post.processingStatus !== 'READY') return false;
    if (post.isStory && post.storyExpiresAt && post.storyExpiresAt <= now) return false;

    // Community posts never leave their community, even at PUBLIC visibility.
    // Membership wins over profile privacy: private accounts still post inside
    // groups, and every member is entitled to see those posts.
    if (post.groupId) return groupMember;

    if (post.author.profileMode === 'PRIVATE' && !rel.following) return false;

    switch (post.visibility) {
      case 'PUBLIC':
        return true;
      case 'FOLLOWERS':
        return rel.following;
      case 'FRIENDS':
        return rel.following && rel.followedBy;
      case 'CLOSE_FRIENDS':
        return rel.closeFriend;
      case 'PRIVATE':
      default:
        return false;
    }
  }

  async getPostForViewer(postId: string, viewerId?: string): Promise<PostAccessRow> {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: POST_ACCESS_SELECT,
    });
    if (!post) throw new NotFoundException('Post not found.');

    const [rel, groupMember] = await Promise.all([
      this.relationships(viewerId, post.authorId),
      post.groupId ? this.isGroupMember(post.groupId, viewerId) : Promise.resolve(false),
    ]);
    if (!this.canView(post, viewerId, rel, groupMember)) {
      throw new NotFoundException('Post not found.');
    }
    return post;
  }

  /** Resolves a repost to the original post and checks access to both rows. */
  async getInteractionTarget(postId: string, viewerId: string): Promise<PostAccessRow> {
    const post = await this.getPostForViewer(postId, viewerId);
    if (!post.repostOfId) return post;
    return this.getPostForViewer(post.repostOfId, viewerId);
  }

  async assertUserContent(username: string, viewerId?: string) {
    const user = await this.prisma.user.findFirst({
      where: { username: username.toLowerCase(), isSuspended: false },
      select: { id: true, username: true, profileMode: true },
    });
    if (!user) throw new NotFoundException('User not found.');

    const relationship = await this.relationships(viewerId, user.id);
    if (relationship.blocked) throw new NotFoundException('User not found.');
    if (user.profileMode === 'PRIVATE' && viewerId !== user.id && !relationship.following) {
      throw new ForbiddenException('This account is private.');
    }
    return { ...user, relationship };
  }

  async assertPostAuthor(postId: string, userId: string) {
    const post = await this.prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        authorId: true,
        publishedAt: true,
        isDraft: true,
        isScheduled: true,
        isStory: true,
        repostOfId: true,
        type: true,
        caption: true,
        mediaUrls: true,
        musicId: true,
        audioTitle: true,
        audioArtist: true,
        groupId: true,
      },
    });
    if (!post) throw new NotFoundException('Post not found.');
    if (post.authorId !== userId) {
      throw new ForbiddenException('You can only modify your own posts.');
    }
    return post;
  }
}
