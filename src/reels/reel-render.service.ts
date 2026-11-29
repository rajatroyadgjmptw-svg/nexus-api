import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MediaService } from '../media/media.service';
import { ReelEditSpec, ReelFilter, ReelOverlay, ReelSegment } from './reel.types';

interface ProbeResult {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface ReelRenderInput {
  postId: string;
  sourceUrl: string;
  edit: ReelEditSpec;
  musicStreamUrl: string | null;
  voiceoverUrl: string | null;
  remixSourceUrl: string | null;
}

export interface ReelRenderResult {
  hlsUrl: string;
  thumbnailUrl: string;
  durationSeconds: number;
}

const MAX_RENDER_SECONDS = 180;
const RENDITIONS = [
  { name: '720p', width: 720, height: 1280, crf: 22, bandwidth: 2_800_000 },
  { name: '540p', width: 540, height: 960, crf: 24, bandwidth: 1_600_000 },
] as const;

@Injectable()
export class ReelRenderService {
  private readonly logger = new Logger(ReelRenderService.name);
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  private readonly fontPath: string;

  constructor(
    private readonly config: ConfigService,
    private readonly media: MediaService,
  ) {
    this.ffmpeg = config.get<string>('FFMPEG_PATH', 'ffmpeg');
    this.ffprobe = config.get<string>('FFPROBE_PATH', 'ffprobe');
    this.fontPath = this.resolveFont(config.get<string>('REEL_FONT_PATH'));
  }

  async render(input: ReelRenderInput): Promise<ReelRenderResult> {
    const workDir = join(tmpdir(), 'nexus-reels', input.postId);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });

