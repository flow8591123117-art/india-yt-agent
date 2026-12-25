const { Logger } = require('../utils/logger');
const { AITextService } = require('../utils/ai-text-service');
const { getVideoLanguageConfig } = require('../utils/language-config');

class ScriptWriterAgent {
  constructor(db, credentials) {
    this.db = db;
    this.credentials = credentials;
    this.logger = new Logger('ScriptWriter');
    this.templates = this.loadTemplates();
    this.aiTextService = new AITextService(credentials?.credentials || credentials || {});
  }

  async initialize() {
    this.logger.info('Initializing Script Writer Agent...');
    return true;
  }

  loadTemplates() {
    return {
      tutorial: {
        structure: ['hook', 'introduction', 'problem', 'solution_steps', 'demonstration', 'recap', 'cta'],
        tone: 'educational',
        pacing: 'moderate'
      },
      explainer: {
        structure: ['hook', 'question', 'background', 'explanation', 'examples', 'implications', 'summary', 'cta'],
        tone: 'informative',
        pacing: 'steady'
      },
      list: {
        structure: ['hook', 'introduction', 'list_items', 'bonus_item', 'summary', 'cta'],
        tone: 'engaging',
        pacing: 'quick'
      },
      review: {
        structure: ['hook', 'introduction', 'overview', 'pros', 'cons', 'comparison', 'verdict', 'cta'],
        tone: 'analytical',
        pacing: 'detailed'
      },
      story: {
        structure: ['hook', 'setup', 'conflict', 'journey', 'climax', 'resolution', 'lesson', 'cta'],
        tone: 'narrative',
        pacing: 'dynamic'
      }
    };
  }

  async generateScript(strategy) {
    try {
      this.logger.info(`Generating script for: ${strategy.topic}`);
      
      const template = this.templates[strategy.contentType.toLowerCase()] || this.templates.explainer;
      const aiScript = await this.generateScriptWithAI(strategy, template);
      if (aiScript) {
        aiScript.fullScript = this.formatFullScript(aiScript);
        await this.db.saveScript(aiScript);
        this.logger.info(`Script generated with AI provider: ${aiScript.title}`);
        return aiScript;
      }
      
      this.logger.info('Using template script generation');
      // Generate script components
      const hook = await this.generateHook(strategy);
      const introduction = await this.generateIntroduction(strategy);
      const mainContent = await this.generateMainContent(strategy, template);
      const conclusion = await this.generateConclusion(strategy);
      const cta = await this.generateCTA(strategy);

      // Assemble complete script
      const script = {
        title: await this.generateTitle(strategy),
        hook,
        introduction,
        mainContent,
        conclusion,
        callToAction: cta,
        duration: this.estimateDuration(mainContent),
        tone: template.tone,
        pacing: template.pacing,
        keywords: strategy.keywords,
        claims: [],
        metadata: {
          strategy: strategy,
          generatedAt: new Date().toISOString(),
          version: '1.0'
        }
      };

      // Format for readability
      script.fullScript = this.formatFullScript(script);
      
      // Save to database
      await this.db.saveScript(script);
      
      this.logger.info(`Script generated: ${script.title}`);
      return script;
    } catch (error) {
      this.logger.error('Failed to generate script:', error);
      throw error;
    }
  }

