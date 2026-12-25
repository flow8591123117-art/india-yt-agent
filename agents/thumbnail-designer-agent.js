const sharp = require('sharp');
const path = require('path');
const fs = require('fs').promises;
const { Logger } = require('../utils/logger');

class ThumbnailDesignerAgent {
  constructor(db, credentials, options = {}) {
    this.db = db;
    this.credentials = credentials;
    this.logger = new Logger('ThumbnailDesigner');
    this.templatesPath = path.join(__dirname, '..', 'data', 'thumbnail-templates');
    this.stockBRoll = options.stockBRoll || null;
  }

  escapeXml(text = '') {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  getStockBRoll() {
    if (!this.stockBRoll) {
      const { StockBRollService } = require('../utils/stock-broll-service');
      this.stockBRoll = new StockBRollService(this.credentials || {}, { logger: this.logger });
    }
    return this.stockBRoll;
  }

  async resolveCharacterVisualsForScript(script = {}) {
    const broll = this.getStockBRoll();
    const stripFillerPrefix = s => String(s || '')
      .replace(/^\s*(everything you need to know about|the complete guide to|complete guide to|ultimate guide to|why you need to know about|all about|let'?s talk about)\s+/i, '')
      .trim();
    const titleStr = stripFillerPrefix(script?.title || '');
    const topicStr = stripFillerPrefix(script?.metadata?.strategy?.topic || '');
    // Parse title & topic SEPARATELY so "X vs Y" never concatenates into "X vs Y X"!
    const parsedTitle = broll.extractEntitiesFromTopic(titleStr);
    const parsedTopic = broll.extractEntitiesFromTopic(topicStr);
    const parsed = (parsedTitle.isVs && parsedTitle.sides.length >= 2)
      ? parsedTitle
      : (parsedTopic.isVs && parsedTopic.sides.length >= 2)
        ? parsedTopic
        : (parsedTitle.allTerms.length ? parsedTitle : parsedTopic);

    const beatChars = [];
    const beatSeries = [];
    for (const b of script?.beats || []) {
      if (b?.character && !beatChars.includes(b.character)) beatChars.push(b.character);
      if (b?.series && !beatSeries.includes(b.series)) beatSeries.push(b.series);
    }

    const visuals = [];
    const seenPaths = new Set();
    const pushSaved = (saved, meta = {}) => {
      if (!saved?.localPath || seenPaths.has(saved.localPath)) return;
      seenPaths.add(saved.localPath);
      visuals.push({
        path: saved.localPath,
        label: meta.label || saved.characterName || saved.seriesName || saved.creator || '',
        role: meta.role || saved.role || 'character'
      });
    };

    // For VS topics, prefer exact beat character names or clean VS sides (max 2 unique characters)
    const rawTargets = parsed.isVs && parsed.sides.length >= 2
      ? parsed.sides.slice(0, 2)
      : (beatChars.length ? beatChars.slice(0, 2) : parsed.allTerms.slice(0, 2));
    const targets = rawTargets.map(t => String(t || '').trim().split(/\s+/).slice(0, 3).join(' ')).filter(Boolean);

    // Always infer series hints from script beats AND topic sides (e.g. "Solo Leveling vs Bleach")
    // so short names like "Ichigo" resolve to Ichigo Kurosaki (Bleach) — NEVER Darling in the FranXX!
    const topicSides = parsedTopic.sides || [];
    const topicSeriesHints = parsedTopic.allTerms.filter(t =>
      !rawTargets.some(r => broll.normalizeMatchText(r) === broll.normalizeMatchText(t))
    );
    const beatSeriesFor = (term, idx) => {
      const tNorm = broll.normalizeMatchText(term);
      const exactBeat = (script?.beats || []).find(b =>
        b?.character && (broll.normalizeMatchText(b.character) === tNorm || broll.normalizeMatchText(b.character).includes(tNorm) || tNorm.includes(broll.normalizeMatchText(b.character))) && b.series
      );
      if (exactBeat?.series) return exactBeat.series;
      if (beatSeries[idx]) return beatSeries[idx];
      if (topicSeriesHints[idx]) return topicSeriesHints[idx];
      if (topicSides.length >= 2) {
        const topicLower = String(script?.metadata?.strategy?.topic || '').toLowerCase();
        if (tNorm.includes('ichigo') && topicLower.includes('bleach')) return 'Bleach';
        if ((tNorm.includes('jin') || tNorm.includes('woo')) && topicLower.includes('solo leveling')) return 'Solo Leveling';
      }
      return '';
    };

    for (let i = 0; i < targets.length; i++) {
      const term = targets[i];
      const hintSeries = beatSeriesFor(term, i);
      const fullBeatName = (script?.beats || []).find(b =>
        b?.character && broll.normalizeMatchText(b.character).includes(broll.normalizeMatchText(term))
      )?.character;
      const searchName = fullBeatName && fullBeatName.length > term.length ? fullBeatName : term;
      const ch = await broll.searchAniListCharacter(searchName, hintSeries).catch(() => null);
      if (ch?.assets?.length) {
        const portrait = ch.assets.find(a => a.role === 'character') || ch.assets[0];
        const saved = await broll.downloadAsset(portrait).catch(() => null);
        pushSaved(saved, { label: ch.name || term, role: 'character' });
        continue;
      }
      const sr = await broll.searchMangaSeriesAssets(hintSeries || term, 6).catch(() => []);
      if (sr.length) {
        const best = sr.find(a => a.externalId?.startsWith('char_')) || sr[0];
        const saved = await broll.downloadAsset(best).catch(() => null);
        pushSaved(saved, { label: best.characterName || term, role: 'cover' });
      }
    }

    // Grab an extra banner/cover if we only got 1 visual
    if (visuals.length === 1 && (beatSeries[0] || parsed.allTerms[0])) {
      const sr = await broll.searchMangaSeriesAssets(beatSeries[0] || parsed.allTerms[0], 4).catch(() => []);
      const banner = sr.find(a => a.externalId?.startsWith('banner_') || a.externalId?.startsWith('cover_'));
      if (banner) {
        const saved = await broll.downloadAsset(banner).catch(() => null);
        pushSaved(saved, { label: banner.creator || '', role: 'banner' });
      }
    }

    return { isVs: parsed.isVs && visuals.length >= 2, visuals, sides: targets };
  }

  buildHookText(script = {}, isVs = false) {
    const title = String(script?.title || script?.metadata?.strategy?.topic || 'EXPLAINED').trim();
    const afterColon = title.includes(':') ? title.split(':').slice(1).join(':').trim() : '';
    const source = (afterColon && afterColon.length <= 28 ? afterColon : title)
      .replace(/[!?]+$/, '')
      .trim();
    const words = source.split(/\s+/).filter(Boolean);
    if (isVs) {
      const cleaned = (afterColon || 'ASLI OP LEGEND?')
        .replace(/[:;,.!]+/g, ' ')
        .replace(/\b(KAUN|HAI|WHO|IS|THE)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      const shortHook = cleaned ? cleaned.split(/\s+/).slice(0, 4).join(' ') : 'ASLI OP LEGEND?';
      return shortHook.toUpperCase().slice(0, 26);
    }
    return words.slice(0, 4).join(' ').toUpperCase().slice(0, 28) || 'FULL EXPLAINED';
  }

  async composeArtThumbnail(script = {}, concept = {}, suffix = '') {
    const width = 1280;
    const height = 720;
    const marker = suffix ? `_${suffix}` : '';
    const outputPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail_art${marker}_${Date.now()}.jpg`);
    const resolved = await this.resolveCharacterVisualsForScript(script);
    if (!resolved.visuals.length) return null;

    const langCode = String(script?.metadata?.strategy?.videoLanguage || 'hinglish').toLowerCase();
    const langPillText = langCode === 'english' ? 'ENGLISH' : 'HINDI';
    const langPillSvg = `<g>
      <rect x="${width - 178}" y="26" width="150" height="48" rx="24" fill="#ffffff" stroke="#000000" stroke-width="5"/>
      <text x="${width - 103}" y="60" text-anchor="middle" font-family="Arial Black, Impact, Arial, sans-serif" font-size="28" font-weight="900" fill="#0b0d14">${langPillText}</text>
    </g>`;

    const hookText = this.escapeXml(this.buildHookText(script, resolved.isVs));
    const badgeText = this.escapeXml(
      (resolved.isVs
        ? `${resolved.sides[0] || ''} VS ${resolved.sides[1] || ''}`
        : (resolved.visuals[0]?.label || concept.secondaryText || 'EXPLAINED')
      ).toUpperCase().slice(0, 38)
    );

    if (resolved.isVs && resolved.visuals.length >= 2) {
      // Dramatic split VS clash thumbnail: Character 1 (left) vs Character 2 (right)
      // Use position: 'north' so character faces & hair are cleanly framed without getting cropped!
      const leftImg = await sharp(resolved.visuals[0].path, { failOn: 'none' })
        .resize(640, height, { fit: 'cover', position: 'north' })
        .modulate({ saturation: 1.22, brightness: 0.99 })
        .toBuffer();
      const rightImg = await sharp(resolved.visuals[1].path, { failOn: 'none' })
        .resize(640, height, { fit: 'cover', position: 'north' })
        .modulate({ saturation: 1.22, brightness: 0.99 })
        .toBuffer();

      const rawHookStr = this.buildHookText(script, resolved.isVs);
      const vsFontSize = rawHookStr.length > 20 ? 64 : (rawHookStr.length > 15 ? 76 : 90);
      const overlaySvg = Buffer.from(`
        <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="leftTint" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#6d28d9" stop-opacity="0.38"/>
              <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
            </linearGradient>
            <linearGradient id="rightTint" x1="100%" y1="0%" x2="0%" y2="0%">
              <stop offset="0%" stop-color="#ea580c" stop-opacity="0.38"/>
              <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
            </linearGradient>
            <linearGradient id="bottomScrim" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#000000" stop-opacity="0"/>
              <stop offset="55%" stop-color="#000000" stop-opacity="0.18"/>
              <stop offset="100%" stop-color="#05060b" stop-opacity="0.92"/>
            </linearGradient>
            <filter id="glow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="8" result="blur"/>
              <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
            </filter>
          </defs>
          <rect x="0" y="0" width="640" height="${height}" fill="url(#leftTint)"/>
          <rect x="640" y="0" width="640" height="${height}" fill="url(#rightTint)"/>
          <rect x="0" y="0" width="${width}" height="${height}" fill="url(#bottomScrim)"/>
          <polygon points="632,0 656,0 624,${height} 600,${height}" fill="#facc15" opacity="0.92" filter="url(#glow)"/>
          <circle cx="634" cy="315" r="78" fill="#dc2626" stroke="#fde047" stroke-width="8" filter="url(#glow)"/>
          <text x="634" y="342" text-anchor="middle" font-family="Arial Black, Impact, Arial, sans-serif" font-size="78" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="6" paint-order="stroke">VS</text>
          <rect x="310" y="516" width="660" height="46" rx="23" fill="rgba(5,6,11,0.84)" stroke="#facc15" stroke-width="2.5"/>
          <text x="640" y="548" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" font-weight="800" fill="#fde047">${badgeText}</text>
          <text x="640" y="654" text-anchor="middle" font-family="Arial Black, Impact, Arial, sans-serif" font-size="${vsFontSize}" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="16" paint-order="stroke" letter-spacing="1">${hookText}</text>
          ${langPillSvg}
        </svg>
      `);

      await sharp({ create: { width, height, channels: 4, background: { r: 8, g: 10, b: 18, alpha: 1 } } })
        .composite([
          { input: leftImg, left: 0, top: 0 },
          { input: rightImg, left: 640, top: 0 },
          { input: overlaySvg, left: 0, top: 0 }
        ])
        .jpeg({ quality: 90, mozjpeg: true })
        .toFile(outputPath);

      return outputPath;
    }

    // Single-character hero thumbnail: blurred series backdrop + crisp character portrait + word-safe 2-line hook
    const heroPath = resolved.visuals[0].path;
    const bgPath = resolved.visuals[1]?.path || heroPath;
    const bgImg = await sharp(bgPath, { failOn: 'none' })
      .resize(width, height, { fit: 'cover', position: 'centre' })
      .blur(18)
      .modulate({ brightness: 0.45, saturation: 1.25 })
      .toBuffer();
    const heroImg = await sharp(heroPath, { failOn: 'none' })
      .resize(580, height, { fit: 'cover', position: 'north' })
      .modulate({ saturation: 1.18, brightness: 1.03 })
      .toBuffer();

    const rawHookSource = (() => {
      const title = String(script?.title || script?.metadata?.strategy?.topic || 'EXPLAINED').trim();
      const afterColon = title.includes(':') ? title.split(':').slice(1).join(':').trim() : title;
      const hadQ = /\?/.test(afterColon);
      const cleaned = afterColon.replace(/[:;,.!]+/g, ' ').replace(/\?/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
      return hadQ ? `${cleaned}?` : cleaned;
    })();
    const badgeNorm = badgeText.toLowerCase();
    const skipStart = new Set(['KA', 'KI', 'KE', 'KO', 'OF', 'THE', 'AND', 'IN']);
    const filteredWords = rawHookSource
      .split(/\s+/)
      .filter(Boolean)
      .filter(w => !badgeNorm.includes(w.toLowerCase().replace(/\?$/, '')));
    while (filteredWords.length > 1 && skipStart.has(filteredWords[0])) {
      filteredWords.shift();
    }
    const linePool = (filteredWords.length >= 1 ? filteredWords : rawHookSource.split(/\s+/).filter(Boolean)).slice(0, 6);
    const lines = [];
    let cur = '';
    for (const w of linePool) {
      const next = cur ? `${cur} ${w}` : w;
      if (next.length <= 13 || !cur) {
        cur = next;
      } else if (lines.length < 2) {
        lines.push(cur);
        cur = w;
      } else {
        break;
      }
    }
    if (cur && lines.length < 3) lines.push(cur);
    if (!lines.length) lines.push('EXPLAINED');
    if (lines.length === 1) lines.push('EXPLAINED');
    const textSvg = lines.length === 2
      ? `<text x="58" y="345" font-family="Arial Black, Impact, Arial, sans-serif" font-size="82" font-weight="900" fill="#fde047" stroke="#000000" stroke-width="15" paint-order="stroke">${this.escapeXml(lines[0])}</text>
        <text x="58" y="455" font-family="Arial Black, Impact, Arial, sans-serif" font-size="76" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="14" paint-order="stroke">${this.escapeXml(lines[1])}</text>`
      : `<text x="58" y="315" font-family="Arial Black, Impact, Arial, sans-serif" font-size="72" font-weight="900" fill="#fde047" stroke="#000000" stroke-width="14" paint-order="stroke">${this.escapeXml(lines[0])}</text>
        <text x="58" y="410" font-family="Arial Black, Impact, Arial, sans-serif" font-size="70" font-weight="900" fill="#ffffff" stroke="#000000" stroke-width="13" paint-order="stroke">${this.escapeXml(lines[1])}</text>
        <text x="58" y="505" font-family="Arial Black, Impact, Arial, sans-serif" font-size="70" font-weight="900" fill="#fde047" stroke="#000000" stroke-width="13" paint-order="stroke">${this.escapeXml(lines[2])}</text>`;

    const overlaySvg = Buffer.from(`
      <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="leftFade" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="#05060b" stop-opacity="0.92"/>
            <stop offset="56%" stop-color="#05060b" stop-opacity="0.72"/>
            <stop offset="85%" stop-color="#05060b" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="accentBar" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#f59e0b"/>
            <stop offset="100%" stop-color="#ef4444"/>
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="${width}" height="${height}" fill="url(#leftFade)"/>
        <rect x="700" y="0" width="8" height="${height}" fill="url(#accentBar)" opacity="0.88"/>
        <rect x="54" y="130" width="520" height="52" rx="26" fill="#dc2626"/>
        <text x="314" y="166" text-anchor="middle" font-family="Arial, sans-serif" font-size="26" font-weight="800" fill="#ffffff">${badgeText.slice(0, 26)}</text>
        ${textSvg}
        ${langPillSvg}
      </svg>
    `);

    await sharp(bgImg)
      .composite([
        { input: heroImg, left: 700, top: 0 },
        { input: overlaySvg, left: 0, top: 0 }
      ])
      .jpeg({ quality: 90, mozjpeg: true })
      .toFile(outputPath);

    return outputPath;
  }

  async initialize() {
    this.logger.info('Initializing Thumbnail Designer Agent...');
    await this.ensureTemplatesDirectory();
    return true;
  }

  async ensureTemplatesDirectory() {
    try {
      await fs.mkdir(this.templatesPath, { recursive: true });
      await fs.mkdir(path.join(__dirname, '..', 'uploads', 'thumbnails'), { recursive: true });
    } catch (error) {
      this.logger.error('Failed to create directories:', error);
    }
  }

  async generateThumbnail(script) {
    try {
      this.logger.info(`Generating thumbnail for: ${script.title}`);
      
      // Generate thumbnail concept
      const concept = await this.generateConcept(script);
      
      // Create thumbnail prompt for AI generation
      const prompt = await this.createPrompt(concept);
      
      // Try real character-art thumbnail first (VS split clash or hero portrait — NEVER plain gradient text!)
      let finalThumbnail = await this.composeArtThumbnail(script, concept).catch(err => {
        this.logger.warn(`Character-art thumbnail composition failed: ${err.message}`);
        return null;
      });
      if (!finalThumbnail) {
        const thumbnailPath = await this.createThumbnail(concept);
        finalThumbnail = await this.addTextOverlay(thumbnailPath, concept);
      }
      
      // Optimize for YouTube
      const optimizedThumbnail = await this.optimizeForYouTube(finalThumbnail);
      
      const thumbnailData = {
        path: optimizedThumbnail,
        concept,
        prompt,
        dimensions: { width: 1280, height: 720 },
        fileSize: await this.getFileSize(optimizedThumbnail),
        createdAt: new Date().toISOString()
      };
      
      // Save to database
      await this.db.saveThumbnail(thumbnailData);
      
      this.logger.info('Thumbnail generated successfully');
      return thumbnailData;
    } catch (error) {
      this.logger.error('Failed to generate thumbnail:', error);
      throw error;
    }
  }

  async generateConcept(script) {
    const concepts = {
      tutorial: {
        style: 'clean',
        elements: ['step numbers', 'arrows', 'progress indicators'],
        colors: ['blue', 'white', 'green'],
        emotion: 'helpful'
      },
      explainer: {
        style: 'informative',
        elements: ['icons', 'diagrams', 'question marks'],
        colors: ['purple', 'yellow', 'white'],
        emotion: 'curious'
      },
      list: {
        style: 'numbered',
        elements: ['large numbers', 'countdown', 'highlights'],
        colors: ['red', 'yellow', 'black'],
        emotion: 'exciting'
      },
      review: {
        style: 'comparative',
        elements: ['product image', 'rating stars', 'vs symbol'],
        colors: ['orange', 'gray', 'white'],
        emotion: 'analytical'
      },
      story: {
        style: 'dramatic',
        elements: ['faces', 'emotion', 'journey path'],
        colors: ['dark blue', 'gold', 'white'],
        emotion: 'intriguing'
      }
    };

    const baseConcept = concepts[script.metadata?.strategy?.contentType?.toLowerCase()] || concepts.explainer;
    
    return {
      title: this.formatThumbnailTitle(script.title),
      style: baseConcept.style,
      primaryText: this.extractPrimaryText(script.title),
      secondaryText: this.generateSecondaryText(script),
      elements: baseConcept.elements,
      colors: {
        primary: baseConcept.colors[0],
        secondary: baseConcept.colors[1],
        accent: baseConcept.colors[2]
      },
      emotion: baseConcept.emotion,
      composition: this.selectComposition(),
      effects: this.selectEffects()
    };
  }

  formatThumbnailTitle(title) {
    // Shorten title for thumbnail
    const words = title.split(' ');
    if (words.length > 5) {
      return words.slice(0, 5).join(' ') + '...';
    }
    return title;
  }

  extractPrimaryText(title) {
    // Extract most impactful words
    const impactWords = ['ultimate', 'complete', 'secret', 'truth', 'how', 'why', 'best', 'top', 'guide', 'master'];
    const titleWords = title.toLowerCase().split(' ');
    
    const foundImpactWords = titleWords.filter(word => impactWords.includes(word));
    
    if (foundImpactWords.length > 0) {
      return foundImpactWords[0].toUpperCase();
    }
    
    // Extract numbers if present
    const numbers = title.match(/\d+/);
    if (numbers) {
      return numbers[0];
    }
    
    // Use first significant word
    return titleWords.find(word => word.length > 4)?.toUpperCase() || 'WATCH';
  }

  generateSecondaryText(script) {
    if (script.metadata && script.metadata.strategy) {
      const strategy = script.metadata.strategy;
      
      if (strategy.contentType === 'Tutorial') {
        return 'STEP BY STEP';
      } else if (strategy.contentType === 'List') {
        return 'YOU WON\'T BELIEVE #1';
      } else if (strategy.contentType === 'Review') {
        return 'HONEST REVIEW';
      }
    }
    
    return 'MUST WATCH';
  }

  selectComposition() {
    const compositions = [
      'rule-of-thirds',
      'centered',
      'diagonal',
      'golden-ratio',
      'symmetrical'
    ];
    
    return compositions[Math.floor(Math.random() * compositions.length)];
  }

  selectEffects() {
    return {
      blur: Math.random() > 0.5,
      vignette: Math.random() > 0.7,
      glow: Math.random() > 0.6,
      shadow: true,
      border: Math.random() > 0.8
    };
  }

  async createPrompt(concept) {
    const prompt = `Create a YouTube thumbnail with the following specifications:
    Style: ${concept.style}
    Primary Text: "${concept.primaryText}"
    Secondary Text: "${concept.secondaryText}"
    Color Scheme: ${concept.colors.primary}, ${concept.colors.secondary}, ${concept.colors.accent}
    Elements to include: ${concept.elements.join(', ')}
    Emotional tone: ${concept.emotion}
    Composition: ${concept.composition}
    
    The thumbnail should be eye-catching, professional, and optimized for high click-through rate.
    Resolution: 1280x720px
    Format: High contrast, bold text, clear imagery`;
    
    return prompt;
  }

  async createThumbnail(concept, suffix = '') {
    // Create a base thumbnail using Sharp
    const width = 1280;
    const height = 720;
    
    const marker = suffix ? `_${suffix}` : '';
    const outputPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail${marker}_${Date.now()}.png`);
    
    // Create gradient background
    const svg = `
      <svg width="${width}" height="${height}">
        <defs>
          <linearGradient id="gradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" style="stop-color:${this.hexToRgb(concept.colors.primary)};stop-opacity:1" />
            <stop offset="100%" style="stop-color:${this.hexToRgb(concept.colors.secondary)};stop-opacity:1" />
          </linearGradient>
        </defs>
        <rect width="${width}" height="${height}" fill="url(#gradient)" />
      </svg>
    `;
    
    await sharp(Buffer.from(svg))
      .resize(width, height)
      .png()
      .toFile(outputPath);
    
    return outputPath;
  }

  hexToRgb(color) {
    // Color name to hex mapping
    const colors = {
      'blue': '#0066CC',
      'red': '#CC0000',
      'green': '#00CC66',
      'yellow': '#FFCC00',
      'purple': '#6600CC',
      'orange': '#FF6600',
      'white': '#FFFFFF',
      'black': '#000000',
      'gray': '#808080',
      'dark blue': '#003366',
      'gold': '#FFD700'
    };
    
    return colors[color] || '#000000';
  }

  async addTextOverlay(imagePath, concept, suffix = '') {
    const marker = suffix ? `_${suffix}` : '';
    const outputPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail_final${marker}_${Date.now()}.png`);
    
    // Create text overlay SVG
    const textSvg = `
      <svg width="1280" height="720">
        <style>
          .primary { 
            fill: ${concept.colors.accent === 'white' ? 'white' : 'black'}; 
            font-size: 120px; 
            font-weight: bold; 
            font-family: Arial, sans-serif;
            text-anchor: middle;
          }
          .secondary { 
            fill: ${concept.colors.accent}; 
            font-size: 60px; 
            font-weight: bold; 
            font-family: Arial, sans-serif;
            text-anchor: middle;
          }
          .shadow {
            fill: black;
            opacity: 0.5;
          }
        </style>
        
        <!-- Shadow -->
        <text x="642" y="302" class="primary shadow">${concept.primaryText}</text>
        <text x="642" y="402" class="secondary shadow">${concept.secondaryText}</text>
        
        <!-- Main text -->
        <text x="640" y="300" class="primary">${concept.primaryText}</text>
        <text x="640" y="400" class="secondary">${concept.secondaryText}</text>
      </svg>
    `;
    
    const textOverlay = await sharp(Buffer.from(textSvg)).png().toBuffer();
    
    await sharp(imagePath)
      .composite([{
        input: textOverlay,
        top: 0,
        left: 0
      }])
      .toFile(outputPath);
    
    return outputPath;
  }

  async optimizeForYouTube(imagePath, suffix = '') {
    const marker = suffix ? `_${suffix}` : '';
    const outputPath = path.join(__dirname, '..', 'uploads', 'thumbnails', `thumbnail_optimized${marker}_${Date.now()}.jpg`);
    
    // YouTube optimization: JPEG format, proper compression
    await sharp(imagePath)
      .resize(1280, 720, {
        fit: 'cover',
        position: 'centre'
      })
      .jpeg({
        quality: 90,
        progressive: true,
        optimizeScans: true
      })
      .toFile(outputPath);
    
    // Verify file size (YouTube limit is 2MB)
    const stats = await fs.stat(outputPath);
    if (stats.size > 2 * 1024 * 1024) {
      // Re-compress if too large
      await sharp(imagePath)
        .resize(1280, 720)
        .jpeg({ quality: 80 })
        .toFile(outputPath);
    }
    
    return outputPath;
  }

  async getFileSize(filePath) {
    const stats = await fs.stat(filePath);
    return stats.size;
  }

  async generateABVariants(concept) {
    const concepts = [
      {
        label: 'Color contrast',
        concept: {
          ...concept,
          colors: {
            primary: concept.colors.secondary,
            secondary: concept.colors.primary,
            accent: concept.colors.accent
          }
        }
      },
      {
        label: 'Alternate promise',
        concept: { ...concept, primaryText: this.generateAlternativeText(concept.primaryText) }
      },
      {
        label: 'Centered composition',
        concept: { ...concept, composition: 'centered' }
      }
    ];
    const variants = [];
    for (let index = 0; index < concepts.length; index++) {
      const { label, concept: variantConcept } = concepts[index];
      const suffix = `experiment_${index + 1}`;
      const base = await this.createThumbnail(variantConcept, suffix);
      const overlay = await this.addTextOverlay(base, variantConcept, suffix);
      const optimized = await this.optimizeForYouTube(overlay, suffix);
      variants.push({ label, path: optimized, concept: variantConcept });
    }
    return variants;
  }

  generateAlternativeText(originalText) {
    const alternatives = {
      'HOW': 'WHY',
      'BEST': 'TOP',
      'GUIDE': 'SECRETS',
      'TRUTH': 'FACTS',
      'ULTIMATE': 'COMPLETE'
    };
    
    return alternatives[originalText] || originalText + '!';
  }
}

module.exports = { ThumbnailDesignerAgent };
