export type ReelFilter = 'none' | 'warm' | 'cool' | 'mono' | 'vivid' | 'fade';

export interface ReelSegment {
  start: number;
  end: number;
}

export interface ReelOverlay {
  text: string;
  x: number;
  y: number;
  start: number;
  end: number;
  size: number;
  color: string;
  background: boolean;
  font: 'sans' | 'serif' | 'mono';
}

/** Immutable render instructions stored on a reel and consumed by the worker. */
export interface ReelEditSpec {
  segments: ReelSegment[];
  speed: number;
  filter: ReelFilter;
  crop: 'cover' | 'contain';
  overlays: ReelOverlay[];
  coverTime: number;
  keepOriginalAudio: boolean;
  musicVolume: number;
  voiceoverUrl: string | null;
  voiceoverStart: number;
}
