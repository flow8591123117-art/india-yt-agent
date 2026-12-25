# india-yt-agent — All Updates & Features

Updated: **2026-12-24**  
Base repository: `https://github.com/flow8591123117-art/india-yt-agent.git` (commit `3f9e6fc`)

This document tracks every feature, upgrade, API route, setting, file change, and run command added to `india-yt-agent`.

---

## 1. Independent Account Connections (Sign-In, Logout & Direct JSON Upload)

Previously, YouTube and Gemini shared one Google OAuth login flow and required manual setup. Now each provider is cleanly isolated with live hot-reloading (`refreshRuntimeAuth()`) — no server restart needed after connecting or logging out.

### YouTube Channel (Google OAuth)
- Dedicated token slot: `tokens.youtube` (completely isolated from Gemini).
- Single-use CSRF `state` verification (10-minute expiry for the login handshake only).
- **Important:** The stored `refresh_token` keeps you signed in persistently until you click **Logout** or revoke access in Google Account settings (keep Google Cloud OAuth Consent Screen **"In production"** to avoid Google's 7-day Testing-mode expiry).
- **Direct JSON file upload:** Upload `client_secret_*.json` (Desktop `installed` or `web` app) directly from the dashboard — Service Account keys and malformed JSON are cleanly rejected with helpful errors.
- Manual Client ID & Secret form also available inside a collapsible section.
- **Logout** revokes the token at Google OAuth (`oauth2.googleapis.com/revoke`), deletes `tokens.youtube`, and updates runtime agents immediately.

### Google Gemini (Google OAuth or API Key)
- Dedicated token slot: `tokens.gemini` — connect, switch accounts, or log out **independently** from YouTube.
- Supports **Sign in with Google**, **direct `client_secret_*.json` upload**, **optional separate OAuth Client ID/Secret + Project ID**, **or direct Gemini API Key (`AIza...`)** right inside the card.
- Note: Free Gemini API keys from Google AI Studio work immediately without creating an OAuth client.

### OpenAI (Optional)
- Clearly marked **Optional** in both the backend (`auth.openai.optional: true`) and dashboard UI (`Optional · Off` badge, collapsible API key form).
- **Not required** when Google Gemini (or any other text provider) is connected.
- Removed misleading `OpenAI API key not found - AI features will be simulated` warning log in `utils/ai-video-generator.js`.
- Live-validates any entered key (`sk-...`) via `client.models.list()` before saving; dedicated **Logout** removes the key cleanly.
- *Technical note:* OpenAI's API does not offer consumer Google OAuth for API access — an API key is required only if you opt to use OpenAI.

---

## 2. Permanent Video & Dialogue Language Setting (`utils/language-config.js`)

- Added a permanent **`Video & dialogue language`** dropdown inside **Channel setup → Channel profile** (`PUT /api/settings` key: `video_language`).
- Supports 4 modes with **strict, non-contradictory prompt rules** (overrides conflicting wording in `brandVoice`):
  1. `hinglish` (default): **Roman Hindi (Hinglish)** — `a-z` only, forbids Devanagari & full English (`hi`)
  2. `hinglish_casual`: **Casual Desi Hinglish (High Energy)** — extra hyped Roman Hindi (`hi`)
  3. `hindi`: **Hindi (Devanagari / हिंदी)** — natural spoken Devanagari (`hi`)
  4. `english`: **English** — pure conversational English, forbids Hindi/Hinglish (`en`)
- Automatically syncs script language, `.srt`/`.ass` caption language tag, and YouTube upload metadata (`defaultLanguage` & `defaultAudioLanguage`).

---

## 3. Human-Like Storytelling & Expressive Voice (Gemini 3.8 TTS)

### Script Writer Upgrades (`agents/script-writer-agent.js`)
- Anti-AI writing rules baked directly into the prompt:
  - **Cold hook** from word one — strictly bans robotic intros like *"Namaste dosto"*, *"Aaj ki video mein"*, *"Let's dive in"*, *"In conclusion"*, *"Section 1"*, *"Number 1"*.
  - Written **for the ear** (short 6–13 word punchy sentences, conversational fragments, natural conjunctions like *"Par..."*, *"Aur phir..."*, *"Lekin rukko..."*).
  - Authentic Indian Hinglish storytelling/gossip tone with English action/anime terms blended naturally.
  - **Open loops & pattern interrupts** to hold viewer retention.
- Generates **structured per-beat JSON** (`beats[]`):
  - `text` — spoken Hinglish line with inline vocal cues
  - `style` — turn-level emotion/delivery (`excited and energetic`, `whispered urgently`, `suspenseful and slow`, `shocked and dramatic`, `angry intense`, `calm reflective`, `playful sarcastic`, `warm storytelling`)
  - `mood` — `action | suspense | epic | sad | comedy | calm`
  - `character` — exact character name mentioned on that beat
  - `location` — exact setting/place mentioned on that beat
  - `visualQuery` — concise visual description matching that line
  - `durationHint` — suggested seconds for that beat

### Expressive TTS Delivery (`utils/ai-video-generator.js`)
- Upgraded Gemini TTS to use **Gemini 3.8 Flash TTS `interactions.create`** with:
  - Per-beat `speech_metadata.style` (sustained emotion, pace, energy)
  - Inline angle-bracket vocal cues: `<short pause>`, `<long pause>`, `<gasp>`, `<laugh>`, `<sigh>`, `<breath>`
  - Auto-detection of RIFF WAV vs raw PCM output before encoding MP3 via FFmpeg
  - Safe automatic fallback to `generateContent` if needed
- Automatically **strips vocal/stage tags** (`stripVocalTags`) from non-Gemini TTS providers and from visible `.srt` / `.ass` captions.

---

## 3. Dynamic Clip Duration, Fast Scene Cuts & Character/Location Sync

Built after analyzing both reference videos:
- **Short** (`yctHZoWC65o` — *The Greatest Estate Developer*): 22s with 28 scene changes (~0.8s/cut), sharp close-ups, bright white flash transitions on impact beats, full-bleed `9:16` framing.
- **Long** (`lppTdxqQWuw` — *Manhwa Boss*, 2h34m Hindi recap): blurred matching backdrop + centered vertical panel, 2–4s punchy Hinglish beats, natural English action terms, and tight character/location matching.

### Dynamic Timeline (`utils/narration-timeline.js`)
- Replaces fixed rigid clip lengths with **dialogue- & mood-driven pacing** (`clipDurationMode: "dynamic"` by default):
  - Hooks & action beats cut faster (`0.72×–0.76×` pacing)
  - Suspense & sad beats breathe slightly longer (`1.12×–1.16×`)
  - `ensureMinimumShots()` guarantees **no single image ever gets stuck for 2–3 minutes**
  - Respects configurable `video_min_shot_seconds` (default `1.5s`), `video_max_shot_seconds` (default `6.0s`), and `video_max_generated_seconds` (`0 = unlimited/dynamic`)
  - Fixed clip duration override still available when explicitly selected

### Character & Location Matching (`utils/stock-broll-service.js`)
- Fetches up to **20 AniList character portraits** per series and indexes them by full, first, and last name (`characterPoolCache`).
- `findBestAssetForBeat()` matches visuals in priority order:
  1. Exact character portrait matching the beat's `character` or spoken dialogue name
  2. Location-specific image search matching `location`
  3. Fresh unrepeated MangaDex panels / AniList covers / portraits
  4. General visual fallback
- Expanded dynamic visual pool up to **48 beat-synced visuals** per production (`agents/production-management-agent.js`).

### Rendering & Transitions (`utils/ai-video-generator.js`)
- Automatic aspect ratio & caption sizing: **`9:16` (`1080×1920`)** for Shorts, **`16:9` (`1920×1080`)** for Medium/Long.
- Snappy **`0.28s`** transitions with **`fadewhite`** flash on highlight/action beats.
- Face-safe Ken Burns motion anchored in the upper third (`0.28`) so character faces/eyes stay framed.
- Deduplicated slide screenshots and **chunked FFmpeg rendering** (max 24 shots/chunk) to prevent OOM crashes on Android/Termux.

### Strict Character & Multi-Series Matching (`utils/stock-broll-service.js`)
- Fixed the root cause of unrelated anime leaks (e.g., `Meito Anizawa`, random Demon Slayer, or generic Openverse fanart):
  - `extractEntitiesFromTopic()` parses multi-series & VS topics (keeps both sides of `:` and `vs`, never splits hyphenated names like `Sung Jin-woo`).
  - `searchAniListCharacter()` queries AniList GraphQL `Character(search)` directly to resolve exact character portraits and their true series (e.g., `Sung Jin-woo` → `Solo Leveling`, `Ichigo Kurosaki` → `Bleach`, `Denji` → `Chainsaw Man`).
  - `searchMangaSeriesAssets()` enforces **strict title overlap verification** (`hasRelevantOverlap()`) on both MangaDex & AniList.
  - Removed hardcoded generic fallback queries (`'anime illustration'`, `'manga artwork'`, `'fantasy anime art'`) from Openverse so wrong shows can never leak into a video.
  - `buildVerifiedEntityPool()` + `findBestAssetForBeat()` strictly match per-beat `character`, `series`, and dialogue clues inside the verified pool.
- Added required `series` & `character` fields per beat in `agents/script-writer-agent.js` and `utils/narration-timeline.js`.
- Fixed dashboard `textProvider` readout (`aiTextService` vs `aiText` in `index.js`).

### Real Character-Art High-CTR Thumbnails (`agents/thumbnail-designer-agent.js`)
- Replaced plain gradient-only thumbnails with real `1280×720` AniList/MangaDex character compositions via `sharp`:
  - **VS / Clash Mode**: Split dual-character layout (purple/orange rim glow, diagonal yellow energy slash, glowing red `VS` badge, bottom `CHARACTER 1 VS CHARACTER 2` pill + bold outlined hook headline, `position: 'north'` face-safe crop).
  - **Single-Character Mode**: Blurred series backdrop + crisp right-side character hero portrait + left-side dark scrim + bold yellow/white hook headline & series badge.

---

## 4. Mood-Adaptive Auto Background Music (`utils/auto-music-service.js`)

- Zero-cost FFmpeg-synthesized background music bed generated automatically when no custom `BGM_TRACK_PATH` is provided.
- Six distinct mood profiles dynamically stitched across the shot timeline: `action`, `suspense`, `epic`, `sad`, `comedy`, `calm`.
- Groups contiguous shots with the same mood (and merges tiny `<2.2s` slices) for smooth, non-jarring transitions.
- Sidechain-ducked cleanly under narration and loudness-mastered to **-14 LUFS**.

---

## 5. Direct YouTube Channel Scheduling (`publishAt`)

- Review Studio now includes a **Publishing target** selector:
  - **Schedule directly on YouTube (auto-publishes at publish time)** *(default)*
  - **Publish live on YouTube now**
  - **Queue locally only (upload later)**
- When approved with YouTube connected, the video uploads immediately with `privacyStatus: "private"` and **`status.publishAt` (UTC ISO)** — YouTube automatically makes it public at the scheduled time even if your phone/server is offline.
- Future-scheduled videos stay in status **`uploaded`** (not prematurely marked `published`), and `reconcileUploadedVideo()` preserves that status while `publishAt` is still in the future.
- Stores `youtubeStudioUrl` (`https://studio.youtube.com/video/<id>/edit`) for quick access.

---

## 6. Android Termux + Ubuntu `proot` Fix (`start-ubuntu.sh`)

- Fixed `start-ubuntu.sh` to automatically translate `/data/user/0/` paths to `/data/data/` inside Ubuntu `proot`, resolving the path mismatch on Android.
- Verified with `bash -n start-ubuntu.sh` and live server boot.

---

## 7. New / Updated API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/auth/status` | Independent status for YouTube, Gemini, and optional OpenAI |
| `POST` | `/api/auth/youtube/client` | Save YouTube OAuth Client ID & Secret |
| `POST` | `/api/auth/youtube/upload-json` | Upload Google `client_secret_*.json` for YouTube |
| `POST` | `/api/auth/youtube/start` | Start YouTube Google OAuth flow (CSRF `state`) |
| `GET` | `/api/auth/youtube/callback` | YouTube OAuth callback + channel profile fetch |
| `POST` | `/api/auth/youtube/logout` | Revoke & clear YouTube tokens |
| `POST` | `/api/auth/gemini/client` | Save optional separate Gemini OAuth Client |
| `POST` | `/api/auth/gemini/upload-json` | Upload Google `client_secret_*.json` for Gemini |
| `POST` | `/api/auth/gemini/start` | Start Gemini Google OAuth flow (CSRF `state`) |
| `GET` | `/api/auth/gemini/callback` | Gemini OAuth callback |
| `POST` | `/api/auth/gemini/logout` | Revoke & clear Gemini OAuth tokens |
| `POST` | `/api/auth/gemini/api-key` | Save Gemini API key |
| `DELETE` | `/api/auth/gemini/api-key` | Remove saved Gemini API key |
| `POST` | `/api/auth/openai/connect` | Optional: validate & save OpenAI API key (`models.list()`) |
| `POST` | `/api/auth/openai/logout` | Optional: remove saved OpenAI API key |

### New Settings Keys (`PUT /api/settings`)
- `video_clip_duration_mode`: `"dynamic"` (default) or `"fixed"`
- `video_clip_duration`: `""` / `0` (dynamic) or `1–60` seconds
- `video_min_shot_seconds`: `0.8–10` (default `1.5`)
- `video_max_shot_seconds`: `1.5–30` (default `6.0`)
- `video_max_generated_seconds`: `0` (unlimited/dynamic) up to `3600`

### New Approve Payload Field (`POST /api/content/:id/approve`)
- `scheduleTarget`: `"youtube"` (default), `"now"`, or `"local"`

---

## 8. File Change Summary

### New Files
- `utils/google-auth-service.js` — Separate YouTube/Gemini OAuth helpers, CSRF state store, token revoke, `parseGoogleOAuthClientJSON()`
- `utils/narration-timeline.js` — Dynamic beat-synced shot timeline, mood pacing, vocal-tag stripping
- `utils/auto-music-service.js` — Zero-cost FFmpeg mood-adaptive background music synthesizer
- `UPDATES_AND_FEATURES.md` — This file

### Modified Files
- `utils/credential-manager.js` — Independent token slots, save/disconnect helpers, `getAuthStatus()` with `openai.optional: true`
- `utils/ai-text-service.js` — Gemini OAuth client support via `createGoogleGenAI`
- `utils/ai-video-generator.js` — Gemini 3.8 TTS `interactions.create`, dynamic shot rendering, `9:16`/`16:9` frames, `fadewhite` transitions, chunked rendering, auto mood BGM, optional OpenAI info log
- `utils/media-generation-service.js` — Dynamic clip duration mode & beat-based scene planning
- `utils/stock-broll-service.js` — 20-character AniList portrait map & `findBestAssetForBeat()`
- `utils/production-readiness-service.js` — Uses full credential manager so Gemini OAuth works in readiness probes
- `agents/script-writer-agent.js` — Anti-AI Hinglish prompt & structured per-beat output
- `agents/production-management-agent.js` — Dynamic visual matching, expressive TTS beat forwarding, Shorts `9:16` caption sizing
- `agents/publishing-scheduling-agent.js` — Direct YouTube `publishAt` scheduling & status reconciliation
- `index.js` — Auth & JSON upload routes, dynamic settings validation, direct YouTube scheduling on approve
- `dashboard/index.html` — Connected Accounts cards (YouTube + Gemini + Optional OpenAI), `Upload JSON` buttons, dynamic clip settings
- `dashboard/app.js` — Auth status rendering, JSON upload handlers, optional OpenAI UI, publishing target dropdown
- `dashboard/styles.css` — Styling for Connected Accounts, upload buttons, optional badge/pill
- `start-ubuntu.sh` — Android `/data/user/0/` → `/data/data/` path translation fix

---

## 9. How to Start the Server (Android Termux)

```bash
cd ~/projects/india-yt-agent && ./start-ubuntu.sh node index.js
```

Open **http://127.0.0.1:3456** in your browser → **Channel setup** to connect YouTube, Gemini (OAuth JSON or API key), and optionally OpenAI.

To stop the server: press **`Ctrl + C`**.

---

## 10. Verification Done (2026-12-24)
- `node --check` passed on all modified/new JS files; `bash -n start-ubuntu.sh` passed.
- Unit tests passed:
  - Dynamic timeline (`60s` → `12` shots, max `5s`, exact duration sum, vocal tag stripping)
  - YouTube vs Gemini OAuth isolation & single-use CSRF state
  - `parseGoogleOAuthClientJSON()` (`installed`, `web`, service account rejection, malformed JSON)
  - Real FFmpeg mood-adaptive BGM synthesis (`89,487` bytes MP3)
- Automated test suite in Ubuntu proot: **`10/10` passed, `0` failed** (`dashboard.test.js`, `multi-channel-workspaces.test.js`, `polish-and-audio.test.js`).
- Live smoke tests on `http://127.0.0.1:3456`: `/health`, `/api/auth/status`, `/api/settings`, `/api/auth/youtube/upload-json`, `/api/auth/gemini/upload-json`, and `/api/auth/openai/connect` validation.

---

## 11. Viral Video Formula Upgrades (2026-12-25)

Upgraded after analyzing 6 top anime/manga/manhwa explainer videos (`Loginion`, `Anime Katha`, `Manga Peak`, `Flimzy` — 441K to 7.4M views; measured cut rates: `0.97s/cut` Shorts, `1.38–2.11s/cut` Long):

- **Multi-chapter MangaDex & Gutter-Aware Panel Slicing (`utils/stock-broll-service.js`, `agents/production-management-agent.js`)**:
  - Fetches up to 3 MangaDex chapters per series (`24–28` panels) instead of 1 chapter.
  - `extractMangaSubPanels()` detects real white horizontal & vertical manga gutters so full pages are sliced into clean individual storyboard panels (zero mid-row cuts or speech-bubble slabs).
  - `sessionUseCounts` anti-repeat engine caps character portraits at **1 use** before rotating through unused panels from that character's true series (8/8 unique verified in unit tests).
  - Fixed `resolution` metadata bug (`aspectRatio === '9:16' ? '1080x1920' : '1920x1080'`).
- **Floating Viral Captions (`utils/kinetic-captions-service.js`)**:
  - Switched `kinetic-pop` (bright gold `#FFE026`) and `karaoke-bold` (neon cyan `#38FFE8`) from bulky black boxes (`borderStyle: 3`) to crisp **floating outlined text (`borderStyle: 1, outline: 6, shadow: 3`)**.
  - Tuned `marginV9x16` (`205`/`195`) so captions stay cleanly in the bottom dark vignette below manga speech bubbles.
- **Synthesized Timeline SFX + 3-Track Audio Mix (`utils/auto-music-service.js`, `utils/ai-video-generator.js`)**:
  - Added `generateSfxClip('impact' | 'riser' | 'whoosh')` and `generateTimelineSFXTrack()` (capped at 22 cues for mobile FFmpeg performance).
  - Mixed **Narration + sidechain-ducked Mood BGM + SFX (`volume=0.55`)**, mastered to **-14 LUFS**.
- **Cinematic Hook, Character Tags & Grading (`utils/ai-video-generator.js`)**:
  - Contrast/saturation color grade (`contrast(1.09) saturate(1.18)`), dark vignette, opening hook badge + bold headline on shot 0, and corner character-name pill on character entrances.
  - Tighter viral pacing: Shorts `1.2–2.8s` (`0.18s` fade), Long `1.8–4.2s` (`0.26s` fade).
  - Updated slide cache key (`poolIdx|H|charTag`) so overlays aren't deduplicated away.
- **Thumbnail Headline Wrapping (`agents/thumbnail-designer-agent.js`)**:
  - Single-character thumbnails cleanly wrap up to **3 bold lines** (never clipping ending words like `DARTE HAIN?`).
  - VS thumbnails strip filler words (`KAUN`, `HAI`, `WHO`, `IS`, `THE`) so punchy hooks like `ASLI OP LEGEND?` fit cleanly without clipping.
- **Calibrated Word Targets (`agents/script-writer-agent.js`)**:
  - Tuned `short_3m` (`450–485` words, `min 425`) and `long` (`1550–1950` words, `min 1400`) to real Gemini 3.8 Flash TTS Hinglish speed (`~2.7 words/sec`), with automatic expansion retry.

---

## 12. Live Verification Results (2026-12-25)

Verified end-to-end on `http://localhost:3456` with real Gemini TTS, MangaDex/AniList, SFX, and mood BGM:

| Video | Score | Resolution / Size | Cuts (first 60s) | Unique Visuals | Audio Stack | Duration |
|---|---|---|---|---|---|---|
| **Extended Short (`short_3m`)** — *Chainsaw Man: Denji & Pochita* | `92/100` | `1080×1920` (`9:16`) · `57.2 MB` | `21` (`~2.8s/cut`) | `48` (100% Chainsaw Man) | Gemini TTS (29 turns) + Mood BGM + SFX | `121.8s` (`2:01`, 330 words — *pre-calibration*) |
| **Long VS (`long`)** — *Sung Jin-woo vs Ichigo Kurosaki* | `92/100` | `1920×1080` (`16:9`) · `78.3 MB` | `26` (`~2.3s/cut`) | `48` (100% Solo Leveling + Bleach, 0 wrong anime) | Gemini TTS (44 turns) + Mood BGM + SFX | `249.2s` (`4:09`, 891 words) |

- Automated test suite (`dashboard.test.js`, `multi-channel-workspaces.test.js`, `polish-and-audio.test.js`): **`10/10` passed, `0` failed**.
- Unit tests verified: SFX clips (`impact`, `riser`, `whoosh`) + full `sfx_track.mp3`, gutter-aware panel slicing (real CSM panels), and `findBestAssetForBeat()` (`8/8` unique, max 1 portrait use).

### Known Open Issues / Next Planned Upgrades
1. **YouTube Custom Thumbnail Upload Permission:** API returns `doesn't have permissions to upload and set custom video thumbnails` until channel phone verification is completed in YouTube Studio (`Settings → Channel → Feature eligibility → Intermediate features`).
2. **Pending Live Re-render Check:** Post-run patches for 3-line single-character thumbnail wrap, VS filler-word stripping (`ASLI OP LEGEND?`), lower Shorts caption margin (`marginV9x16: 205/195`), `short_3m` `450–485` word target, and the Section 13 Vision + Form + Location upgrades below are applied in code and awaiting next live video render check.

---

## 13. Character Form/State, Location Sync & Gemini Vision Upgrade (2026-12-25)

Directly solves the reported mismatch where dialogue mentioned a **location** (e.g., *Double Dungeon*, *Soul Society*) or **weak/early form** (e.g., *E-Rank Jin-woo*), while the video showed random Ch. 1 panels or peak full-power art (*Shadow Monarch*):

- **Per-Beat State, Location & Arc Schema (`agents/script-writer-agent.js`, `utils/narration-timeline.js`)**:
  - Added `characterState` (`weak | base | injured | training | transformed | peak_form | neutral`) and `arcHint` on every beat.
  - Added `inferCharacterStateFromText()` fallback so Hinglish/English dialogue (*"weakest", "E-rank", "ghutno", "khoon", "Bankai", "Shadow Monarch", "peak"*) automatically tags the visual state.
  - Updated Rule #6 so the script writer explicitly forbids tagging `peak_form` on weak/early lines.
- **2-Part Chapter Script Generator for Long Videos (`agents/script-writer-agent.js`)**:
  - When a `long` (`9–15 min`) single LLM call finishes under `1350` spoken words, Part 2 (5 brand-new sections + conclusion + CTA) is generated in a continuation call and merged cleanly — reliably reaching `1500–2000+` words.
- **Fandom MediaWiki Episode Stills + Safebooru Form Art (`utils/stock-broll-service.js`)**:
  - Added `resolveFandomWikiSlug()` + `searchFandomWikiImages()` (official open MediaWiki API, zero CAPTCHA) to pull **exact episode stills, exact locations (`Double Dungeon`, `Soul Society`), and exact forms (`E-rank`, `Bankai`)**.
  - Added `searchSafebooruImages()` backup for form-specific art (`weak`, `injured`, `transformed`, `peak_form`).
  - Normalized WebP/PNG downloads cleanly to JPEG via `sharp` (with proper `Referer`) and skipped manga panel slicing on full anime episode frames.
- **Gemini Vision Scene Verifier (`utils/vision-matcher-service.js`, `agents/production-management-agent.js`)**:
  - Evaluates candidate images (`448px` JPEG, disk-cached in `data/stock-cache/_vision_scores.json`) via the connected Gemini client for `matchesSeries`, `matchesCharacter`, `matchesState` (rejects `weak`↔`peak_form` mismatches!), `matchesLocation`, and `isTextHeavy`.
  - Automatically rejects mismatched candidates and retries the next source (`balanced`: up to 3 tries, `strict`: up to 5 tries).
- **State-Based Cinematic Color Grading (`utils/ai-video-generator.js`)**:
  - `weak` / `injured`: desaturated cold/bleak grade (`grayscale(0.38) brightness(0.86) saturate(0.62)`) + claustrophobic vignette + state tag (`· WEAK / EARLY`, `· INJURED`).
  - `transformed` / `peak_form`: high-contrast neon aura glow (`contrast(1.18) saturate(1.36)`) + purple rim shadow + state tag (`· AWAKENED`, `· PEAK FORM`).
- **Dashboard UI Control (`index.js`, `dashboard/index.html`, `dashboard/app.js`)**:
  - Added **`Scene Vision verification`** dropdown in **Channel setup** (`PUT /api/settings` key `vision_match_mode`: `balanced` | `strict` | `off`).

---

## 14. Live Dialogue↔Scene Audit & Final Hardening (2026-12-25)

Generated & frame-by-frame audited **`prod_1798195762044_e59ktwapak5_1mz3sfdhduq`** (`Sung Jin-woo vs Ichigo Kurosaki: E-Rank Weak Se Shadow Monarch & Bankai Tak!`, `short_3m`, `vision_match_mode: balanced`):

- **Metrics:** `1080×1920` (`9:16`), **`210.7s` (`3:30`)**, **`58.0 MB`**, **`528` spoken words**, `48` unique assets (`fandom=37, safebooru=1, mangadex=4, anilist=6, visionScored=20`), Gemini 3.8 TTS (40 expressive turns) + Mood BGM + Timeline SFX.
- **Confirmed working live:**
  - Exact location/form stills: *D-Rank Dungeon gate*, *Statue of God Double Dungeon*, *Ichigo Soul Reaper awakening*, *Shadow Soldiers army hook*.
  - State-based color grading & corner badges (`· WEAK / EARLY` cold desaturated vs `· AWAKENED` / `· PEAK FORM` neon glow).
  - Floating gold captions cleanly positioned below artwork with zero black bar.
- **4 real bugs caught during audit & fixed immediately:**
  1. **Off-by-one interpolation cross-series swap (`agents/production-management-agent.js`)**: `Math.round()` mapped a few Bleach beats to adjacent Solo Leveling stills (and vice versa). Fixed with **strict series-lock nearest-beat matching** (`0 / 90` mismatches verified in unit test).
  2. **VS thumbnail wrong "Ichigo" + headline edge overflow (`agents/thumbnail-designer-agent.js`)**: Shortened `"Ichigo"` resolved to *Darling in the FranXX* when series hint wasn't passed, and `"E-RANK WEAK SE SHADOW"` clipped edges. Fixed series-hint lookup from `script.beats` + `strategy.topic` and dynamic font sizing (`64–90px`) — visually verified clean *Ichigo Kurosaki (Bleach)* with zero clipping.
  3. **Ken Burns corner tag clipping (`utils/ai-video-generator.js`)**: Inset `.char-tag` (`left: 96px; top: 195px`) and softened zoompan (`1.12` / `1.08`) so state badges stay inside the frame on every pan/zoom.
  4. **Conclusion/CTA null series (`agents/script-writer-agent.js`)**: Carried `lastSeries`/`lastChar` into Conclusion & CTA so unrelated side-characters never appear at the end.
  5. **Vision model speed (`utils/vision-matcher-service.js`)**: Benchmarked `gemini-3.5-flash-lite` (`6.5s`) vs `gemini-3.8-flash` (`45s+` hang); moved `gemini-3.5-flash-lite` first with an `18s` per-model timeout fallback.

---

## 15. Complete Graphical UI Test Audit (`website_test.md`, 2026-12-25)

Added [website_test.md](website_test.md) documenting every clickable control, workflow, working/failing response protocol, negative API validation probes, and quality gates:
- Cataloged **67 static HTML buttons**, **28 `<select>` dropdowns**, **48 `<input>` fields**, **4 `<dialog>` modals**, and **10 views** (**120** live buttons rendered on Overview).
- Clicked through all views, modals, tabs, filters, and settings via live Browser MCP: **`0` console errors**, **`0` failed API calls**, **`0` broken images**, **`0` horizontal overflow**.
- Confirmed **`Scene Vision verification`** UI persistence across reload (`balanced → strict → reload → strict → balanced`).
- Negative validation probes: **`7/7` clean `400`/`404`** (zero `500`).
- Automated regression test suite: **`10/10` pass, `0` fail**.

---

## 16. Viral Research Upgrades: Strict 3-Min Rule, Character Motion FX & YouTube Packaging (2026-12-25)

Built after analyzing **72 real YouTube Shorts** (`53` vertical, `48` anime/manga/manhwa, avg `51.9` char titles, `1.02–1.61s/shot`) and **58 Long videos** (`44` videos `≥ 2h`, top `18` `2.0–12.2h`, `18/18` horizontal `16:9`, avg `84.3` char titles, `1,767` char descriptions, `1.48–2.00s/shot` with `0.54s/shot` cold hooks):

- **Strict 3-Minute Format Auto-Switch (`agents/production-management-agent.js`)**:
  - Measures **actual TTS audio duration** (`applyStrictDurationFormatRule()`) before caption generation & final assembly:
    - `< 180s` (`2:59` or under) → **Short (`9:16`, `1080×1920`)**, `kinetic-pop` captions, persistent top hook header, seamless loop prompt.
    - `>= 180s` (`3:00` or above) → **Long (`16:9`, `1920×1080`)**, `clean-bottom` subtle subtitles, corner series pill + channel watermark, subtle `LIKE & SUBSCRIBE` badge, auto-generated `Chapters:` timestamps appended to SEO description.
- **Zero-Cost Procedural Character Movement & Anime FX (`utils/anime-fx-service.js`, `utils/ai-video-generator.js`)**:
  - Sinusoidal breathing/floating camera drift (`sin`/`cos`), eased forward zoom-punch on highlight/`ARISE`/`Bankai` beats, and decaying impact micro-shake on action cuts.
  - Disk-cached procedural looping FFmpeg overlays (`data/fx-cache/`), blended with `blend=all_mode=screen`:
    - `speedlines`: radial anime action streaks (`action` / `hook` / `highlight` beats)
    - `embers`: rising golden/violet aura sparks (`transformed` / `peak_form` / `epic` beats)
    - `rain_dust`: cold drifting rain/dust streaks (`weak` / `injured` / `sad` beats)
- **Channel Setup UI Control (`index.js`, `dashboard/index.html`, `dashboard/app.js`)**:
  - Added **`Character movement & anime FX`** dropdown (`PUT /api/settings` key `motion_fx_intensity`: `high` | `subtle` | `off`, validated `400` on invalid values).
- **Separate Short vs Long Packaging & Thumbnail Polish (`agents/script-writer-agent.js`, `agents/thumbnail-designer-agent.js`)**:
  - Short rules: `<55` char curiosity title, seamless loop ending, `390–430` word cap on `short_3m` so real TTS stays strictly `< 180s`.
  - Long rules: `70–95` char SEO title, `15s` explosive cold-hook climax teaser, mini-cliffhangers per section.
  - Thumbnails now export optimized JPEG (`mozjpeg`) with a crisp top-right **`HINDI` / `ENGLISH` corner pill**.
- **YouTube Thumbnail Upload Hardening (`agents/publishing-scheduling-agent.js`, `dashboard/app.js`)**:
  - Explicit `mimeType`, readable stream (`fs.createReadStream`), automatic `<= 2MB` JPEG conversion via `sharp`.
  - Persists `thumbnailUploadError` inside `scheduleEntry.metadata.thumbnailUploadError` and displays a clear warning banner inside the Review modal with the YouTube Studio phone verification step (`Settings → Channel → Feature eligibility → Intermediate features`).
