import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { URLSearchParams } from 'node:url';

import {
  APP_ORIGIN,
  AUTH_PROVIDERS,
  GITHUB_OAUTH_CLIENT_ID,
  GITHUB_OAUTH_CLIENT_SECRET,
  GITHUB_OAUTH_REDIRECT_URI,
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  GOOGLE_OAUTH_REDIRECT_URI,
  HOST,
  MAX_REQUEST_BODY_BYTES,
  MODULE_DEFINITIONS,
  OAUTH_STATE_TTL_MS,
  PORT,
  PUBLIC_DIR,
  SITE_PROFILES
} from './config.js';
import { MonitoringEngine } from './engine.js';
import { enrichDashboardWithInsights } from './lib/insightEngine.js';
import { getProfileSystemSnapshot } from './lib/profileSystem.js';
import { normalizeSiteInput } from './lib/siteConfig.js';
import {
  accountOwnsSite,
  authenticateDirectAccount,
  createOrGetAccount,
  createSessionForAccount,
  createUserReport,
  deleteSession,
  detachSiteFromAccount,
  getDashboardData,
  getRecentChecks,
  getRecentUserReports,
  getSessionById,
  getSiteById,
  registerDirectAccount,
  saveExistingSiteForAccount,
  saveSiteForAccount,
  toggleSite,
  updateAccountProfile
} from './repository.js';

const engine = new MonitoringEngine();
const sseClients = new Set();
const rateLimitBuckets = new Map();
const oauthStateStore = new Map();

engine.on('check-finished', ({ site, result }) => {
  broadcast('check-finished', { siteId: site.id, state: result.state });
});

engine.on('engine-error', (payload) => {
  broadcast('engine-error', payload);
});

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? `${HOST}:${PORT}`}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApiRequest(request, response, url);
      return;
    }

    await serveStatic(response, url.pathname);
  } catch (error) {
    const statusCode = error.statusCode ?? 500;
    sendJson(response, statusCode, {
      error: statusCode >= 500 ? 'Internal server error' : 'Request failed',
      details: error.message
    });
  }
});

server.listen(PORT, HOST, () => {
  engine.start();
  console.log(`Adaptive Web Monitor is running on http://${HOST}:${PORT}`);
});

