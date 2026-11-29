#!/usr/bin/env node
/**
 * Seed a few real demo reels without shipping binaries or licensed music.
 *
 * For each demo account this script:
 *   1. renders a short 9:16 gradient clip locally with FFmpeg,
 *   2. uploads it through the real media endpoint,
 *   3. creates a public reel with an edit spec and original audio,
 *   4. waits for the API worker to finish the HLS transcode.
 *
 * Requirements: the API, Postgres, S3-compatible storage and FFmpeg must be
 * running/configured. Run from nexus-api so `.env` is loaded:
 *
 *   npm run seed:reels
 *
 * Pass --force (or NEXUS_DEMO_FORCE=1) to create another set even when a
 * ready demo reel already exists.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API_PREFIX = process.env.API_PREFIX ?? 'v1';
const API = (
  process.env.NEXUS_API_URL ??
  `http://localhost:${process.env.PORT ?? 3001}/${API_PREFIX}`
).replace(/\/+$/, '');
const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const PASSWORD = process.env.NEXUS_SEED_PASSWORD ?? 'Nexus@12345';
const FORCE = process.argv.includes('--force') || process.env.NEXUS_DEMO_FORCE === '1';
const DEMO_TAG = 'nexus_demo';
const DURATION = 6;

const DEMOS = [
  {
    username: 'elena',
    filename: 'elena-golden-hour.mp4',
    colors: ['0x312e81', '0xdb2777', '0x0ea5e9'],
    frequency: 220,
    caption: 'Golden hour, rendered locally. A Nexus demo reel. #demo #goldenhour',
    tags: ['demo', 'goldenhour'],
    location: 'Berlin, Germany',
    filter: 'warm',
    overlay: 'Golden hour',
  },
  {
    username: 'aiko',
    filename: 'aiko-night-drive.mp4',
    colors: ['0x052e2b', '0x14b8a6', '0x6366f1'],
    frequency: 330,
    caption: 'Night drive gradient study. #demo #motion',
    tags: ['demo', 'motion'],
    location: 'Tokyo, Japan',
    filter: 'cool',
    overlay: 'Night drive',
  },
  {
    username: 'nexus',
    filename: 'nexus-studio-session.mp4',
    colors: ['0x1c1917', '0xf59e0b', '0xef4444'],
    frequency: 440,
    caption: 'Studio session: a tiny original-audio demo. #demo #nexus',
    tags: ['demo', 'nexus'],
    location: 'Remote',
    filter: 'vivid',
    overlay: 'Studio session',
  },
];

function fail(message) {
  throw new Error(message);
}

async function request(path, { method = 'GET', token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const detail = typeof data === 'string' ? data : JSON.stringify(data);
    fail(`${method} ${path} failed (HTTP ${response.status}): ${detail}`);
  }
  return data;
}

async function login(username) {
  const result = await request('/auth/login', {
    method: 'POST',
    body: { identifier: username, password: PASSWORD },
  });
  if (!result?.accessToken) {
    fail(`Login for @${username} did not return an access token.`);
  }
  return result.accessToken;
}

async function uploadVideo(token, filePath) {
  const { readFile } = await import('node:fs/promises');
  const buffer = await readFile(filePath);
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'video/mp4' }), 'demo.mp4');
  const result = await request('/media/video?folder=reels-source', {
    method: 'POST',
    token,
    form,
  });
  if (!result?.url) fail('Upload did not return a media URL.');
  return result.url;
}

function renderClip(demo, directory) {
  const output = join(directory, demo.filename);
  const [c0, c1, c2] = demo.colors;
  const args = [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `gradients=s=720x1280:c0=${c0}:c1=${c1}:c2=${c2}:nb_colors=3:speed=0.01:d=${DURATION}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${demo.frequency}:sample_rate=48000:duration=${DURATION}`,
    '-filter_complex',
    '[0:v]noise=alls=4:allf=t,format=yuv420p[v];[1:a]volume=0.08[a]',
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    String(DURATION),
    '-r',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '26',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    output,
  ];

  try {
    execFileSync(FFMPEG, args, { stdio: 'inherit' });
  } catch {
    fail(
      `FFmpeg could not render ${demo.filename}. Check FFMPEG_PATH or install FFmpeg and try again.`,
    );
  }

  const bytes = statSync(output).size;
  if (bytes < 10_000) fail(`Rendered clip ${demo.filename} looks empty (${bytes} bytes).`);
  return output;
}

async function createReel(token, demo, sourceUrl) {
  return request('/reels', {
    method: 'POST',
    token,
    body: {
      sourceUrl,
      durationSeconds: DURATION,
      width: 720,
      height: 1280,
      caption: demo.caption,
      visibility: 'PUBLIC',
      location: demo.location,
      tags: [DEMO_TAG, ...demo.tags],
      isDraft: false,
      edit: {
        segments: [{ start: 0, end: DURATION }],
        speed: 1,
        filter: demo.filter,
        crop: 'cover',
        overlays: [
          {
            text: demo.overlay,
            x: 0.5,
            y: 0.22,
            start: 0.6,
            end: DURATION - 0.6,
            size: 52,
            color: '#ffffff',
            background: true,
            font: 'sans',
          },
        ],
        coverTime: 1.5,
        keepOriginalAudio: true,
        musicVolume: 0.35,
        voiceoverStart: 0,
      },
    },
  });
}

async function waitForReady(token, reelId, label) {
  const deadline = Date.now() + 6 * 60 * 1000;
  let lastState = '';

  while (Date.now() < deadline) {
    const status = await request(`/reels/${reelId}/status`, { token });
    if (status.processingStatus !== lastState) {
      lastState = status.processingStatus;
      console.log(`  ${label}: ${lastState}`);
    }
    if (status.processingStatus === 'READY') return status;
    if (status.processingStatus === 'FAILED') {
      const detail = status.processingError ?? status.job?.error ?? 'unknown render error';
      fail(`${label} failed to transcode: ${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  fail(`${label} did not finish transcoding within 6 minutes (last state: ${lastState}).`);
}

async function main() {
  console.log(`Nexus demo reels → ${API}`);
  const health = await request('/health').catch(() => null);
  if (!health || health.status !== 'ok') {
    fail(
      `The API is not healthy at ${API}/health. Start Postgres, S3 and the API, then run this again.`,
    );
  }

  const directory = mkdtempSync(join(tmpdir(), 'nexus-demo-reels-'));
  const ready = [];

  try {
    for (const demo of DEMOS) {
      console.log(`\n@${demo.username}`);
      const token = await login(demo.username);

      if (!FORCE) {
        const existing = await request('/reels/mine?status=ready', { token });
        const demoReel = (existing.items ?? []).find(
          (item) => Array.isArray(item.tags) && item.tags.includes(DEMO_TAG),
        );
        if (demoReel) {
          console.log(`  already seeded: ${demoReel.id}`);
          ready.push({ username: demo.username, id: demoReel.id, hlsUrl: demoReel.hlsUrl });
          continue;
        }
      }

      console.log('  rendering clip…');
      const filePath = renderClip(demo, directory);

      console.log('  uploading source…');
      const sourceUrl = await uploadVideo(token, filePath);

      console.log('  creating reel…');
      const reel = await createReel(token, demo, sourceUrl);
      console.log(`  queued: ${reel.id}`);

      const status = await waitForReady(token, reel.id, `@${demo.username}`);
      if (!status.hlsUrl || !status.thumbnailUrl) {
        fail(`@${demo.username} is READY without an HLS playlist or poster.`);
      }
      console.log(`  ready: ${status.hlsUrl}`);
      ready.push({ username: demo.username, id: reel.id, hlsUrl: status.hlsUrl });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  console.log('\nDemo reels');
  for (const reel of ready) {
    console.log(`  @${reel.username.padEnd(8)} ${reel.id}`);
    console.log(`  ${' '.repeat(10)}${reel.hlsUrl ?? ''}`);
  }
  console.log(`\nOpen ${process.env.FRONTEND_URL ?? 'http://localhost:3000'}/reels`);
}

main().catch((error) => {
  console.error(`\nSeed failed: ${error.message}`);
  process.exitCode = 1;
});
