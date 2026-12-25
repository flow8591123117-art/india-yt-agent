'use strict';

const fs = require('fs').promises;
const path = require('path');
const sharp = require('sharp');
const { runFFmpeg } = require('./ffmpeg');

// Zero-cost procedural ORGANIC anime FX overlays rendered locally (sharp SVG -> FFmpeg scroll/blend)
// and cached once on disk (data/fx-cache/) so renders stay fast on Android/Termux:
//   - speedlines: irregular organic anime action streaks along edges (center kept clear!)
//   - embers: multi-size glowing golden/violet aura sparks drifting upward with dual-layer parallax
//   - rain_dust: natural angled cold rain streaks for weak/injured/sad beats

function normalizeMotionIntensity(value) {
  const s = String(value || 'high').trim().toLowerCase();
  if (s === 'off' || s === 'subtle' || s === 'high') return s;
  return 'high';
}

function selectFxKindForShot(shot = {}) {
  const state = String(shot?.characterState || 'neutral').toLowerCase();
  const mood = String(shot?.mood || 'calm').toLowerCase();
  if (state === 'peak_form' || state === 'transformed' || mood === 'epic') return 'embers';
  if (state === 'weak' || state === 'injured' || mood === 'sad') return 'rain_dust';
  if (shot?.isHook || shot?.isHighlight || mood === 'action') return 'speedlines';
  return null;
}

// Deterministic seeded PRNG so cached assets stay reproducible
function createRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

