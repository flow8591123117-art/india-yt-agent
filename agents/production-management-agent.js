const path = require('path');
const fs = require('fs').promises;
const { Logger } = require('../utils/logger');
const { AIVideoGenerator } = require('../utils/ai-video-generator');
const { SceneRepairService } = require('../utils/scene-repair-service');
const { getMediaDuration } = require('../utils/ffmpeg');
const { writeCaptionArtifacts } = require('../utils/kinetic-captions-service');
const { buildNarrationBeats, buildShotTimeline, stripVocalTags } = require('../utils/narration-timeline');
const { getVideoLanguageConfig } = require('../utils/language-config');
const { VisionMatcherService, normalizeVisionMode } = require('../utils/vision-matcher-service');
const { normalizeMotionIntensity } = require('../utils/anime-fx-service');

class ProductionManagementAgent {
  constructor(db, credentials, options = {}) {
    this.db = db;
    this.credentials = credentials;
    this.dataRoot = options.dataRoot || path.join(__dirname, '..', 'data');
    this.logger = new Logger('ProductionManagement');
    this.pipeline = [];
    this.assets = new Map();
    this.aiVideoGenerator = new AIVideoGenerator(credentials, { db });
    this.sceneRepair = new SceneRepairService(db, this.aiVideoGenerator, { logger: this.logger });
    this.visionMatcher = new VisionMatcherService({ gemini: this.aiVideoGenerator.gemini, logger: this.logger });
  }

  async initialize() {
    this.logger.info('Initializing Production Management Agent...');
    await this.setupDirectories();
    await this.loadPipeline();
    return true;
  }

  resolveDataRoot() {
    return this.dataRoot || path.join(__dirname, '..', 'data');
  }

  async setupDirectories() {
    const root = this.resolveDataRoot();
    const subdirs = ['production', 'assets', 'videos', 'audio', 'scripts', 'captions'];
    for (const sub of subdirs) {
      await fs.mkdir(path.join(root, sub), { recursive: true });
    }
    await fs.mkdir(path.join(__dirname, '..', 'temp', 'processing'), { recursive: true });
  }

  async loadPipeline() {
    try {
      const pipeline = await this.db.getProductionPipeline();
      this.pipeline = pipeline || [];
    } catch (error) {
      this.logger.warn('No existing pipeline found, starting fresh');
    }
  }

  async processContent(contentData) {
    try {
      this.logger.info('Processing content for production...');
      
      const { strategy, script, thumbnail, seo, jobId = null, captionStyle = null, motionEffect = null } = contentData;
      
      // Create production entry
      const productionId = this.generateProductionId();
      
      const productionData = {
        id: productionId,
        strategy,
        script,
        thumbnail,
        seo,
        status: 'processing',
        assets: {
          script: await this.processScript(script),
          thumbnail: await this.processThumbnail(thumbnail, script),
          audio: null, // Will be generated later
          video: null, // Will be generated later
          captions: null // Will be generated later
        },
        timeline: {
          created: new Date().toISOString(),
          scriptReady: new Date().toISOString(),
          thumbnailReady: new Date().toISOString(),
          audioGenerated: null,
          videoGenerated: null,
          captionsGenerated: null,
          readyForUpload: null
        },
        scheduledPublishTime: this.calculatePublishTime(strategy),
        priority: this.calculatePriority(strategy),
        estimatedDuration: script.duration,
        createdAt: new Date().toISOString()
      };
      productionData.jobId = jobId;
      productionData.captionStyle = captionStyle;
      productionData.motionEffect = motionEffect;
      
      // Add to pipeline
      this.pipeline.push(productionData);
      
      // Save to database
      await this.db.saveProductionData(productionData);
      
      // Generate video content
      await this.generateVideoContent(productionData);
      
      // Generate audio narration first so EXACT 3-minute rule uses real TTS duration!
      await this.generateAudioNarration(productionData);
      await this.applyStrictDurationFormatRule(productionData);

      // Generate captions (dimensions & style match resolved Short <180s vs Long >=180s!)
      await this.generateCaptions(productionData);
      
      // Final assembly
      await this.assembleVideo(productionData);

      // Persist a scene-addressable production manifest for selective review and repair.
      await this.sceneRepair.initializeProduction(productionData, this.aiVideoGenerator.lastVideoResult || {});

      // Mark as ready — or simulated, when no real video could be produced
      const simulated = Boolean(productionData.assets.finalVideo?.simulated);
      if (simulated) {
        productionData.status = 'simulated';
        this.logger.warn(`Content ${productionId} produced PLACEHOLDER assets only — it will NOT be uploaded. Check your AI provider keys and FFmpeg installation.`);
      } else {
        productionData.status = 'ready';
        productionData.timeline.readyForUpload = new Date().toISOString();
      }

      await this.db.updateProductionData(productionData);

      this.logger.info(`Content processing complete: ${productionId} (status: ${productionData.status})`);
      return productionData;
    } catch (error) {
      this.logger.error('Failed to process content:', error);
      throw error;
    }
  }

