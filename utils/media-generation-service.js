const fs = require('fs').promises;
const path = require('path');
const { VideoProviderRegistry, DEFAULT_PROVIDER_ORDER, safeModelError } = require('./video-providers');
const { Logger } = require('./logger');
const { runFFmpeg } = require('./ffmpeg');

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

class MediaGenerationService {
  constructor(db, credentials = {}, options = {}) {
    this.db = db;
    this.registry = options.registry || new VideoProviderRegistry(credentials, options.providerOptions);
    this.logger = options.logger || new Logger('MediaGeneration');
    this.pollIntervalMs = Math.max(10, Number(options.pollIntervalMs ?? process.env.VIDEO_PROVIDER_POLL_MS ?? 5000));
    this.maxPollMs = Math.max(1000, Number(options.maxPollMs ?? process.env.VIDEO_PROVIDER_TIMEOUT_MS ?? 60 * 60 * 1000));
    this.sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async settings() {
    const stored = this.db?.getAllSettings ? await this.db.getAllSettings() : {};
    const provider = process.env.VIDEO_PROVIDER || stored.video_provider || 'slideshow';
    const order = String(process.env.VIDEO_PROVIDER_ORDER || stored.video_provider_order || DEFAULT_PROVIDER_ORDER.join(','))
      .split(',').map(value => value.trim()).filter(Boolean);
    const rawClipMode = String(process.env.VIDEO_CLIP_DURATION_MODE || stored.video_clip_duration_mode || 'dynamic').trim().toLowerCase();
    const rawClipDur = String(process.env.VIDEO_CLIP_DURATION ?? stored.video_clip_duration ?? '').trim().toLowerCase();
    const isDynamic = rawClipMode === 'dynamic' || rawClipMode === 'none' || rawClipMode === 'auto' || rawClipDur === '' || rawClipDur === '0' || rawClipDur === 'none' || rawClipDur === 'dynamic';
    const parsedClipDur = Number(rawClipDur);
    return {
      provider,
      order,
      mode: process.env.VIDEO_GENERATION_MODE || stored.video_generation_mode || 'hybrid',
      clipDurationMode: isDynamic ? 'dynamic' : 'fixed',
      clipDuration: isDynamic ? null : Math.max(2, parsedClipDur || 6),
      minShotSeconds: Math.max(1, Number(process.env.VIDEO_MIN_SHOT_SECONDS || stored.video_min_shot_seconds || 1.5)),
      maxShotSeconds: Math.max(2, Number(process.env.VIDEO_MAX_SHOT_SECONDS || stored.video_max_shot_seconds || 6.0)),
      maxGeneratedSeconds: Math.max(0, Number(process.env.VIDEO_MAX_GENERATED_SECONDS ?? stored.video_max_generated_seconds ?? 0)),
      generateAudio: false,
      resolution: process.env.VIDEO_RESOLUTION || stored.video_resolution || '720p',
      aspectRatio: process.env.VIDEO_ASPECT_RATIO || stored.video_aspect_ratio || '16:9'
    };
  }

  listProviders() { return this.registry.list(); }

  countWords(value) {
    return String(value || '').trim().split(/\s+/).filter(Boolean).length;
  }

  buildScenePlan(script = {}, visualAssets = [], settings = {}) {
    const prompts = [];
    if (Array.isArray(script.beats) && script.beats.length > 0) {
      for (const beat of script.beats) {
        if (!beat?.text) continue;
        const visualDetail = beat.visualQuery || [beat.character, beat.location, beat.text].filter(Boolean).join(', ');
        prompts.push({
          label: beat.label || beat.mood || 'Scene',
          prompt: `${visualDetail}. Cinematic shot matching the dialogue emotion (${beat.mood || 'story'}), natural motion, no captions or on-screen text.`,
          weight: Math.max(1, this.countWords(beat.text)),
          durationHint: Number(beat.durationHint) || null
        });
      }
    } else {
      if (script.hook?.text || script.title) {
        const text = script.hook?.text || script.title;
        prompts.push({
          label: 'Hook',
          prompt: `${text}. Cinematic opening shot, clear subject, intentional camera movement, no captions or on-screen text.`,
          weight: Math.max(1, this.countWords(text))
        });
      }
      for (const section of script.mainContent?.sections || []) {
        const detail = typeof section.content === 'string'
          ? section.content
          : Array.isArray(section.content)
            ? section.content.join(' ')
            : (section.items || section.steps || []).map(item => `${item.title || ''} ${item.description || ''}`).join(' ');
        const text = `${section.title || ''} ${detail}`.trim();
        prompts.push({
          label: section.title || 'Scene',
          prompt: `${text}. Cinematic explanatory B-roll, natural motion, coherent lighting, no captions or on-screen text.`,
          weight: Math.max(1, this.countWords(text))
        });
      }
      if (script.conclusion?.finalThought) {
        prompts.push({
          label: 'Conclusion',
          prompt: `${script.conclusion.finalThought}. Memorable cinematic closing shot, no captions or on-screen text.`,
          weight: Math.max(1, this.countWords(script.conclusion.finalThought))
        });
      }
    }

    if (!prompts.length) return [];

    const minClip = Math.max(1, Number(settings.minClipDuration) || 2);
    const maxClip = Math.max(minClip, Number(settings.maxClipDuration) || 10);
    const totalWeight = prompts.reduce((sum, s) => sum + (s.weight || 1), 0) || 1;
    const targetSeconds = Number(settings.targetDurationSeconds) > 0
      ? Number(settings.targetDurationSeconds)
      : totalWeight / 2.6;
    const rawBudget = Number(settings.maxGeneratedSeconds ?? 0);
    const unlimitedBudget = rawBudget <= 0;
    const budget = unlimitedBudget ? Infinity : rawBudget;
    const isFixed = settings.clipDurationMode === 'fixed' && Number(settings.clipDuration) > 0;

    const scenes = [];
    let allocated = 0;
    for (const [index, scene] of prompts.entries()) {
      const desired = isFixed
        ? Number(settings.clipDuration)
        : (scene.durationHint || (targetSeconds * ((scene.weight || 1) / totalWeight)));
      const remaining = unlimitedBudget ? maxClip : Math.floor(budget - allocated);
      if (!unlimitedBudget && remaining < minClip) break;
      const duration = Math.max(minClip, Math.min(maxClip, Math.round(desired), remaining));
      allocated += duration;
      scenes.push({
        label: scene.label,
        prompt: scene.prompt,
        index,
        duration,
        firstFrame: visualAssets[index % Math.max(1, visualAssets.length)] || null,
        referenceImages: []
      });
    }
    return scenes;
  }

  async generateClips({ jobId, productionId, script, visualAssets = [], outputDir, targetDuration = null }) {
    const settings = await this.settings();
    const routingRequest = {
      duration: settings.clipDuration || 5,
      firstFrame: visualAssets[0] || null,
      generateAudio: settings.generateAudio
    };
    const provider = this.registry.select(settings.provider, settings.order, routingRequest);
    const providerInfo = provider.describe();
    if (provider.id === 'slideshow' || settings.mode === 'slideshow') {
      return { clips: [], requestedProvider: settings.provider, actualProvider: 'slideshow', model: 'local-ffmpeg', settings };
    }

    const caps = provider.capabilities || {};
    const effectiveSettings = {
      ...settings,
      targetDurationSeconds: Number(targetDuration) > 0 ? Number(targetDuration) : 0,
      minClipDuration: Math.max(1, Number(caps.minDuration) || 2),
      maxClipDuration: Math.max(2, Number(caps.maxDuration) || 10)
    };
    const scenes = this.buildScenePlan(script, visualAssets, effectiveSettings);
    const clips = [];
    for (const scene of scenes) {
      const outputPath = path.join(outputDir, `${productionId}_${provider.id}_${String(scene.index).padStart(2, '0')}.mp4`);
      const result = await this.generateClip({
        jobId,
        productionId,
        scene,
        provider,
        outputPath,
        request: {
          prompt: scene.prompt,
          duration: scene.duration,
          firstFrame: scene.firstFrame,
          referenceImages: scene.referenceImages,
          resolution: settings.resolution,
          aspectRatio: settings.aspectRatio,
          generateAudio: settings.generateAudio
        }
      });
      clips.push({ ...scene, path: result.outputPath, provider: provider.id, model: result.task.model, taskId: result.task.external_task_id });
    }
    const models = [...new Set(clips.map(clip => clip.model).filter(Boolean))];
    return {
      clips, requestedProvider: settings.provider, actualProvider: provider.id,
      model: models.join(', ') || providerInfo.model, settings: effectiveSettings
    };
  }

  async generateClip({ jobId, productionId, scene, provider, outputPath, request }) {
    let task = this.db?.findMediaGenerationTask
      ? await this.db.findMediaGenerationTask(jobId, scene.index, provider.id)
      : null;

    if (task?.status === 'succeeded' && task.output_path && await this.isValidVideo(task.output_path)) {
      this.logger.info(`Reusing ${provider.id} scene ${scene.index} from ${task.external_task_id}`);
      return { task, outputPath: task.output_path, reused: true };
    }

    if (!task) {
      task = this.db?.createMediaGenerationTask
        ? await this.db.createMediaGenerationTask({
          jobId, productionId, sceneIndex: scene.index, provider: provider.id, model: provider.model,
          status: 'submitting', request: this.safeRequest(request)
        })
        : { id: `media_${Date.now()}_${scene.index}`, status: 'submitting' };
    }

    let remote;
    try {
      if (task.external_task_id && ['queued', 'running', 'submitting'].includes(task.status)) {
        remote = await provider.getTask(task.external_task_id, task.providerData || {});
      } else {
        await this.assertNotCancelled(jobId, provider, task);
        remote = await provider.createTask(request);
      }
      task = await this.updateTask(task, {
        status: remote.status,
        model: remote.model || task.model,
        externalTaskId: remote.externalTaskId,
        providerData: this.providerData(remote),
        error: remote.error || null
      });

      const started = Date.now();
      while (!TERMINAL.has(remote.status)) {
        if (Date.now() - started > this.maxPollMs) {
          const error = new Error(`${provider.id} did not finish within the configured timeout`);
          error.code = 'MEDIA_PROVIDER_TIMEOUT';
          throw error;
        }
        await this.assertNotCancelled(jobId, provider, task);
        await this.sleep(this.pollIntervalMs);
        remote = await provider.getTask(remote.externalTaskId, task.providerData || {});
        task = await this.updateTask(task, {
          status: remote.status,
          providerData: this.providerData(remote),
          error: remote.error || null
        });
      }

      if (remote.status !== 'succeeded') {
        const error = new Error(remote.error || `${provider.id} video generation ${remote.status}`);
        error.code = remote.status === 'cancelled' ? 'JOB_CANCELLED' : 'MEDIA_PROVIDER_FAILED';
        throw error;
      }

      await provider.downloadResult(remote, outputPath);
      if (!await this.isValidVideo(outputPath)) throw new Error(`${provider.id} returned an invalid MP4 asset`);
      task = await this.updateTask(task, {
        status: 'succeeded', outputPath, completedAt: new Date().toISOString(),
        providerData: this.providerData(remote), error: null
      });
      return { task, outputPath, reused: false };
    } catch (error) {
      await this.updateTask(task, {
        status: error.code === 'JOB_CANCELLED' ? 'cancelled' : 'failed',
        error: safeModelError(error), completedAt: new Date().toISOString()
      });
      throw error;
    }
  }

  safeRequest(request) {
    const reference = value => value ? path.basename(String(value)) : null;
    return {
      prompt: String(request.prompt || '').slice(0, 2000),
      duration: request.duration,
      resolution: request.resolution,
      aspectRatio: request.aspectRatio,
      generateAudio: request.generateAudio,
      firstFrame: reference(request.firstFrame),
      lastFrame: reference(request.lastFrame),
      referenceImages: (request.referenceImages || []).map(reference),
      referenceVideos: (request.referenceVideos || []).map(reference),
      referenceAudios: (request.referenceAudios || []).map(reference)
    };
  }

  providerData(remote = {}) {
    return {
      outputUrl: remote.outputUrl || null,
      taskType: remote.taskType || null,
      model: remote.model || null
    };
  }

  async updateTask(task, changes) {
    if (!this.db?.updateMediaGenerationTask) return { ...task, ...changes, external_task_id: changes.externalTaskId || task.external_task_id, providerData: changes.providerData || task.providerData };
    return this.db.updateMediaGenerationTask(task.id, changes);
  }

  async assertNotCancelled(jobId, provider, task) {
    if (!jobId || !this.db?.getGenerationJob) return;
    const job = await this.db.getGenerationJob(jobId);
    if (!job?.cancelRequested) return;
    if (task?.external_task_id && provider.capabilities.cancellation) {
      await provider.cancelTask(task.external_task_id).catch(() => {});
    }
    const error = new Error(job.details?.cancelReason || 'Generation cancelled by operator');
    error.code = 'JOB_CANCELLED';
    throw error;
  }

  async isValidVideo(filePath) {
    try {
      const buffer = await fs.readFile(filePath);
      if (buffer.length < 1000 || !buffer.subarray(4, 32).toString('ascii').includes('ftyp')) return false;
      await runFFmpeg(['-v', 'error', '-i', filePath, '-f', 'null', '-']);
      return true;
    } catch (_error) {
      return false;
    }
  }
}

module.exports = { MediaGenerationService };