async function handleApiRequest(request, response, url) {
  const rateLimit = consumeRateLimit(request, url);
  if (!rateLimit.allowed) {
    sendRateLimitResponse(response, rateLimit);
    return;
  }

  const session = getSessionFromRequest(request);
  cleanupOAuthStates();

  if (request.method === 'GET' && url.pathname === '/api/health') {
    sendJson(response, 200, {
      status: 'ok',
      time: new Date().toISOString()
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/auth/session') {
    sendJson(response, 200, {
      session
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/profile/system') {
    if (!session) {
      sendJson(response, 401, { error: 'Authentication is required to view profile details' });
      return;
    }

    const snapshot = await getProfileSystemSnapshot();
    sendJson(response, 200, snapshot);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/profile') {
    if (!session) {
      sendJson(response, 401, { error: 'Authentication is required to update profile details' });
      return;
    }

    const payload = await readJsonBody(request);
    const email = String(payload.email ?? '').trim();
    if (!email) {
      sendJson(response, 400, { error: 'Email is required' });
      return;
    }

    try {
      const account = updateAccountProfile(session.user.id, {
        email,
        nickname: String(payload.nickname ?? '').trim(),
        name: String(payload.name ?? '').trim()
      });

      if (!account) {
        sendJson(response, 404, { error: 'Account was not found' });
        return;
      }

      const nextSession = getSessionById(session.token);
      broadcast('auth-changed', { accountId: account.id });
      sendJson(response, 200, {
        session: nextSession
      });
    } catch (error) {
      if (error.code === 'ACCOUNT_EMAIL_TAKEN') {
        sendJson(response, 409, { error: 'Пользователь с таким email уже существует.' });
        return;
      }

      if (error.code === 'ACCOUNT_NICKNAME_TAKEN') {
        sendJson(response, 409, { error: 'Пользователь с таким никнеймом уже существует.' });
        return;
      }
      if (error.code === 'ACCOUNT_NICKNAME_REQUIRED' || error.code === 'ACCOUNT_NAME_REQUIRED') {
        sendJson(response, 400, { error: 'Никнейм и имя обязательны для регистрации.' });
        return;
      }
      throw error;
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/login') {
    const payload = await readJsonBody(request);
    const email = String(payload.email ?? '').trim();
    if (!email) {
      sendJson(response, 400, { error: 'Email is required' });
      return;
    }

    const account = createOrGetAccount({
      provider: payload.provider,
      email,
      nickname: String(payload.nickname ?? '').trim(),
      name: String(payload.name ?? '').trim(),
      focus: String(payload.focus ?? '').trim()
    });
    const nextSession = createSessionForAccount(account.id, payload.provider);

    broadcast('auth-changed', { accountId: account.id });
    sendJson(response, 200, {
      session: nextSession
    });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/direct/register') {
    const payload = await readJsonBody(request);
    const email = String(payload.email ?? '').trim();
    const password = String(payload.password ?? '');
    const name = String(payload.name ?? '').trim();
    const nickname = String(payload.nickname ?? '').trim();

    if (!nickname || !email || !password || !name) {
      sendJson(response, 400, { error: 'Никнейм, имя, почта и пароль обязательны.' });
      return;
    }

    try {
      const account = registerDirectAccount({
        email,
        password,
        name,
        nickname
      });
      const nextSession = createSessionForAccount(account.id, 'direct');

      broadcast('auth-changed', { accountId: account.id });
      sendJson(response, 201, {
        session: nextSession
      });
    } catch (error) {
      if (error.code === 'ACCOUNT_EMAIL_TAKEN') {
        sendJson(response, 409, { error: 'Пользователь с таким email уже существует.' });
        return;
      }
      if (error.code === 'DIRECT_PASSWORD_TOO_SHORT') {
        sendJson(response, 400, { error: 'Пароль должен содержать минимум 8 символов.' });
        return;
      }
      if (error.code === 'ACCOUNT_NICKNAME_TAKEN') {
        sendJson(response, 409, { error: 'Пользователь с таким никнеймом уже существует.' });
        return;
      }
      if (error.code === 'ACCOUNT_NICKNAME_REQUIRED' || error.code === 'ACCOUNT_NAME_REQUIRED') {
        sendJson(response, 400, { error: 'Никнейм и имя обязательны для регистрации.' });
        return;
      }
      throw error;
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/direct/login') {
    const payload = await readJsonBody(request);
    const account = authenticateDirectAccount({
      identifier: String(payload.identifier ?? '').trim(),
      password: String(payload.password ?? '')
    });

    if (!account) {
      sendJson(response, 401, { error: 'Неверный email или пароль.' });
      return;
    }

    const nextSession = createSessionForAccount(account.id, 'direct');
    broadcast('auth-changed', { accountId: account.id });
    sendJson(response, 200, {
      session: nextSession
    });
    return;
  }

  const authProviderRoute = matchAuthProviderRoute(url.pathname);
  if (authProviderRoute) {
    const provider = authProviderRoute.provider;
    if (authProviderRoute.action === 'start' && request.method === 'GET') {
      await handleOAuthStart(request, response, url, provider);
      return;
    }

    if (authProviderRoute.action === 'callback' && request.method === 'GET') {
      await handleOAuthCallback(request, response, url, provider);
      return;
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
    if (session) {
      deleteSession(session.token);
      broadcast('auth-changed', { accountId: session.user.id });
    }

    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/meta') {
    sendJson(response, 200, {
      profiles: Object.values(SITE_PROFILES),
      modules: MODULE_DEFINITIONS,
      authProviders: AUTH_PROVIDERS
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/dashboard') {
    const mode = url.searchParams.get('mode') === 'me' ? 'me' : 'global';
    const dashboard = await enrichDashboardWithInsights(getDashboardData(mode, session?.user.id ?? null));
    sendJson(response, 200, dashboard);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/stream') {
    openEventStream(response);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/sites') {
    if (!session) {
      sendJson(response, 401, { error: 'Authentication is required to save a site to your cabinet' });
      return;
    }

    const body = await readJsonBody(request);
    const payload = normalizeSiteInput(body);
    if (payload.expectedStatusMax < payload.expectedStatusMin) {
      sendJson(response, 400, {
        error: 'expectedStatusMax must be greater than or equal to expectedStatusMin'
      });
      return;
    }

    const site = saveSiteForAccount(session.user.id, payload);
    broadcast('sites-changed', { siteId: site.id, accountId: session.user.id });
    void engine.runCheckForSite(site.id);
    sendJson(response, 201, site);
    return;
  }

  const siteAction = matchSiteRoute(url.pathname);
  if (!siteAction) {
    sendJson(response, 404, { error: 'Route not found' });
    return;
  }

  const site = getSiteById(siteAction.siteId, session?.user.id ?? null);
  if (!site) {
    sendJson(response, 404, { error: 'Site not found' });
    return;
  }

  if (request.method === 'GET' && siteAction.action === 'results') {
    const limit = Number(url.searchParams.get('limit') ?? 16);
    sendJson(response, 200, {
      site,
      results: getRecentChecks(site.id, limit),
      userReports: getRecentUserReports(site.id, limit)
    });
    return;
  }

  if (request.method === 'POST' && siteAction.action === 'check') {
    const result = await engine.runCheckForSite(site.id);
    sendJson(response, 200, result ?? { site });
    return;
  }

  if (request.method === 'POST' && siteAction.action === 'save') {
    if (!session) {
      sendJson(response, 401, { error: 'Authentication is required to save a site to your cabinet' });
      return;
    }

    const savedSite = saveExistingSiteForAccount(session.user.id, site.id);
    broadcast('sites-changed', { siteId: site.id, accountId: session.user.id });
    sendJson(response, 200, savedSite);
    return;
  }

  if (request.method === 'POST' && siteAction.action === 'toggle') {
    if (!session || !accountOwnsSite(session.user.id, site.id)) {
      sendJson(response, 403, { error: 'This site does not belong to your cabinet' });
      return;
    }

    if (site.isPublic) {
      sendJson(response, 403, { error: 'Public global sites cannot be paused from the personal cabinet' });
      return;
    }

    const updated = toggleSite(site.id);
    broadcast('sites-changed', { siteId: site.id, accountId: session.user.id });
    sendJson(response, 200, updated);
    return;
  }

  if (request.method === 'POST' && siteAction.action === 'report') {
    const payload = await readJsonBody(request);
    const reportType = normalizeReportType(payload.reportType);
    if (!reportType) {
      sendJson(response, 400, { error: 'reportType must be either down or up' });
      return;
    }

    const report = createUserReport(site.id, {
      reportType,
      message: String(payload.message ?? '').trim().slice(0, 280)
    });

    broadcast('user-report', {
      siteId: site.id,
      accountId: session?.user.id ?? null,
      reportType: report.reportType
    });
    sendJson(response, 201, report);
    return;
  }

  if (request.method === 'DELETE' && siteAction.action === 'root') {
    if (!session) {
      sendJson(response, 401, { error: 'Authentication is required to remove a site from your cabinet' });
      return;
    }

    const deletion = detachSiteFromAccount(session.user.id, site.id);
    if (!deletion.detached) {
      sendJson(response, 404, { error: 'Site is not attached to your cabinet' });
      return;
    }

    broadcast('sites-changed', { siteId: site.id, accountId: session.user.id });
    sendJson(response, 200, deletion);
    return;
  }

  sendJson(response, 405, { error: 'Method not allowed' });
}

async function handleOAuthStart(request, response, url, provider) {
  const config = getOAuthProviderConfig(provider, url);
  if (!config) {
    redirect(response, buildAuthErrorRedirect('OAuth для этого провайдера не настроен.', getSafeNextPath(url.searchParams.get('next'))));
    return;
  }

  const next = getSafeNextPath(url.searchParams.get('next'));
  const stateToken = randomUUID();
  oauthStateStore.set(stateToken, {
    provider,
    next,
    createdAt: Date.now()
  });

  const authorizationUrl = buildOAuthAuthorizationUrl(provider, config, stateToken);
  redirect(response, authorizationUrl);
}

async function handleOAuthCallback(request, response, url, provider) {
  const stateToken = String(url.searchParams.get('state') ?? '').trim();
  const code = String(url.searchParams.get('code') ?? '').trim();
  const error = String(url.searchParams.get('error') ?? '').trim();
  const storedState = oauthStateStore.get(stateToken);
  oauthStateStore.delete(stateToken);

  if (!storedState || storedState.provider !== provider) {
    redirect(response, buildAuthErrorRedirect('Сессия авторизации устарела. Попробуйте снова.', '/auth.html'));
    return;
  }

  if (error) {
    redirect(response, buildAuthErrorRedirect('Авторизация была отменена или не завершена.', storedState.next));
    return;
  }

  if (!code) {
    redirect(response, buildAuthErrorRedirect('Не удалось получить код авторизации.', storedState.next));
    return;
  }

  const config = getOAuthProviderConfig(provider, url);
  if (!config) {
    redirect(response, buildAuthErrorRedirect('OAuth для этого провайдера не настроен.', storedState.next));
    return;
  }

  try {
    const oauthProfile =
      provider === 'google'
        ? await authenticateWithGoogle(code, config)
        : await authenticateWithGitHub(code, config);

    const account = createOrGetAccount({
      provider,
      subject: oauthProfile.subject,
      email: oauthProfile.email,
      name: oauthProfile.name,
      nickname: oauthProfile.nickname ?? ''
    });
    const nextSession = createSessionForAccount(account.id, provider);

    broadcast('auth-changed', { accountId: account.id });
    redirect(response, buildOAuthSuccessRedirect(storedState.next, nextSession.token));
  } catch (oauthError) {
    redirect(response, buildAuthErrorRedirect(oauthError.message || 'Не удалось завершить авторизацию.', storedState.next));
  }
}

async function authenticateWithGoogle(code, config) {
  const tokenPayload = await postForm('https://oauth2.googleapis.com/token', {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: config.redirectUri
  });
  const accessToken = String(tokenPayload.access_token ?? '').trim();
  if (!accessToken) {
    throw new Error('Google не вернул access token.');
  }

  const profile = await fetchJson('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json'
    }
  });

  const subject = String(profile.sub ?? '').trim();
  const email = String(profile.email ?? '').trim().toLowerCase();
  const name = String(profile.name ?? profile.given_name ?? '').trim();
  const nickname = String(profile.given_name ?? profile.name ?? '').trim();

  if (!subject || !email) {
    throw new Error('Google не вернул идентификатор пользователя или email.');
  }

  return {
    subject,
    email,
    name: name || email.split('@')[0],
    nickname: nickname || name || email.split('@')[0]
  };
}

async function authenticateWithGitHub(code, config) {
  const tokenPayload = await postForm(
    'https://github.com/login/oauth/access_token',
    {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.redirectUri
    },
    {
      accept: 'application/json'
    }
  );
  const accessToken = String(tokenPayload.access_token ?? '').trim();
  if (!accessToken) {
    throw new Error('GitHub не вернул access token.');
  }

  const profile = await fetchJson('https://api.github.com/user', {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'Adaptive-Web-Monitor'
    }
  });
  const emails = await fetchJson('https://api.github.com/user/emails', {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'Adaptive-Web-Monitor'
    }
  });

  const subject = String(profile.id ?? '').trim();
  const email = resolveGitHubEmail(profile, emails);
  const login = String(profile.login ?? '').trim();
  const name = String(profile.name ?? '').trim();

  if (!subject || !email) {
    throw new Error('GitHub не вернул идентификатор пользователя или email.');
  }

  return {
    subject,
    email,
    name: name || login || email.split('@')[0],
    nickname: login || name || email.split('@')[0]
  };
}

function resolveGitHubEmail(profile, emails) {
  const publicEmail = normalizeOAuthEmail(profile?.email);
  if (publicEmail) {
    return publicEmail;
  }

  if (Array.isArray(emails)) {
    const primaryVerified = emails.find((item) => item?.primary && item?.verified && normalizeOAuthEmail(item.email));
    if (primaryVerified) {
      return normalizeOAuthEmail(primaryVerified.email);
    }

    const anyVerified = emails.find((item) => item?.verified && normalizeOAuthEmail(item.email));
    if (anyVerified) {
      return normalizeOAuthEmail(anyVerified.email);
    }

    const anyEmail = emails.find((item) => normalizeOAuthEmail(item?.email));
    if (anyEmail) {
      return normalizeOAuthEmail(anyEmail.email);
    }
  }

  const login = String(profile?.login ?? '').trim().toLowerCase();
  return login ? `${login}@users.noreply.github.com` : '';
}

function getOAuthProviderConfig(provider, url) {
  const origin = getAppOrigin(url);
  if (provider === 'google') {
    if (!GOOGLE_OAUTH_CLIENT_ID || !GOOGLE_OAUTH_CLIENT_SECRET) {
      return null;
    }

    return {
      clientId: GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: GOOGLE_OAUTH_CLIENT_SECRET,
      redirectUri: GOOGLE_OAUTH_REDIRECT_URI || `${origin}/api/auth/google/callback`
    };
  }

  if (provider === 'github') {
    if (!GITHUB_OAUTH_CLIENT_ID || !GITHUB_OAUTH_CLIENT_SECRET) {
      return null;
    }

    return {
      clientId: GITHUB_OAUTH_CLIENT_ID,
      clientSecret: GITHUB_OAUTH_CLIENT_SECRET,
      redirectUri: GITHUB_OAUTH_REDIRECT_URI || `${origin}/api/auth/github/callback`
    };
  }

  return null;
}

function buildOAuthAuthorizationUrl(provider, config, stateToken) {
  if (provider === 'google') {
    const search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      include_granted_scopes: 'true',
      prompt: 'select_account',
      state: stateToken
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${search.toString()}`;
  }

  const search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: 'read:user user:email',
    state: stateToken
  });
  return `https://github.com/login/oauth/authorize?${search.toString()}`;
}

function buildOAuthSuccessRedirect(nextPath, token) {
  return `${nextPath}#session_token=${encodeURIComponent(token)}`;
}

function buildAuthErrorRedirect(message, nextPath = '/auth.html') {
  return `/auth.html?next=${encodeURIComponent(nextPath)}#auth_error=${encodeURIComponent(message)}`;
}

function getSafeNextPath(candidate) {
  const next = String(candidate ?? '').trim();
  if (next.startsWith('/') && !next.startsWith('//')) {
    return next;
  }

  return '/cabinet.html';
}

function getAppOrigin(url) {
  if (APP_ORIGIN) {
    return APP_ORIGIN.replace(/\/+$/, '');
  }

  return url.origin;
}

async function postForm(url, payload, extraHeaders = {}) {
  return fetchJson(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      ...extraHeaders
    },
    body: new URLSearchParams(payload).toString()
  });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let payload = {};

  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = {};
    }
  }

  if (!response.ok) {
    throw new Error(String(payload.error_description ?? payload.error ?? payload.message ?? 'OAuth request failed'));
  }

  return payload;
}

function normalizeOAuthEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function getSessionFromRequest(request) {
  const token = String(request.headers['x-session-token'] ?? '').trim();
  if (!token) {
    return null;
  }

  return getSessionById(token);
}

function openEventStream(response) {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });

  response.write(`data: ${JSON.stringify({ type: 'connected', time: new Date().toISOString() })}\n\n`);
  sseClients.add(response);

  response.on('close', () => {
    sseClients.delete(response);
  });
}

