'use strict';

const fs = require('fs').promises;
const path = require('path');
const { runFFmpeg } = require('./ffmpeg');

// Zero-cost FFmpeg-synthesized mood-adaptive background music bed.
// Generates subtle cinematic pads/pulses that shift feel per scene mood
// (action, suspense, epic, sad, comedy, calm) and duck cleanly under narration.

const MOOD_PROFILES = {
  action: {
    baseFreq: 110, // A2 driving pulse
    harmony: 164.81, // E3
    upper: 220, // A3
    pulseHz: 2.2,
    lowpass: 950,
    gain: 0.42
  },
  suspense: {
    baseFreq: 73.42, // D2 tense drone
    harmony: 77.78, // Eb2 minor-second tension
    upper: 146.83, // D3
    pulseHz: 0.35,
    lowpass: 420,
    gain: 0.38
  },
  epic: {
    baseFreq: 130.81, // C3
    harmony: 196.0, // G3
    upper: 261.63, // C4
    pulseHz: 0.65,
    lowpass: 1200,
    gain: 0.40
  },
  sad: {
    baseFreq: 98.0, // G2
    harmony: 116.54, // Bb2 minor
    upper: 196.0, // G3
    pulseHz: 0.22,
    lowpass: 560,
    gain: 0.32
  },
  comedy: {
    baseFreq: 146.83, // D3
    harmony: 220.0, // A3
    upper: 293.66, // D4
    pulseHz: 1.5,
    lowpass: 1100,
    gain: 0.30
  },
  calm: {
    baseFreq: 110.0, // A2
    harmony: 164.81, // E3
    upper: 246.94, // B3
    pulseHz: 0.18,
    lowpass: 620,
    gain: 0.30
  }
};

function buildMoodExpression(profile) {
  const { baseFreq, harmony, upper, pulseHz, gain } = profile;
  const amp = `(0.72+0.28*sin(2*PI*${pulseHz}*t))`;
  return `(${gain}*${amp}*(0.50*sin(2*PI*${baseFreq}*t)+0.32*sin(2*PI*${harmony}*t)+0.18*sin(2*PI*${upper}*t)))`;
}

async function generateMoodSegment(mood, durationSeconds, outputPath) {
  const profile = MOOD_PROFILES[String(mood || '').toLowerCase()] || MOOD_PROFILES.calm;
  const duration = Math.max(0.8, Number(durationSeconds) || 4);
  const fade = Math.min(0.45, duration * 0.22);
  const fadeOutStart = Math.max(0, duration - fade);
  const expr = buildMoodExpression(profile);
  const filter = [
    `lowpass=f=${profile.lowpass}`,
    `aecho=0.6:0.45:120|260:0.22|0.14`,
    `afade=t=in:st=0:d=${fade.toFixed(2)}`,
    `afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fade.toFixed(2)}`
  ].join(',');

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await runFFmpeg([
    '-y',
    '-f', 'lavfi',
    '-i', `aevalsrc='${expr}:s=44100:d=${duration.toFixed(2)}'`,
    '-af', filter,
    '-c:a', 'libmp3lame',
    '-b:a', '128k',
    outputPath
  ]);
  return outputPath;
}