    try {
      const sourcePath = join(workDir, `source${this.extension(input.sourceUrl, '.mp4')}`);
      await this.download(input.sourceUrl, sourcePath);
      const probe = await this.probe(sourcePath);
      if (!probe.width || !probe.height) {
        throw new Error('The uploaded file has no video stream.');
      }

      const edit = this.clampEdit(input.edit, probe.duration);
      const outputDuration = this.outputDuration(edit);

      const musicPath = input.musicStreamUrl
        ? join(workDir, `music${this.extension(input.musicStreamUrl, '.m4a')}`)
        : null;
      if (musicPath && input.musicStreamUrl) {
        await this.download(input.musicStreamUrl, musicPath);
      }

      const voicePath = input.voiceoverUrl
        ? join(workDir, `voice${this.extension(input.voiceoverUrl, '.webm')}`)
        : null;
      if (voicePath && input.voiceoverUrl) {
        await this.download(input.voiceoverUrl, voicePath);
      }

      const remixPath = input.remixSourceUrl
        ? join(workDir, `remix${this.extension(input.remixSourceUrl, '.mp4')}`)
        : null;
      if (remixPath && input.remixSourceUrl) {
        await this.download(input.remixSourceUrl, remixPath);
      }

      const remixProbe = remixPath ? await this.probe(remixPath) : null;
      await this.writeOverlayFiles(workDir, edit.overlays);

      for (const rendition of RENDITIONS) {
        const dir = join(workDir, rendition.name);
        await mkdir(dir, { recursive: true });
        const args = this.buildArgs({
          workDir,
          rendition,
          edit,
          outputDuration,
          sourceHasAudio: probe.hasAudio,
          musicPath,
          voicePath,
          remixPath,
          remixHasAudio: Boolean(remixProbe?.hasAudio),
        });
        await this.run(this.ffmpeg, args, workDir, 10 * 60 * 1000);
        this.logger.log(`Rendered ${rendition.name} for reel ${input.postId}`);
      }

      await this.renderPoster(workDir, sourcePath, edit, probe);
      await writeFile(join(workDir, 'master.m3u8'), this.masterPlaylist(), 'utf8');

      const prefix = `reels/${input.postId}`;
      await this.uploadTree(workDir, prefix);
      const hlsUrl = `${this.media.publicPrefix}/${prefix}/master.m3u8`;
      const thumbnailUrl = `${this.media.publicPrefix}/${prefix}/poster.jpg`;

      return {
        hlsUrl,
        thumbnailUrl,
        durationSeconds: Math.max(1, Math.round(outputDuration)),
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ── FFmpeg graph ──────────────────────────────────────────────────────────

  private buildArgs(options: {
    workDir: string;
    rendition: (typeof RENDITIONS)[number];
    edit: ReelEditSpec;
    outputDuration: number;
    sourceHasAudio: boolean;
    musicPath: string | null;
    voicePath: string | null;
    remixPath: string | null;
    remixHasAudio: boolean;
  }): string[] {
    const {
      rendition,
      edit,
      outputDuration,
      sourceHasAudio,
      musicPath,
      voicePath,
      remixPath,
      remixHasAudio,
    } = options;

    const args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-i',
      this.sourceFileName(options.workDir),
    ];

    let nextInput = 1;
    let musicIndex: number | null = null;
    let voiceIndex: number | null = null;
    let remixIndex: number | null = null;

    if (musicPath) {
      musicIndex = nextInput++;
      args.push('-stream_loop', '-1', '-i', basename(musicPath));
    }
    if (voicePath) {
      voiceIndex = nextInput++;
      args.push('-i', basename(voicePath));
    }
    if (remixPath) {
      remixIndex = nextInput++;
      args.push('-i', basename(remixPath));
    }

    const videoFilters: string[] = [];
    const segments = edit.segments;
    if (segments.length === 1) {
      const segment = segments[0];
      videoFilters.push(
        `[0:v]trim=start=${this.num(segment.start)}:end=${this.num(segment.end)},setpts=PTS-STARTPTS[vbase]`,
      );
    } else {
      segments.forEach((segment, index) => {
        videoFilters.push(
          `[0:v]trim=start=${this.num(segment.start)}:end=${this.num(segment.end)},setpts=PTS-STARTPTS[v${index}]`,
        );
      });
      const labels = segments.map((_, index) => `[v${index}]`).join('');
      videoFilters.push(`${labels}concat=n=${segments.length}:v=1:a=0[vbase]`);
    }

    const fit = this.fitFilter(rendition.width, rendition.height, edit.crop);
    const eq = this.eqFilter(edit.filter);
    const chain = [`[vbase]${fit}`];
    if (eq) chain.push(eq);
    chain.push('fps=30', `setpts=PTS/${this.num(edit.speed)}`);
    videoFilters.push(`${chain.join(',')}[vscaled]`);

    let videoLabel = 'vscaled';
    if (edit.overlays.length > 0) {
      edit.overlays.forEach((overlay, index) => {
        const source = index === 0 ? `[${videoLabel}]` : `[vtext${index - 1}]`;
        const output = `vtext${index}`;
        videoFilters.push(
          `${source}${this.drawtext(overlay, index, rendition.width, edit.speed)}[${output}]`,
        );
        videoLabel = output;
      });
    }
    videoFilters.push(`[${videoLabel}]null[vout]`);

    const audioFilters: string[] = [];
    const audioLabels: string[] = [];
    const speed = this.num(edit.speed);

    if (sourceHasAudio && edit.keepOriginalAudio) {
      if (segments.length === 1) {
        const segment = segments[0];
        audioFilters.push(
          `[0:a]atrim=start=${this.num(segment.start)}:end=${this.num(segment.end)},asetpts=PTS-STARTPTS,atempo=${speed},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]`,
        );
      } else {
        segments.forEach((segment, index) => {
          audioFilters.push(
            `[0:a]atrim=start=${this.num(segment.start)}:end=${this.num(segment.end)},asetpts=PTS-STARTPTS[a${index}]`,
          );
        });
        const labels = segments.map((_, index) => `[a${index}]`).join('');
        audioFilters.push(
          `${labels}concat=n=${segments.length}:v=0:a=1,atempo=${speed},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]`,
        );
      }
      audioLabels.push('[a0]');
    }

    if (remixPath && remixHasAudio && remixIndex !== null) {
      audioFilters.push(
        `[${remixIndex}:a]atrim=0:${this.num(outputDuration)},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[aremix]`,
      );
      audioLabels.push('[aremix]');
    }

    if (musicPath && musicIndex !== null) {
      audioFilters.push(
        `[${musicIndex}:a]volume=${this.num(edit.musicVolume)},atrim=0:${this.num(outputDuration)},aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[amusic]`,
      );
      audioLabels.push('[amusic]');
    }

    if (voicePath && voiceIndex !== null) {
      const delay = Math.round(edit.voiceoverStart * 1000);
      audioFilters.push(
        `[${voiceIndex}:a]adelay=${delay}:all=1,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[avoice]`,
      );
      audioLabels.push('[avoice]');
    }

    if (audioLabels.length === 0) {      const silenceIndex = nextInput;
      args.push(
        '-f',
        'lavfi',
        '-t',
        this.num(outputDuration),
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
      );
      audioFilters.push(
        `[${silenceIndex}:a]atrim=0:${this.num(outputDuration)},alimiter=limit=0.95[aout]`,
      );
    } else if (audioLabels.length === 1) {
      audioFilters.push(
        `${audioLabels[0]}apad=whole_dur=${this.num(outputDuration)},atrim=0:${this.num(outputDuration)},alimiter=limit=0.95[aout]`,
      );
    } else {
      audioFilters.push(
        `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0,apad=whole_dur=${this.num(outputDuration)},atrim=0:${this.num(outputDuration)},alimiter=limit=0.95[aout]`,
      );
    }

    const filter = [...videoFilters, ...audioFilters].join(';');
    args.push(
      '-filter_complex',
      filter,
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-t',
      this.num(outputDuration),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      String(rendition.crf),
      '-profile:v',
      'main',
      '-level',
      '4.0',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-g',
      '60',
      '-keyint_min',
      '60',
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'vod',
      '-hls_flags',
      'independent_segments',
      '-hls_segment_filename',
      `${rendition.name}/seg_%03d.ts`,
      `${rendition.name}/index.m3u8`,
    );
    return args;
  }

  private async renderPoster(
    workDir: string,
    sourcePath: string,
    edit: ReelEditSpec,
    probe: ProbeResult,
  ) {
    const cover = Math.min(Math.max(edit.coverTime, 0), Math.max(0, probe.duration - 0.1));
    const args = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-ss',
      this.num(cover),
      '-i',
      basename(sourcePath),
      '-frames:v',
      '1',
      '-vf',
      `${this.fitFilter(720, 1280, edit.crop)}${this.eqFilter(edit.filter) ? `,${this.eqFilter(edit.filter)}` : ''}`,
      '-q:v',
      '3',
      'poster.jpg',
    ];
    await this.run(this.ffmpeg, args, workDir, 120_000);
  }