function broadcast(type, payload) {
  const body = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;

  for (const client of sseClients) {
    client.write(body);
  }
}

async function serveStatic(response, pathname) {
  const normalizedPath = pathname === '/' ? '/index.html' : pathname;
  const requestedPath = path.normalize(normalizedPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, requestedPath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(response, 403, { error: 'Forbidden' });
    return;
  }

  const content = await fs.readFile(filePath);
  response.writeHead(200, {
    'content-type': getContentType(filePath)
  });
  response.end(content);
}

async function readJsonBody(request) {
  const chunks = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_REQUEST_BODY_BYTES) {
      throw createHttpError(413, 'Request body is too large');
    }

    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const body = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(body);
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8'
  });
  response.end(JSON.stringify(payload));
}

function redirect(response, location) {
  response.writeHead(302, {
    location
  });
  response.end();
}

function sendRateLimitResponse(response, rateLimit) {
  const retryAfterSec = Math.max(1, Math.ceil(rateLimit.retryAfterMs / 1000));

  response.writeHead(429, {
    'content-type': 'application/json; charset=utf-8',
    'retry-after': String(retryAfterSec)
  });
  response.end(
    JSON.stringify({
      error: 'Too many requests',
      details: `Request limit exceeded for ${rateLimit.policy.label}. Retry later.`
    })
  );
}

function getContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();

  switch (extension) {
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.json':
      return 'application/json; charset=utf-8';
    default:
      return 'text/html; charset=utf-8';
  }
}

function matchSiteRoute(pathname) {
  const match = pathname.match(/^\/api\/sites\/(\d+)(?:\/(check|toggle|results|report|save))?$/);
  if (!match) {
    return null;
  }

  return {
    siteId: Number(match[1]),
    action: match[2] ?? 'root'
  };
}

function matchAuthProviderRoute(pathname) {
  const match = pathname.match(/^\/api\/auth\/(google|github)\/(start|callback)$/);
  if (!match) {
    return null;
  }

  return {
    provider: match[1],
    action: match[2]
  };
}

function normalizeReportType(value) {
  return value === 'down' || value === 'up' ? value : null;
}

function cleanupOAuthStates() {
  const now = Date.now();
  for (const [key, value] of oauthStateStore) {
    if (now - value.createdAt > OAUTH_STATE_TTL_MS) {
      oauthStateStore.delete(key);
    }
  }
}

function consumeRateLimit(request, url) {
  cleanupRateLimitBuckets();

  const policy = getRateLimitPolicy(request, url);
  const ip = getClientIp(request);
  const key = `${policy.key}:${ip}`;
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, {
      count: 1,
      resetAt: now + policy.windowMs
    });
    return {
      allowed: true,
      policy
    };
  }

  if (bucket.count >= policy.limit) {
    return {
      allowed: false,
      policy,
      retryAfterMs: Math.max(0, bucket.resetAt - now)
    };
  }

  bucket.count += 1;
  return {
    allowed: true,
    policy
  };
}

function getRateLimitPolicy(request, url) {
  if (request.method === 'POST' && url.pathname === '/api/auth/login') {
    return {
      key: 'auth-login',
      label: 'authentication',
      limit: 10,
      windowMs: 5 * 60_000
    };
  }

  if (request.method === 'GET' && url.pathname === '/api/stream') {
    return {
      key: 'stream',
      label: 'event stream',
      limit: 6,
      windowMs: 60_000
    };
  }

  if (request.method !== 'GET' && url.pathname.startsWith('/api/')) {
    return {
      key: 'api-write',
      label: 'write actions',
      limit: 30,
      windowMs: 60_000
    };
  }

  return {
    key: 'api-read',
    label: 'API reads',
    limit: 120,
    windowMs: 60_000
  };
}

function getClientIp(request) {
  const forwardedFor = String(request.headers['x-forwarded-for'] ?? '')
    .split(',')[0]
    .trim();

  return forwardedFor || request.socket.remoteAddress || 'unknown';
}

function cleanupRateLimitBuckets() {
  const now = Date.now();

  for (const [key, bucket] of rateLimitBuckets) {
    if (bucket.resetAt <= now) {
      rateLimitBuckets.delete(key);
    }
  }
}

function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}
