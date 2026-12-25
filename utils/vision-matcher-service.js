'use strict';

const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { Logger } = require('./logger');

const VISION_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen'
];

function normalizeVisionMode(value) {
  const mode = String(value || 'balanced').trim().toLowerCase();
  if (mode === 'strict' || mode === 'off' || mode === 'balanced') return mode;
  return 'balanced';
}

function stateDisplayLabel(state) {
  const s = String(state || '').toLowerCase();
  if (s === 'weak') return 'weak / early E-rank / underdog form';
  if (s === 'injured') return 'injured / defeated / struggling state';
  if (s === 'training') return 'training / leveling-up state';
  if (s === 'transformed') return 'transformed / powered-up form (e.g. Bankai, awakened)';
  if (s === 'peak_form') return 'peak / final full-power form (e.g. Shadow Monarch, ultimate form)';
  if (s === 'base') return 'normal / base everyday form';
  return 'general story moment';
}

class VisionMatcherService {
  constructor(options = {}) {
    this.gemini = options.gemini || null;
    this.cachePath = options.cachePath || path.join(__dirname, '..', 'data', 'stock-cache', '_vision_scores.json');
    this.logger = options.logger || new Logger('VisionMatcher');
    this.cache = null;
    this.maxCallsPerProduction = Number(options.maxCallsPerProduction || 42);
    this.callsThisSession = 0;
  }

  setGeminiClient(client) {
    this.gemini = client || null;
  }

  resetSessionBudget(maxCalls = null) {
    this.callsThisSession = 0;
    if (Number.isFinite(Number(maxCalls)) && Number(maxCalls) > 0) {
      this.maxCallsPerProduction = Number(maxCalls);
    }
  }

  isAvailable() {
    return Boolean(this.gemini?.models?.generateContent);
  }

  async loadCache() {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.cachePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.cache = parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_err) {
      this.cache = {};
    }
    return this.cache;
  }

  async saveCache() {
    if (!this.cache) return;
    try {
      await fs.mkdir(path.dirname(this.cachePath), { recursive: true });
      await fs.writeFile(this.cachePath, JSON.stringify(this.cache), 'utf8');
    } catch (_err) {
      // Non-fatal cache write error
    }
  }

  cacheKey(localPath, criteria = {}) {
    const raw = [
      path.basename(String(localPath || '')),
      String(criteria.series || '').toLowerCase().trim(),
      String(criteria.character || '').toLowerCase().trim(),
      String(criteria.characterState || '').toLowerCase().trim(),
      String(criteria.location || '').toLowerCase().trim()
    ].join('|');
    return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 18);
  }

  extractJson(text) {
    const cleaned = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (_err) {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) return null;
      try {
        return JSON.parse(match[0].replace(/,\s*([}\]])/g, '$1'));
      } catch (_e2) {
        return null;
      }
    }
  }

  async scoreImageForBeat(localPath, criteria = {}, options = {}) {
    const mode = normalizeVisionMode(options.mode);
    if (mode === 'off' || !this.isAvailable() || !localPath) return null;

    await this.loadCache();
    const key = this.cacheKey(localPath, criteria);
    if (this.cache[key]) return this.cache[key];

    if (this.callsThisSession >= this.maxCallsPerProduction) {
      return null;
    }

    let base64;
    try {
      const buf = await sharp(localPath, { failOn: 'none' })
        .resize(448, 448, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 72 })
        .toBuffer();
      base64 = buf.toString('base64');
    } catch (_err) {
      return null;
    }

    const expectedSeries = String(criteria.series || criteria.seriesTitle || 'unknown').trim();
    const expectedCharacter = String(criteria.character || 'any character from series').trim();
    const expectedState = String(criteria.characterState || 'neutral').trim();
    const expectedLocation = String(criteria.location || 'any matching location').trim();
    const beatText = String(criteria.text || '').slice(0, 180);

    const prompt = `Inspect this anime/manga/manhwa image strictly for video scene-to-dialogue matching.
Expected series: ${expectedSeries}
Expected character: ${expectedCharacter}
Expected character form/state: ${expectedState} (${stateDisplayLabel(expectedState)})
Expected location/setting: ${expectedLocation}
Spoken dialogue: "${beatText}"

Rules:
- Score 0 if it is from a WRONG anime/series.
- Penalize HARD (score <= 30, matchesState=false) if dialogue describes a WEAK/EARLY/INJURED form (e.g. scared E-rank hunter, base student) but image clearly shows their PEAK/GOD/TRANSFORMED OP form (e.g. glowing Monarch aura, Bankai final form) — OR vice versa!
- Penalize (score <= 45, isTextHeavy=true) if image is mostly blank white background or huge English speech bubbles covering the character.
- Reward strongly (80-100) if series + character + form/state + location match the dialogue clearly and image is vivid/clean.

Return strictly JSON:
{"score":0,"matchesSeries":true,"matchesCharacter":true,"matchesState":true,"matchesLocation":true,"isTextHeavy":false,"reason":"short reason"}`;

    this.callsThisSession += 1;
    let lastError = null;
    for (const model of VISION_MODELS) {
      try {
        const callPromise = this.gemini.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: base64 } },
                { text: prompt }
              ]
            }
          ],
          config: {
            responseMimeType: 'application/json',
            temperature: 0.1,
            maxOutputTokens: 160
          }
        });
        let timer;
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Vision model ${model} timed out (18s)`)), 18000);
        });
        const res = await Promise.race([callPromise, timeoutPromise]).finally(() => clearTimeout(timer));
        const rawText = res?.text || res?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
        const parsed = this.extractJson(rawText);
        if (parsed && typeof parsed.score === 'number') {
          const verdict = {
            score: Math.max(0, Math.min(100, Math.round(parsed.score))),
            matchesSeries: parsed.matchesSeries !== false,
            matchesCharacter: parsed.matchesCharacter !== false,
            matchesState: parsed.matchesState !== false,
            matchesLocation: parsed.matchesLocation !== false,
            isTextHeavy: Boolean(parsed.isTextHeavy),
            reason: String(parsed.reason || '').slice(0, 120)
          };
          this.cache[key] = verdict;
          this.saveCache().catch(() => {});
          return verdict;
        }
      } catch (err) {
        lastError = err;
        const msg = String(err?.message || '');
        if (/404|not found|not supported/i.test(msg)) continue;
        if (/429|quota|503|high demand|overloaded|timed out/i.test(msg)) continue;
        break;
      }
    }
    if (lastError) {
      this.logger.warn(`Vision check skipped (${lastError.message.slice(0, 90)})`);
    }
    return null;
  }

  isAcceptable(verdict, mode = 'balanced', criteria = {}) {
    if (!verdict) return true; // fail-open if Vision unavailable
    const normalized = normalizeVisionMode(mode);
    if (normalized === 'off') return true;
    if (!verdict.matchesSeries) return false;
    const strict = normalized === 'strict';
    if (verdict.isTextHeavy && strict) return false;
    const stateSensitive = ['weak', 'injured', 'transformed', 'peak_form'].includes(String(criteria.characterState || '').toLowerCase());
    if (stateSensitive && !verdict.matchesState) return false;
    const threshold = strict ? 68 : 52;
    return verdict.score >= threshold;
  }
}

module.exports = {
  VisionMatcherService,
  normalizeVisionMode,
  stateDisplayLabel
};
