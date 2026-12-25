'use strict';

// Dynamic narration -> visual shot timeline.
// Replaces fixed clip durations with dialogue-beat-driven pacing:
//   - Hooks & high-energy action beats cut fast (1.5s - 3.2s), inspired by viral Shorts/recaps
//   - Normal narrative beats stay crisp (2.2s - 5.5s)
//   - Dramatic reveals / calm moments hold slightly longer (3.0s - 6.5s)
//   - Never lets a single image sit on screen for 2-3 minutes!

const DEFAULT_MIN_SHOT_SECONDS = 1.5;
const DEFAULT_MAX_SHOT_SECONDS = 6.0;
const SHORT_MAX_SHOT_SECONDS = 3.2;
const WORDS_PER_SECOND = 2.6;
const MAX_WORDS_PER_SHOT = 11;
const MIN_WORDS_PER_BEAT = 4;

const VOCAL_TAG_PATTERN = /<\s*(?:short pause|long pause|pause|laugh|laughs|chuckle|sigh|sighs|gasp|gasps|breath|breathe|cough|throat-clearing|yawn|snort|cry|sob|whisper|shout)\s*>/gi;
const STAGE_BRACKET_PATTERN = /\[[^\]]*\]/g;

function stripVocalTags(value) {
  return String(value || '')
    .replace(VOCAL_TAG_PATTERN, ' ')
    .replace(STAGE_BRACKET_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value) {
  return stripVocalTags(value);
}

function wordCount(value) {
  return cleanText(value).split(/\s+/).filter(Boolean).length;
}

function splitSentences(value) {
  return cleanText(value)
    .split(/(?<=[.!?…।])\s+|\s*\.\.\.\s*/)
    .map(part => part.trim())
    .filter(Boolean);
}

function chunkWords(words, maxWords = MAX_WORDS_PER_SHOT, minWords = MIN_WORDS_PER_BEAT) {
  if (words.length <= maxWords) return [words];
  const chunks = [];
  let current = [];
  for (const word of words) {
    current.push(word);
    if (current.length >= maxWords) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length) chunks.push(current);

  while (chunks.length > 1 && chunks[chunks.length - 1].length < minWords) {
    const last = chunks[chunks.length - 1];
    const previous = chunks[chunks.length - 2];
    const needed = minWords - last.length;
    const movable = Math.max(0, previous.length - minWords);
    const move = Math.min(needed, movable);
    if (move > 0) {
      last.unshift(...previous.splice(previous.length - move, move));
    } else {
      chunks.splice(chunks.length - 2, 2, [...previous, ...last]);
    }
  }
  return chunks;
}

function splitIntoShotChunks(text, maxWords = MAX_WORDS_PER_SHOT) {
  const sentences = splitSentences(text).map(sentence => sentence.split(/\s+/).filter(Boolean));
  for (let index = 0; index < sentences.length;) {
    const words = sentences[index];
    const next = sentences[index + 1];
    const previous = sentences[index - 1];
    if (words.length < MIN_WORDS_PER_BEAT && next && words.length + next.length <= maxWords + 4) {
      sentences[index] = [...words, ...next];
      sentences.splice(index + 1, 1);
    } else if (words.length < MIN_WORDS_PER_BEAT && previous && previous.length + words.length <= maxWords + 4) {
      sentences[index - 1] = [...previous, ...words];
      sentences.splice(index, 1);
    } else {
      index++;
    }
  }
  return sentences.flatMap(words => chunkWords(words, maxWords));
}

function inferMoodFromText(text = '', fallback = 'calm') {
  const s = String(text || '').toLowerCase();
  if (/(!{1,}|fight|attack|blood|kill|power|boss|explosion|maar|hamla|takkar|danger|bhaag|toofan|destroy|sword|battle|monster|shock|twist|game palat|awaken)/.test(s)) {
    return 'action';
  }
  if (/(whisper|secret|dark|shadow|andhera|dar|suspense|khatra|chup|pata nahi|raaz|mystery|rukko|aakhir|darr|creep)/.test(s)) {
    return 'suspense';
  }
  if (/(monarch|king|god|legend|epic|rise|throne|victory|jeet|shakti|badshah|ultimate|unstoppable|amazing|mindblowing)/.test(s)) {
    return 'epic';
  }
  if (/(cry|sad|death|alone|lost|rona|maut|akela|toot|dard|bechara|loser|hurt|regret)/.test(s)) {
    return 'sad';
  }
  if (/(laugh|funny|comedy|mazak|hasi|meme|bakwas|genius|scam|paisa)/.test(s)) {
    return 'comedy';
  }
  return fallback;
}

function inferCharacterStateFromText(text = '', fallback = 'neutral') {
  const s = String(text || '').toLowerCase();
  if (/(weakest|weak|e-rank|e rank|kamzor|bechara|loser|mazaak|ghutno|darr|dar ke|scared|bhaag|helpless|noob|shuruat mein|broken|har gaya|tute hue)/.test(s)) {
    return 'weak';
  }
  if (/(injured|bleeding|khoon|wound|zakhmi|hurt|dying|near death|maut uske sir|almost died|crushed)/.test(s)) {
    return 'injured';
  }
  if (/(training|workout|quest|level up|leveling|grinding|practice|pushup|mehnat)/.test(s)) {
    return 'training';
  }
  if (/(shadow monarch|monarch|god form|final form|peak|ultimate|asli form|black chainsaw|vasto lorde|mugetsu|true bankai|unstoppable|almighty)/.test(s)) {
    return 'peak_form';
  }
  if (/(bankai|arise|awaken|awakened|transform|transformation|hollow|shikai|gear\s*[45]|domain expansion|chainsaw start|power bahar|true potential|shakti jag)/.test(s)) {
    return 'transformed';
  }
  if (/(normal|school boy|ghar|college|everyday|ordinary|aam ladka)/.test(s)) {
    return 'base';
  }
  return fallback;
}

function addStructuredBeat(beats, rawBeat = {}, defaultLabel = 'Scene', isShort = false) {
  const spoken = cleanText(rawBeat.text || '');
  if (!spoken) return;
  const mood = String(rawBeat.mood || '').toLowerCase() || inferMoodFromText(spoken, defaultLabel === 'Hook' ? 'action' : 'calm');
  const rawState = String(rawBeat.characterState || rawBeat.state || '').toLowerCase().trim();
  const validStates = new Set(['weak', 'base', 'injured', 'training', 'transformed', 'peak_form', 'neutral']);
  const characterState = validStates.has(rawState) && rawState !== 'neutral'
    ? rawState
    : inferCharacterStateFromText(`${spoken} ${rawBeat.visualQuery || ''}`, validStates.has(rawState) ? rawState : 'neutral');
  const maxWords = isShort ? 7 : (mood === 'action' ? 8 : MAX_WORDS_PER_SHOT);
  const chunks = rawBeat.keepTogether
    ? [spoken.split(/\s+/).filter(Boolean)]
    : splitIntoShotChunks(spoken, maxWords);

  for (let i = 0; i < chunks.length; i++) {
    const chunkText = chunks[i].join(' ').trim();
    if (!chunkText) continue;
    beats.push({
      label: rawBeat.label || defaultLabel,
      text: chunkText,
      mood,
      style: rawBeat.style || null,
      character: rawBeat.character || null,
      characterState,
      series: rawBeat.series || null,
      location: rawBeat.location || null,
      arcHint: rawBeat.arcHint || null,
      visualQuery: rawBeat.visualQuery || null,
      isHook: defaultLabel === 'Hook' || Boolean(rawBeat.isHook),
      isHighlight: i === 0 && (mood === 'action' || mood === 'epic' || defaultLabel === 'Hook'),
      durationHint: chunks.length === 1 && Number(rawBeat.durationHint) > 0 ? Number(rawBeat.durationHint) : null
    });
  }
}

function sectionText(section = {}) {
  if (typeof section.content === 'string') return /\[[^\]]*\]/.test(section.content) && !cleanText(section.content) ? '' : cleanText(section.content);
  if (Array.isArray(section.content)) {
    return cleanText(section.content.filter(item => typeof item === 'string').join(' '));
  }
  if (Array.isArray(section.items)) {
    return cleanText(section.items.map(item => `${item.title || ''}. ${item.description || ''}`).join(' '));
  }
  if (Array.isArray(section.steps)) {
    return cleanText(section.steps.map(item => `${item.title || ''}. ${item.description || ''}`).join(' '));
  }
  return '';
}