  // ── Upload / download / probe ─────────────────────────────────────────────

  private async uploadTree(workDir: string, prefix: string) {
    const files = await this.walk(workDir);
    for (const file of files) {
      const relative = file.slice(workDir.length + 1).replaceAll('\\', '/');
      const body = await readFile(file);
      const contentType = relative.endsWith('.m3u8')
        ? 'application/vnd.apple.mpegurl'
        : relative.endsWith('.ts')
          ? 'video/mp2t'
          : relative.endsWith('.jpg')
            ? 'image/jpeg'
            : 'application/octet-stream';
      const cacheControl = relative.endsWith('.m3u8')
        ? 'public, max-age=60'
        : 'public, max-age=31536000, immutable';
      await this.media.uploadBuffer(body, `${prefix}/${relative}`, contentType, cacheControl);
    }
  }

  private async walk(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) files.push(...(await this.walk(full)));
      else files.push(full);
    }
    return files;
  }

  private async download(url: string, destination: string) {
    if (!url.startsWith(`${this.media.publicPrefix}/`)) {
      throw new Error('Refusing to download a non-Nexus asset.');
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!response.ok || !response.body) {
      throw new Error(`Asset download failed with ${response.status}.`);
    }
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      createWriteStream(destination),
    );
  }

  private probe(file: string): Promise<ProbeResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        this.ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
        { windowsHide: true },
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data) => {
        stdout += data.toString();
      });
      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`ffprobe exited ${code}: ${stderr.slice(-1000)}`));
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as {
            format?: { duration?: string };
            streams?: Array<{
              codec_type?: string;
              width?: number;
              height?: number;
              duration?: string;
            }>;
          };
          const streams = parsed.streams ?? [];
          const video = streams.find((stream) => stream.codec_type === 'video');
          const duration = Number(parsed.format?.duration ?? video?.duration ?? 0);
          resolve({
            duration: Number.isFinite(duration) ? duration : 0,
            width: Number(video?.width ?? 0),
            height: Number(video?.height ?? 0),
            hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
          });
        } catch {
          reject(new Error('Could not read the uploaded video metadata.'));
        }
      });
    });
  }

  private run(command: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, windowsHide: true });
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Video processing timed out.'));
      }, timeoutMs);
      timer.unref();
      child.stderr.on('data', (data) => {
        stderr += data.toString();
        if (stderr.length > 30_000) stderr = stderr.slice(-30_000);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-2000)}`));
      });
    });
  }

  // ── Spec helpers ──────────────────────────────────────────────────────────

  private clampEdit(edit: ReelEditSpec, duration: number): ReelEditSpec {
    const safeDuration = Math.max(0.5, Math.min(duration || MAX_RENDER_SECONDS, MAX_RENDER_SECONDS));
    const segments: ReelSegment[] = [];
    let total = 0;
    for (const segment of edit.segments) {
      if (total >= MAX_RENDER_SECONDS * edit.speed) break;
      const start = Math.min(Math.max(0, segment.start), Math.max(0, safeDuration - 0.1));
      const end = Math.min(Math.max(start + 0.1, segment.end), safeDuration);
      if (end - start < 0.1) continue;
      segments.push({ start, end });
      total += end - start;
    }
    if (segments.length === 0) segments.push({ start: 0, end: Math.min(safeDuration, 30) });

    const sourceLength = segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
    return {
      ...edit,
      segments,
      overlays: edit.overlays.map((overlay) => {
        const start = Math.min(Math.max(overlay.start, 0), Math.max(0, sourceLength - 0.1));
        const end = Math.min(Math.max(overlay.end, start + 0.1), sourceLength);
        return { ...overlay, start, end };
      }),
      coverTime: Math.min(Math.max(edit.coverTime, 0), safeDuration),
    };
  }

  private outputDuration(edit: ReelEditSpec): number {
    const sourceLength = edit.segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
    return Math.max(0.5, Math.min(sourceLength / edit.speed, MAX_RENDER_SECONDS));
  }

  private drawtext(overlay: ReelOverlay, index: number, width: number, speed: number): string {
    const size = Math.max(10, Math.round((overlay.size * width) / 1080));
    const border = Math.max(4, Math.round(size * 0.28));
    const color = overlay.color.replace('#', '0x');
    const options = [
      `fontfile='${this.escapePath(this.fontPath)}'`,
      `textfile='overlay-${index}.txt'`,
      `fontcolor=${color}`,
      `fontsize=${size}`,
      `expansion=none`,
      `x=(w-text_w)*${this.num(overlay.x)}`,
      `y=(h-text_h)*${this.num(overlay.y)}`,
      `enable='between(t,${this.num(overlay.start / speed)},${this.num(overlay.end / speed)})'`,
    ];
    if (overlay.background) {
      options.push('box=1', 'boxcolor=black@0.45', `boxborderw=${border}`);
    }
    return `drawtext=${options.join(':')}`;
  }

  private fitFilter(width: number, height: number, crop: 'cover' | 'contain'): string {
    if (crop === 'contain') {
      return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
    }
    return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  }

  private eqFilter(filter: ReelFilter): string {
    switch (filter) {
      case 'warm':
        return 'eq=contrast=1.05:saturation=1.25:brightness=0.02:gamma_r=1.05:gamma_b=0.95';
      case 'cool':
        return 'eq=contrast=1.05:saturation=1.05:brightness=-0.01:gamma_b=1.08';
      case 'mono':
        return 'hue=s=0,eq=contrast=1.1';
      case 'vivid':
        return 'eq=contrast=1.12:saturation=1.35';
      case 'fade':
        return 'eq=contrast=0.92:saturation=0.85:brightness=0.03';
      default:
        return '';
    }
  }

  private masterPlaylist(): string {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3'];
    for (const rendition of RENDITIONS) {
      lines.push(
        `#EXT-X-STREAM-INF:BANDWIDTH=${rendition.bandwidth},RESOLUTION=${rendition.width}x${rendition.height},CODECS="avc1.4d401f,mp4a.40.2"`,
        `${rendition.name}/index.m3u8`,
      );
    }
    return `${lines.join('\n')}\n`;
  }

  private async writeOverlayFiles(workDir: string, overlays: ReelOverlay[]) {
    await Promise.all(
      overlays.map((overlay, index) =>
        writeFile(join(workDir, `overlay-${index}.txt`), overlay.text.replaceAll('\0', ''), 'utf8'),
      ),
    );
  }

  private sourceFileName(workDir: string): string {
    const source = join(workDir, 'source.mp4');
    if (existsSync(source)) return 'source.mp4';
    for (const ext of ['.webm', '.mov', '.m4v', '.avi', '.mkv']) {
      if (existsSync(join(workDir, `source${ext}`))) return `source${ext}`;
    }
    return 'source.mp4';
  }

  private resolveFont(configured?: string): string {
    if (configured && existsSync(configured)) return configured;
    const candidates =
      process.platform === 'win32'
        ? ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/segoeui.ttf']
        : [
            '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
          ];
    return candidates.find((candidate) => existsSync(candidate)) ?? configured ?? candidates[0];
  }

  private escapePath(path: string): string {
    return path.replaceAll('\\', '/').replaceAll(':', '\\:').replaceAll("'", "\\'");
  }

  private num(value: number): string {
    return Number(value.toFixed(3)).toString();
  }

  private extension(url: string, fallback: string): string {
    try {
      const ext = extname(new URL(url).pathname).toLowerCase();
      if (/^\.[a-z0-9]{2,5}$/.test(ext)) return ext;
    } catch {
      // Fall through to the safe default.
    }
    return fallback;
  }
}
