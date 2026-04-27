import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const DB_PATH = path.join(DATA_DIR, 'monitor.db');

export const HOST = process.env.HOST ?? '127.0.0.1';
export const PORT = Number(process.env.PORT ?? 3000);
export const APP_ORIGIN = String(process.env.APP_ORIGIN ?? '').trim();
export const OLLAMA_API_URL = process.env.OLLAMA_API_URL ?? 'http://127.0.0.1:11434';
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? 'qwen3:4b';
export const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS ?? 4_000);
export const AI_CACHE_TTL_MS = Number(process.env.AI_CACHE_TTL_MS ?? 20_000);
export const PROFILE_NETWORK_LOOKUP_TIMEOUT_MS = Number(process.env.PROFILE_NETWORK_LOOKUP_TIMEOUT_MS ?? 3_500);
export const OAUTH_STATE_TTL_MS = Number(process.env.OAUTH_STATE_TTL_MS ?? 10 * 60_000);
export const GOOGLE_OAUTH_CLIENT_ID = String(process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim();
export const GOOGLE_OAUTH_CLIENT_SECRET = String(process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
export const GOOGLE_OAUTH_REDIRECT_URI = String(process.env.GOOGLE_OAUTH_REDIRECT_URI ?? '').trim();
export const GITHUB_OAUTH_CLIENT_ID = String(process.env.GITHUB_OAUTH_CLIENT_ID ?? '').trim();
export const GITHUB_OAUTH_CLIENT_SECRET = String(process.env.GITHUB_OAUTH_CLIENT_SECRET ?? '').trim();
export const GITHUB_OAUTH_REDIRECT_URI = String(process.env.GITHUB_OAUTH_REDIRECT_URI ?? '').trim();

export const LOOP_INTERVAL_MS = 2_000;
export const DEFAULT_INTERVAL_SEC = 60;
export const DEFAULT_TIMEOUT_MS = 8_000;
export const MIN_INTERVAL_SEC = 30;
export const MAX_INTERVAL_SEC = 3_600;
export const MAX_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_REDIRECTS = 3;
export const MAX_STORED_BODY_BYTES = 64 * 1024;
export const MAX_REQUEST_BODY_BYTES = 64 * 1024;
export const SESSION_TTL_DAYS = 30;

export const MODULE_DEFINITIONS = [
  {
    id: 'availability',
    label: 'Доступность',
    description: 'Проверяет код ответа и сетевую доступность ресурса.'
  },
  {
    id: 'latency',
    label: 'Задержка',
    description: 'Отслеживает аномалии времени ответа относительно обычного уровня.'
  },
  {
    id: 'tls',
    label: 'TLS',
    description: 'Следит за сроком действия сертификата HTTPS.'
  },
  {
    id: 'content',
    label: 'Контент',
    description: 'Проверяет наличие ожидаемого текстового фрагмента в ответе.'
  }
];

export const MODULE_IDS = new Set(MODULE_DEFINITIONS.map((item) => item.id));

export const SITE_PROFILES = {
  fast: {
    id: 'fast',
    label: 'Fast pulse',
    description: 'Frequent checks with a short timeout for landing pages and API gateways.',
    intervalSec: 30,
    timeoutMs: 4_000,
    modules: ['availability', 'latency']
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Default profile for most public web resources.',
    intervalSec: 60,
    timeoutMs: 8_000,
    modules: ['availability', 'latency', 'tls', 'content']
  },
  deep: {
    id: 'deep',
    label: 'Deep inspection',
    description: 'Longer timeout and full validation for critical services.',
    intervalSec: 120,
    timeoutMs: 12_000,
    modules: ['availability', 'latency', 'tls', 'content']
  }
};

export const AUTH_PROVIDERS = [
  {
    id: 'google',
    label: 'Google',
    description: 'Реальная авторизация через Google OAuth.'
  },
  {
    id: 'github',
    label: 'GitHub',
    description: 'Реальная авторизация через GitHub OAuth.'
  }
];