function buildNarrationBeats(script = {}, options = {}) {
  const isShort = Boolean(options.isShort || ['short', 'short_3m'].includes(String(script?.metadata?.strategy?.requestedLengthKey || '').toLowerCase()));
  const beats = [];

  // Prefer structured beats generated by the upgraded ScriptWriterAgent
  if (Array.isArray(script.beats) && script.beats.length > 0) {
    for (const beat of script.beats) {
      addStructuredBeat(beats, beat, beat.label || 'Scene', isShort);
    }
    if (beats.length) return beats;
  }

  // Hook
  if (script.hook?.text || script.title) {
    addStructuredBeat(beats, {
      text: script.hook?.text || script.title,
      label: 'Hook',
      mood: script.hook?.mood || 'action',
      style: script.hook?.style || 'excited and energetic',
      character: script.hook?.character || null,
      location: script.hook?.location || null,
      visualQuery: script.hook?.visualQuery || null,
      isHook: true
    }, 'Hook', isShort);
  }

  // Introduction
  if (script.introduction) {
    const introText = [
      script.introduction.greeting,
      script.introduction.topicIntro,
      script.introduction.valueProposition,
      script.introduction.credibility
    ].filter(Boolean).join(' ');
    addStructuredBeat(beats, {
      text: introText,
      label: 'Introduction',
      style: script.introduction.style || 'warm storytelling',
      character: script.introduction.character || null,
      location: script.introduction.location || null
    }, 'Introduction', isShort);
  }

  // Sections (with per-section structured beats if present)
  for (const [index, section] of (script.mainContent?.sections || []).entries()) {
    const label = section.title || `Scene ${index + 1}`;
    if (Array.isArray(section.beats) && section.beats.length > 0) {
      for (const beat of section.beats) {
        addStructuredBeat(beats, { ...beat, label }, label, isShort);
      }
    } else {
      addStructuredBeat(beats, {
        text: sectionText(section),
        label,
        mood: section.mood || null,
        style: section.style || null,
        character: section.character || null,
        location: section.location || null,
        visualQuery: section.visualQuery || null
      }, label, isShort);
    }
  }

  // Conclusion
  if (script.conclusion) {
    const conclText = [
      ...(Array.isArray(script.conclusion.recap) ? script.conclusion.recap : []),
      script.conclusion.finalThought
    ].filter(Boolean).join(' ');
    addStructuredBeat(beats, {
      text: conclText,
      label: 'Conclusion',
      mood: script.conclusion.mood || 'epic',
      style: script.conclusion.style || 'dramatic reflective'
    }, 'Conclusion', isShort);
  }

  // Closing CTA (kept together so it doesn't awkwardly split mid-ask)
  if (script.callToAction) {
    const cta = script.callToAction;
    const ctaText = [cta.subscribe, cta.like, cta.comment, cta.nextVideo]
      .filter(value => typeof value === 'string')
      .join(' ');
    addStructuredBeat(beats, {
      text: ctaText,
      label: 'Call to action',
      mood: 'epic',
      style: 'warm and enthusiastic',
      keepTogether: true
    }, 'Call to action', isShort);
  }

  if (!beats.length) {
    addStructuredBeat(beats, { text: script.fullScript || script.title || 'Video', label: 'Video' }, 'Video', isShort);
  }
  return beats;
}

