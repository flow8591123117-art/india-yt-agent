# india-yt-agent

Self-hosted **AI YouTube Automation Agent** customized for **Indian Anime, Manga & Manhwa** storytelling channels in expressive **Roman Hindi (Hinglish)**.

Built on top of [`darkzOGx/youtube-automation-agent`](https://github.com/darkzOGx/youtube-automation-agent) (MIT License) with major real-world upgrades for Hinglish narration, face-safe manga/manhwa visuals, mobile/Termux + Ubuntu proot execution, reliable Review Studio approvals, and pipeline cleanup.

> **Security Note:** This repository contains **zero API keys, zero OAuth client secrets, zero tokens, zero databases, and zero generated media**. Configure your own keys locally using `.env.example` and `config/credentials.example.json`.

---

## Key Features & Customizations (`india-yt-agent`)

### 1. Natural Roman Hindi (Hinglish) Storytelling
- **Emotional Hinglish scripts** tailored for Indian anime/manga/manhwa viewers (mostly simple Hindi with natural English terms, dramatic pauses `...`, and excitement `!`).
- **Seamless narration** — removed robotic `"Section 1:"` / `"Number 1:"` announcements from TTS scripts ([`agents/production-management-agent.js`](agents/production-management-agent.js)).
- **Reliable AI JSON output** — added `responseMimeType: 'application/json'`, higher token budgets, `MAX_TOKENS` truncation retry, transient `503`/`429` model fallback (`gemini-3.5-flash-lite` → `gemini-3-flash-preview` → `gemini-flash-lite-latest` → `gemini-3.8-flash`), and JSON parse retry so scripts don't fall back to generic English templates ([`utils/ai-text-service.js`](utils/ai-text-service.js), [`agents/script-writer-agent.js`](agents/script-writer-agent.js)).
- **No false provenance blocks on fiction** — fictional anime/manga/manhwa stories return `"claims": []` when no external research URLs are supplied, preventing false blocking errors on approval.

### 2. Face-Safe Manga / Manhwa / Anime Visuals & Motion
- **Real series visuals via MangaDex & AniList (no paid image key required)** — extracts the series title and interleaves **MangaDex** covers/panels with **AniList** manga/anime covers, banners, and up to 10 character portraits with clear faces ([`utils/stock-broll-service.js`](utils/stock-broll-service.js)).
- **Smart manga panel scoring** — prioritizes skin-tone/face density and avoids mostly-white speech bubbles (`extractBestMangaPanel()`).
- **Clean multi-scene pacing** — generates up to **8 distinct visual prompts** per video with session deduplication and **Openverse** fallback.
- **No text-on-text clutter** — removes duplicate HTML text overlays when burned `.ass` captions are active.
- **Face-safe Ken Burns motion** — anchors vertical zoom/pan in the upper third (`0.28`) so character faces and eyes stay framed cleanly during zooms and transitions ([`utils/ai-video-generator.js`](utils/ai-video-generator.js)).
- **Clean free-tier Gemini image handling** — detects `429 RESOURCE_EXHAUSTED` / no free-tier quota once per session and switches directly to MangaDex/AniList visuals without spamming `error.log`.

### 3. Proper Video Lengths & Captions
- **Short**: `45–58 seconds` (under 1 minute YouTube Short)
- **Medium**: `5–8 minutes`
- **Long**: `9–15 minutes`
- **Burned Karaoke Bold captions** — word-count-weighted segment timing burned into MP4 via FFmpeg `libass` (`ass=` / `subtitles=` filter).

### 4. Dashboard, Review Studio & Reliability Fixes
- **Fixed `Approve & schedule` UX** — added `#review-inline-error` and `.highlight-error` right above the action buttons so missing confirmation checkboxes (`Facts and claims reviewed` + `Media rights confirmed`) show clearly inside the scrollable dialog.
- **Video deletion support** — added `DELETE /api/content/:productionId`, `DELETE /api/content`, file cleanup (`cleanupProductionFiles`), **`Delete`** in Review Studio, and **`Delete all`** in Pipeline ([`database/db.js`](database/db.js), [`index.js`](index.js), [`dashboard/`](dashboard/)).
- **Guarded scheduler calls** — prevented `"Publishing Queue failed: Cannot read properties of undefined"` errors when agents are not yet attached ([`schedules/daily-automation.js`](schedules/daily-automation.js)).
- **All studio views**: Overview, Pipeline, Calendar & ideas, AI operator, Outlier radar, Analytics, Engagement, Channels, Readiness, and Channel setup.

---

## Tech Stack

- **Runtime**: Node.js 20+ (tested on Node `v22.24.0`, `linux-arm64`)
- **Backend**: Express + SQLite (`sqlite3`) + node-cron + Winston logger
- **Frontend**: Self-hosted web dashboard (`http://localhost:3456`)
- **Media Engine**: Playwright + Chromium (still frame rendering), `sharp`, FFmpeg (`libx264`, `aac`, `libass` for Karaoke Bold captions)
- **AI & Data Providers** (bring your own keys):
  - Text & Strategy: Google Gemini (`@google/genai`), OpenAI, OpenRouter, Kimi, MiMo, GLM, DeepSeek, MiniMax, Ollama, or local OpenAI-compatible LLMs
  - Voice (TTS): Google Gemini TTS (`gemini-3.8-flash-tts`), ElevenLabs, OpenAI TTS, Kokoro/Local TTS, Edge-TTS CLI, Piper Local TTS
  - Visuals: MangaDex + AniList (free, no key), Openverse (free fallback), optional Pexels/Pixabay, optional paid OpenAI/Gemini image models
  - Publishing & Analytics: YouTube Data API v3 + YouTube Analytics API (OAuth 2.0)

---

## Quick Start (Desktop / Linux / macOS)

1. **Clone the repository**
   ```bash
   git clone https://github.com/<your-username>/india-yt-agent.git
   cd india-yt-agent
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables (keep secrets local!)**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and add your own keys (for example `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `FFMPEG_PATH`).

