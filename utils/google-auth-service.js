'use strict';

const crypto = require('crypto');
const axios = require('axios');
const { google } = require('googleapis');

// Strictly separate OAuth scopes for YouTube vs Gemini so both accounts can
// connect, switch, and log out completely independently.
const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
];

const GOOGLE_GEMINI_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/generative-language.retriever',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
];

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const pendingStates = new Map();

function pruneExpiredStates(now = Date.now()) {
  for (const [key, entry] of pendingStates.entries()) {
    if (!entry || entry.expiresAt <= now) pendingStates.delete(key);
  }
}

function createOAuthState(payload = {}) {
  pruneExpiredStates();
  const state = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, {
    ...payload,
    createdAt: Date.now(),
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS
  });
  return state;
}

function consumeOAuthState(state, expectedService = null) {
  pruneExpiredStates();
  if (!state || typeof state !== 'string') return null;
  const entry = pendingStates.get(state);
  if (!entry) return null;
  pendingStates.delete(state);
  if (expectedService && entry.service !== expectedService) return null;
  return entry;
}

function isCredentialManager(value) {
  return Boolean(value && typeof value === 'object' && typeof value.getYouTubeAuth === 'function');
}

function normalizeCredentialInput(input = {}) {
  if (!input || typeof input !== 'object') return { credentials: {}, tokens: {} };
  if (isCredentialManager(input)) {
    return { credentials: input.credentials || {}, tokens: input.tokens || {} };
  }
  if (isCredentialManager(input.credentials)) {
    return { credentials: input.credentials.credentials || {}, tokens: input.credentials.tokens || {} };
  }
  if (input.credentials && typeof input.credentials === 'object' && !Array.isArray(input.credentials)) {
    return {
      credentials: input.credentials,
      tokens: input.tokens && typeof input.tokens === 'object' ? input.tokens : {}
    };
  }
  return {
    credentials: input,
    tokens: input.tokens && typeof input.tokens === 'object' ? input.tokens : {}
  };
}

function grantedScopes(token = {}) {
  const raw = Array.isArray(token?.scope) ? token.scope : String(token?.scope || '').split(/\s+/);
  return raw.map(value => String(value || '').trim()).filter(Boolean);
}

function hasGeminiScopes(token = {}) {
  const granted = new Set(grantedScopes(token));
  return [
    'https://www.googleapis.com/auth/cloud-platform',
    'https://www.googleapis.com/auth/generative-language.retriever'
  ].every(scope => granted.has(scope));
}

function getOAuthClientConfig(credentials = {}, service = 'youtube') {
  if (service === 'gemini') {
    const dedicated = credentials.geminiOAuth;
    if (dedicated?.client_id && dedicated?.client_secret) {
      return {
        client_id: dedicated.client_id,
        client_secret: dedicated.client_secret,
        redirect_uris: dedicated.redirect_uris || [],
        source: 'gemini'
      };
    }
    const yt = credentials.youtube;
    if (yt?.client_id && yt?.client_secret) {
      return {
        client_id: yt.client_id,
        client_secret: yt.client_secret,
        redirect_uris: yt.redirect_uris || [],
        source: 'shared_google_client'
      };
    }
    if (process.env.GEMINI_OAUTH_CLIENT_ID && process.env.GEMINI_OAUTH_CLIENT_SECRET) {
      return {
        client_id: process.env.GEMINI_OAUTH_CLIENT_ID,
        client_secret: process.env.GEMINI_OAUTH_CLIENT_SECRET,
        redirect_uris: process.env.GEMINI_REDIRECT_URI ? [process.env.GEMINI_REDIRECT_URI] : [],
        source: 'env'
      };
    }
    return null;
  }

  const yt = credentials.youtube;
  if (yt?.client_id && yt?.client_secret) {
    return {
      client_id: yt.client_id,
      client_secret: yt.client_secret,
      redirect_uris: yt.redirect_uris || [],
      source: 'youtube'
    };
  }
  if (process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET) {
    return {
      client_id: process.env.YOUTUBE_CLIENT_ID,
      client_secret: process.env.YOUTUBE_CLIENT_SECRET,
      redirect_uris: process.env.YOUTUBE_REDIRECT_URI ? [process.env.YOUTUBE_REDIRECT_URI] : [],
      source: 'env'
    };
  }
  return null;
}