function moodPaceFactor(beat = {}) {
  if (beat.isHook) return 0.72;
  switch (String(beat.mood || '').toLowerCase()) {
    case 'action': return 0.76;
    case 'comedy': return 0.85;
    case 'suspense': return 1.12;
    case 'sad': return 1.16;
    case 'epic': return 0.95;
    default: return 1.0;
  }
}

function assignShotDurations(beats = [], totalDuration = 0, options = {}) {
  if (!beats.length) return [];
  const isShort = Boolean(options.isShort);
  const clipMode = String(options.clipDurationMode || 'dynamic').toLowerCase();
  const minSeconds = Math.max(1.0, Number(options.minSeconds) || (isShort ? 1.2 : DEFAULT_MIN_SHOT_SECONDS));
  const maxSeconds = Math.max(
    minSeconds + 0.5,
    Number(options.maxSeconds) || (isShort ? SHORT_MAX_SHOT_SECONDS : DEFAULT_MAX_SHOT_SECONDS)
  );
  const fixedSeconds = Number(options.fixedClipDuration) || 0;
  const total = Number(totalDuration) > 0
    ? Number(totalDuration)
    : beats.reduce((sum, beat) => sum + Math.max(minSeconds, Math.min(maxSeconds, (wordCount(beat.text) / WORDS_PER_SECOND) * moodPaceFactor(beat))), 0);

  // Fixed duration override only when explicitly requested by user
  if (clipMode === 'fixed' && fixedSeconds >= 1) {
    const count = beats.length;
    const raw = Array(count).fill(fixedSeconds);
    const rawSum = raw.reduce((s, d) => s + d, 0) || 1;
    const scaled = raw.map(d => Math.round(((d / rawSum) * total) * 100) / 100);
    return balanceTotal(scaled, total);
  }

  // Dynamic mode: weights follow narration word count * emotional pace factor
  const weights = beats.map(beat => {
    const words = Math.max(1, wordCount(beat.text));
    const hint = Number(beat.durationHint);
    const base = hint > 0 ? hint * WORDS_PER_SECOND : words;
    return Math.max(0.5, base * moodPaceFactor(beat));
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;

  let durations = weights.map(weight =>
    Math.min(maxSeconds, Math.max(minSeconds, (total * weight) / totalWeight))
  );

  let sum = durations.reduce((value, duration) => value + duration, 0);
  if (sum < total) {
    let excess = total - sum;
    for (let pass = 0; pass < 6 && excess > 0.001; pass++) {
      const headroom = durations.map(duration => Math.max(0, maxSeconds - duration));
      const totalHeadroom = headroom.reduce((value, amount) => value + amount, 0);
      if (totalHeadroom <= 0.001) break;
      const add = Math.min(excess, totalHeadroom);
      durations = durations.map((duration, index) => duration + (add * headroom[index]) / totalHeadroom);
      excess = total - durations.reduce((value, duration) => value + duration, 0);
    }
    if (excess > 0.001) {
      // Spread leftover evenly instead of trapping it on one single image
      durations = durations.map(duration => duration + excess / durations.length);
    }
  } else if (sum > total) {
    let deficit = sum - total;
    for (let pass = 0; pass < 6 && deficit > 0.001; pass++) {
      const reducible = durations.map(duration => Math.max(0, duration - minSeconds));
      const totalReducible = reducible.reduce((value, amount) => value + amount, 0);
      if (totalReducible <= 0.001) break;
      const cut = Math.min(deficit, totalReducible);
      durations = durations.map((duration, index) => duration - (cut * reducible[index]) / totalReducible);
      deficit = total - durations.reduce((value, duration) => value + duration, 0);
    }
    if (deficit > 0.001) {
      durations = durations.map(duration => Math.max(0.4, duration - deficit / durations.length));
    }
  }

  return balanceTotal(durations.map(d => Math.round(d * 100) / 100), total);
}

function balanceTotal(durations, total) {
  if (!durations.length) return [];
  const totalRounded = Math.round(total * 100) / 100;
  const roundedSum = durations.reduce((s, d) => s + d, 0);
  const remainder = Math.round((totalRounded - roundedSum) * 100) / 100;
  if (Math.abs(remainder) > 0.001) {
    const last = durations.length - 1;
    durations[last] = Math.max(0.25, Math.round((durations[last] + remainder) * 100) / 100);
  }
  return durations;
}

function buildShotTimeline(script = {}, totalDuration = 0, options = {}) {
  const beats = buildNarrationBeats(script, options);
  const durations = assignShotDurations(beats, totalDuration, options);
  return beats.map((beat, index) => ({ ...beat, index, duration: durations[index] }));
}

function ensureMinimumShots(timeline = [], totalDuration = 0, maxSingleShot = DEFAULT_MAX_SHOT_SECONDS) {
  if (!timeline.length) return [];
  const expanded = [];
  for (const shot of timeline) {
    if (shot.duration > maxSingleShot * 1.35) {
      const pieces = Math.max(2, Math.ceil(shot.duration / maxSingleShot));
      const pieceDur = Math.round((shot.duration / pieces) * 100) / 100;
      for (let i = 0; i < pieces; i++) {
        expanded.push({
          ...shot,
          duration: i === pieces - 1 ? Math.max(0.5, Math.round((shot.duration - pieceDur * (pieces - 1)) * 100) / 100) : pieceDur,
          subShot: i,
          isHighlight: i === 0 && shot.isHighlight
        });
      }
    } else {
      expanded.push(shot);
    }
  }
  if (totalDuration > 0) {
    const balanced = balanceTotal(expanded.map(s => s.duration), totalDuration);
    return expanded.map((s, idx) => ({ ...s, index: idx, duration: balanced[idx] }));
  }
  return expanded.map((s, idx) => ({ ...s, index: idx }));
}

module.exports = {
  DEFAULT_MIN_SHOT_SECONDS,
  DEFAULT_MAX_SHOT_SECONDS,
  SHORT_MAX_SHOT_SECONDS,
  WORDS_PER_SECOND,
  stripVocalTags,
  cleanText,
  wordCount,
  inferMoodFromText,
  inferCharacterStateFromText,
  buildNarrationBeats,
  assignShotDurations,
  buildShotTimeline,
  ensureMinimumShots
};