  generateProductionId() {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 15);
    const extra = Math.random().toString(36).substring(2, 15);
    return `prod_${timestamp}_${random}_${extra}`;
  }

  async processScript(script) {
    const scriptPath = path.join(this.dataRoot || path.join(__dirname, '..', 'data'), 'scripts', `${Date.now()}_script.json`);
    
    // Create formatted script for TTS
    const ttsScript = this.formatScriptForTTS(script);
    
    // Save script files
    await fs.writeFile(scriptPath, JSON.stringify(script, null, 2));
    await fs.writeFile(
      scriptPath.replace('.json', '_tts.txt'), 
      ttsScript
    );
    
    return {
      originalPath: scriptPath,
      ttsPath: scriptPath.replace('.json', '_tts.txt'),
      duration: script.duration,
      sections: script.mainContent.sections.length
    };
  }

  formatScriptForTTS(script) {
    let ttsText = '';
    
    // Add hook
    if (script.hook) {
      ttsText += `${script.hook.text}\n\n`;
    }
    
    // Add introduction
    if (script.introduction) {
      ttsText += `${script.introduction.greeting}\n`;
      ttsText += `${script.introduction.topicIntro}\n`;
      ttsText += `${script.introduction.valueProposition}\n`;
      ttsText += `${script.introduction.credibility}\n\n`;
    }
    
    // Add main content smoothly without reading robotic "Section 1:" labels aloud
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        if (Array.isArray(section.content)) {
          section.content.forEach(line => {
            if (typeof line === 'string' && !line.startsWith('[')) {
              ttsText += `${line}\n`;
            }
          });
        } else if (section.steps) {
          section.steps.forEach(step => {
            ttsText += `${step.title}. ${step.description}\n`;
            if (step.tip) ttsText += `${step.tip}\n`;
          });
        } else if (section.items) {
          section.items.forEach(item => {
            ttsText += `${item.title}. ${item.description}\n`;
          });
        } else if (typeof section.content === 'string') {
          ttsText += `${section.content}\n`;
        }

        ttsText += '\n';
      });
    }
    
    // Add conclusion
    if (script.conclusion) {
      script.conclusion.recap.forEach(line => {
        if (typeof line === 'string') {
          ttsText += `${line}\n`;
        }
      });
      ttsText += `\n${script.conclusion.finalThought}\n\n`;
    }
    
    // Add CTA
    if (script.callToAction) {
      ttsText += `${script.callToAction.subscribe}\n`;
      ttsText += `${script.callToAction.like}\n`;
      ttsText += `${script.callToAction.comment}\n`;
    }
    
    return ttsText;
  }

  async processThumbnail(thumbnail, script) {
    try {
      // Try to generate AI thumbnail first
      const thumbnailScript = thumbnail.script || script || { title: thumbnail.title || 'Untitled Video' };
      const aiThumbnail = await this.aiVideoGenerator.generateThumbnail(thumbnailScript, 'ethereal');

      // generateThumbnail returns a simulated placeholder instead of throwing when
      // no image provider works; the designer's real image beats that placeholder.
      if (!aiThumbnail.simulated) {
        return {
          path: aiThumbnail.path,
          originalPath: thumbnail.path,
          dimensions: aiThumbnail.dimensions,
          fileSize: aiThumbnail.fileSize,
          generatedWith: 'AI'
        };
      }
    } catch (error) {
      this.logger.error('AI thumbnail generation failed:', error);
    }

    // Fallback to original processing
    const productionThumbnailPath = path.join(
      this.dataRoot || path.join(__dirname, '..', 'data'), 'assets',
      `thumbnail_${Date.now()}.jpg`
    );

    if (thumbnail.path && await fs.access(thumbnail.path).then(() => true).catch(() => false)) {
      const originalBuffer = await fs.readFile(thumbnail.path);
      await fs.mkdir(path.dirname(productionThumbnailPath), { recursive: true });
      await fs.writeFile(productionThumbnailPath, originalBuffer);
      return {
        path: productionThumbnailPath,
        originalPath: thumbnail.path,
        dimensions: thumbnail.dimensions || { width: 1792, height: 1024 },
        fileSize: thumbnail.fileSize || 0
      };
    }

    // Create placeholder
    await fs.mkdir(path.dirname(productionThumbnailPath), { recursive: true });
    await fs.writeFile(productionThumbnailPath + '.placeholder', 'Thumbnail placeholder');
    return {
      path: productionThumbnailPath + '.placeholder',
      originalPath: thumbnail.path,
      dimensions: thumbnail.dimensions || { width: 1792, height: 1024 },
      fileSize: 0,
      simulated: true
    };
  }

  calculatePublishTime(strategy) {
    // Use strategy's recommended time or calculate optimal time
    if (strategy.bestPublishTime) {
      return strategy.bestPublishTime;
    }
    
    // Default: next optimal publishing window
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    tomorrow.setHours(14, 0, 0, 0); // 2 PM default
    
    return tomorrow.toISOString();
  }

  calculatePriority(strategy) {
    let priority = 50; // Base priority
    
    // Adjust based on estimated views
    if (strategy.estimatedViews > 100000) priority += 30;
    else if (strategy.estimatedViews > 50000) priority += 20;
    else if (strategy.estimatedViews > 10000) priority += 10;
    
    // Adjust based on trend score
    if (strategy.competitorAnalysis && strategy.competitorAnalysis.length > 0) {
      priority += 10;
    }
    
    // Time sensitivity
    const hoursUntilPublish = (new Date(strategy.bestPublishTime) - new Date()) / (1000 * 60 * 60);
    if (hoursUntilPublish < 24) priority += 20;
    else if (hoursUntilPublish < 48) priority += 10;
    
    return Math.min(100, priority);
  }

  formatTimestampMMSS(seconds = 0) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  async applyStrictDurationFormatRule(productionData) {
    // STRICT 3-MINUTE RULE:
    //   actualDuration < 180s (2:59 or below)  => Short (9:16, 1080x1920)
    //   actualDuration >= 180s (3:00 or above) => Long  (16:9, 1920x1080)
    let actualDuration = this.aiVideoGenerator.parseDurationSeconds(productionData.estimatedDuration) || 60;
    const audioPath = productionData.assets?.audio?.path;
    if (audioPath && await this.aiVideoGenerator.isUsableAudioFile(audioPath)) {
      try {
        actualDuration = await getMediaDuration(audioPath);
      } catch (_err) { /* keep estimated */ }
    }
    const prevAspect = productionData.aspectRatio || this.resolveAspectRatio(productionData.strategy);
    const isLong = actualDuration >= 180;
    const nextAspect = isLong ? '16:9' : '9:16';
    const nextRes = isLong ? '1920x1080' : '1080x1920';

    productionData.aspectRatio = nextAspect;
    productionData.contentFormat = isLong ? 'long' : 'short';
    productionData.actualDurationSeconds = Number(actualDuration.toFixed(1));
    productionData.estimatedDuration = this.formatTimestampMMSS(actualDuration);
    if (productionData.assets?.video) {
      productionData.assets.video.aspectRatio = nextAspect;
      productionData.assets.video.orientation = isLong ? 'landscape' : 'portrait';
      productionData.assets.video.resolution = nextRes;
      productionData.assets.video.duration = productionData.estimatedDuration;
    }

    if (prevAspect !== nextAspect) {
      this.logger.info(`Strict 3-min rule switched format: ${prevAspect} -> ${nextAspect} (actual TTS duration: ${actualDuration.toFixed(1)}s)`);
    }

    // Use subtle editorial lower-third subtitles on Long (>=180s) so faces stay unobstructed;
    // keep punchy pop captions on Shorts (<180s)!
    if (isLong) {
      productionData.captionStyle = 'clean-bottom';
      // Append clean YouTube chapter timestamps to SEO description for Long videos
      const rawBeats = productionData.assets?.video?.shotTimeline || [];
      if (rawBeats.length && productionData.seo) {
        const totalWords = rawBeats.reduce((sum, b) => sum + Math.max(1, String(b.text || '').split(/\s+/).filter(Boolean).length), 0) || 1;
        let seenWords = 0;
        const chapters = [];
        let lastLabel = '';
        for (const b of rawBeats) {
          const label = String(b.label || '').trim();
          const t = (seenWords / totalWords) * actualDuration;
          if (label && label !== lastLabel && (!chapters.length || t - chapters[chapters.length - 1].t >= 12)) {
            chapters.push({ t, label: label.slice(0, 48) });
            lastLabel = label;
          }
          seenWords += Math.max(1, String(b.text || '').split(/\s+/).filter(Boolean).length);
        }
        if (chapters.length >= 2) {
          chapters[0].t = 0;
          const chapterBlock = '\n\nChapters:\n' + chapters.map(c => `${this.formatTimestampMMSS(c.t)} ${c.label}`).join('\n');
          const curDesc = String(productionData.seo.description || '');
          if (!/Chapters:\s*\n00:00/i.test(curDesc)) {
            productionData.seo.description = `${curDesc.trim()}${chapterBlock}`.slice(0, 4900);
          }
        }
      }
    } else if (!productionData.captionStyle || productionData.captionStyle === 'clean-bottom') {
      productionData.captionStyle = 'kinetic-pop';
    }
  }

  resolveAspectRatio(strategy = {}) {
    const key = String(strategy?.requestedLengthKey || '').toLowerCase();
    return ['short', 'short_3m'].includes(key) ? '9:16' : '16:9';
  }

  async generateVideoContent(productionData) {
    this.logger.info('Generating dynamic beat-synced visual content...');
    
    try {
      const { script } = productionData;
      const lenKey = String(script?.metadata?.strategy?.requestedLengthKey || productionData?.strategy?.requestedLengthKey || '').toLowerCase();
      const isShort = ['short', 'short_3m'].includes(lenKey);
      const aspectRatio = productionData.aspectRatio || (isShort ? '9:16' : '16:9');
      const orientation = aspectRatio === '9:16' ? 'portrait' : 'landscape';
      const seriesTitle = String(script?.metadata?.strategy?.topic || productionData?.strategy?.topic || script.title || 'Anime Manga').trim();
      const shotBeats = buildNarrationBeats(script, { isShort });

      // Pre-build a STRICT verified pool from the topic + every beat's series/character
      // so a Solo Leveling vs Bleach video NEVER leaks Demon Slayer or random Openverse art!
      const broll = this.aiVideoGenerator.stockBRoll;
      const verifiedPool = broll?.buildVerifiedEntityPool
        ? await broll.buildVerifiedEntityPool(seriesTitle, shotBeats).catch(() => [])
        : [];
      this.logger.info(`Verified visual pool built: ${verifiedPool.length} asset(s) for "${seriesTitle}"`);

      // Dynamic beat-matched pool: match exact character & series per beat (up to 48 shots!)
      const maxVisuals = Math.min(48, Math.max(8, shotBeats.length));
      const sampledBeats = shotBeats.length <= maxVisuals
        ? shotBeats
        : Array.from({ length: maxVisuals }, (_, idx) =>
            shotBeats[Math.round((idx * (shotBeats.length - 1)) / (maxVisuals - 1))]);

      const visualAssets = [];
      const assetIndexByBeat = new Map();
      const pathToIndex = new Map();
      const profile = await this.db.getChannelProfile?.() || {};
      const visualStyle = profile.visual_style || 'ethereal';
      const visionMode = normalizeVisionMode(await this.db.getSetting?.('vision_match_mode'));
      if (this.aiVideoGenerator.gemini && this.visionMatcher) {
        this.visionMatcher.setGeminiClient(this.aiVideoGenerator.gemini);
      }
      this.visionMatcher?.resetSessionBudget?.(visionMode === 'strict' ? 60 : 40);
      const sourceStats = { fandom: 0, safebooru: 0, mangadex: 0, anilist: 0, other: 0, visionScored: 0 };

      for (let i = 0; i < sampledBeats.length; i++) {
        const beat = sampledBeats[i];
        let assetPath = null;

        // First try exact location + character + state (Fandom Wiki stills + Safebooru + MangaDex + AniList)
        // verified via Gemini Vision so "weak E-rank" NEVER gets peak Shadow Monarch art!
        if (broll?.findBestAssetForBeat) {
          try {
            const matched = await broll.findBestAssetForBeat({
              seriesTitle,
              series: beat.series,
              character: beat.character,
              characterState: beat.characterState || 'neutral',
              location: beat.location,
              arcHint: beat.arcHint || null,
              visualQuery: beat.visualQuery,
              text: beat.text,
              orientation,
              verifiedPool,
              visionMatcher: visionMode !== 'off' ? this.visionMatcher : null,
              visionMode
            });
            if (matched?.localPath && /\.(jpe?g|png|webp)$/i.test(matched.localPath)) {
              assetPath = matched.localPath;
              const prov = String(matched.provider || 'other').toLowerCase();
              sourceStats[prov] = (sourceStats[prov] || 0) + 1;
              if (typeof matched.visionScore === 'number') sourceStats.visionScored += 1;
            }
          } catch (_err) { /* fall through to paid image provider only */ }
        }

        // Only try PAID AI image generation (OpenAI / Gemini image) if stock lookup had nothing;
        // NEVER fall back to generic random Openverse anime!
        if (!assetPath && (this.aiVideoGenerator.openai || (this.aiVideoGenerator.gemini && !this.aiVideoGenerator._geminiImageQuotaExhausted))) {
          const prompt = beat.visualQuery || `${beat.series || seriesTitle}: ${beat.character || beat.location || beat.label}`;
          const assets = await this.aiVideoGenerator.generateVisualAssets(prompt, visualStyle, 1);
          assetPath = assets.find(a => /\.(jpe?g|png|webp)$/i.test(String(a))) || null;
        }

        if (assetPath) {
          const isMangaPage = /mangadex_panel_/i.test(assetPath);
          if (isMangaPage && broll?.extractMangaSubPanels) {
            const subPanels = await broll.extractMangaSubPanels(assetPath, 3).catch(() => [assetPath]);
            const pickCrop = subPanels.find(p => !pathToIndex.has(p)) || subPanels[i % subPanels.length] || assetPath;
            assetPath = pickCrop;
          }
          if (!pathToIndex.has(assetPath)) {
            pathToIndex.set(assetPath, visualAssets.length);
            visualAssets.push(assetPath);
          }
          assetIndexByBeat.set(i, pathToIndex.get(assetPath));
        }
      }
      this.logger.info(`Visual matching stats (vision=${visionMode}): fandom=${sourceStats.fandom}, safebooru=${sourceStats.safebooru}, mangadex=${sourceStats.mangadex}, anilist=${sourceStats.anilist}, visionScored=${sourceStats.visionScored}, unique=${visualAssets.length}`);

      const shotTimeline = shotBeats.map((beat, idx) => {
        const beatSeriesNorm = String(beat.series || '').toLowerCase().trim();
        const beatCharNorm = String(beat.character || '').toLowerCase().trim();
        const approxSampled = shotBeats.length <= maxVisuals
          ? idx
          : Math.min(maxVisuals - 1, Math.round((idx * (maxVisuals - 1)) / Math.max(1, shotBeats.length - 1)));

        // Strictly prevent off-by-one interpolation from showing the WRONG anime series!
        let pickedSampled = approxSampled;
        const sampledMatchesSeries = (sIdx) => {
          if (!beatSeriesNorm) return true;
          const sSer = String(sampledBeats[sIdx]?.series || '').toLowerCase().trim();
          return sSer && (sSer === beatSeriesNorm || sSer.includes(beatSeriesNorm) || beatSeriesNorm.includes(sSer));
        };
        if (beatSeriesNorm && (!sampledMatchesSeries(pickedSampled) || !assetIndexByBeat.has(pickedSampled))) {
          let bestIdx = -1;
          let bestScore = Infinity;
          for (let sIdx = 0; sIdx < sampledBeats.length; sIdx++) {
            if (!assetIndexByBeat.has(sIdx) || !sampledMatchesSeries(sIdx)) continue;
            const sChar = String(sampledBeats[sIdx]?.character || '').toLowerCase().trim();
            const charPenalty = (beatCharNorm && sChar && sChar !== beatCharNorm) ? 2.5 : 0;
            const statePenalty = (beat.characterState && sampledBeats[sIdx]?.characterState && beat.characterState !== sampledBeats[sIdx].characterState) ? 1.5 : 0;
            const dist = Math.abs(sIdx - approxSampled) + charPenalty + statePenalty;
            if (dist < bestScore) {
              bestScore = dist;
              bestIdx = sIdx;
            }
          }
          if (bestIdx >= 0) pickedSampled = bestIdx;
        }

        const assetIndex = assetIndexByBeat.has(pickedSampled)
          ? assetIndexByBeat.get(pickedSampled)
          : (assetIndexByBeat.has(approxSampled)
            ? assetIndexByBeat.get(approxSampled)
            : (visualAssets.length ? idx % visualAssets.length : null));
        return { ...beat, assetIndex };
      });
      
      productionData.aspectRatio = aspectRatio;
      productionData.assets.video = {
        visualAssets,
        shotTimeline,
        duration: productionData.estimatedDuration,
        format: 'mp4',
        resolution: aspectRatio === '9:16' ? '1080x1920' : '1920x1080',
        aspectRatio,
        orientation,
        fps: 30,
        generatedWith: 'AI'
      };
      
      productionData.timeline.videoGenerated = new Date().toISOString();
      
      return visualAssets;
    } catch (error) {
      this.logger.error('AI video content generation failed:', error);
      // Fallback to placeholder
      return await this.createVideoElements(productionData);
    }
  }

  async createVideoElements(productionData) {
    const { script } = productionData;
    const elements = [];
    
    // Title slide
    elements.push({
      type: 'title_slide',
      content: script.title,
      duration: 3,
      style: 'modern',
      animation: 'fade_in'
    });
    
    // Content sections
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach((section) => {
        // Section title
        elements.push({
          type: 'section_title',
          content: section.title,
          duration: 2,
          style: 'minimal',
          animation: 'slide_in'
        });
        
        // Content visuals
        if (section.type === 'list_items' && section.items) {
          section.items.forEach(item => {
            elements.push({
              type: 'list_item',
              content: {
                number: item.number,
                title: item.title,
                description: item.description
              },
              duration: 15,
              style: 'countdown',
              animation: 'zoom_in'
            });
          });
        } else if (section.type === 'solution_steps' && section.steps) {
          section.steps.forEach(step => {
            elements.push({
              type: 'step',
              content: {
                number: step.number,
                title: step.title,
                description: step.description
              },
              duration: 20,
              style: 'tutorial',
              animation: 'step_by_step'
            });
          });
        } else {
          // Generic content slide
          elements.push({
            type: 'content_slide',
            content: section.title,
            duration: section.duration || 30,
            style: 'informative',
            animation: 'fade_transition'
          });
        }
      });
    }
    
    // Conclusion slide
    elements.push({
      type: 'conclusion',
      content: 'Key Takeaways',
      duration: 5,
      style: 'summary',
      animation: 'reveal'
    });
    
    // Subscribe reminder
    elements.push({
      type: 'subscribe_reminder',
      content: 'Subscribe for More!',
      duration: 3,
      style: 'call_to_action',
      animation: 'bounce'
    });
    
    return elements;
  }

  async generateAudioNarration(productionData) {
    this.logger.info('Generating AI audio narration...');
    
    try {
      const audioPath = path.join(this.dataRoot || path.join(__dirname, '..', 'data'), 'audio', `${productionData.id}_narration.mp3`);
      
      // Read the TTS script & pass expressive per-beat metadata for Gemini 3.8 TTS
      const ttsText = await fs.readFile(productionData.assets.script.ttsPath, 'utf8');
      const ttsBeats = Array.isArray(productionData.script?.beats) && productionData.script.beats.length
        ? productionData.script.beats
        : null;
      
      // Generate audio using AI TTS and retain the provider evidence returned by the generator.
      const generatedPath = await this.aiVideoGenerator.generateTTSAudio(ttsText, audioPath, { ttsBeats });
      const evidence = this.aiVideoGenerator.lastNarrationResult || {};
      const usable = await this.aiVideoGenerator.isUsableAudioFile(generatedPath);

      productionData.assets.audio = {
        path: generatedPath,
        duration: productionData.estimatedDuration,
        format: 'mp3',
        generatedWith: 'AI',
        quality: usable ? 'high' : null,
        status: usable ? 'ready' : 'unavailable',
        simulated: !usable,
        provider: evidence.provider || null,
        model: evidence.model || null,
        externalTaskId: evidence.externalTaskId || null,
        generatedAt: evidence.generatedAt || new Date().toISOString(),
        cost: evidence.cost || {},
        error: usable ? null : 'No live narration provider returned usable audio',
        intentionalSilence: false
      };

      if (usable) productionData.timeline.audioGenerated = new Date().toISOString();
      return generatedPath;
    } catch (error) {
      this.logger.error('AI audio generation failed:', error);
      return await this.simulateAudioGeneration(productionData, error);
    }
  }

  collectCaptionSegments(script = {}) {
    const segments = [];
    const pushText = (text) => {
      const cleaned = stripVocalTags(String(text || '')).replace(/\s+/g, ' ').trim();
      if (cleaned) segments.push({ text: cleaned });
    };

    if (script.hook?.text) pushText(script.hook.text);
    if (script.introduction) {
      pushText([
        script.introduction.greeting,
        script.introduction.topicIntro,
        script.introduction.valueProposition,
        script.introduction.credibility
      ].filter(Boolean).join(' '));
    }
    if (Array.isArray(script.mainContent?.sections)) {
      for (const section of script.mainContent.sections) {
        if (Array.isArray(section.content)) {
          pushText(section.content.filter(line => typeof line === 'string' && !line.startsWith('[')).join(' '));
        } else if (Array.isArray(section.steps)) {
          pushText(section.steps.map(step => `${step.title}. ${step.description}`).join(' '));
        } else if (Array.isArray(section.items)) {
          pushText(section.items.map(item => `Number ${item.number}: ${item.title}. ${item.description}`).join(' '));
        } else if (typeof section.content === 'string') {
          pushText(section.content);
        }
      }
    }
    if (script.conclusion) {
      pushText([
        ...(Array.isArray(script.conclusion.recap) ? script.conclusion.recap : []),
        script.conclusion.finalThought
      ].filter(Boolean).join(' '));
    }
    if (script.callToAction) {
      pushText([
        script.callToAction.subscribe,
        script.callToAction.like,
        script.callToAction.comment
      ].filter(Boolean).join(' '));
    }
    return segments;
  }

  async generateCaptions(productionData) {
    this.logger.info('Generating captions...');

    const captionsBase = path.join(
      this.dataRoot || path.join(__dirname, '..', 'data'),
      'captions',
      `${productionData.id}_captions`
    );

    const studioSettings = await this.aiVideoGenerator.getStudioMediaSettings().catch(() => ({}));
    const styleId = productionData.captionStyle || studioSettings.captionStyle || 'karaoke-bold';

    let totalDuration = this.aiVideoGenerator.parseDurationSeconds(productionData.estimatedDuration) || 60;
    const audioPath = productionData.assets?.audio?.path;
    if (audioPath && await this.aiVideoGenerator.isUsableAudioFile(audioPath)) {
      try {
        totalDuration = await getMediaDuration(audioPath);
      } catch (_error) { /* keep estimated duration */ }
    }

    const segments = this.collectCaptionSegments(productionData.script);
    let captionsPath = `${captionsBase}.srt`;
    let burnPath = captionsPath;

    if (segments.length > 0) {
      const counts = segments.map(seg => Math.max(1, seg.text.split(/\s+/).filter(Boolean).length));
      const totalWords = counts.reduce((sum, count) => sum + count, 0) || 1;
      const weightedSegments = segments.map((seg, idx) => ({
        text: seg.text,
        duration: Math.max(0.6, (counts[idx] / totalWords) * totalDuration)
      }));
      const aspectRatio = productionData.aspectRatio || productionData.assets?.video?.aspectRatio || this.resolveAspectRatio(productionData.strategy);
      const isShort = aspectRatio === '9:16';
      const artifacts = await writeCaptionArtifacts(weightedSegments, totalDuration, captionsBase, {
        styleId,
        width: isShort ? 1080 : 1920,
        height: isShort ? 1920 : 1080
      });
      captionsPath = artifacts.srtPath;
      burnPath = artifacts.assPath || artifacts.srtPath;
    } else {
      const captions = await this.createSRTCaptions(productionData);
      await fs.mkdir(path.dirname(captionsPath), { recursive: true });
      await fs.writeFile(captionsPath, captions);
    }

    const langCfg = getVideoLanguageConfig(productionData.strategy?.videoLanguage || productionData.script?.metadata?.strategy?.videoLanguage || studioSettings.stored?.video_language);
    productionData.assets.captions = {
      path: captionsPath,
      burnPath,
      styleId,
      format: path.extname(burnPath).slice(1) || 'srt',
      language: langCfg.captionCode,
      autoGenerated: true
    };

    productionData.timeline.captionsGenerated = new Date().toISOString();

    return captionsPath;
  }

  async createSRTCaptions(productionData) {
    const { script } = productionData;
    let srt = '';
    let captionIndex = 1;
    let currentTime = 0;
    
    // Helper function to format time for SRT
    const formatSRTTime = (seconds) => {
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const secs = Math.floor(seconds % 60);
      const ms = Math.floor((seconds % 1) * 1000);
      
      return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
    };
    
    // Process script sections for captions
    const processText = (text, startTime, duration) => {
      const words = text.split(' ');
      const wordsPerCaption = 8; // Optimal words per caption
      
      for (let i = 0; i < words.length; i += wordsPerCaption) {
        const captionWords = words.slice(i, i + wordsPerCaption);
        const captionDuration = (duration / Math.ceil(words.length / wordsPerCaption));
        const captionStartTime = startTime + (i / words.length) * duration;
        const captionEndTime = captionStartTime + captionDuration;
        
        srt += `${captionIndex}\n`;
        srt += `${formatSRTTime(captionStartTime)} --> ${formatSRTTime(captionEndTime)}\n`;
        srt += `${captionWords.join(' ')}\n\n`;
        
        captionIndex++;
      }
    };
    
    // Hook
    if (script.hook && script.hook.text) {
      processText(script.hook.text, currentTime, 5);
      currentTime += 5;
    }
    
    // Introduction
    if (script.introduction) {
      const introText = `${script.introduction.greeting} ${script.introduction.topicIntro} ${script.introduction.valueProposition}`;
      processText(introText, currentTime, 15);
      currentTime += 15;
    }
    
    // Main content
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        let sectionText = '';
        
        if (Array.isArray(section.content)) {
          sectionText = section.content.filter(line => 
            typeof line === 'string' && !line.startsWith('[')
          ).join(' ');
        } else if (section.steps) {
          sectionText = section.steps.map(step => 
            `${step.title}. ${step.description}`
          ).join(' ');
        } else if (section.items) {
          sectionText = section.items.map(item => 
            `Number ${item.number}: ${item.title}. ${item.description}`
          ).join(' ');
        } else if (typeof section.content === 'string') {
          sectionText = section.content;
        }
        
        if (sectionText) {
          processText(sectionText, currentTime, section.duration || 60);
          currentTime += section.duration || 60;
        }
      });
    }
    
    // Conclusion
    if (script.conclusion) {
      const conclusionText = script.conclusion.recap.join(' ') + ' ' + script.conclusion.finalThought;
      processText(conclusionText, currentTime, 30);
      currentTime += 30;
    }
    
    return srt;
  }

  async assembleVideo(productionData) {
    this.logger.info('Assembling final AI-generated video...');
    
    try {
      const finalVideoPath = path.join(this.dataRoot || path.join(__dirname, '..', 'data'), 'videos', `${productionData.id}_final.mp4`);
      const narrationReady = await this.aiVideoGenerator.isUsableAudioFile(productionData.assets.audio?.path);
      if (!narrationReady && productionData.assets.audio?.intentionalSilence !== true) {
        this.logger.warn('Final assembly is blocked until narration succeeds or the operator explicitly confirms an intentional silent video.');
        return await this.simulateVideoAssembly(productionData, 'Narration is missing');
      }

      const totalDurationSec = this.aiVideoGenerator.parseDurationSeconds(productionData.estimatedDuration) || 60;
      let actualDuration = totalDurationSec;
      try {
        if (await this.aiVideoGenerator.isUsableAudioFile(productionData.assets.audio?.path)) {
          actualDuration = await getMediaDuration(productionData.assets.audio.path);
        }
      } catch (_error) { /* keep estimated duration */ }

      const studioSettings = await this.aiVideoGenerator.getStudioMediaSettings().catch(() => ({ stored: {} }));
      const stored = studioSettings.stored || {};
      const profile = await this.db.getChannelProfile?.().catch(() => ({})) || {};
      const aspectRatio = actualDuration >= 180 ? '16:9' : '9:16';
      const isShort = aspectRatio === '9:16';
      productionData.aspectRatio = aspectRatio;
      const motionIntensity = normalizeMotionIntensity(stored.motion_fx_intensity);
      const rawBeats = productionData.assets?.video?.shotTimeline || [];
      const shotTimeline = rawBeats.length
        ? buildShotTimeline(
            { beats: rawBeats },
            actualDuration,
            {
              isShort,
              clipDurationMode: stored.video_clip_duration_mode || 'dynamic',
              minSeconds: Number(stored.video_min_shot_seconds) || undefined,
              maxSeconds: Number(stored.video_max_shot_seconds) || undefined,
              fixedClipDuration: Number(stored.video_clip_duration) || 0
            }
          ).map((shot, idx) => ({ ...shot, assetIndex: rawBeats[idx]?.assetIndex }))
        : [];

      // Use AI Video Generator to create the final video
      const producedPath = await this.aiVideoGenerator.generateVideo(
        productionData.script,
        productionData.assets.video.visualAssets || [],
        productionData.assets.audio.path,
        finalVideoPath,
        {
          jobId: productionData.jobId,
          productionId: productionData.id,
          estimatedDuration: productionData.estimatedDuration,
          captionStyle: productionData.captionStyle,
          motionEffect: productionData.motionEffect,
          motionIntensity,
          channelName: profile.channel_name || '2D AI STUDIO',
          aspectRatio,
          isShort,
          shotTimeline,
          burnCaptions: Boolean(productionData.assets?.captions?.burnPath || productionData.assets?.captions?.path),
          captionsPath: productionData.assets?.captions?.burnPath || productionData.assets?.captions?.path || null
        }
      );

      // The generator falls back to a placeholder .info file when it cannot render
      if (!producedPath || path.extname(producedPath).toLowerCase() !== '.mp4') {
        return await this.simulateVideoAssembly(productionData);
      }

      // Get file stats
      const stats = await fs.stat(finalVideoPath);
      
      productionData.assets.finalVideo = {
        path: finalVideoPath,
        fileSize: stats.size,
        duration: productionData.estimatedDuration,
        generatedWith: 'AI',
        resolution: aspectRatio === '9:16' ? '1080x1920' : '1920x1080',
        format: 'mp4',
        provider: this.aiVideoGenerator.lastVideoResult || { actualProvider: 'slideshow', model: 'local-ffmpeg' }
      };
      productionData.containsSyntheticMedia = Boolean(
        this.aiVideoGenerator.lastVideoResult?.actualProvider &&
        !['slideshow', 'simulation'].includes(this.aiVideoGenerator.lastVideoResult.actualProvider)
      );
      
      this.logger.info('AI video assembly complete');
      return finalVideoPath;
    } catch (error) {
      this.logger.error('AI video assembly failed:', error);
      // Fallback to simulation
      return await this.simulateVideoAssembly(productionData);
    }
  }

  async getPipelineStatus() {
    return this.pipeline.map(item => ({
      id: item.id,
      title: item.script?.title || 'Untitled',
      status: item.status,
      priority: item.priority,
      scheduledPublishTime: item.scheduledPublishTime,
      progress: this.calculateProgress(item)
    }));
  }

  calculateProgress(productionData) {
    const milestones = [
      'scriptReady',
      'thumbnailReady',
      'audioGenerated',
      'videoGenerated',
      'captionsGenerated',
      'readyForUpload'
    ];
    
    const completed = milestones.filter(milestone => 
      productionData.timeline[milestone] !== null
    ).length;
    
    return Math.round((completed / milestones.length) * 100);
  }

  async getNextReadyContent() {
    const ready = this.pipeline
      .filter(item => item.status === 'ready')
      .sort((a, b) => b.priority - a.priority);
    
    return ready[0] || null;
  }

  // Helper method to create dynamic visual prompts from script content
  createVisualPromptsFromScript(script) {
    const prompts = [];
    const baseTitle = String(script?.metadata?.strategy?.topic || script.title || 'Anime Manga').trim();
    if (Array.isArray(script?.beats) && script.beats.length) {
      for (const beat of script.beats) {
        const cue = [beat.character, beat.location, beat.visualQuery].filter(Boolean).join(' ');
        prompts.push(`${baseTitle}: ${cue || beat.label || beat.text.slice(0, 40)}`);
      }
      return prompts.slice(0, 48);
    }

    prompts.push(`${baseTitle}: key cover art`);
    if (script.mainContent && script.mainContent.sections) {
      script.mainContent.sections.forEach(section => {
        if (section.title) {
          prompts.push(`${baseTitle}: ${section.title}`);
        }
      });
    }
    while (prompts.length < 12) {
      prompts.push(`${baseTitle}: manga panel scene ${prompts.length + 1}`);
    }
    return prompts.slice(0, 24);
  }

  // Fallback simulation methods
  async simulateAudioGeneration(productionData, failure = null) {
    const audioPath = path.join(__dirname, '..', 'data', 'audio', `${productionData.id}_narration.mp3`);
    
    await fs.writeFile(audioPath + '.info', JSON.stringify({
      message: 'AI TTS audio would be generated here',
      timestamp: new Date().toISOString()
    }, null, 2));
    
    productionData.assets.audio = {
      path: audioPath + '.info',
      duration: productionData.estimatedDuration,
      format: 'mp3',
      status: 'unavailable',
      simulated: true,
      provider: this.aiVideoGenerator.lastNarrationResult?.provider || 'simulation',
      model: this.aiVideoGenerator.lastNarrationResult?.model || null,
      externalTaskId: this.aiVideoGenerator.lastNarrationResult?.externalTaskId || null,
      generatedAt: this.aiVideoGenerator.lastNarrationResult?.generatedAt || new Date().toISOString(),
      cost: this.aiVideoGenerator.lastNarrationResult?.cost || { billed: false },
      error: failure?.message || this.aiVideoGenerator.lastNarrationResult?.error || 'No live narration provider is configured',
      intentionalSilence: false
    };
    
    return audioPath + '.info';
  }

  async simulateVideoAssembly(productionData, reason = null) {
    const finalVideoPath = path.join(__dirname, '..', 'data', 'videos', `${productionData.id}_final.mp4`);
    
    const assemblyInstructions = {
      message: 'AI video would be assembled here',
      blockedReason: reason,
      assets: productionData.assets,
      timestamp: new Date().toISOString()
    };
    
    await fs.writeFile(
      finalVideoPath + '.assembly.json',
      JSON.stringify(assemblyInstructions, null, 2)
    );
    
    productionData.assets.finalVideo = {
      path: finalVideoPath + '.assembly.json',
      fileSize: 0,
      duration: productionData.estimatedDuration,
      simulated: true,
      blockedReason: reason
    };
    
    return finalVideoPath + '.assembly.json';
  }
}

module.exports = { ProductionManagementAgent };
