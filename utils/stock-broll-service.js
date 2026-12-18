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
    this.seriesPoolCache = new Map();
  }

  extractSeriesTitle(prompt = '') {
    let raw = String(prompt || '').trim();
    raw = raw.replace(/,?\s*(clear visual storytelling|relevant explanatory visual|supporting explanatory visual).*$/i, '').trim();
    if (raw.includes(':')) {
      raw = raw.split(':')[0].trim();
    } else if (raw.includes('|')) {
      raw = raw.split('|')[0].trim();
    }
    raw = raw
      .replace(/^(manga|anime|manhwa)\s+(scene|panel|art)\s*(of|for)?\s*/i, '')
      .replace(/\b(season\s*\d+|episode\s*\d+|chapter\s*\d+|ending|explained|recap|story|journey|breakdown|summary|in hindi|hindi|roman hindi|part\s*\d+)\b.*$/i, '')
      .replace(/[()[\]{}!?.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return raw.split(' ').slice(0, 6).join(' ');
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
    const seenUrls = new Set();
    const pushUnique = (target, item) => {
      if (!item?.downloadUrl || seenUrls.has(item.downloadUrl)) return;
      seenUrls.add(item.downloadUrl);
      target.push(item);
    };

    // 1. MangaDex: real manga/manhwa chapter panels + official cover art
    const mdSearch = await this.fetchJsonSafe(
      `https://api.mangadex.org/manga?title=${encodeURIComponent(cleanTitle)}&limit=1&includes[]=cover_art`
    );
    const mdManga = mdSearch?.data?.[0];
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
        `https://api.mangadex.org/manga/${mdManga.id}/feed?translatedLanguage%5B%5D=en&limit=6&order%5Bchapter%5D=asc`
      );
      const chapter = (feed?.data || []).find(c => !c.attributes?.externalUrl && Number(c.attributes?.pages || 0) >= 3);
      if (chapter?.id) {
        const atHome = await this.fetchJsonSafe(`https://api.mangadex.org/at-home/server/${chapter.id}`);
        const hash = atHome?.chapter?.hash;
        const files = atHome?.chapter?.dataSaver?.length ? atHome.chapter.dataSaver : atHome?.chapter?.data;
        const folder = atHome?.chapter?.dataSaver?.length ? 'data-saver' : 'data';
        if (atHome?.baseUrl && hash && Array.isArray(files) && files.length) {
          const startIdx = files.length > 4 ? 1 : 0;
          const step = Math.max(1, Math.floor((files.length - startIdx) / Math.min(8, files.length)));
          for (let i = startIdx; i < files.length && mdItems.length < perPage; i += step) {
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
              license: 'MangaDex chapter panel',
              width: null,
              height: null,
              duration: null
            });
          }
        }
      }
    }

    // 2. AniList: official banner, cover & character face portraits (Manga & Anime)
    for (const mediaType of ['MANGA', 'ANIME']) {
      if (alItems.length >= perPage) break;
      const alData = await this.fetchJsonSafe('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `query($s:String,$t:MediaType){Media(search:$s,type:$t){id siteUrl title{english romaji} bannerImage coverImage{extraLarge} characters(perPage:10,sort:ROLE){nodes{name{full} siteUrl image{large}}}}}`,
          variables: { s: cleanTitle, t: mediaType }
        })
      });
      const media = alData?.data?.Media;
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
        if (alItems.length >= perPage + 4) break;
        if (ch?.image?.large && !/default\.jpg/i.test(ch.image.large)) {
          pushUnique(alItems, {
            provider: 'anilist',
            mediaType: 'image',
            externalId: `char_${media.id}_${String(ch.name?.full || '').replace(/\W+/g, '_')}`,
            downloadUrl: ch.image.large,
            sourceUrl: ch.siteUrl || seriesUrl,
            creator: `${ch.name?.full || 'Character'} (${seriesName})`,
            creatorUrl: ch.siteUrl || seriesUrl,
            license: 'AniList character art',
            width: null,
            height: null,
            duration: null
          });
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
    return results;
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

  async searchOpenverse(query, { mediaType = 'photo', orientation = 'landscape', perPage = 12 } = {}) {
    if (mediaType === 'video') return [];
    const aspect = orientation === 'portrait' ? 'tall' : 'wide';
    const queries = [query, 'anime illustration', 'manga artwork', 'fantasy anime art', 'japanese digital art'];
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

    const response = await this.fetchImpl(asset.downloadUrl);
    if (!response.ok) {
      throw new Error(`Failed to download stock ${asset.mediaType} (${response.status})`);
    }
    let buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 512) {
      throw new Error(`Downloaded stock ${asset.mediaType} was empty or truncated`);
    }
    if (asset.mediaType === 'image') {
      buffer = await this.extractBestMangaPanel(buffer);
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
