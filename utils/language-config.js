'use strict';

// Single source of truth for permanent channel Video & Dialogue Language settings.
// Controls ScriptWriter prompt language, captions language tag, and YouTube metadata language.
const SUPPORTED_VIDEO_LANGUAGES = Object.freeze({
  hinglish: {
    id: 'hinglish',
    label: 'Roman Hindi (Hinglish)',
    youtubeCode: 'hi',
    captionCode: 'hi',
    description: 'Simple everyday spoken Hindi in Roman script (a-z) with natural English terms.',
    contentPlaceholder: 'spoken Hinglish line(s) for this beat',
    beatPlaceholder: 'Short spoken Hinglish line (6-14 words)',
    scriptRule:
      'LANGUAGE RULE (STRICT - ROMAN HINDI / HINGLISH): Write the ENTIRE script (title, hook, introduction, sections[].content, beats[].text, conclusion, cta) in natural everyday Roman Hindi / Hinglish using English letters (a-z) ONLY. Use simple spoken Hindi grammar with natural English anime/action terms (power, boss, level, twist, fight, legend, insane). NEVER write Devanagari script (हिंदी) and NEVER switch to full English sentences.',
    brandVoiceFallback: 'passionate, human, conversational Roman Hindi (Hinglish) storyteller',
    antiAiExamples:
      'Start sentences naturally with "Par...", "Aur phir...", "Socho...", "Lekin rukko...". Use punchy fragments ("Bas ek second.", "Galat.", "Poora khel khatam.").'
  },
  hinglish_casual: {
    id: 'hinglish_casual',
    label: 'Casual Desi Hinglish (High Energy)',
    youtubeCode: 'hi',
    captionCode: 'hi',
    description: 'Extra hyped, friend-to-friend desi Hinglish in Roman script.',
    contentPlaceholder: 'high-energy desi Hinglish line(s) for this beat',
    beatPlaceholder: 'Short hyped desi Hinglish line (6-14 words)',
    scriptRule:
      'LANGUAGE RULE (STRICT - CASUAL DESI HINGLISH): Write the ENTIRE script (title, hook, introduction, sections[].content, beats[].text, conclusion, cta) in high-energy everyday desi Roman Hindi (a-z ONLY) like an excited Indian creator talking to friends ("Arre bhai...", "Scene dekh...", "Khatarnak twist!"). NEVER use Devanagari script (हिंदी) and NEVER switch to formal/full English.',
    brandVoiceFallback: 'hyped, friend-to-friend Indian anime storyteller in Roman Hinglish',
    antiAiExamples:
      'Use crisp hype fragments ("Game over.", "Full goosebumps.", "Next level!"). Switch naturally between fast excitement and hushed suspense.'
  },
  hindi: {
    id: 'hindi',
    label: 'Hindi (Devanagari / हिंदी)',
    youtubeCode: 'hi',
    captionCode: 'hi',
    description: 'Conversational Hindi written in Devanagari script.',
    contentPlaceholder: 'हिंदी (देवनागरी) में बोला जाने वाला संवाद',
    beatPlaceholder: 'छोटी हिंदी लाइन (6-14 शब्द)',
    scriptRule:
      'LANGUAGE RULE (STRICT - HINDI DEVANAGARI): Write the ENTIRE script (title, hook, introduction, sections[].content, beats[].text, conclusion, cta) in natural spoken Hindi using Devanagari script (देवनागरी). Keep popular anime character/series names readable (e.g., सुंग जिन-वू, इचिगो). NEVER switch to full English sentences or Roman Hindi paragraphs.',
    brandVoiceFallback: 'passionate, human Hindi storyteller',
    antiAiExamples:
      'Start sentences naturally with "पर...", "और फिर...", "सोचो...", "लेकिन रुको...". Use short punchy spoken sentences — not textbook Hindi.'
  },
  english: {
    id: 'english',
    label: 'English',
    youtubeCode: 'en',
    captionCode: 'en',
    description: 'Natural, conversational YouTube storytelling in pure English.',
    contentPlaceholder: 'spoken English line(s) for this beat',
    beatPlaceholder: 'Short spoken English line (6-14 words)',
    scriptRule:
      'LANGUAGE RULE (STRICT - ENGLISH ONLY): Write the ENTIRE script (title, hook, introduction, sections[].content, beats[].text, conclusion, cta) in natural, punchy, conversational English. NEVER write Hindi, Hinglish, or Devanagari words. Sound like a top English anime/manga breakdown creator talking directly to the viewer.',
    brandVoiceFallback: 'sharp, passionate, conversational English YouTube storyteller',
    antiAiExamples:
      'Start sentences naturally with "But...", "And then...", "Here is the wild part...", "Wait.". Use punchy fragments ("One second.", "Big mistake.", "Game over.").'
  }
});

const DEFAULT_VIDEO_LANGUAGE = 'hinglish';

function normalizeVideoLanguage(value) {
  const key = String(value || '').trim().toLowerCase();
  if (SUPPORTED_VIDEO_LANGUAGES[key]) return key;
  if (['roman-hindi', 'roman_hindi', 'roman hindi', 'hi-en'].includes(key)) return 'hinglish';
  if (['hi', 'devanagari', 'hindi-devanagari'].includes(key)) return 'hindi';
  if (['en', 'en-us', 'en-in', 'en-gb'].includes(key)) return 'english';
  return DEFAULT_VIDEO_LANGUAGE;
}

function getVideoLanguageConfig(value) {
  return SUPPORTED_VIDEO_LANGUAGES[normalizeVideoLanguage(value)];
}

function listVideoLanguages() {
  return Object.values(SUPPORTED_VIDEO_LANGUAGES).map(cfg => ({
    id: cfg.id,
    label: cfg.label,
    youtubeCode: cfg.youtubeCode,
    description: cfg.description
  }));
}

module.exports = {
  SUPPORTED_VIDEO_LANGUAGES,
  DEFAULT_VIDEO_LANGUAGE,
  normalizeVideoLanguage,
  getVideoLanguageConfig,
  listVideoLanguages
};