function hasGeminiOAuthTokens(input = {}) {
  const { credentials, tokens } = normalizeCredentialInput(input);
  const geminiToken = tokens.gemini;
  const oauthClient = getOAuthClientConfig(credentials, 'gemini');
  return Boolean(geminiToken?.refresh_token && hasGeminiScopes(geminiToken) && oauthClient?.client_id && oauthClient?.client_secret);
}

function resolveGeminiQuotaProject(credentials = {}, tokens = {}, options = {}) {
  const oauthCfg = getOAuthClientConfig(credentials, 'gemini');
  const candidates = [
    credentials?.gemini?.oauthProjectId,
    credentials?.gemini?.quotaProjectId,
    credentials?.geminiOAuth?.projectId,
    options.quotaProjectId,
    process.env.GEMINI_QUOTA_PROJECT,
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT,
    process.env.GOOGLE_CLOUD_PROJECT,
    options.settings?.gemini_oauth_project_id,
    options.settings?.google_cloud_project
  ];
  const configured = candidates.map(value => String(value || '').trim()).find(Boolean);
  if (configured) return configured;
  const clientId = String(oauthCfg?.client_id || '').trim();
  const numericPrefix = clientId.match(/^(\d+)-/);
  return numericPrefix ? numericPrefix[1] : null;
}

function resolveGeminiAuth(input = {}, options = {}) {
  const explicitKey = String(options.apiKey || '').trim();
  if (explicitKey) return { mode: 'api_key', apiKey: explicitKey };

  const { credentials, tokens } = normalizeCredentialInput(input);
  const preferredMode = String(credentials?.gemini?.preferredAuthMode || '').trim().toLowerCase();

  const storedKey = String(credentials?.gemini?.apiKey || '').trim();
  const oauthClient = getOAuthClientConfig(credentials, 'gemini');
  const geminiToken = tokens.gemini;
  const oauthReady = Boolean(
    geminiToken?.refresh_token &&
    hasGeminiScopes(geminiToken) &&
    oauthClient?.client_id &&
    oauthClient?.client_secret
  );

  const buildOAuth = () => {
    const quotaProjectId = resolveGeminiQuotaProject(credentials, tokens, options);
    return {
      mode: 'google_login',
      credentials: {
        type: 'authorized_user',
        client_id: oauthClient.client_id,
        client_secret: oauthClient.client_secret,
        refresh_token: geminiToken.refresh_token,
        ...(quotaProjectId ? { quota_project_id: quotaProjectId } : {})
      },
      quotaProjectId
    };
  };

  if (preferredMode === 'google_login' && oauthReady) return buildOAuth();
  if (storedKey) return { mode: 'api_key', apiKey: storedKey };
  if (oauthReady) return buildOAuth();

  const envKey = options.allowEnvFallback === false ? '' : String(process.env.GEMINI_API_KEY || '').trim();
  if (envKey) return { mode: 'api_key', apiKey: envKey };
  return null;
}

function createGoogleGenAI(input = {}, options = {}) {
  const auth = resolveGeminiAuth(input, options);
  if (!auth) return null;
  const { GoogleGenAI } = require('@google/genai');
  if (auth.mode === 'api_key') return new GoogleGenAI({ apiKey: auth.apiKey });

  const config = {
    googleAuthOptions: {
      credentials: auth.credentials,
      scopes: [
        'https://www.googleapis.com/auth/cloud-platform',
        'https://www.googleapis.com/auth/generative-language.retriever'
      ]
    }
  };
  if (auth.quotaProjectId) {
    config.httpOptions = { headers: { 'x-goog-user-project': auth.quotaProjectId } };
  }
  const warn = console.warn;
  console.warn = (...args) => {
    if (!String(args[0] || '').includes('API key should be set when using the Gemini API')) {
      warn.apply(console, args);
    }
  };
  try {
    return new GoogleGenAI(config);
  } finally {
    console.warn = warn;
  }
}