async function generateSceneMoodTrack(shotTimeline = [], outputPath) {
  const safeDuration = shotTimeline.reduce((sum, s) => sum + (Number(s?.duration) || 0), 0) || 30;
  // Group contiguous shots sharing the same mood so music flows smoothly without jarring cuts.
  const groups = [];
  for (const shot of shotTimeline) {
    const mood = String(shot?.mood || 'calm').toLowerCase();
    const dur = Math.max(0.5, Number(shot?.duration) || 3);
    if (groups.length && groups[groups.length - 1].mood === mood) {
      groups[groups.length - 1].duration += dur;
    } else {
      groups.push({ mood, duration: dur });
    }
  }
  if (!groups.length) {
    return generateMoodSegment('calm', safeDuration, outputPath);
  }
  if (groups.length === 1) {
    return generateMoodSegment(groups[0].mood, groups[0].duration, outputPath);
  }

  // Cap group count for speed on mobile devices (merge tiny slices into neighbors).
  const merged = [];
  for (const group of groups) {
    if (group.duration < 2.2 && merged.length) {
      merged[merged.length - 1].duration += group.duration;
    } else {
      merged.push({ ...group });
    }
  }
  if (merged.length === 1) {
    return generateMoodSegment(merged[0].mood, merged[0].duration, outputPath);
  }

  const tempDir = path.join(path.dirname(outputPath), `_bgm_parts_${Date.now()}`);
  await fs.mkdir(tempDir, { recursive: true });
  const parts = [];
  try {
    for (let i = 0; i < merged.length; i++) {
      const partPath = path.join(tempDir, `mood_${String(i).padStart(3, '0')}.mp3`);
      await generateMoodSegment(merged[i].mood, merged[i].duration, partPath);
      parts.push(partPath);
    }
    const listPath = path.join(tempDir, 'concat.txt');
    await fs.writeFile(listPath, parts.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await runFFmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c:a', 'libmp3lame', '-b:a', '128k', outputPath]);
    return outputPath;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function generateSfxClip(type, outputPath) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  // Zero-cost copyright-free synthesized SFX inspired by viral anime/manhwa edits
  let expr;
  let duration = 0.55;
  let filter = 'alimiter=limit=0.92';
  if (type === 'impact') {
    // Deep cinematic sub-bass boom on hook / twist / climax beats
    duration = 0.72;
    expr = `(0.85*exp(-5.2*t)*(0.75*sin(2*PI*(120*exp(-3.4*t)+36)*t)+0.25*sin(2*PI*54*t)))`;
    filter = 'lowpass=f=240,alimiter=limit=0.95';
  } else if (type === 'riser') {
    // Short tension swell leading into a twist
    duration = 0.85;
    expr = `(0.55*(t/0.85)*(t/0.85)*sin(2*PI*(140+620*t*t)*t))`;
    filter = 'lowpass=f=1800,afade=t=out:st=0.72:d=0.13';
  } else {
    // Crisp filtered noise whoosh on fast scene cuts
    duration = 0.28;
    expr = `(0.50*sin(PI*t/0.28)*(random(0)*2-1))`;
    filter = 'bandpass=f=1100:width_type=h:w=900,afade=t=in:st=0:d=0.05,afade=t=out:st=0.14:d=0.14';
  }
  await runFFmpeg([
    '-y',
    '-f', 'lavfi',
    '-i', `aevalsrc='${expr}:s=44100:d=${duration.toFixed(2)}'`,
    '-af', filter,
    '-c:a', 'libmp3lame',
    '-b:a', '128k',
    outputPath
  ]);
  return outputPath;
}

async function generateTimelineSFXTrack(shotTimeline = [], totalDuration = 0, outputPath) {
  const safeTotal = Math.max(2, Number(totalDuration) || shotTimeline.reduce((s, x) => s + (Number(x?.duration) || 0), 0) || 30);
  const cues = [];
  // Hook impact slam right at start
  cues.push({ type: 'impact', atMs: 40, vol: 0.72 });

  let cursor = 0;
  let lastWhoosh = -5;
  let lastImpact = 0;
  for (let i = 0; i < shotTimeline.length; i++) {
    const shot = shotTimeline[i] || {};
    const dur = Math.max(0.4, Number(shot.duration) || 2.5);
    if (i > 0) {
      if ((shot.mood === 'epic' || shot.isHighlight) && cursor - lastImpact >= 9) {
        cues.push({ type: 'impact', atMs: Math.round(cursor * 1000), vol: 0.56 });
        lastImpact = cursor;
      } else if (shot.mood === 'suspense' && cursor - lastImpact >= 14 && dur >= 1.8) {
        cues.push({ type: 'riser', atMs: Math.max(0, Math.round((cursor - 0.65) * 1000)), vol: 0.36 });
        lastImpact = cursor;
      } else if ((shot.mood === 'action' || i % 3 === 0) && cursor - lastWhoosh >= 3.2) {
        cues.push({ type: 'whoosh', atMs: Math.round(cursor * 1000), vol: 0.34 });
        lastWhoosh = cursor;
      }
    }
    cursor += dur;
    if (cues.length >= 22) break; // keep FFmpeg graph light & fast on mobile hosts
  }

  const tempDir = path.join(path.dirname(outputPath), `_sfx_${Date.now()}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    const typesNeeded = [...new Set(cues.map(c => c.type))];
    const bank = {};
    for (const t of typesNeeded) {
      const p = path.join(tempDir, `${t}.mp3`);
      await generateSfxClip(t, p);
      bank[t] = p;
    }

    const args = ['-y', '-f', 'lavfi', '-i', `anullsrc=r=44100:cl=mono:d=${safeTotal.toFixed(2)}`];
    const parts = [];
    const mixInputs = ['[0:a]'];
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      args.push('-i', bank[c.type]);
      const delay = Math.max(0, c.atMs);
      parts.push(`[${i + 1}:a]volume=${c.vol.toFixed(2)},adelay=${delay}|${delay}[s${i}]`);
      mixInputs.push(`[s${i}]`);
    }
    parts.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,alimiter=limit=0.92[sfxout]`);
    args.push('-filter_complex', parts.join(';'), '-map', '[sfxout]', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await runFFmpeg(args);
    return outputPath;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = {
  MOOD_PROFILES,
  generateMoodSegment,
  generateSceneMoodTrack,
  generateSfxClip,
  generateTimelineSFXTrack
};
