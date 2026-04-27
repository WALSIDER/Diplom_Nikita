import {
  DEFAULT_INTERVAL_SEC,
  DEFAULT_TIMEOUT_MS,
  MAX_INTERVAL_SEC,
  MAX_TIMEOUT_MS,
  MIN_INTERVAL_SEC,
  MIN_TIMEOUT_MS,
  MODULE_IDS,
  SITE_PROFILES
} from '../config.js';

export function normalizeSiteInput(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Request body must be an object.');
  }

  const profile = SITE_PROFILES[payload.profile] ? payload.profile : 'balanced';
  const profileConfig = SITE_PROFILES[profile] ?? SITE_PROFILES.balanced;
  const url = normalizeUrl(payload.url);
  const parsedUrl = new URL(url);
  const name = String(payload.name ?? '').trim() || parsedUrl.hostname;
  const expectedBodyContains = sanitizeExpectedBodyContains(payload.expectedBodyContains);
  const modules = normalizeContentModules(
    normalizeModules(payload.modules, profileConfig.modules),
    expectedBodyContains
  );

  return {
    name: name.slice(0, 120),
    url,
    profile,
    intervalSec: clampInteger(
      payload.intervalSec ?? profileConfig.intervalSec ?? DEFAULT_INTERVAL_SEC,
      MIN_INTERVAL_SEC,
      MAX_INTERVAL_SEC
    ),
    timeoutMs: clampInteger(
      payload.timeoutMs ?? profileConfig.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      MIN_TIMEOUT_MS,
      MAX_TIMEOUT_MS
    ),
    expectedStatusMin: clampInteger(payload.expectedStatusMin ?? 200, 100, 599),
    expectedStatusMax: clampInteger(payload.expectedStatusMax ?? 399, 100, 599),
    expectedBodyContains,
    paused: Boolean(payload.paused) ? 1 : 0,
    modules
  };
}

export function serializeModules(modules) {
  return JSON.stringify(normalizeModules(modules));
}

export function parseModules(rawValue) {
  if (!rawValue) {
    return ['availability', 'latency'];
  }

  try {
    const parsed = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
    return normalizeModules(parsed);
  } catch {
    return normalizeModules(String(rawValue).split(','));
  }
}

export function sanitizeExpectedBodyContains(value) {
  const normalized = String(value ?? '').trim().slice(0, 240);
  return looksLikeMojibake(normalized) ? '' : normalized;
}

export function normalizeContentModules(modules, expectedBodyContains) {
  if (expectedBodyContains) {
    return modules;
  }

  return modules.filter((moduleId) => moduleId !== 'content');
}

function normalizeModules(value, fallback = ['availability', 'latency']) {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : fallback;

  const unique = [];
  for (const item of items) {
    const moduleId = String(item ?? '').trim();
    if (!MODULE_IDS.has(moduleId) || unique.includes(moduleId)) {
      continue;
    }

    unique.push(moduleId);
  }

  return unique.length > 0 ? unique : [...fallback];
}

function normalizeUrl(rawUrl) {
  const candidate = String(rawUrl ?? '').trim();
  if (!candidate) {
    throw new Error('URL is required.');
  }

  const withProtocol = /^[a-z]+:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
  const url = new URL(withProtocol);

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only HTTP and HTTPS URLs are supported.');
  }

  return url.toString();
}

function clampInteger(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return min;
  }

  return Math.max(min, Math.min(max, Math.round(number)));
}

function looksLikeMojibake(value) {
  if (!value) {
    return false;
  }

  return /(?:Р.|С.|Ñ.|Ð.){2,}/u.test(value);
}
