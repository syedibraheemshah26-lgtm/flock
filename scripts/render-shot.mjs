#!/usr/bin/env node
// Render one studio shot (a single HTML file) to an MP4.
// Used by .github/workflows/render.yml, and usable on a machine that has
// Playwright and ffmpeg.
//
//   node scripts/render-shot.mjs --shot renders/in/x.html --out renders/out/x.mp4 \
//     --fps 30 --seconds 8 --width 1920 --height 1080
//
// The page clock is faked, so the result is the same on every run. CSS
// animations are seeked to each frame. A shot that paints on a canvas can
// define window.__flockSeek(ms) to draw the frame for a given time.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

function args(list) {
  const out = {};
  for (let i = 0; i < list.length; i += 1) {
    const key = list[i];
    if (!key.startsWith('--')) continue;
    const next = list[i + 1];
    out[key.slice(2)] = next && !next.startsWith('--') ? (i += 1, next) : 'true';
  }
  return out;
}

const clamp = (value, low, high, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : fallback;
};

const opts = args(process.argv.slice(2));
const shotPath = opts.shot ? path.resolve(opts.shot) : '';

if (!shotPath || !fs.existsSync(shotPath)) {
  console.error('Give the shot file: --shot path/to/shot.html');
  process.exit(1);
}

const fps = clamp(opts.fps, 12, 60, 30);
const seconds = clamp(opts.seconds, 2, 60, 8);
const width = clamp(opts.width, 320, 3840, 1920);
const height = clamp(opts.height, 240, 2160, 1080);
const out = path.resolve(opts.out || path.join('renders', 'out', `${path.basename(shotPath, '.html')}.mp4`));
const frames = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-frames-'));
const total = Math.round(fps * seconds);

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(frames, { recursive: true });

console.log(`Rendering ${total} frames at ${width}x${height} (${fps} fps, ${seconds} s)`);

const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-device-scale-factor=1'],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
await page.goto(pathToFileURL(shotPath).href, { waitUntil: 'load' });
await page.clock.runFor(16);

const step = 1000 / fps;
for (let i = 0; i < total; i += 1) {
  const at = i * step;
  await page.clock.runFor(step);
  await page.evaluate((ms) => {
    for (const anim of document.getAnimations ? document.getAnimations() : []) {
      try {
        anim.pause();
        anim.currentTime = ms;
      } catch {
        // A finished animation cannot be seeked; that is fine.
      }
    }
    if (typeof window.__flockSeek === 'function') window.__flockSeek(ms);
  }, at);
  await page.screenshot({
    path: path.join(frames, `f-${String(i).padStart(5, '0')}.png`),
    animations: 'allow',
  });
}

await browser.close();

console.log('Encoding the MP4 with ffmpeg');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-framerate', String(fps),
  '-i', path.join(frames, 'f-%05d.png'),
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
  '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
  out,
], { stdio: 'inherit' });

fs.rmSync(frames, { recursive: true, force: true });
console.log(`Done: ${out}`);
