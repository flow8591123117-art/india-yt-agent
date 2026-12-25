const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { Logger } = require('./logger');

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'your',
  'their', 'there', 'where', 'when', 'what', 'which', 'while', 'have', 'has',
  'will', 'would', 'could', 'should', 'been', 'being', 'more', 'most', 'some',
  'very', 'just', 'like', 'make', 'made', 'over', 'under', 'only', 'also',
  'scene', 'cinematic', 'shot', 'camera', 'movement', 'captions', 'screen', 'text',
  'explanatory', 'b-roll', 'natural', 'motion', 'coherent', 'lighting', 'opening'
]);

function extractSearchQuery(prompt = '', fallback = 'technology workspace') {
  const words = String(prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length >= 3 && !STOP_WORDS.has(word));

  const unique = [...new Set(words)].slice(0, 4);
  return unique.join(' ') || fallback;
}

class StockBRollService {
  constructor(credentials = {}, options = {}) {
    const resolved = credentials?.credentials || credentials || {};
    this.pexelsApiKey = options.pexelsApiKey || resolved.pexels?.apiKey || process.env.PEXELS_API_KEY || null;
    this.pixabayApiKey = options.pixabayApiKey || resolved.pixabay?.apiKey || process.env.PIXABAY_API_KEY || null;
    this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'data', 'stock-cache');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.logger = options.logger || new Logger('StockBRoll');
    this.sessionSeenIds = new Set();
    this.sessionUseCounts = new Map();
    this.seriesPoolCache = new Map();
    this.characterPoolCache = new Map();
    this.fandomCache = new Map();
    this.safebooruCache = new Map();
  }

  resolveFandomWikiSlug(seriesName = '') {
    const norm = this.normalizeMatchText(seriesName);
    if (!norm) return null;
    const known = {
      'solo leveling': 'solo-leveling',
      'bleach': 'bleach',
      'chainsaw man': 'chainsaw-man',
      'jujutsu kaisen': 'jujutsu-kaisen',
      'one piece': 'onepiece',
      'naruto': 'naruto',
      'naruto shippuden': 'naruto',
      'demon slayer': 'kimetsu-no-yaiba',
      'kimetsu no yaiba': 'kimetsu-no-yaiba',
      'attack on titan': 'attackontitan',
      'shingeki no kyojin': 'attackontitan',
      'dragon ball': 'dragonball',
      'dragon ball z': 'dragonball',
      'dragon ball super': 'dragonball',
      'hunter x hunter': 'hunterxhunter',
      'my hero academia': 'myheroacademia',
      'blue lock': 'blue-lock',
      'death note': 'deathnote',
      'tokyo ghoul': 'tokyoghoul',
      'black clover': 'blackclover',
      'vinland saga': 'vinlandsaga',
      'berserk': 'berserk',
      'tower of god': 'towerofgod',
      'omniscient reader': 'omniscient-readers-viewpoint',
      'the beginning after the end': 'tbate',
      'greatest estate developer': 'the-greatest-estate-developer',
      'one punch man': 'onepunchman'
    };
    for (const [k, slug] of Object.entries(known)) {
      if (norm.includes(k)) return slug;
    }
    return norm.replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 36) || null;
  }

  stateSearchKeywords(characterState = '') {
    const s = String(characterState || '').toLowerCase();
    if (s === 'weak') return ['E-rank', 'weak', 'early', 'hunter'];
    if (s === 'injured') return ['injured', 'bleeding', 'hurt', 'defeated'];
    if (s === 'training') return ['training', 'workout', 'quest'];
    if (s === 'transformed') return ['Bankai', 'awakened', 'transformed', 'hollow'];
    if (s === 'peak_form') return ['Shadow Monarch', 'final form', 'peak', 'full power'];
    if (s === 'base') return ['anime', 'casual', 'normal'];
    return [];
  }

  async searchFandomWikiImages(seriesName = '', query = '', limit = 6) {
    const slug = this.resolveFandomWikiSlug(seriesName);
    const cleanQ = String(query || '').replace(/[^a-zA-Z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!slug || cleanQ.length < 2) return [];
    const cacheKey = `${slug}:${cleanQ.toLowerCase()}`;
    if (this.fandomCache.has(cacheKey)) return this.fandomCache.get(cacheKey);

    try {
      const apiUrl = `https://${slug}.fandom.com/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanQ)}&gsrnamespace=6&gsrlimit=${Math.min(12, Math.max(limit * 2, 6))}&prop=imageinfo&iiprop=url|mime|size&format=json`;
      const data = await this.fetchJsonSafe(apiUrl, {
        headers: { 'User-Agent': 'india-yt-agent/3.0 (educational explainer tool)' }
      });
      const pages = Object.values(data?.query?.pages || {});
      const results = [];
      for (const p of pages) {
        const title = String(p?.title || '');
        const info = p?.imageinfo?.[0];
        if (!info?.url) continue;
        // Skip trailer/video thumbnails, tiny icons, logos, and text-only chapter covers
        if (/(trailer|pv|cm\b|teaser|logo|icon|symbol|banner|volume|button|chibi|sprite|予告|特報|本予告)/i.test(title)) continue;
        if (!/^image\/(png|jpe?g|webp)$/i.test(String(info.mime || ''))) continue;
        if ((info.width || 0) < 360 || (info.height || 0) < 260) continue;
        results.push({
          provider: 'fandom',
          mediaType: 'image',
          externalId: `wiki_${slug}_${String(p.pageid || results.length)}`,
          downloadUrl: info.url,
          sourceUrl: `https://${slug}.fandom.com/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
          creator: `${title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '')} (${seriesName})`,
          creatorUrl: `https://${slug}.fandom.com`,
          referer: `https://${slug}.fandom.com/`,
          seriesName,
          role: 'still',
          license: 'Fandom wiki episode/character still',
          width: info.width,
          height: info.height,
          duration: null
        });
        if (results.length >= limit) break;
      }
      this.fandomCache.set(cacheKey, results);
      return results;
    } catch (_err) {
      this.fandomCache.set(cacheKey, []);
      return [];
    }
  }

  async searchSafebooruImages(seriesName = '', character = '', characterState = '', limit = 4) {
    const normalizeTag = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const charTag = normalizeTag(character);
    if (!charTag || charTag.length < 3) return [];
    const formMap = {
      transformed: ['bankai', 'hollow'],
      peak_form: ['shadow_monarch'],
      injured: ['injured', 'blood'],
      weak: ['scared', 'crying']
    };
    const extraTags = formMap[String(characterState || '').toLowerCase()] || [];
    const tries = [];
    if (extraTags.length) tries.push(`${charTag}+${extraTags[0]}`);
    tries.push(charTag);

    for (const tags of tries) {
      if (this.safebooruCache.has(tags)) {
        const cached = this.safebooruCache.get(tags);
        if (cached.length) return cached;
        continue;
      }
      try {
        const url = `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=${Math.min(8, limit * 2)}&tags=${encodeURIComponent(tags)}`;
        const data = await this.fetchJsonSafe(url, {
          headers: { 'User-Agent': 'india-yt-agent/3.0' }
        });
        if (!Array.isArray(data) || !data.length) {
          this.safebooruCache.set(tags, []);
          continue;
        }
        const results = data
          .filter(item => item?.file_url && (item.width || 0) >= 400 && (item.height || 0) >= 320 && /\.(jpe?g|png|webp)$/i.test(item.file_url))
          .slice(0, limit)
          .map(item => ({
            provider: 'safebooru',
            mediaType: 'image',
            externalId: `sb_${item.id}`,
            downloadUrl: item.file_url,
            sourceUrl: `https://safebooru.org/index.php?page=post&s=view&id=${item.id}`,
            creator: `${character || seriesName} (${seriesName})`,
            creatorUrl: 'https://safebooru.org',
            referer: 'https://safebooru.org/',
            seriesName,
            characterName: character,
            role: 'art',
            license: 'Safebooru public illustration',
            width: item.width,
            height: item.height,
            duration: null
          }));
        this.safebooruCache.set(tags, results);
        if (results.length) return results;
      } catch (_err) {
        this.safebooruCache.set(tags, []);
      }
    }
    return [];
  }

  normalizeMatchText(value = '') {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  hasRelevantOverlap(query = '', candidate = '') {
    const stop = new Set(['the', 'of', 'and', 'for', 'with', 'anime', 'manga', 'manhwa', 'breakdown', 'explained', 'recap', 'power', 'story', 'legend', 'asli', 'kaun', 'part', 'season', 'episode', 'chapter', 'hindi', 'in', 'vs', 'versus', 'op', 'mc', 'mcs', 'top', 'best', 'fight', 'ending', 'review', 'summary', 'analysis', 'secret', 'truth', 'who', 'wins']);
    const qTokens = this.normalizeMatchText(query).split(' ').filter(t => t.length >= 2 && !stop.has(t));
    if (!qTokens.length) return false;
    const cNorm = this.normalizeMatchText(candidate);
    if (!cNorm) return false;
    if (cNorm.includes(qTokens.join(' '))) return true;
    const cTokens = new Set(cNorm.split(' '));
    const hits = qTokens.filter(t => cTokens.has(t) || cNorm.includes(t)).length;
    return hits >= Math.min(qTokens.length, qTokens.length <= 2 ? 1 : 2);
  }

  cleanEntityQuery(raw = '') {
    return String(raw || '')
      .replace(/['"`“”‘’]/g, '')
      .replace(/\b(the\s+legend\s+of|legend\s+of|op\s+mcs?|asli\s+op\s+legend\s+kaun|power\s+breakdown|full\s+breakdown|breakdown|explained|explanation|recap|story|journey|summary|analysis|review|ending|part\s*\d+|season\s*\d+|episode\s*\d+|chapter\s*\d+|in\s+hindi|roman\s+hindi|hindi|hinglish|must\s+watch|who\s+is\s+stronger|who\s+wins)\b/gi, ' ')
      .replace(/[()[\]{}!?.:;|/\\]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  extractEntitiesFromTopic(topic = '') {
    const raw = String(topic || '').trim();
    if (!raw) return { isVs: false, sides: [], allTerms: [] };

    // Split on colons/pipes/em-dashes or spaced hyphens — NEVER split hyphenated names like "Sung Jin-woo"!
    const segments = raw.split(/[:|–—]|\s+-\s+/).map(s => s.trim()).filter(Boolean);
    const sides = [];
    let isVs = false;

    for (const seg of segments) {
      if (/\s+(?:vs\.?|v\/s|versus)\s+/i.test(seg)) {
        isVs = true;
        const parts = seg.split(/\s+(?:vs\.?|v\/s|versus)\s+/i)
          .map(p => this.cleanEntityQuery(p))
          .filter(p => p.length >= 2);
        for (const p of parts) {
          if (!sides.some(existing => this.normalizeMatchText(existing) === this.normalizeMatchText(p))) {
            sides.push(p);
          }
        }
      }
    }

    // Fallback: non-VS clean segments
    if (!sides.length) {
      for (const seg of segments) {
        const cleaned = this.cleanEntityQuery(seg);
        if (cleaned.length >= 2 && !sides.some(e => this.normalizeMatchText(e) === this.normalizeMatchText(cleaned))) {
          sides.push(cleaned);
        }
      }
    }

    const allTerms = [...sides];
    // Include extra series hints from remaining segments (e.g., "Solo Leveling" & "Bleach")
    for (const seg of segments) {
      const cleaned = this.cleanEntityQuery(seg);
      if (cleaned.length >= 2 && !allTerms.some(e => this.normalizeMatchText(e) === this.normalizeMatchText(cleaned))) {
        allTerms.push(cleaned);
      }
    }

    return { isVs, sides: sides.slice(0, 4), allTerms: allTerms.slice(0, 6) };
  }

  async searchAniListCharacter(characterName, seriesHint = '') {
    const cleanName = this.cleanEntityQuery(characterName);
    if (!cleanName || cleanName.length < 2) return null;
    const cacheKey = `char:${this.normalizeMatchText(cleanName)}:${this.normalizeMatchText(seriesHint)}`;
    if (this.characterPoolCache.has(cacheKey)) {
      return this.characterPoolCache.get(cacheKey);
    }

    const alData = await this.fetchJsonSafe('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query($s:String){Page(perPage:5){characters(search:$s,sort:FAVOURITES_DESC){id name{full first last native} siteUrl image{large} media(perPage:5,sort:POPULARITY_DESC){nodes{id type siteUrl title{english romaji} bannerImage coverImage{extraLarge}}}}}}`,
        variables: { s: cleanName }
      })
    });

    const candidates = alData?.data?.Page?.characters || [];
    if (!candidates.length) {
      this.characterPoolCache.set(cacheKey, null);
      return null;
    }

    const hintNorm = this.normalizeMatchText(seriesHint);
    let best = null;
    let bestScore = -1;
    for (const ch of candidates) {
      const fullName = ch?.name?.full || '';
      const mediaTitles = (ch?.media?.nodes || []).map(m => `${m.title?.english || ''} ${m.title?.romaji || ''}`).join(' ');
      let score = 0;
      // Fallback: check AniList Character search if the beat names a character with a hyphenated or Korean name
      if (this.hasRelevantOverlap(cleanName, fullName)) score += 10;
      if (this.normalizeMatchText(fullName) === this.normalizeMatchText(cleanName)) score += 8;
      if (hintNorm && this.hasRelevantOverlap(hintNorm, mediaTitles)) score += 12;
      if (ch?.image?.large && !/default\.jpg/i.test(ch.image.large)) score += 3;
      // AniList's own search already ranks exact aliases (e.g., "Sung Jin-woo" -> "Jin-U Seong") #1!
      if (candidates[0]?.id === ch?.id && ch?.image?.large && !/default\.jpg/i.test(ch.image.large)) score += 10;
      if (score > bestScore) {
        bestScore = score;
        best = ch;
      }
    }

    if (!best || bestScore < 10) {
      this.characterPoolCache.set(cacheKey, null);
      return null;
    }

    const primaryMedia = (best.media?.nodes || []).find(m =>
      hintNorm && this.hasRelevantOverlap(hintNorm, `${m.title?.english || ''} ${m.title?.romaji || ''}`)
    ) || best.media?.nodes?.[0] || null;
    const seriesName = primaryMedia?.title?.english || primaryMedia?.title?.romaji || seriesHint || best.name?.full;
    const assets = [];

    if (best.image?.large && !/default\.jpg/i.test(best.image.large)) {
      assets.push({
        provider: 'anilist',
        mediaType: 'image',
        externalId: `char_${best.id}`,
        downloadUrl: best.image.large,
        sourceUrl: best.siteUrl || `https://anilist.co/character/${best.id}`,
        creator: `${best.name?.full} (${seriesName})`,
        creatorUrl: best.siteUrl || `https://anilist.co/character/${best.id}`,
        characterName: best.name?.full || cleanName,
        seriesName,
        role: 'character',
        license: 'AniList character art',
        width: null,
        height: null,
        duration: null
      });
    }

    if (primaryMedia?.bannerImage) {
      assets.push({
        provider: 'anilist',
        mediaType: 'image',
        externalId: `banner_${primaryMedia.id}`,
        downloadUrl: primaryMedia.bannerImage,
        sourceUrl: primaryMedia.siteUrl || `https://anilist.co/anime/${primaryMedia.id}`,
        creator: seriesName,
        creatorUrl: primaryMedia.siteUrl || `https://anilist.co/anime/${primaryMedia.id}`,
        seriesName,
        role: 'banner',
        license: 'AniList series banner',
        width: null,
        height: null,
        duration: null
      });
    }

    if (primaryMedia?.coverImage?.extraLarge) {
      assets.push({
        provider: 'anilist',
        mediaType: 'image',
        externalId: `cover_${primaryMedia.id}`,
        downloadUrl: primaryMedia.coverImage.extraLarge,
        sourceUrl: primaryMedia.siteUrl || `https://anilist.co/anime/${primaryMedia.id}`,
        creator: seriesName,
        creatorUrl: primaryMedia.siteUrl || `https://anilist.co/anime/${primaryMedia.id}`,
        seriesName,
        role: 'cover',
        license: 'AniList series cover',
        width: null,
        height: null,
        duration: null
      });
    }

    const result = {
      characterName: best.name?.full || cleanName,
      seriesName,
      mediaType: primaryMedia?.type || 'ANIME',
      assets
    };
    this.characterPoolCache.set(cacheKey, result);
    return result;
  }

  extractSeriesTitle(prompt = '') {
    const parsed = this.extractEntitiesFromTopic(prompt);
    if (parsed.allTerms.length) {
      return parsed.allTerms[0].split(' ').slice(0, 5).join(' ');
    }
    return this.cleanEntityQuery(prompt).split(' ').slice(0, 5).join(' ');
  }

  async fetchJsonSafe(url, init = {}) {
    try {
      const response = await this.fetchImpl(url, {
        ...init,
        headers: {
          'User-Agent': 'YouTubeAutomationAgent/3.0',
          ...(init.headers || {})
        }
      });
      if (!response.ok) return null;
      return await response.json();
    } catch (_error) {
      return null;
    }
  }

  async searchMangaSeriesAssets(seriesTitle, perPage = 12) {
    const cleanTitle = this.extractSeriesTitle(seriesTitle);
    if (!cleanTitle || cleanTitle.length < 2) return [];

    const cacheKey = cleanTitle.toLowerCase();
    if (this.seriesPoolCache.has(cacheKey)) {
      return this.seriesPoolCache.get(cacheKey);
    }

    const mdItems = [];
    const alItems = [];
    const charMap = new Map();
    const seenUrls = new Set();
    const pushUnique = (target, item) => {
      if (!item?.downloadUrl || seenUrls.has(item.downloadUrl)) return;
      seenUrls.add(item.downloadUrl);
      target.push(item);
    };

    // 1. MangaDex: STRICT title verification so wrong manga NEVER slips in
    const mdSearch = await this.fetchJsonSafe(
      `https://api.mangadex.org/manga?title=${encodeURIComponent(cleanTitle)}&limit=5&includes[]=cover_art`
    );
    const mdManga = (mdSearch?.data || []).find(item => {
      const titles = [
        item.attributes?.title?.en,
        item.attributes?.title?.ja,
        item.attributes?.title?.ko,
        ...(item.attributes?.altTitles || []).flatMap(t => Object.values(t || {}))
      ].filter(Boolean).join(' ');
      return this.hasRelevantOverlap(cleanTitle, titles);
    });
    if (mdManga?.id) {
      const coverRel = (mdManga.relationships || []).find(r => r.type === 'cover_art');
      const coverFile = coverRel?.attributes?.fileName;
      if (coverFile) {
        pushUnique(mdItems, {
          provider: 'mangadex',
          mediaType: 'image',
          externalId: `cover_${mdManga.id}`,
          downloadUrl: `https://uploads.mangadex.org/covers/${mdManga.id}/${coverFile}`,
          sourceUrl: `https://mangadex.org/title/${mdManga.id}`,
          creator: mdManga.attributes?.title?.en || cleanTitle,
          creatorUrl: `https://mangadex.org/title/${mdManga.id}`,
          license: 'MangaDex official cover reference',
          width: null,
          height: null,
          duration: null
        });
      }

      const feed = await this.fetchJsonSafe(
        `https://api.mangadex.org/manga/${mdManga.id}/feed?translatedLanguage%5B%5D=en&limit=10&order%5Bchapter%5D=asc`
      );
      // Pull panels across up to 3 chapters so Long & 2:50 Shorts have rich, non-repeating story visuals!
      const validChapters = (feed?.data || [])
        .filter(c => !c.attributes?.externalUrl && Number(c.attributes?.pages || 0) >= 4)
        .slice(0, 3);
      for (const chapter of validChapters) {
        if (mdItems.length >= Math.max(perPage, 24)) break;
        const atHome = await this.fetchJsonSafe(`https://api.mangadex.org/at-home/server/${chapter.id}`);
        const hash = atHome?.chapter?.hash;
        const files = atHome?.chapter?.dataSaver?.length ? atHome.chapter.dataSaver : atHome?.chapter?.data;
        const folder = atHome?.chapter?.dataSaver?.length ? 'data-saver' : 'data';
        if (!atHome?.baseUrl || !hash || !Array.isArray(files) || !files.length) continue;
        const startIdx = files.length > 4 ? 1 : 0;
        const targetFromChapter = Math.max(6, Math.ceil(Math.max(perPage, 24) / Math.max(1, validChapters.length)));
        const step = Math.max(1, Math.floor((files.length - startIdx) / Math.min(targetFromChapter, files.length)));
        for (let i = startIdx; i < files.length && mdItems.length < Math.max(perPage, 28); i += step) {
          const fileName = files[i];
          if (!/\.(jpe?g|png|webp)$/i.test(fileName)) continue;
          pushUnique(mdItems, {
            provider: 'mangadex',
            mediaType: 'image',
            externalId: `panel_${chapter.id}_${i}`,
            downloadUrl: `${atHome.baseUrl}/${folder}/${hash}/${fileName}`,
            sourceUrl: `https://mangadex.org/chapter/${chapter.id}`,
            creator: `${cleanTitle} (Ch. ${chapter.attributes?.chapter || '1'})`,
            creatorUrl: `https://mangadex.org/chapter/${chapter.id}`,
            seriesName: cleanTitle,
            role: 'panel',
            license: 'MangaDex chapter panel',
            width: null,
            height: null,
            duration: null
          });
        }
      }
    }

    // 2. AniList: STRICT title-verified banner, cover & character face portraits (Manga & Anime)
    for (const mediaType of ['MANGA', 'ANIME']) {
      if (alItems.length >= perPage) break;
      const alData = await this.fetchJsonSafe('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `query($s:String,$t:MediaType){Page(perPage:5){media(search:$s,type:$t,sort:POPULARITY_DESC){id siteUrl title{english romaji} bannerImage coverImage{extraLarge} characters(perPage:20,sort:ROLE){nodes{name{full first last native} siteUrl image{large}}}}}}`,
          variables: { s: cleanTitle, t: mediaType }
        })
      });
      const media = (alData?.data?.Page?.media || []).find(item =>
        this.hasRelevantOverlap(cleanTitle, `${item?.title?.english || ''} ${item?.title?.romaji || ''}`)
      );
      if (!media) continue;
      const seriesUrl = media.siteUrl || `https://anilist.co/${mediaType.toLowerCase()}/${media.id}`;
      const seriesName = media.title?.english || media.title?.romaji || cleanTitle;

      if (media.coverImage?.extraLarge) {
        pushUnique(alItems, {
          provider: 'anilist',
          mediaType: 'image',
          externalId: `cover_${media.id}`,
          downloadUrl: media.coverImage.extraLarge,
          sourceUrl: seriesUrl,
          creator: seriesName,
          creatorUrl: seriesUrl,
          license: 'AniList series cover',
          width: null,
          height: null,
          duration: null
        });
      }
      for (const ch of (media.characters?.nodes || [])) {
        if (ch?.image?.large && !/default\.jpg/i.test(ch.image.large)) {
          const fullName = String(ch.name?.full || '').trim();
          const item = {
            provider: 'anilist',
            mediaType: 'image',
            externalId: `char_${media.id}_${fullName.replace(/\W+/g, '_')}`,
            downloadUrl: ch.image.large,
            sourceUrl: ch.siteUrl || seriesUrl,
            creator: `${fullName || 'Character'} (${seriesName})`,
            creatorUrl: ch.siteUrl || seriesUrl,
            characterName: fullName,
            license: 'AniList character art',
            width: null,
            height: null,
            duration: null
          };
          // Store every character by full, first, and last name for exact dialogue-beat matching
          const aliases = [fullName, ch.name?.first, ch.name?.last]
            .map(n => String(n || '').toLowerCase().trim())
            .filter(n => n.length >= 2);
          for (const alias of aliases) {
            if (!charMap.has(alias)) charMap.set(alias, item);
          }
          if (alItems.length < Math.max(perPage + 8, 20)) {
            pushUnique(alItems, item);
          }
        }
      }
      if (media.bannerImage) {
        pushUnique(alItems, {
          provider: 'anilist',
          mediaType: 'image',
          externalId: `banner_${media.id}`,
          downloadUrl: media.bannerImage,
          sourceUrl: seriesUrl,
          creator: seriesName,
          creatorUrl: seriesUrl,
          license: 'AniList series banner',
          width: null,
          height: null,
          duration: null
        });
      }
    }

    // Interleave MangaDex covers/panels with AniList character face portraits so faces appear consistently
    const results = [];
    const maxLen = Math.max(mdItems.length, alItems.length);
    for (let i = 0; i < maxLen; i++) {
      if (mdItems[i]) results.push(mdItems[i]);
      if (alItems[i]) results.push(alItems[i]);
    }

    this.seriesPoolCache.set(cacheKey, results);
    this.characterPoolCache.set(cacheKey, charMap);
    return results;
  }

  async buildVerifiedEntityPool(topic = '', beats = []) {
    const entityNames = new Set();
    const charNames = new Set();
    const parsedTopic = this.extractEntitiesFromTopic(topic);
    for (const side of parsedTopic.allTerms) {
      if (side.length >= 2) entityNames.add(side);
    }
    for (const b of beats || []) {
      if (b?.series && String(b.series).trim().length >= 2) entityNames.add(String(b.series).trim());
      if (b?.character && String(b.character).trim().length >= 2) charNames.add(String(b.character).trim());
    }

    const pool = [];
    const seenUrls = new Set();
    const push = (item) => {
      if (!item?.downloadUrl || seenUrls.has(item.downloadUrl)) return;
      seenUrls.add(item.downloadUrl);
      pool.push(item);
    };

    // Resolve exact characters first (automatically discovers their TRUE series name too!)
    for (const ch of charNames) {
      const resolved = await this.searchAniListCharacter(ch);
      if (resolved) {
        resolved.assets.forEach(push);
        if (resolved.seriesName) entityNames.add(resolved.seriesName);
      }
    }

    // Resolve every verified series title (e.g., Solo Leveling AND Bleach!)
    for (const title of entityNames) {
      const seriesAssets = await this.searchMangaSeriesAssets(title, 14);
      seriesAssets.forEach(push);
    }

    return pool;
  }

  async findBestAssetForBeat({ seriesTitle = '', series = null, character = null, characterState = 'neutral', location = null, arcHint = null, visualQuery = null, text = '', orientation = 'landscape', verifiedPool = null, visionMatcher = null, visionMode = 'balanced' } = {}) {
    const useCountOf = (item) => this.sessionUseCounts.get(`${item.provider}:${item.externalId}`) || 0;
    const markUsed = (item) => {
      const key = `${item.provider}:${item.externalId}`;
      this.sessionSeenIds.add(key);
      this.sessionUseCounts.set(key, (this.sessionUseCounts.get(key) || 0) + 1);
      return key;
    };
    const isPortrait = (item) => item?.role === 'character' || String(item?.externalId || '').startsWith('char_');
    const isPanel = (item) => item?.role === 'panel' || String(item?.externalId || '').startsWith('panel_');
    const isStill = (item) => item?.role === 'still' || item?.provider === 'fandom';
    const criteria = { seriesTitle, series: series || seriesTitle, character, characterState, location, text };
    const useVision = Boolean(visionMatcher && visionMode !== 'off' && visionMatcher.isAvailable?.());
    const maxVisionTries = visionMode === 'strict' ? 5 : 3;

    // Verify downloaded candidates via Gemini Vision (rejects wrong form weak<->peak, wrong location, heavy text!)
    const tryPickWithVision = async (candidates = [], maxUses = Infinity) => {
      if (!candidates.length) return null;
      const eligible = candidates.filter(item => useCountOf(item) < maxUses);
      if (!eligible.length) return null;
      const sorted = [...eligible].sort((a, b) => {
        const diff = useCountOf(a) - useCountOf(b);
        if (diff !== 0) return diff;
        if (isStill(a) && !isStill(b)) return -1;
        if (!isStill(a) && isStill(b)) return 1;
        if (isPanel(a) && !isPanel(b)) return -1;
        if (!isPanel(a) && isPanel(b)) return 1;
        return 0;
      });

      if (!useVision) {
        const chosen = sorted[0];
        markUsed(chosen);
        return this.downloadAsset(chosen);
      }

      let bestFallback = null;
      let tries = 0;
      for (const candidate of sorted) {
        if (tries >= maxVisionTries) break;
        let saved = null;
        try {
          saved = await this.downloadAsset(candidate);
        } catch (_err) {
          continue;
        }
        tries += 1;
        const verdict = await visionMatcher.scoreImageForBeat(saved.localPath, criteria, { mode: visionMode });
        if (!verdict) {
          markUsed(candidate);
          return saved;
        }
        saved.visionScore = verdict.score;
        saved.visionReason = verdict.reason;
        if (!bestFallback || verdict.score > bestFallback.visionScore) {
          bestFallback = { candidate, saved, visionScore: verdict.score };
        }
        if (visionMatcher.isAcceptable(verdict, visionMode, criteria)) {
          markUsed(candidate);
          return saved;
        }
      }
      // Strict mode returns null so caller tries next source (e.g. Safebooru / MangaDex / AniList);
      // balanced mode falls back to highest-scored candidate if nothing passed threshold.
      if (visionMode !== 'strict' && bestFallback && bestFallback.visionScore >= 40) {
        markUsed(bestFallback.candidate);
        return bestFallback.saved;
      }
      return null;
    };

    const pickLeastUsed = tryPickWithVision;

    const targetSeries = String(series || '').trim() || this.extractEntitiesFromTopic(seriesTitle).sides[0] || seriesTitle;
    const state = String(characterState || 'neutral').toLowerCase();

    // 0. HIGHEST PRIORITY: Exact LOCATION + CHARACTER + FORM stills via Fandom MediaWiki API!
    //    (e.g. "Double Dungeon Anime Episode", "Sung Jin-woo E-rank hunter", "Ichigo Bankai Byakuya")
    const wikiQueries = [];
    const charClean = this.cleanEntityQuery(character || '');
    const locClean = this.cleanEntityQuery(location || '');
    const arcClean = this.cleanEntityQuery(arcHint || '');
    const stateWords = this.stateSearchKeywords(state);
    if (locClean && locClean.length >= 3) {
      if (charClean) wikiQueries.push(`${charClean} ${locClean}`);
      wikiQueries.push(`${locClean} anime episode`);
      wikiQueries.push(locClean);
    }
    if (charClean && stateWords.length && state !== 'neutral' && state !== 'base') {
      wikiQueries.push(`${charClean} ${stateWords[0]}`);
      if (arcClean) wikiQueries.push(`${charClean} ${arcClean}`);
    }
    if (arcClean && !wikiQueries.includes(arcClean)) {
      wikiQueries.push(arcClean);
    }
    if (wikiQueries.length && targetSeries) {
      const wikiCandidates = [];
      const seenWiki = new Set();
      for (const wq of wikiQueries.slice(0, 3)) {
        const hits = await this.searchFandomWikiImages(targetSeries, wq, 5);
        for (const h of hits) {
          if (!seenWiki.has(h.externalId)) {
            seenWiki.add(h.externalId);
            wikiCandidates.push(h);
          }
        }
      }
      if (wikiCandidates.length) {
        const pickedWiki = await tryPickWithVision(wikiCandidates, 1);
        if (pickedWiki) return pickedWiki;
      }
    }

    // 0b. Form-specific Safebooru art backup when dialogue calls for a distinct state (weak/injured/transformed/peak)
    if (charClean && ['weak', 'injured', 'transformed', 'peak_form'].includes(state)) {
      const booruHits = await this.searchSafebooruImages(targetSeries, charClean, state, 4);
      if (booruHits.length) {
        const pickedBooru = await tryPickWithVision(booruHits, 1);
        if (pickedBooru) return pickedBooru;
      }
    }

    const pool = Array.isArray(verifiedPool) && verifiedPool.length
      ? verifiedPool
      : await this.buildVerifiedEntityPool(seriesTitle, []);

    // 1. Exact beat.character: show portrait FIRST time (max 1 use!), then rotate through
    //    their TRUE series manga panels / other scenes so the same headshot NEVER repeats 10x!
    if (character && String(character).trim().length >= 2) {
      const charInfo = await this.searchAniListCharacter(character, series || seriesTitle);
      if (charInfo?.assets?.length) {
        const freshPortrait = await pickLeastUsed(charInfo.assets.filter(isPortrait), 1);
        if (freshPortrait) return freshPortrait;
      }
      if (charInfo?.seriesName) {
        const seriesAssets = await this.searchMangaSeriesAssets(charInfo.seriesName, 24);
        const freshPanel = await pickLeastUsed(seriesAssets.filter(isPanel), 1);
        if (freshPanel) return freshPanel;
        const freshSeriesOther = await pickLeastUsed(seriesAssets, 1);
        if (freshSeriesOther) return freshSeriesOther;
      }
    }

    // 2. Exact beat.series match (e.g., "Chainsaw Man" line gets Chainsaw Man panels, NEVER Demon Slayer!)
    if (series && String(series).trim().length >= 2) {
      const exactSeriesAssets = await this.searchMangaSeriesAssets(series, 24);
      const freshPanel = await pickLeastUsed(exactSeriesAssets.filter(isPanel), 1);
      if (freshPanel) return freshPanel;
      const freshOther = await pickLeastUsed(exactSeriesAssets, 1);
      if (freshOther) return freshOther;
    }

    // 3. Unused manga panels from the video's VERIFIED topic pool
    if (pool.length) {
      const freshPoolPanel = await pickLeastUsed(pool.filter(isPanel), 1);
      if (freshPoolPanel) return freshPoolPanel;
      const freshPoolAny = await pickLeastUsed(pool, 1);
      if (freshPoolAny) return freshPoolAny;
    }

    // 4. Match spoken dialogue / visualQuery against verified characters & series pool (least-used)
    const clue = this.normalizeMatchText(`${character || ''} ${series || ''} ${location || ''} ${visualQuery || ''} ${text || ''}`);
    if (pool.length && clue) {
      const matched = pool.filter(item => {
        const label = this.normalizeMatchText(`${item.characterName || ''} ${item.seriesName || ''} ${item.creator || ''}`);
        return label && label.split(' ').some(tok => tok.length >= 4 && clue.includes(tok));
      });
      if (matched.length) {
        const hit = await pickLeastUsed(matched);
        if (hit) return hit;
      }
    }

    // 5. Recycle strictly least-used assets inside the VERIFIED pool (always prefers panels over portraits!)
    if (pool.length) {
      const recycled = await pickLeastUsed(pool);
      if (recycled) return recycled;
    }

    // 6. Final fallback to extracting entities from seriesTitle and querying AniList directly
    const topicEntities = this.extractEntitiesFromTopic(seriesTitle);
    for (const term of topicEntities.allTerms) {
      const ch = await this.searchAniListCharacter(term);
      if (ch?.assets?.length) {
        const saved = await pickLeastUsed(ch.assets);
        if (saved) return saved;
      }
      const sr = await this.searchMangaSeriesAssets(term, 18);
      if (sr.length) {
        const saved = await pickLeastUsed(sr);
        if (saved) return saved;
      }
    }

    return null;
  }

  isAvailable() {
    return true;
  }

  configuredProviders() {
    const providers = [];
    if (this.pexelsApiKey) providers.push('pexels');
    if (this.pixabayApiKey) providers.push('pixabay');
    providers.push('openverse');
    return providers;
  }

  async searchPexels(query, { mediaType = 'video', orientation = 'landscape', perPage = 3 } = {}) {
    if (!this.pexelsApiKey) return [];
    const endpoint = mediaType === 'photo'
      ? `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&orientation=${encodeURIComponent(orientation)}&per_page=${perPage}`
      : `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&orientation=${encodeURIComponent(orientation)}&per_page=${perPage}`;

    const response = await this.fetchImpl(endpoint, {
      headers: { Authorization: this.pexelsApiKey }
    });
    if (!response.ok) {
      throw new Error(`Pexels ${mediaType} search failed (${response.status})`);
    }
    const payload = await response.json();

    if (mediaType === 'photo') {
      return (payload.photos || []).map(photo => ({
        provider: 'pexels',
        mediaType: 'image',
        externalId: String(photo.id),
        downloadUrl: photo.src?.large2x || photo.src?.original || photo.src?.landscape,
        sourceUrl: photo.url,
        creator: photo.photographer || 'Pexels contributor',
        creatorUrl: photo.photographer_url || 'https://www.pexels.com',
        license: 'Pexels License (free commercial use, no attribution required)',
        width: photo.width,
        height: photo.height,
        duration: null
      })).filter(item => item.downloadUrl);
    }

    return (payload.videos || []).map(video => {
      const files = (video.video_files || []).filter(file => file.file_type === 'video/mp4' && file.link);
      const preferred = files
        .sort((a, b) => Math.abs((a.width || 0) - 1280) - Math.abs((b.width || 0) - 1280))[0];
      if (!preferred) return null;
      return {
        provider: 'pexels',
        mediaType: 'video',
        externalId: String(video.id),
        downloadUrl: preferred.link,
        sourceUrl: video.url,
        creator: video.user?.name || 'Pexels contributor',
        creatorUrl: video.user?.url || 'https://www.pexels.com',
        license: 'Pexels License (free commercial use, no attribution required)',
        width: preferred.width || video.width,
        height: preferred.height || video.height,
        duration: Number(video.duration || 8)
      };
    }).filter(Boolean);
  }

  async searchPixabay(query, { mediaType = 'video', orientation = 'landscape', perPage = 3 } = {}) {
    if (!this.pixabayApiKey) return [];
    const pxOrientation = orientation === 'portrait' ? 'vertical' : 'horizontal';
    const endpoint = mediaType === 'photo'
      ? `https://pixabay.com/api/?key=${encodeURIComponent(this.pixabayApiKey)}&q=${encodeURIComponent(query)}&image_type=photo&orientation=${pxOrientation}&safesearch=true&per_page=${Math.max(3, perPage)}`
      : `https://pixabay.com/api/videos/?key=${encodeURIComponent(this.pixabayApiKey)}&q=${encodeURIComponent(query)}&safesearch=true&per_page=${Math.max(3, perPage)}`;

    const response = await this.fetchImpl(endpoint);
    if (!response.ok) {
      throw new Error(`Pixabay ${mediaType} search failed (${response.status})`);
    }
    const payload = await response.json();

    if (mediaType === 'photo') {
      return (payload.hits || []).map(hit => ({
        provider: 'pixabay',
        mediaType: 'image',
        externalId: String(hit.id),
        downloadUrl: hit.largeImageURL || hit.webformatURL,
        sourceUrl: hit.pageURL,
        creator: hit.user || 'Pixabay contributor',
        creatorUrl: hit.user ? `https://pixabay.com/users/${encodeURIComponent(hit.user)}-${hit.user_id || ''}/` : 'https://pixabay.com',
        license: 'Pixabay Content License (free commercial use)',
        width: hit.imageWidth,
        height: hit.imageHeight,
        duration: null
      })).filter(item => item.downloadUrl);
    }

    return (payload.hits || []).map(hit => {
      const candidate = hit.videos?.medium || hit.videos?.large || hit.videos?.small;
      if (!candidate?.url) return null;
      return {
        provider: 'pixabay',
        mediaType: 'video',
        externalId: String(hit.id),
        downloadUrl: candidate.url,
        sourceUrl: hit.pageURL,
        creator: hit.user || 'Pixabay contributor',
        creatorUrl: hit.user ? `https://pixabay.com/users/${encodeURIComponent(hit.user)}-${hit.user_id || ''}/` : 'https://pixabay.com',
        license: 'Pixabay Content License (free commercial use)',
        width: candidate.width,
        height: candidate.height,
        duration: Number(hit.duration || 8)
      };
    }).filter(Boolean);
  }

  async searchOpenverse(query, { mediaType = 'photo', orientation = 'landscape', perPage = 12, strict = true } = {}) {
    if (mediaType === 'video') return [];
    const aspect = orientation === 'portrait' ? 'tall' : 'wide';
    // Never inject generic random anime/manga fallback queries — those cause unrelated shows (Demon Slayer, etc.) to leak into the video!
    const queries = strict ? [query] : [query, 'anime illustration', 'manga artwork'];
    const collected = [];

    for (const q of queries) {
      const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=${Math.max(12, perPage)}&aspect_ratio=${aspect}&mature=false`;
      const response = await this.fetchImpl(endpoint, {
        headers: { 'User-Agent': 'YouTubeAutomationAgent/3.0' }
      });
      if (!response.ok) {
        if (q === queries[queries.length - 1] && !collected.length) {
          throw new Error(`Openverse image search failed (${response.status})`);
        }
        continue;
      }
      const payload = await response.json();
      const mapped = (payload.results || [])
        .filter(item => item.url && /\.(jpe?g|png|webp)(\?|$)/i.test(item.url))
        .map(item => ({
          provider: 'openverse',
          mediaType: 'image',
          externalId: String(item.id),
          downloadUrl: item.url,
          sourceUrl: item.foreign_landing_url || item.url,
          creator: item.creator || 'Openverse contributor',
          creatorUrl: item.creator_url || 'https://openverse.org',
          license: `Openverse ${String(item.license || 'CC').toUpperCase()} ${item.license_version || ''}`.trim(),
          width: item.width || null,
          height: item.height || null,
          duration: null
        }));
      collected.push(...mapped);
      if (collected.some(item => !this.sessionSeenIds.has(`${item.provider}:${item.externalId}`))) {
        return collected;
      }
    }

    return collected;
  }

  async search(prompt, options = {}) {
    const query = extractSearchQuery(prompt);
    const results = [];

    if (this.pexelsApiKey) {
      try {
        results.push(...await this.searchPexels(query, options));
      } catch (error) {
        this.logger.warn(`Pexels stock search failed: ${error.message}`);
      }
    }

    if (!results.length && this.pixabayApiKey) {
      try {
        results.push(...await this.searchPixabay(query, options));
      } catch (error) {
        this.logger.warn(`Pixabay stock search failed: ${error.message}`);
      }
    }

    if (!results.length && (options.mediaType || 'video') === 'photo') {
      try {
        results.push(...await this.searchMangaSeriesAssets(prompt, Math.max(10, options.perPage || 10)));
      } catch (error) {
        this.logger.warn(`Manga/Anime image lookup failed: ${error.message}`);
      }
    }

    if (!results.length) {
      try {
        results.push(...await this.searchOpenverse(query, options));
      } catch (error) {
        this.logger.warn(`Openverse stock search failed: ${error.message}`);
      }
    }

    return { query, results };
  }

  async extractBestMangaPanel(buffer) {
    try {
      const meta = await sharp(buffer, { failOn: 'none' }).metadata();
      if (!meta.width || !meta.height || meta.height <= meta.width * 1.45) {
        return buffer;
      }

      const sliceHeight = Math.min(meta.height, Math.max(Math.round(meta.width * 0.9), 340));
      const maxTop = Math.max(0, meta.height - sliceHeight);
      if (maxTop < 20) return buffer;

      const steps = 12;
      let bestTop = Math.round(maxTop * 0.25);
      let bestScore = -1e9;

      for (let i = 0; i <= steps; i++) {
        const top = Math.min(maxTop, Math.max(0, Math.round((maxTop * i) / steps)));
        const { data, info } = await sharp(buffer, { failOn: 'none' })
          .extract({ left: 0, top, width: meta.width, height: sliceHeight })
          .resize(120, 108, { fit: 'fill' })
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        let skin = 0;
        let white = 0;
        let dark = 0;
        let edges = 0;
        const w = info.width;
        const h = info.height;
        const total = w * h;

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const p = (y * w + x) * 3;
            const r = data[p], g = data[p + 1], b = data[p + 2];
            if (r > 235 && g > 235 && b > 235) white++;
            if (r < 32 && g < 32 && b < 32) dark++;
            if (r > 175 && g > 125 && b > 100 && r >= g && g >= b - 10 && (r - b) >= 10 && (r - b) <= 78) {
              skin++;
            }
            if (x > 0) {
              const prev = p - 3;
              const diff = Math.abs(r - data[prev]) + Math.abs(g - data[prev + 1]) + Math.abs(b - data[prev + 2]);
              if (diff > 48) edges++;
            }
          }
        }

        const skinRatio = skin / total;
        const whiteRatio = white / total;
        const darkRatio = dark / total;
        const edgeRatio = edges / total;
        const score = (skinRatio * 14) + (edgeRatio * 4) - (whiteRatio * 3.5) - (darkRatio * 1.5);
        if (score > bestScore) {
          bestScore = score;
          bestTop = top;
        }
      }

      return await sharp(buffer, { failOn: 'none' })
        .extract({ left: 0, top: bestTop, width: meta.width, height: sliceHeight })
        .jpeg({ quality: 92 })
        .toBuffer();
    } catch (_error) {
      return buffer;
    }
  }

  async extractMangaSubPanels(localPath, count = 2) {
    // Detect real white horizontal/vertical gutters on a manga page so we slice out
    // clean individual storyboard panels (never half-cut rows or awkward head chops!)
    try {
      const buf = await fs.readFile(localPath);
      const meta = await sharp(buf, { failOn: 'none' }).metadata();
      if (!meta.width || !meta.height || meta.width < 320 || meta.height < 320) return [localPath];

      const sampleW = 160;
      const sampleH = Math.max(80, Math.min(260, Math.round((meta.height / meta.width) * sampleW)));
      const { data, info } = await sharp(buf, { failOn: 'none' })
        .resize(sampleW, sampleH, { fit: 'fill' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const w = info.width;
      const h = info.height;

      const isWhitePx = (x, y) => {
        const p = (y * w + x) * 3;
        return data[p] > 232 && data[p + 1] > 232 && data[p + 2] > 232;
      };

      const findSpans = (len, isGutter, minLen) => {
        const spans = [];
        let start = -1;
        for (let i = 0; i < len; i++) {
          if (!isGutter(i)) {
            if (start < 0) start = i;
          } else if (start >= 0) {
            if (i - start >= minLen) spans.push([start, i]);
            start = -1;
          }
        }
        if (start >= 0 && len - start >= minLen) spans.push([start, len]);
        return spans;
      };

      // 1. Horizontal rows separated by white gutters
      const rowIsGutter = (y) => {
        let white = 0;
        for (let x = 0; x < w; x++) if (isWhitePx(x, y)) white++;
        return white / w >= 0.88;
      };
      const rowSpans = findSpans(h, rowIsGutter, Math.max(12, Math.round(h * 0.14)));

      // 2. Vertical columns inside each row span
      const boxes = [];
      for (const [ry0, ry1] of rowSpans) {
        const colIsGutter = (x) => {
          let white = 0;
          const spanH = ry1 - ry0;
          for (let y = ry0; y < ry1; y++) if (isWhitePx(x, y)) white++;
          return white / spanH >= 0.88;
        };
        const colSpans = findSpans(w, colIsGutter, Math.max(16, Math.round(w * 0.18)));
        const cols = colSpans.length ? colSpans : [[0, w]];
        for (const [cx0, cx1] of cols) {
          boxes.push([cx0, ry0, cx1, ry1]);
        }
      }

      // If page had no clean gutters, fall back to full page instead of ugly mid-row slices
      if (boxes.length < 2) return [localPath];

      // 3. Score each individual panel by vividness + detail + framing quality minus blank white space
      const scored = [];
      for (const [x0, y0, x1, y1] of boxes) {
        const bw = x1 - x0;
        const bh = y1 - y0;
        const areaFrac = (bw * bh) / (w * h);
        if (areaFrac < 0.06 || areaFrac > 0.88) continue;

        let white = 0;
        let vivid = 0;
        let edges = 0;
        let dark = 0;
        const total = bw * bh;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const p = (y * w + x) * 3;
            const r = data[p], g = data[p + 1], b = data[p + 2];
            if (r > 232 && g > 232 && b > 232) white++;
            if (r < 32 && g < 32 && b < 32) dark++;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 32) vivid++;
            if (x > x0) {
              const prev = p - 3;
              if (Math.abs(r - data[prev]) + Math.abs(g - data[prev + 1]) + Math.abs(b - data[prev + 2]) > 42) edges++;
            }
          }
        }
        const whiteRatio = white / total;
        if (whiteRatio > 0.65) continue; // skip mostly-blank speech-bubble panels

        const left = Math.max(0, Math.floor((x0 / w) * meta.width));
        const top = Math.max(0, Math.floor((y0 / h) * meta.height));
        const width = Math.min(meta.width - left, Math.ceil((bw / w) * meta.width));
        const height = Math.min(meta.height - top, Math.ceil((bh / h) * meta.height));
        if (width < 180 || height < 180) continue;

        const aspect = width / height;
        const aspectBonus = aspect >= 0.45 && aspect <= 2.4 ? 1.2 : -1.0;
        const score = (vivid / total) * 7 + (edges / total) * 5 + areaFrac * 2.5 + aspectBonus - whiteRatio * 4.5 - (dark / total) * 0.8;
        scored.push({ c: { left, top, width, height }, score });
      }

      if (!scored.length) return [localPath];
      scored.sort((a, b) => b.score - a.score);

      const base = localPath.replace(/\.[^.]+$/, '');
      const crops = [];
      const limit = Math.min(count, 3, scored.length);
      for (let i = 0; i < limit; i++) {
        const outPath = `${base}_p2_${i}.jpg`;
        try {
          const st = await fs.stat(outPath);
          if (st.size > 512) {
            crops.push(outPath);
            continue;
          }
        } catch (_err) { /* write below */ }
        await sharp(buf, { failOn: 'none' })
          .extract(scored[i].c)
          .jpeg({ quality: 92 })
          .toFile(outPath);
        crops.push(outPath);
      }
      return crops.length ? crops : [localPath];
    } catch (_err) {
      return [localPath];
    }
  }

  async downloadAsset(asset) {
    if (!asset?.downloadUrl) throw new Error('Stock asset is missing a downloadUrl');
    await fs.mkdir(this.cacheDir, { recursive: true });
    const ext = asset.mediaType === 'video' ? '.mp4' : '.jpg';
    const cacheTag = asset.provider === 'mangadex' ? ':panel_v3' : '';
    const hash = crypto.createHash('sha1').update(`${asset.provider}:${asset.externalId}:${asset.downloadUrl}${cacheTag}`).digest('hex').slice(0, 14);
    const localPath = path.join(this.cacheDir, `${asset.provider}_${asset.externalId}_${hash}${ext}`);

    try {
      const stat = await fs.stat(localPath);
      if (stat.isFile() && stat.size > 512) {
        return { ...asset, localPath, cached: true };
      }
    } catch (_error) {
      // Cache miss; fetch below
    }

    const headers = { 'User-Agent': 'india-yt-agent/3.0 (educational explainer tool)' };
    if (asset.referer) headers.Referer = asset.referer;
    else if (/wikia\.nocookie\.net/i.test(asset.downloadUrl)) headers.Referer = 'https://www.fandom.com/';
    const response = await this.fetchImpl(asset.downloadUrl, { headers });
    if (!response.ok) {
      throw new Error(`Failed to download stock ${asset.mediaType} (${response.status})`);
    }
    let buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 512) {
      throw new Error(`Downloaded stock ${asset.mediaType} was empty or truncated`);
    }
    if (asset.mediaType === 'image') {
      if (asset.provider === 'mangadex') {
        buffer = await this.extractBestMangaPanel(buffer);
      } else {
        // Normalize WebP/PNG/AVIF anime stills cleanly to JPEG for Chrome/FFmpeg compatibility
        buffer = await sharp(buffer, { failOn: 'none' }).jpeg({ quality: 92 }).toBuffer();
      }
    }
    await fs.writeFile(localPath, buffer);
    return { ...asset, localPath, cached: false };
  }

  async fetchForScenes(prompts = [], options = {}) {
    if (!this.isAvailable()) return [];
    const mediaType = options.mediaType || 'video';
    const orientation = options.orientation || 'landscape';
    const maxClips = Math.max(1, Number(options.maxClips || prompts.length || 4));
    const downloaded = [];
    const seenIds = new Set();

    for (const prompt of prompts.slice(0, maxClips)) {
      try {
        const { query, results } = await this.search(prompt, { mediaType, orientation, perPage: 12 });
        const picked = results.find(item => {
          const key = `${item.provider}:${item.externalId}`;
          return !seenIds.has(key) && !this.sessionSeenIds.has(key);
        }) || results.find(item => !seenIds.has(`${item.provider}:${item.externalId}`)) || results[0];
        if (!picked) continue;
        const pickedKey = `${picked.provider}:${picked.externalId}`;
        seenIds.add(pickedKey);
        this.sessionSeenIds.add(pickedKey);
        const saved = await this.downloadAsset(picked);
        downloaded.push({
          ...saved,
          query,
          provenanceSource: {
            title: `${saved.provider.toUpperCase()} stock ${saved.mediaType} by ${saved.creator}`,
            url: saved.sourceUrl,
            sourceType: 'asset_license',
            publisher: saved.provider === 'pexels'
              ? 'Pexels'
              : (saved.provider === 'pixabay'
                ? 'Pixabay'
                : (saved.provider === 'mangadex'
                  ? 'MangaDex'
                  : (saved.provider === 'anilist' ? 'AniList' : 'Openverse'))),
            notes: `${saved.license}. Asset ID: ${saved.externalId}. Query: "${query}".`
          }
        });
      } catch (error) {
        this.logger.warn(`Skipping stock B-roll scene: ${error.message}`);
      }
    }

    return downloaded;
  }
}

module.exports = { StockBRollService, extractSearchQuery };