class AnimeFxService {
  constructor(options = {}) {
    this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'data', 'fx-cache');
  }

  async renderOrganicOverlayPng(kind, width, height, variant = 0) {
    const rng = createRng(
      (kind === 'embers' ? 9187 : kind === 'rain_dust' ? 4211 : 7331) + variant * 997
    );
    const elements = [];

    if (kind === 'embers') {
      const count = variant === 0 ? 55 : 40;
      const palette = ['#fde047', '#f59e0b', '#c084fc', '#a855f7', '#ffffff'];
      for (let i = 0; i < count; i++) {
        const cx = (rng() * width).toFixed(1);
        const cy = (rng() * height).toFixed(1);
        const r = (1.5 + rng() * rng() * 5.2).toFixed(1);
        const op = (0.35 + rng() * 0.62).toFixed(2);
        const col = palette[Math.floor(rng() * palette.length)];
        // Add subtle upward tail streak on bigger sparks
        if (Number(r) > 3.2 && rng() > 0.4) {
          const tx = (Number(cx) + (rng() - 0.5) * 4).toFixed(1);
          const ty = (Number(cy) + 12 + rng() * 20).toFixed(1);
          elements.push(`<line x1="${cx}" y1="${cy}" x2="${tx}" y2="${ty}" stroke="${col}" stroke-width="${(Number(r) * 0.7).toFixed(1)}" stroke-linecap="round" opacity="${(Number(op) * 0.55).toFixed(2)}"/>`);
        }
        elements.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}" opacity="${op}"/>`);
      }
      const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <defs><filter id="g"><feGaussianBlur stdDeviation="2.2"/></filter></defs>
        <g filter="url(#g)">${elements.join('')}</g>
        <g>${elements.filter(e => e.startsWith('<circle')).join('')}</g>
      </svg>`;
      return sharp(Buffer.from(svg)).png().toBuffer();
    }

    if (kind === 'rain_dust') {
      const count = variant === 0 ? 85 : 55;
      for (let i = 0; i < count; i++) {
        const x1 = rng() * width;
        const y1 = rng() * height;
        const len = 26 + rng() * 68;
        const dx = -len * 0.14;
        const w = (0.7 + rng() * 1.4).toFixed(1);
        const op = (0.18 + rng() * 0.42).toFixed(2);
        elements.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x1 + dx).toFixed(1)}" y2="${(y1 + len).toFixed(1)}" stroke="#bfd7ff" stroke-width="${w}" stroke-linecap="round" opacity="${op}"/>`);
      }
      const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${elements.join('')}</svg>`;
      return sharp(Buffer.from(svg)).png().toBuffer();
    }

    // Organic tapered anime speedlines (irregular angles, widths & lengths; center untouched!)
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy) * 1.15;
    const lineCount = variant === 0 ? 48 : 42;
    for (let i = 0; i < lineCount; i++) {
      const angle = rng() * Math.PI * 2;
      const spread = 0.008 + rng() * 0.022;
      const innerR = (0.50 + rng() * 0.24) * Math.min(cx, cy) * (height > width ? 1.12 : 1.05);
      const x0 = (cx + Math.cos(angle) * innerR).toFixed(1);
      const y0 = (cy + Math.sin(angle) * innerR).toFixed(1);
      const x1 = (cx + Math.cos(angle - spread) * maxR).toFixed(1);
      const y1 = (cy + Math.sin(angle - spread) * maxR).toFixed(1);
      const x2 = (cx + Math.cos(angle + spread) * maxR).toFixed(1);
      const y2 = (cy + Math.sin(angle + spread) * maxR).toFixed(1);
      const op = (0.35 + rng() * 0.58).toFixed(2);
      elements.push(`<polygon points="${x0},${y0} ${x1},${y1} ${x2},${y2}" fill="#ffffff" opacity="${op}"/>`);
    }
    const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${elements.join('')}</svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }

  async ensureFxClip(kind, width = 1080, height = 1920) {
    if (!['speedlines', 'embers', 'rain_dust'].includes(kind)) return null;
    await fs.mkdir(this.cacheDir, { recursive: true });
    const fxW = Math.max(360, Math.round((width / 2) / 2) * 2);
    const fxH = Math.max(360, Math.round((height / 2) / 2) * 2);
    const outPath = path.join(this.cacheDir, `fx_${kind}_${fxW}x${fxH}_v3.mp4`);

    try {
      const stat = await fs.stat(outPath);
      if (stat.isFile() && stat.size > 4096) return outPath;
    } catch (_err) { /* generate once below */ }

    const p0 = path.join(this.cacheDir, `_tmp_${kind}_0_${fxW}x${fxH}.png`);
    const p1 = path.join(this.cacheDir, `_tmp_${kind}_1_${fxW}x${fxH}.png`);
    try {
      await fs.writeFile(p0, await this.renderOrganicOverlayPng(kind, fxW, fxH, 0));
      await fs.writeFile(p1, await this.renderOrganicOverlayPng(kind, fxW, fxH, 1));

      if (kind === 'embers') {
        // Dual-layer seamless upward drifting parallax embers (pure black background, NO YUV blend!)
        await runFFmpeg([
          '-y',
          '-loop', '1', '-t', '3.0', '-i', p0,
          '-loop', '1', '-t', '3.0', '-i', p1,
          '-f', 'lavfi', '-i', `color=c=black:s=${fxW}x${fxH}:r=24:d=3.0`,
          '-filter_complex',
          `[0:v]scale=${fxW}:${fxH},format=rgba,split=2[e0a][e0b];` +
          `[1:v]scale=${fxW}:${fxH},format=rgba,split=2[e1a][e1b];` +
          `[2:v][e0a]overlay=x=0:y='H-mod(t*${Math.round(fxH / 3)},H)':shortest=1[b1];` +
          `[b1][e0b]overlay=x=0:y='-mod(t*${Math.round(fxH / 3)},H)':shortest=1[b2];` +
          `[b2][e1a]overlay=x=0:y='H-mod(t*${Math.round((fxH * 2) / 3)},H)':shortest=1[b3];` +
          `[b3][e1b]overlay=x=0:y='-mod(t*${Math.round((fxH * 2) / 3)},H)':shortest=1,format=yuv420p[out]`,
          '-map', '[out]', '-r', '24', '-t', '3.0',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
          outPath
        ]);
      } else if (kind === 'rain_dust') {
        // Fast falling cold rain streaks (seamless vertical wrap, pure black background!)
        await runFFmpeg([
          '-y',
          '-loop', '1', '-t', '2.0', '-i', p0,
          '-loop', '1', '-t', '2.0', '-i', p1,
          '-f', 'lavfi', '-i', `color=c=black:s=${fxW}x${fxH}:r=24:d=2.0`,
          '-filter_complex',
          `[0:v]scale=${fxW}:${fxH},format=rgba,split=2[r0a][r0b];` +
          `[1:v]scale=${fxW}:${fxH},format=rgba,split=2[r1a][r1b];` +
          `[2:v][r0a]overlay=x=0:y='mod(t*${fxH},H)-H':shortest=1[b1];` +
          `[b1][r0b]overlay=x=0:y='mod(t*${fxH},H)':shortest=1[b2];` +
          `[b2][r1a]overlay=x=0:y='mod(t*${fxH * 2},H)-H':shortest=1[b3];` +
          `[b3][r1b]overlay=x=0:y='mod(t*${fxH * 2},H)':shortest=1,format=yuv420p[out]`,
          '-map', '[out]', '-r', '24', '-t', '2.0',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p',
          outPath
        ]);
      } else {
        // Alternating organic tapered manga speedlines (flickers every ~0.125s like real anime!)
        await runFFmpeg([
          '-y',
          '-loop', '1', '-t', '1.0', '-i', p0,
          '-loop', '1', '-t', '1.0', '-i', p1,
          '-f', 'lavfi', '-i', `color=c=black:s=${fxW}x${fxH}:r=24:d=1.0`,
          '-filter_complex',
          `[0:v]scale=${fxW}:${fxH},format=rgba[s0];` +
          `[1:v]scale=${fxW}:${fxH},format=rgba[s1];` +
          `[2:v][s0]overlay=0:0:enable='lt(mod(t,0.25),0.125)':shortest=1[t0];` +
          `[t0][s1]overlay=0:0:enable='gte(mod(t,0.25),0.125)':shortest=1,format=yuv420p[out]`,
          '-map', '[out]', '-r', '24', '-t', '1.0',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-pix_fmt', 'yuv420p',
          outPath
        ]);
      }
    } finally {
      await fs.unlink(p0).catch(() => {});
      await fs.unlink(p1).catch(() => {});
    }

    return outPath;
  }
}

module.exports = {
  AnimeFxService,
  normalizeMotionIntensity,
  selectFxKindForShot
};
