import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type MediaKind = 'image' | 'video';

export interface MediaItem {
  url: string;
  type: MediaKind;
  width?: number;
  height?: number;
  durationSeconds?: number;
  alt?: string;
}

export interface MediaRules {
  /** Maximum number of items. Defaults to 10. */
  max?: number;
  /** Require at least one item. Defaults to false. */
  required?: boolean;
  /** Allow a video item. Defaults to true. */
  allowVideo?: boolean;
}

const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.m4v', '.avi'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and normalizes media attached to posts and stories.
 *
 * Every URL must live under the configured CDN/bucket prefix. Arbitrary
 * external URLs are rejected so posts cannot be used to inject tracking
 * pixels or hotlink third-party assets.
 */
@Injectable()
export class MediaValidationService {
  private readonly cdnBase: string;

  constructor(config: ConfigService) {
    this.cdnBase = (config.get<string>('CDN_BASE_URL') ?? '').replace(/\/+$/, '');
  }

  get prefix(): string {
    return this.cdnBase;
  }

  /** Validates any Nexus-owned asset URL without normalising its media type. */
  assertAssetUrl(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new BadRequestException('An asset URL is required.');
    }
    const url = raw.trim();
    if (url.length > 2048 || !this.isCdnUrl(url)) {
      throw new BadRequestException('Assets must be uploaded through Nexus before they can be attached.');
    }
    return url;
  }

  normalize(raw: unknown, rules: MediaRules = {}): MediaItem[] {
    const max = rules.max ?? 10;
    if (raw === undefined || raw === null) {
      if (rules.required) throw new BadRequestException('Media is required.');
      return [];
    }
    if (!Array.isArray(raw)) {
      throw new BadRequestException('Media must be an array.');
    }
    if (raw.length > max) {
      throw new BadRequestException(`A maximum of ${max} media item(s) is allowed.`);
    }
    if (rules.required && raw.length === 0) {
      throw new BadRequestException('Media is required.');
    }

    const items = raw.map((entry) => this.normalizeItem(entry));
    const videos = items.filter((item) => item.type === 'video');
    if (videos.length > 0) {
      if (rules.allowVideo === false) {
        throw new BadRequestException('Video is not allowed here.');
      }
      if (videos.length > 1 || items.length > 1) {
        throw new BadRequestException('A video post can contain exactly one video and no other media.');
      }
    }
    return items;
  }

  private normalizeItem(entry: unknown): MediaItem {
    const source = typeof entry === 'string' ? { url: entry } : entry;
    if (!isRecord(source)) {
      throw new BadRequestException('Each media item must be a URL or an object with a url.');
    }

    const rawUrl = source.url;
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
      throw new BadRequestException('Each media item needs a URL.');
    }
    const url = rawUrl.trim();
    if (url.length > 2048) {
      throw new BadRequestException('Media URL is too long.');
    }
    if (!this.isCdnUrl(url)) {
      throw new BadRequestException('Media must be uploaded through Nexus before it can be attached.');
    }

    const type = this.resolveType(source.type, url);
    const item: MediaItem = { url, type };

    if (source.alt !== undefined) {
      if (typeof source.alt !== 'string' || source.alt.length > 500) {
        throw new BadRequestException('Media alt text must be 500 characters or fewer.');
      }
      const alt = source.alt.trim();
      if (alt) item.alt = alt;
    }

    for (const key of ['width', 'height'] as const) {
      const value = source[key];
      if (value === undefined || value === null) continue;
      const numeric = Number(value);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 10000) {
        throw new BadRequestException(`Media ${key} must be an integer between 1 and 10000.`);
      }
      item[key] = numeric;
    }

    if (source.durationSeconds !== undefined && source.durationSeconds !== null) {
      const duration = Number(source.durationSeconds);
      if (!Number.isFinite(duration) || duration < 0 || duration > 3600) {
        throw new BadRequestException('Media duration must be between 0 and 3600 seconds.');
      }
      item.durationSeconds = Math.round(duration);
    }

    return item;
  }

  private isCdnUrl(url: string): boolean {
    if (!this.cdnBase) return false;
    if (!url.startsWith(`${this.cdnBase}/`)) return false;
    if (url.includes('..') || /[\s<>"']/.test(url)) return false;
    return true;
  }

  private resolveType(rawType: unknown, url: string): MediaKind {
    if (rawType !== undefined && rawType !== null) {
      if (rawType !== 'image' && rawType !== 'video') {
        throw new BadRequestException('Media type must be "image" or "video".');
      }
      return rawType;
    }
    const path = url.split('?')[0].toLowerCase();
    return VIDEO_EXTENSIONS.some((extension) => path.endsWith(extension)) ? 'video' : 'image';
  }
}