  async generateScriptWithAI(strategy, template) {
    if (!this.aiTextService.isAvailable()) {
      this.logger.info('Using template script generation because no AI text provider is configured');
      return null;
    }

    const langCfg = getVideoLanguageConfig(strategy.videoLanguage || strategy.language);
    const prompt = `You are an elite human YouTube storyteller (NOT an AI writer). Write a gripping, natural ${langCfg.label} script that feels like a passionate friend spilling an insane story face-to-face — zero robotic tone!

Return ONLY valid JSON with this exact shape:
{
  "title": "compelling YouTube title under 100 chars in ${langCfg.label}",
  "hook": "punchy 1-sentence cold hook starting right in the middle of the tension/stakes",
  "introduction": "1 crisp sentence setting up the premise (no welcome-back fluff)",
  "sections": [
    {
      "title": "short dramatic beat label",
      "mood": "action|suspense|epic|sad|comedy|calm",
      "content": ["${langCfg.contentPlaceholder}"],
      "duration": 18,
      "beats": [
        {
          "text": "${langCfg.beatPlaceholder} with optional Gemini TTS inline vocal cues like <short pause>, <long pause>, <gasp>, <laugh>, <sigh>, <breath> placed sparingly ONLY where a real human reacts.",
          "style": "excited and energetic|whispered urgently|suspenseful and slow|warm storytelling|shocked and dramatic|angry intense|calm reflective|playful sarcastic",
          "mood": "action|suspense|epic|sad|comedy|calm",
          "character": "Exact character name mentioned or featured in this line (e.g., Sung Jin-woo, Ichigo Kurosaki, Denji) — REQUIRED, never leave null on character lines",
          "characterState": "weak|base|injured|training|transformed|peak_form|neutral — MUST match what the dialogue says RIGHT NOW! (e.g. 'weak' when talking about E-rank/loser Jin-woo, 'peak_form' ONLY when talking about Shadow Monarch/final form!)",
          "series": "Exact anime/manga/manhwa series name this beat belongs to (e.g., Solo Leveling, Bleach, Chainsaw Man) — REQUIRED on EVERY beat so visuals ALWAYS match the dialogue!",
          "location": "Exact place/setting mentioned (e.g., Double Dungeon, Soul Society, Hueco Mundo, Tokyo alley), or null",
          "arcHint": "Short arc/episode/chapter clue (e.g., 'Double Dungeon Ep 1', 'Soul Society Arc'), or null",
          "visualQuery": "Concrete 4-7 word visual description including FORM and LOCATION matching THIS exact line (e.g. 'Sung Jin-woo E-rank weak injured Double Dungeon')",
          "durationHint": 3.0
        }
      ]
    }
  ],
  "conclusion": "1-2 punchy closing lines with payoff",
  "cta": "natural human subscribe/comment ask (not begging)",
  "claims": [
    { "text": "specific factual claim a reviewer must verify", "riskLevel": "standard|high", "sourceUrls": ["exact supplied source URL"] }
  ]
}

${langCfg.scriptRule}

ANTI-AI HUMAN WRITING RULES (STRICT):
1. ZERO robotic intros or transitions: NEVER write "Namaste dosto", "Aaj ki video mein hum jaanenge", "Welcome back", "Let's dive in", "In conclusion", "Section 1", or "Number 1". Drop straight into tension on word ONE!
2. Write FOR THE EAR, not an essay: average 6–13 words per sentence. ${langCfg.antiAiExamples}
3. Emotional energy & authentic voice: sound hyped when action explodes, quieter when suspense builds, relatable and conversational throughout!
4. Open Loops & Pattern Interrupts: tease twists early and switch energy/emotion every 2–3 beats so viewers never zone out.
5. Expressive Voice Direction: use turn-level "style" on EVERY beat to drive real vocal energy (switch between calm storytelling, whispered suspense, and high-energy excitement!). Use ONLY valid angle-bracket vocal tags (<short pause>, <long pause>, <gasp>, <laugh>, <sigh>, <breath>) inline — never put [excited] or stage directions inside "text". Never put two tags back-to-back.
6. STRICT Dialogue ↔ Visual Sync (Character, Form/State & Location): On EVERY SINGLE beat (even Hook, Intro & Conclusion), fill "series" (exact anime/manga/manhwa title), "character", "characterState" (weak|base|injured|training|transformed|peak_form|neutral), "location", and "arcHint". CRITICAL: If dialogue talks about a character being WEAK/E-RANK/INJURED/SCARED, set "characterState": "weak" or "injured" (NEVER peak_form!). Only use "transformed"/"peak_form" when dialogue explicitly describes their awakened/final OP power! If the dialogue switches from Solo Leveling to Bleach or Chainsaw Man, update "series" and "character" immediately on that beat.

Topic: ${strategy.topic}
Style/content type: ${strategy.contentType}
Angle: ${strategy.angle}
Target audience: ${strategy.targetAudience}
Desired length: ${strategy.requestedLength || process.env.DEFAULT_VIDEO_LENGTH || '8-12 minutes'}
Tone: ${template.tone}
Pacing: ${template.pacing}
Brand voice: ${strategy.brandVoice || langCfg.brandVoiceFallback}
Selected video language: ${langCfg.label} (${langCfg.id}) — FOLLOW THE LANGUAGE RULE ABOVE STRICTLY (overrides any conflicting wording in Brand voice!).
Channel goal: ${strategy.channelGoal || 'keep viewers hooked till the very last second'}
Channel value proposition: ${strategy.channelValueProposition || 'deliver gripping storytelling with zero fluff'}
Editorial rationale: ${strategy.planRationale || 'fit the selected topic and audience'}
Channel constraints: ${strategy.channelConstraints || 'none beyond the factual-safety rules below'}
Preferred call to action: ${strategy.callToAction || 'invite the viewer to subscribe'}
Keywords: ${(strategy.keywords || []).join(', ')}
Research sources: ${JSON.stringify(strategy.researchSources || [])}
Follow the length & format rules strictly (COUNT YOUR SPOKEN WORDS BEFORE RETURNING JSON):
- For 45-58 seconds (Short, <180s, 9:16): 12-16 rapid-fire beats total (MINIMUM 105 words, target 115-145 words, each beat 1.2-2.4s). TITLE < 55 chars with curiosity punch! End with a SEAMLESS LOOP sentence whose meaning flows directly back into the opening hook sentence!
- For 2:40-2:55 minutes (Extended Short, STRICTLY UNDER 180s = 2:59, 9:16): 5-6 tight sections with 5-6 beats each (target 390-430 spoken words, NEVER exceed 440 words so real Gemini TTS stays safely under 3:00!). TITLE < 58 chars with high curiosity! End with a seamless loop/cliffhanger!
- For 5-8 minutes (Medium, 16:9): 6-8 sections with 4-6 beats each (MINIMUM 800 words, target 900-1200 words). TITLE 65-95 chars SEO-ready! Open with a 15-second explosive cold-hook climax teaser ("Toh yeh sab shuru kahan se hua...")!
- For 9-15 minutes (Long, >=180s, 16:9): 8-12 rich detailed sections with 7-9 beats each (MINIMUM 1450 words, target 1550-1950 words — Gemini TTS speaks ~2.7 words/sec!). TITLE 70-95 chars SEO-ready ("Hook + Complete Story + Explained in Hindi")! Open with a 15-second high-hype cold-hook climax teaser + put mini-cliffhangers at the end of each section to hold viewers!
Avoid fabricated statistics, unsupported claims, and fake urgency. If this is a fictional story/anime/manga/manhwa recap with no Research sources, return "claims": []. Otherwise list externally verifiable factual claims in claims using only exact URLs from Research sources.`;

    const lenKey = String(strategy.requestedLengthKey || '').toLowerCase();
    const isLong = String(strategy.requestedLength || '').includes('9-15') || lenKey === 'long';
    const isShort3m = lenKey === 'short_3m' || String(strategy.requestedLength || '').includes('2:40');
    try {
      let parsed = null;
      let lastParseError = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await this.aiTextService.generateText(
          attempt === 0
            ? prompt
            : `${prompt}\n\nIMPORTANT: Your previous response had invalid/truncated JSON. Return strictly valid, complete JSON only with properly escaped quotes and no raw newlines inside strings.`,
          {
            maxTokens: isLong ? 8000 : isShort3m ? 5000 : 3500,
            temperature: attempt === 0 ? 0.75 : 0.4,
            responseMimeType: 'application/json'
          }
        );
        try {
          parsed = this.parseAIJsonResponse(response);
          break;
        } catch (parseErr) {
          lastParseError = parseErr;
          if (attempt === 0) {
            this.logger.warn(`AI script JSON parse failed (attempt 1), retrying: ${parseErr.message}`);
          }
        }
      }
      if (!parsed) {
        throw lastParseError || new Error('AI script response could not be parsed as JSON');
      }
      const sections = this.normalizeAISections(parsed.sections, strategy);

      // 2-Part Chapter Generator for LONG (9-15 min) videos:
      // Single LLM calls often cap around 600-900 words. When short of 1400 words, generate
      // Part 2 (sections 6-10) in a separate call continuing directly from Part 1!
      let flatBeats = this.collectStructuredBeats(parsed, sections);
      let wordCountCheck = flatBeats.reduce((sum, b) => sum + String(b.text || '').split(/\s+/).filter(Boolean).length, 0);
      if (isLong && wordCountCheck < 1350 && !strategy._part2Done) {
        try {
          const prevTitles = sections.map(s => s.title).join(', ');
          const part2Prompt = `${prompt}

PART 2 CONTINUATION (DO NOT REPEAT PART 1!):
Part 1 already covered: [${prevTitles}] (~${wordCountCheck} words).
Now write ONLY Part 2 — 5 brand-new deep-dive sections (6-7 rich beats each, AT LEAST 850 spoken words) covering later arcs, intense clashes, character-state transformations, power comparisons, hidden twists, final verdict, plus conclusion and cta.
Include "title": "${String(parsed.title || strategy.topic).replace(/"/g, '\\"')}", "hook": "${String(parsed.hook || '').replace(/"/g, '\\"')}", "sections": [...5 NEW sections...], "conclusion": "...", "cta": "...".`;
          const part2Raw = await this.aiTextService.generateText(part2Prompt, {
            maxTokens: 7500,
            temperature: 0.72,
            responseMimeType: 'application/json'
          });
          const part2 = this.parseAIJsonResponse(part2Raw);
          if (part2 && Array.isArray(part2.sections) && part2.sections.length > 0) {
            parsed = {
              ...parsed,
              sections: [...(parsed.sections || []), ...part2.sections],
              conclusion: part2.conclusion || parsed.conclusion,
              cta: part2.cta || parsed.cta
            };
            const mergedSections = this.normalizeAISections(parsed.sections, strategy);
            sections.length = 0;
            sections.push(...mergedSections);
            flatBeats = this.collectStructuredBeats(parsed, sections);
            wordCountCheck = flatBeats.reduce((sum, b) => sum + String(b.text || '').split(/\s+/).filter(Boolean).length, 0);
            this.logger.info(`2-part Long script merged cleanly (${sections.length} sections, ${wordCountCheck} spoken words)`);
          }
        } catch (part2Err) {
          this.logger.warn(`Long script Part 2 continuation skipped: ${part2Err.message}`);
        }
      }

      if (!parsed.title || !parsed.hook || sections.length === 0) {
        throw new Error('AI script response missing required fields');
      }

      const minWordsByKey = { short: 95, short_3m: 375, medium: 700, long: 1400 };
      const minExpectedWords = minWordsByKey[lenKey] || 300;
      if (wordCountCheck < minExpectedWords && !strategy._expandedRetry && !isLong) {
        this.logger.warn(`AI script too short (${wordCountCheck} words < ${minExpectedWords} minimum for "${lenKey}"); requesting expanded version...`);
        return await this.generateScriptWithAI(
          {
            ...strategy,
            _expandedRetry: true,
            planRationale: `${strategy.planRationale || ''} IMPORTANT: Previous draft was only ${wordCountCheck} words (too short!). Write a MUCH fuller script of AT LEAST ${minExpectedWords + 40} spoken words with more story beats, twists, dialogue moments, and vivid character breakdowns.`
          },
          template
        );
      }
      this.logger.info(`Using AI script generation via ${this.aiTextService.providerName} (${wordCountCheck} spoken words, ${flatBeats.length} beats)`);
      return {
        title: String(parsed.title).slice(0, 100),
        hook: this.normalizeAIHook(parsed.hook),
        introduction: parsed.introduction
          ? {
              greeting: String(parsed.introduction).trim(),
              topicIntro: '',
              valueProposition: '',
              credibility: '',
              duration: '0:05-0:15'
            }
          : await this.generateIntroduction(strategy),
        mainContent: {
          sections,
          totalDuration: this.calculateSectionsDuration(sections)
        },
        beats: flatBeats,
        conclusion: parsed.conclusion
          ? {
              recap: [String(parsed.conclusion).trim()],
              finalThought: '',
              duration: '15 seconds'
            }
          : await this.generateConclusion(strategy),
        callToAction: this.normalizeAICTA(parsed.cta, strategy),
        duration: this.estimateDuration({ sections }),
        tone: template.tone,
        pacing: template.pacing,
        keywords: strategy.keywords || [],
        claims: this.normalizeAIClaims(parsed.claims, strategy.researchSources || []),
        metadata: {
          strategy,
          generatedAt: new Date().toISOString(),
          version: '2.0',
          generationSource: 'ai',
          humanizedStorytelling: true
        }
      };
    } catch (error) {
      this.logger.warn(`AI script generation failed; using template fallback: ${error.message}`);
      return null;
    }
  }

  parseAIJsonResponse(response) {
    const text = String(response || '').trim();
    const withoutFences = text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const tryParse = (candidate) => {
      try {
        return JSON.parse(candidate);
      } catch (_err) {
        // Strip trailing commas before closing braces/brackets and retry
        const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(cleaned);
      }
    };

    try {
      return tryParse(withoutFences);
    } catch (error) {
      const match = withoutFences.match(/\{[\s\S]*\}/);
      if (!match) {
        throw error;
      }
      return tryParse(match[0]);
    }
  }

  collectStructuredBeats(parsed = {}, sections = []) {
    const collected = [];
    const pushBeat = (raw, fallbackLabel, fallbackStyle = 'warm storytelling', fallbackMood = 'calm') => {
      const text = String(raw?.text || raw || '').trim();
      if (!text) return;
      collected.push({
        label: raw?.label || fallbackLabel,
        text,
        style: String(raw?.style || fallbackStyle).trim(),
        mood: String(raw?.mood || fallbackMood).trim().toLowerCase(),
        character: raw?.character ? String(raw.character).trim() : null,
        characterState: raw?.characterState ? String(raw.characterState).trim().toLowerCase() : null,
        series: raw?.series ? String(raw.series).trim() : null,
        location: raw?.location ? String(raw.location).trim() : null,
        arcHint: raw?.arcHint ? String(raw.arcHint).trim() : null,
        visualQuery: raw?.visualQuery ? String(raw.visualQuery).trim() : null,
        durationHint: Number(raw?.durationHint) > 0 ? Number(raw.durationHint) : null
      });
    };

    const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];
    const firstSeries = rawSections[0]?.beats?.[0]?.series || null;
    const firstChar = rawSections[0]?.beats?.[0]?.character || null;
    const hookText = typeof parsed.hook === 'object' && parsed.hook !== null ? parsed.hook.text : parsed.hook;
    if (hookText) {
      pushBeat({ text: hookText, style: 'excited and energetic', mood: 'action', character: firstChar, series: firstSeries }, 'Hook', 'excited and energetic', 'action');
    }
    if (parsed.introduction) {
      pushBeat({ text: parsed.introduction, style: 'warm storytelling', mood: 'suspense', character: firstChar, series: firstSeries }, 'Introduction', 'warm storytelling', 'suspense');
    }

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const rawSec = rawSections[i] || {};
      const label = sec.title || `Scene ${i + 1}`;
      const secBeats = Array.isArray(rawSec.beats) ? rawSec.beats : (Array.isArray(sec.beats) ? sec.beats : []);
      if (secBeats.length) {
        for (const b of secBeats) {
          pushBeat(b, label, rawSec.style || 'warm storytelling', rawSec.mood || 'calm');
        }
      } else {
        const lines = Array.isArray(sec.content) ? sec.content : (typeof sec.content === 'string' ? [sec.content] : []);
        for (const line of lines) {
          pushBeat({ text: line, mood: rawSec.mood || 'calm', style: rawSec.style || 'warm storytelling' }, label);
        }
      }
    }

    const lastBeat = collected[collected.length - 1] || {};
    const endSeries = lastBeat.series || firstSeries || null;
    const endChar = lastBeat.character || firstChar || null;
    if (parsed.conclusion) {
      pushBeat({ text: parsed.conclusion, style: 'dramatic reflective', mood: 'epic', character: endChar, series: endSeries }, 'Conclusion', 'dramatic reflective', 'epic');
    }
    const ctaText = typeof parsed.cta === 'object' && parsed.cta !== null
      ? [parsed.cta.subscribe, parsed.cta.like, parsed.cta.comment].filter(Boolean).join(' ')
      : parsed.cta;
    if (ctaText) {
      pushBeat({ text: ctaText, style: 'warm and enthusiastic', mood: 'epic', character: endChar, series: endSeries }, 'Call to action', 'warm and enthusiastic', 'epic');
    }
    return collected;
  }

  normalizeAIHook(hook) {
    const text = typeof hook === 'object' && hook !== null ? hook.text : hook;
    return {
      type: 'ai',
      text: String(text).trim(),
      duration: '0:00-0:05'
    };
  }

  normalizeAISections(sections, strategy) {
    if (!Array.isArray(sections)) {
      return [];
    }

    return sections
      .slice(0, 8)
      .map((section, index) => {
        const rawContent = Array.isArray(section.content)
          ? section.content
          : [section.content || section.summary || section.description];
        const content = rawContent
          .filter(Boolean)
          .map(line => String(line).trim())
          .filter(Boolean);

        return {
          type: 'ai_generated',
          title: String(section.title || `${strategy.topic} Part ${index + 1}`).trim(),
          content,
          duration: parseInt(section.duration, 10) || 60
        };
      })
      .filter(section => section.title && section.content.length > 0);
  }

  normalizeAIClaims(claims, sources) {
    if (!Array.isArray(claims)) return [];
    const allowedUrls = new Set((sources || []).map(source => source.url));
    return claims.slice(0, 25).map(item => ({
      text: String(item?.text || item?.claim || '').trim().slice(0, 1000),
      riskLevel: item?.riskLevel === 'high' ? 'high' : 'standard',
      sourceUrls: [...new Set((Array.isArray(item?.sourceUrls) ? item.sourceUrls : [])
        .map(url => String(url))
        .filter(url => allowedUrls.has(url)))]
    })).filter(item => item.text);
  }

  normalizeAICTA(cta, strategy) {
    if (cta && typeof cta === 'object') {
      return {
        type: 'call_to_action',
        subscribe: String(cta.subscribe || cta.text || ''),
        like: String(cta.like || ''),
        comment: String(cta.comment || ''),
        nextVideo: String(cta.nextVideo || ''),
        duration: '15 seconds'
      };
    }

    return {
      type: 'call_to_action',
      subscribe: String(cta || strategy?.callToAction || `Subscribe for more practical videos about ${strategy.topic}.`),
      like: '',
      comment: '',
      nextVideo: '',
      duration: '15 seconds'
    };
  }
  async generateTitle(strategy) {
    const templates = [
      `${strategy.angle}`,
      `${strategy.topic}: The Complete Guide`,
      `Everything You Need to Know About ${strategy.topic}`,
      `${strategy.topic} in ${new Date().getFullYear()}: What's Changed?`,
      `The Truth About ${strategy.topic} (Shocking Results)`,
      `How to Master ${strategy.topic} in 30 Days`,
      `${strategy.topic}: Beginner to Expert Guide`
    ];

    // Select based on content type
    if (strategy.contentType === 'Tutorial') {
      return `How to ${strategy.topic}: Step-by-Step Guide`;
    } else if (strategy.contentType === 'List') {
      return `Top 10 ${strategy.topic} Tips You Need to Know`;
    } else if (strategy.contentType === 'Review') {
      return `${strategy.topic} Review: Is It Worth It?`;
    }

    return templates[Math.floor(Math.random() * templates.length)];
  }

  async generateHook(strategy) {
    const hooks = [
      {
        type: 'question',
        text: `Have you ever wondered ${this.generateQuestionAbout(strategy.topic)}?`
      },
      {
        type: 'statistic',
        text: `Did you know that ${this.generateStatistic(strategy.topic)}?`
      },
      {
        type: 'statement',
        text: `${strategy.topic} is about to change everything, and here's why...`
      },
      {
        type: 'challenge',
        text: `Most people think they understand ${strategy.topic}, but they're completely wrong.`
      },
      {
        type: 'promise',
        text: `In the next few minutes, you'll learn exactly how to master ${strategy.topic}.`
      }
    ];

    const selected = hooks[Math.floor(Math.random() * hooks.length)];
    
    return {
      type: selected.type,
      text: selected.text,
      duration: '0:00-0:05'
    };
  }

  generateQuestionAbout(topic) {
    const questions = [
      `why ${topic} is becoming so important`,
      `how ${topic} actually works`,
      `what makes ${topic} different from everything else`,
      `why experts are talking about ${topic}`,
      `how ${topic} could change your life`
    ];
    
    return questions[Math.floor(Math.random() * questions.length)];
  }

  generateStatistic(topic) {
    const stats = [
      `many people are still figuring out how ${topic} works`,
      `the conversation around ${topic} keeps expanding`,
      `experts continue to debate where ${topic} is headed`,
      `people often miss the practical side of ${topic}`,
      `${topic} can be easier to approach with a clear framework`
    ];
    
    return stats[Math.floor(Math.random() * stats.length)];
  }

  async generateIntroduction(strategy) {
    return {
      greeting: "Hey everyone, welcome back to the channel!",
      topicIntro: `Today, we're diving deep into ${strategy.topic}.`,
      valueProposition: `By the end of this video, you'll understand exactly ${this.getValueProposition(strategy)}.`,
      credibility: this.getCredibilityStatement(strategy),
      duration: '0:05-0:20'
    };
  }

  getValueProposition(strategy) {
    const propositions = {
      'Tutorial': `how to implement ${strategy.topic} step by step`,
      'Explainer': `what ${strategy.topic} is and why it matters`,
      'List': `the most important things about ${strategy.topic}`,
      'Review': `whether ${strategy.topic} is right for you`,
      'Story': `the incredible journey of ${strategy.topic}`
    };
    
    return propositions[strategy.contentType] || `everything about ${strategy.topic}`;
  }

  getCredibilityStatement(_strategy) {
    const statements = [
      "I've spent months researching this topic",
      "After working with hundreds of people on this",
      "Based on the latest research and data",
      "Drawing from real-world experience",
      "Using proven methods and strategies"
    ];
    
    return statements[Math.floor(Math.random() * statements.length)];
  }

  async generateMainContent(strategy, template) {
    const sections = [];
    
    for (const section of template.structure) {
      if (!['hook', 'introduction', 'cta'].includes(section)) {
        sections.push(await this.generateSection(section, strategy));
      }
    }
    
    return {
      sections,
      totalDuration: this.calculateSectionsDuration(sections)
    };
  }

  async generateSection(sectionType, strategy) {
    const sectionGenerators = {
      problem: () => this.generateProblemSection(strategy),
      solution_steps: () => this.generateSolutionSteps(strategy),
      demonstration: () => this.generateDemonstration(strategy),
      explanation: () => this.generateExplanation(strategy),
      examples: () => this.generateExamples(strategy),
      list_items: () => this.generateListItems(strategy),
      pros: () => this.generatePros(strategy),
      cons: () => this.generateCons(strategy),
      comparison: () => this.generateComparison(strategy),
      implications: () => this.generateImplications(strategy)
    };

    const generator = sectionGenerators[sectionType];
    
    if (generator) {
      return await generator();
    }
    
    return this.generateGenericSection(sectionType, strategy);
  }

  async generateProblemSection(strategy) {
    return {
      type: 'problem',
      title: 'The Challenge',
      content: [
        `Many people struggle with ${strategy.topic}.`,
        `The main issues are:`,
        `1. Lack of clear information`,
        `2. Complexity and confusion`,
        `3. Not knowing where to start`,
        `But don't worry, we're going to solve all of these today.`
      ],
      visuals: ['Problem illustration', 'Statistics graphic'],
      duration: 30
    };
  }

  async generateSolutionSteps(strategy) {
    const steps = [];
    const numSteps = 3 + Math.floor(Math.random() * 3); // 3-5 steps
    
    for (let i = 1; i <= numSteps; i++) {
      steps.push({
        number: i,
        title: `Step ${i}: ${this.generateStepTitle(strategy.topic, i)}`,
        description: this.generateStepDescription(strategy.topic, i),
        tip: this.generateProTip(strategy.topic)
      });
    }
    
    return {
      type: 'solution_steps',
      title: 'The Solution',
      steps,
      duration: steps.length * 45
    };
  }

  generateStepTitle(topic, stepNumber) {
    const titles = [
      'Research and Preparation',
      'Setting Up the Foundation',
      'Implementation and Execution',
      'Testing and Optimization',
      'Scaling and Automation'
    ];
    
    return titles[stepNumber - 1] || `Advanced ${topic} Techniques`;
  }

  generateStepDescription(topic, _stepNumber) {
    return `This step involves understanding the key aspects of ${topic} and how to apply them effectively. Pay special attention to the details here, as they make all the difference.`;
  }

  generateProTip(_topic) {
    const tips = [
      `Pro tip: Start small and scale gradually`,
      `Remember: Consistency is more important than perfection`,
      `Quick tip: Document everything as you go`,
      `Expert advice: Focus on one aspect at a time`,
      `Insider secret: This works best when combined with regular practice`
    ];
    
    return tips[Math.floor(Math.random() * tips.length)];
  }

  async generateDemonstration(_strategy) {
    return {
      type: 'demonstration',
      title: 'Live Demo',
      content: [
        `Now let me show you exactly how this works.`,
        `[Screen recording or visual demonstration]`,
        `As you can see, the process is straightforward once you understand the basics.`,
        `The key is to follow the steps exactly as shown.`
      ],
      visuals: ['Screen recording', 'Step-by-step graphics'],
      duration: 120
    };
  }

  async generateExplanation(strategy) {
    return {
      type: 'explanation',
      title: 'Deep Dive',
      content: [
        `Let's break down ${strategy.topic} into its core components.`,
        `First, we need to understand the fundamental principles.`,
        `The science behind this is fascinating...`,
        `[Detailed explanation with visuals]`,
        `This is why ${strategy.topic} works so effectively.`
      ],
      visuals: ['Diagrams', 'Infographics', 'Charts'],
      duration: 90
    };
  }

  async generateExamples(strategy) {
    return {
      type: 'examples',
      title: 'Real-World Examples',
      content: [
        `Let's look at some real examples of ${strategy.topic} in action.`,
        `Example 1: [Specific case study]`,
        `Example 2: [Another relevant example]`,
        `Example 3: [Third compelling example]`,
        `These examples show the versatility and power of ${strategy.topic}.`
      ],
      visuals: ['Case study graphics', 'Before/after comparisons'],
      duration: 75
    };
  }

  async generateListItems(strategy) {
    const items = [];
    const numItems = 5 + Math.floor(Math.random() * 6); // 5-10 items
    
    for (let i = 1; i <= numItems; i++) {
      items.push({
        number: numItems - i + 1, // Countdown for engagement
        title: this.generateListItemTitle(strategy.topic, i),
        description: this.generateListItemDescription(strategy.topic),
        impact: this.generateImpactStatement()
      });
    }
    
    return {
      type: 'list_items',
      title: `Top ${numItems} Things About ${strategy.topic}`,
      items,
      duration: items.length * 30
    };
  }

  generateListItemTitle(topic, index) {
    const titles = [
      `The Hidden Power of ${topic}`,
      `Why ${topic} Matters More Than You Think`,
      `The Surprising Truth About ${topic}`,
      `How ${topic} Can Transform Your Approach`,
      `The ${topic} Secret Nobody Talks About`,
      `Mastering ${topic} in Record Time`,
      `The Ultimate ${topic} Hack`,
      `${topic}: The Game Changer`,
      `Breaking Down ${topic} Myths`,
      `The Future of ${topic}`
    ];
    
    return titles[index - 1] || `Advanced ${topic} Technique #${index}`;
  }

  generateListItemDescription(topic) {
    return `This aspect of ${topic} is crucial because it fundamentally changes how we approach the subject. Understanding this will give you a significant advantage.`;
  }

  generateImpactStatement() {
    const impacts = [
      'This alone can save you hours',
      'Game-changing for beginners',
      'Essential for long-term success',
      'Often overlooked but critical',
      'The difference between success and failure'
    ];
    
    return impacts[Math.floor(Math.random() * impacts.length)];
  }

  async generatePros(_strategy) {
    return {
      type: 'pros',
      title: 'The Benefits',
      points: [
        'Easy to get started',
        'Cost-effective solution',
        'Proven results',
        'Scalable approach',
        'Community support'
      ],
      duration: 45
    };
  }

  async generateCons(_strategy) {
    return {
      type: 'cons',
      title: 'Things to Consider',
      points: [
        'Learning curve at the beginning',
        'Requires consistent effort',
        'Results may vary',
        'Some technical knowledge helpful'
      ],
      duration: 30
    };
  }

  async generateComparison(strategy) {
    return {
      type: 'comparison',
      title: 'How It Compares',
      content: `Compared to alternatives, ${strategy.topic} stands out because of its unique approach and proven effectiveness.`,
      comparisonPoints: [
        'More efficient than traditional methods',
        'Better ROI than competitors',
        'Easier to implement',
        'More sustainable long-term'
      ],
      duration: 60
    };
  }

  async generateImplications(strategy) {
    return {
      type: 'implications',
      title: 'What This Means',
      content: [
        `The implications of ${strategy.topic} are far-reaching.`,
        'This will change how we think about the industry.',
        'Early adopters will have a significant advantage.',
        'The potential for growth is enormous.'
      ],
      duration: 45
    };
  }

  generateGenericSection(sectionType, strategy) {
    return {
      type: sectionType,
      title: sectionType.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      content: `This section covers important aspects of ${strategy.topic} that you need to know.`,
      duration: 60
    };
  }

  async generateConclusion(strategy) {
    return {
      type: 'conclusion',
      title: 'Wrapping Up',
      recap: [
        `So that's everything you need to know about ${strategy.topic}.`,
        'We covered the key points:',
        '- The fundamentals and why they matter',
        '- Practical steps to get started',
        '- Real-world applications and examples',
        '- Tips for long-term success'
      ],
      finalThought: `Remember, ${strategy.topic} is a journey, not a destination. Keep learning and improving!`,
      duration: '30 seconds'
    };
  }

  async generateCTA(strategy) {
    return {
      type: 'call_to_action',
      subscribe: "If you found this helpful, make sure to subscribe and hit the notification bell!",
      like: "Give this video a thumbs up if you learned something new.",
      comment: `Let me know in the comments: What's your experience with ${strategy.topic}?`,
      nextVideo: "Check out this related video for more insights.",
      duration: '15 seconds'
    };
  }

  formatFullScript(script) {
    let fullScript = '';
    
    // Title
    fullScript += `TITLE: ${script.title}\n\n`;
    fullScript += '═'.repeat(50) + '\n\n';
    
    // Hook
    fullScript += `[${script.hook.duration}] HOOK\n`;
    fullScript += `${script.hook.text}\n\n`;
    
    // Introduction
    fullScript += `[${script.introduction.duration}] INTRODUCTION\n`;
    fullScript += `${script.introduction.greeting}\n`;
    fullScript += `${script.introduction.topicIntro}\n`;
    fullScript += `${script.introduction.valueProposition}\n`;
    fullScript += `${script.introduction.credibility}\n\n`;
    
    // Main Content
    fullScript += 'MAIN CONTENT\n';
    fullScript += '─'.repeat(30) + '\n\n';
    
    for (const section of script.mainContent.sections) {
      fullScript += `[${this.formatDuration(section.duration)}] ${section.title.toUpperCase()}\n`;
      
      if (Array.isArray(section.content)) {
        section.content.forEach(line => {
          fullScript += `${line}\n`;
        });
      } else if (section.steps) {
        section.steps.forEach(step => {
          fullScript += `\n${step.title}\n`;
          fullScript += `${step.description}\n`;
          fullScript += `💡 ${step.tip}\n`;
        });
      } else if (section.items) {
        section.items.forEach(item => {
          fullScript += `\n#${item.number}: ${item.title}\n`;
          fullScript += `${item.description}\n`;
          fullScript += `Impact: ${item.impact}\n`;
        });
      } else if (section.points) {
        section.points.forEach(point => {
          fullScript += `• ${point}\n`;
        });
      } else {
        fullScript += `${section.content}\n`;
      }
      
      if (section.visuals) {
        fullScript += `\n[VISUALS: ${section.visuals.join(', ')}]\n`;
      }
      
      fullScript += '\n';
    }
    
    // Conclusion
    fullScript += `[${script.conclusion.duration}] CONCLUSION\n`;
    script.conclusion.recap.forEach(line => {
      fullScript += `${line}\n`;
    });
    fullScript += `\n${script.conclusion.finalThought}\n\n`;
    
    // Call to Action
    fullScript += `[${script.callToAction.duration}] CALL TO ACTION\n`;
    fullScript += `${script.callToAction.subscribe}\n`;
    fullScript += `${script.callToAction.like}\n`;
    fullScript += `${script.callToAction.comment}\n`;
    fullScript += `${script.callToAction.nextVideo}\n\n`;
    
    // Metadata
    fullScript += '═'.repeat(50) + '\n';
    fullScript += `ESTIMATED DURATION: ${script.duration}\n`;
    fullScript += `TONE: ${script.tone}\n`;
    fullScript += `PACING: ${script.pacing}\n`;
    fullScript += `KEYWORDS: ${script.keywords.join(', ')}\n`;
    
    return fullScript;
  }

  estimateDuration(mainContent) {
    const totalSeconds = mainContent.sections.reduce((total, section) => {
      return total + (section.duration || 60);
    }, 0);
    
    // Add hook, intro, conclusion, CTA
    const fullDuration = totalSeconds + 5 + 15 + 30 + 15;
    
    return this.formatDuration(fullDuration);
  }

  formatDuration(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`;
  }

  calculateSectionsDuration(sections) {
    return sections.reduce((total, section) => total + (section.duration || 60), 0);
  }
}

module.exports = { ScriptWriterAgent };
