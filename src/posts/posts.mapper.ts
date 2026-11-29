import type { MediaItem } from '../media/media-validation.service';
import type { PostWithAuthor, RepostPreview } from './posts.selects';

export interface PostViewerState {
  liked: boolean;
  saved: boolean;
  reposted: boolean;
  isOwner: boolean;
}

export const EMPTY_VIEWER_STATE: PostViewerState = {
  liked: false,
  saved: false,
  reposted: false,
  isOwner: false,
};

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v', '.avi'];

function inferType(url: string): 'image' | 'video' {
  const path = url.split('?')[0].toLowerCase();
  return VIDEO_EXTENSIONS.some((extension) => path.endsWith(extension)) ? 'video' : 'image';
}

/**
 * Normalizes legacy `string[]` media and the current object shape into a
 * single representation. Rows written before Phase 2 keep working.
 */
export function normalizeMedia(raw: unknown): MediaItem[] {
  if (!Array.isArray(raw)) return [];
  const items: MediaItem[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim()) {
      items.push({ url: entry.trim(), type: inferType(entry) });
      continue;
    }
    if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      if (typeof record.url !== 'string' || !record.url.trim()) continue;
      const url = record.url.trim();
      const type = record.type === 'video' || record.type === 'image' ? record.type : inferType(url);
      const item: MediaItem = { url, type };
      if (typeof record.alt === 'string' && record.alt.trim()) item.alt = record.alt.trim();
      if (typeof record.width === 'number') item.width = record.width;
      if (typeof record.height === 'number') item.height = record.height;
      if (typeof record.durationSeconds === 'number') item.durationSeconds = record.durationSeconds;
      items.push(item);
    }
  }
  return items;
}

function count(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value) || 0;
  return 0;
}

function preview(post: RepostPreview) {
  const media = normalizeMedia(post.mediaUrls);
  return {
    id: post.id,
    type: post.type,
    caption: post.caption,
    media,
    mediaUrls: media.map((item) => item.url),
    thumbnailUrl: post.thumbnailUrl,
    musicId: post.musicId,
    visibility: post.visibility,
    author: post.author,
    likeCount: post.likeCount,
    commentCount: post.commentCount,
    shareCount: post.shareCount,
    saveCount: post.saveCount,
    repostCount: post.repostCount,
    viewCount: count(post.viewCount),
    durationSeconds: post.durationSeconds,
    hlsUrl: post.hlsUrl,
    processingStatus: post.processingStatus,
    audioTitle: post.audioTitle,
    audioArtist: post.audioArtist,
    createdAt: post.createdAt,
    publishedAt: post.publishedAt,
  };
}

export function toPostView(post: PostWithAuthor, viewer: PostViewerState, viewerId?: string) {
  const media = normalizeMedia(post.mediaUrls);
  const interactionId = post.repostOfId ?? post.id;
  return {
    id: post.id,
    authorId: post.authorId,
    author: post.author,
    type: post.type,
    caption: post.caption,
    media,
    mediaUrls: media.map((item) => item.url),
    thumbnailUrl: post.thumbnailUrl,
    musicId: post.musicId,
    visibility: post.visibility,
    isStory: post.isStory,
    storyExpiresAt: post.storyExpiresAt,
    location: post.location,
    tags: post.tags,
    hashtags: post.hashtags,
    viewCount: count(post.viewCount),
    likeCount: post.likeCount,
    commentCount: post.commentCount,
    shareCount: post.shareCount,
    saveCount: post.saveCount,
    repostCount: post.repostCount,
    durationSeconds: post.durationSeconds,
    isScheduled: post.isScheduled,
    scheduledAt: post.scheduledAt,
    publishedAt: post.publishedAt,
    editedAt: post.editedAt,
    isDraft: post.isDraft,
    aspectRatio: post.aspectRatio,
    hlsUrl: post.hlsUrl,
    processingStatus: post.processingStatus,
    processingError: viewer.isOwner ? post.processingError : null,
    editSpec: post.editSpec,
    audioTitle: post.audioTitle,
    audioArtist: post.audioArtist,
    watchTimeMs: count(post.watchTimeMs),
    groupId: post.groupId,
    group: post.group,
    remixOfId: post.remixOfId,
    remixOf: post.remixOf
      ? {
          id: post.remixOf.id,
          authorId: post.remixOf.authorId,
          caption: post.remixOf.caption,
          musicId: post.remixOf.musicId,
          audioTitle: post.remixOf.audioTitle,
          audioArtist: post.remixOf.audioArtist,
          media: normalizeMedia(post.remixOf.mediaUrls),
          thumbnailUrl: post.remixOf.thumbnailUrl,
          author: post.remixOf.author,
        }
      : null,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    isRepost: Boolean(post.repostOfId),
    repostOfId: post.repostOfId,
    repostOf: post.repostOf ? preview(post.repostOf) : null,
    interactionId,
    viewer: {
      ...viewer,
      isOriginalAuthor: Boolean(viewerId) && (post.repostOf?.authorId ?? post.authorId) === viewerId,
    },
  };
}