4. **Configure YouTube OAuth (optional, for auto-upload & analytics)**
   - Create a project in [Google Cloud Console](https://console.cloud.google.com/).
   - Enable **YouTube Data API v3** and **YouTube Analytics API**.
   - Create **OAuth 2.0 Client ID** credentials and save them locally as `config/credentials.json` (see `config/credentials.example.json` for format).
   - **Never commit** `.env`, `config/credentials.json`, or `config/tokens.json`.

5. **Run the dashboard**
   ```bash
   npm start
   ```
   Open **http://localhost:3456** in your browser.

---

## Running on Android (Termux + Ubuntu `proot-distro`)

This repo includes helper scripts for running smoothly on Android ARM64:
- [`start-ubuntu.sh`](start-ubuntu.sh) — runs Node inside Ubuntu `proot-distro` with the host/Termux `ffmpeg` path and Chromium launch hook.
- [`proot-playwright-hook.js`](proot-playwright-hook.js) — injects `--no-sandbox`, `--disable-dev-shm-usage`, and `--enable-unsafe-swiftshader` for headless Chromium inside proot.

### Android Setup Steps
1. Install `ffmpeg` in Termux and Node.js + Chromium inside Ubuntu `proot-distro`.
2. Make the launcher executable:
   ```bash
   chmod +x start-ubuntu.sh
   ```
3. Install packages & start:
   ```bash
   ./start-ubuntu.sh npm install
   ./start-ubuntu.sh npm start
   ```
4. Open **http://localhost:3456** on your phone browser.

---

## Recommended Channel Setup (Anime / Manga / Manhwa Hindi)

Inside **Channel setup** and **AI operator** on the dashboard:
- **Default format**: `Story`
- **Default length**: `Short (< 1 min, 45–58s)` or `Long (9–15 min)`
- **Brand voice**: Expressive Roman Hindi (Hinglish) with dramatic pauses (`...`) and excitement (`!`)
- **TTS provider**: `Google Gemini TTS` (`gemini-3.8-flash-tts`, voice `Puck`) or `Automatic · ordered fallback`
- **Caption style**: `Karaoke Bold`
- **Local motion**: `Ken Burns zoom & pan`
- **Video provider**: `Local slideshow · no provider cost`

> **Tip on Gemini Free Tier:** Image generation models (`gemini-3.1-flash-image`, etc.) require Google Cloud billing. Without billing, this agent automatically falls back to real **MangaDex/AniList** visuals. Gemini TTS free tier also has strict rate limits (`429`); if **Readiness** reports a TTS rate limit, wait a minute and rerun the check or configure an ordered fallback TTS provider.

---

## Project Structure

```text
india-yt-agent/
├── agents/                 # Strategy, ScriptWriter, Thumbnail, SEO, Production, Publishing, Analytics
├── config/                 # credentials.example.json (real credentials.json & tokens.json are gitignored)
├── dashboard/              # Self-hosted web UI (index.html, app.js, styles.css)
├── database/               # SQLite schema & CRUD (db.js)
├── docs/                   # Additional upstream documentation
├── schedules/              # Cron automation scheduler (daily-automation.js)
├── tests/                  # Automated tests including Playwright dashboard tests
├── utils/                  # AI text/video services, MangaDex/AniList B-roll, FFmpeg, captions
├── .env.example            # Template for environment variables (no real keys)
├── index.js                # Main server, API routes & agent orchestrator
├── proot-playwright-hook.js # Android Ubuntu proot Chromium helper
└── start-ubuntu.sh         # Android Ubuntu proot launcher
```

---

## Verification & Tests

Run dashboard E2E tests (isolated temp sandbox, no YouTube upload):
```bash
npm run test:dashboard
# or on Android Termux:
./start-ubuntu.sh npm run test:dashboard
```

Verify server health:
```bash
curl http://127.0.0.1:3456/health
```

---

## Files Excluded from Git (Safety Guarantee)

The following files are strictly ignored by `.gitignore` and never uploaded:
- `.env`, `.env.local`, `.env.production`
- `config/credentials.json`, `config/tokens.json`, `config/workspaces/`
- `data/*.db`, `data/videos/`, `data/audio/`, `data/captions/`, `data/scripts/`, `data/assets/`, `data/stock-cache/`
- `logs/`, `uploads/`, `node_modules/`, `*.mp4`, `*.mp3`, `*.key`, `*.pem`

---

## Credits & License

- Based on [darkzOGx/youtube-automation-agent](https://github.com/darkzOGx/youtube-automation-agent).
- Licensed under the [MIT License](LICENSE).
