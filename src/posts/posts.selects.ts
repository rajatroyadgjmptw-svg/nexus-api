import { Prisma } from '@prisma/client';

export const AUTHOR_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isVerified: true,
  isVip: true,
  isCreator: true,
  profileMode: true,
} satisfies Prisma.UserSelect;

/** Shallow post shape used for the original behind a repost. */
export const REPOST_PREVIEW_SELECT = {
  id: true,
  authorId: true,
  type: true,
  caption: true,
  mediaUrls: true,
  thumbnailUrl: true,
  musicId: true,
  visibility: true,
  isStory: true,
  storyExpiresAt: true,
  location: true,
  tags: true,
  hashtags: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  saveCount: true,
  repostCount: true,
  durationSeconds: true,
  isScheduled: true,
  scheduledAt: true,
  publishedAt: true,
  editedAt: true,
  isDraft: true,
  aspectRatio: true,
  hlsUrl: true,
  processingStatus: true,
  processingError: true,
  editSpec: true,
  audioTitle: true,
  audioArtist: true,
  watchTimeMs: true,
  groupId: true,
  createdAt: true,
  updatedAt: true,
  author: { select: AUTHOR_SELECT },
} satisfies Prisma.PostSelect;

export const POST_SELECT = {
  ...REPOST_PREVIEW_SELECT,
  group: { select: { id: true, slug: true, name: true } },
  remixOfId: true,
  remixOf: {
    select: {
      id: true,
      authorId: true,
      caption: true,
      musicId: true,
      audioTitle: true,
      audioArtist: true,
      mediaUrls: true,
      thumbnailUrl: true,
      author: { select: AUTHOR_SELECT },
    },
  },
  repostOfId: true,
  repostOf: { select: REPOST_PREVIEW_SELECT },
} satisfies Prisma.PostSelect;

export type PostWithAuthor = Prisma.PostGetPayload<{ select: typeof POST_SELECT }>;
export type RepostPreview = Prisma.PostGetPayload<{ select: typeof REPOST_PREVIEW_SELECT }>;

/** Fields needed to decide whether a viewer may see a post. */
export const POST_ACCESS_SELECT = {
  id: true,
  authorId: true,
  type: true,
  visibility: true,
  isDraft: true,
  isScheduled: true,
  scheduledAt: true,
  publishedAt: true,
  isStory: true,
  storyExpiresAt: true,
  repostOfId: true,
  groupId: true,
  processingStatus: true,
  thumbnailUrl: true,
  durationSeconds: true,
  audioTitle: true,
  audioArtist: true,
  author: {
    select: {
      id: true,
      username: true,
      displayName: true,
      profileMode: true,
      isSuspended: true,
    },
  },
} satisfies Prisma.PostSelect;

export type PostAccessRow = Prisma.PostGetPayload<{ select: typeof POST_ACCESS_SELECT }>;