async function fetchGoogleUserProfile(oauth2Client) {
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data } = await oauth2.userinfo.get();
    return {
      email: data?.email || null,
      name: data?.name || null,
      picture: data?.picture || null
    };
  } catch (_error) {
    return { email: null, name: null, picture: null };
  }
}

async function revokeGoogleToken(tokenObj = {}) {
  const candidate = tokenObj?.refresh_token || tokenObj?.access_token;
  if (!candidate) return { revoked: false, reason: 'no_token' };
  try {
    await axios.post(
      'https://oauth2.googleapis.com/revoke',
      new URLSearchParams({ token: String(candidate) }).toString(),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 8000
      }
    );
    return { revoked: true };
  } catch (error) {
    return { revoked: false, reason: error?.response?.data?.error || error.message };
  }
}

function buildOAuthRedirectUri(req, service) {
  const envKey = service === 'gemini' ? 'GEMINI_REDIRECT_URI' : 'YOUTUBE_REDIRECT_URI';
  const configured = String(process.env[envKey] || '').trim();
  if (configured && configured.includes('/callback')) return configured;
  const host = req.get('host') || `127.0.0.1:${process.env.PORT || 3456}`;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${host}/api/auth/${service}/callback`;
}

function parseGoogleOAuthClientJSON(input) {
  let raw = input;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('Uploaded JSON file is empty.');
    try {
      raw = JSON.parse(trimmed);
    } catch (_err) {
      throw new Error('Invalid JSON file. Upload the client_secret_*.json downloaded from Google Cloud Console.');
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid OAuth JSON structure.');
  }
  if (raw.type === 'service_account') {
    throw new Error('This is a Service Account key, not an OAuth 2.0 Client ID JSON. Download an OAuth Client ID (Desktop app or Web app) instead.');
  }

  let clientType = 'custom';
  let section = null;
  if (raw.installed && typeof raw.installed === 'object') {
    clientType = 'installed';
    section = raw.installed;
  } else if (raw.web && typeof raw.web === 'object') {
    clientType = 'web';
    section = raw.web;
  } else if (raw.youtube && typeof raw.youtube === 'object' && raw.youtube.client_id) {
    clientType = 'youtube';
    section = raw.youtube;
  } else if (raw.geminiOAuth && typeof raw.geminiOAuth === 'object' && raw.geminiOAuth.client_id) {
    clientType = 'geminiOAuth';
    section = raw.geminiOAuth;
  } else {
    section = raw;
  }

  const clientId = String(section.client_id || section.clientId || '').trim();
  const clientSecret = String(section.client_secret || section.clientSecret || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('JSON file is missing client_id or client_secret. Download the OAuth 2.0 Client ID JSON from Google Cloud Console.');
  }
  const projectId = String(section.project_id || section.projectId || raw.project_id || '').trim() || null;
  const redirectUris = Array.isArray(section.redirect_uris)
    ? section.redirect_uris.map(u => String(u || '').trim()).filter(Boolean)
    : [];

  return { clientId, clientSecret, projectId, redirectUris, clientType };
}

module.exports = {
  YOUTUBE_SCOPES,
  GOOGLE_GEMINI_SCOPES,
  createOAuthState,
  consumeOAuthState,
  normalizeCredentialInput,
  hasGeminiScopes,
  hasGeminiOAuthTokens,
  getOAuthClientConfig,
  resolveGeminiQuotaProject,
  resolveGeminiAuth,
  createGoogleGenAI,
  fetchGoogleUserProfile,
  revokeGoogleToken,
  buildOAuthRedirectUri,
  parseGoogleOAuthClientJSON
};
