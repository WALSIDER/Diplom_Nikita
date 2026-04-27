import fs from 'node:fs';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { DATA_DIR, DB_PATH, SESSION_TTL_DAYS } from './config.js';
import {
  normalizeContentModules,
  parseModules,
  sanitizeExpectedBodyContains,
  serializeModules
} from './lib/siteConfig.js';

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    focus TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    oauth_subject TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL,
    nickname TEXT NOT NULL DEFAULT '',
    focus TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL,
    UNIQUE(provider, email)
  );

  CREATE TABLE IF NOT EXISTS sites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    profile TEXT NOT NULL DEFAULT 'balanced',
    interval_sec INTEGER NOT NULL,
    timeout_ms INTEGER NOT NULL,
    expected_status_min INTEGER NOT NULL DEFAULT 200,
    expected_status_max INTEGER NOT NULL DEFAULT 399,
    expected_body_contains TEXT,
    modules TEXT NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    baseline_ms REAL,
    deviation_ms REAL,
    adaptive_interval_sec INTEGER,
    last_checked_at TEXT,
    last_status TEXT,
    last_state TEXT,
    last_issue TEXT,
    last_total_ms REAL,
    last_status_code INTEGER,
    last_anomaly_score REAL,
    last_cert_days_left INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    next_check_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_sites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, site_id)
  );

  CREATE TABLE IF NOT EXISTS account_sites (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (account_id, site_id)
  );

  CREATE TABLE IF NOT EXISTS checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    started_at TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    ok INTEGER NOT NULL,
    state TEXT NOT NULL,
    issue TEXT,
    status_code INTEGER,
    availability REAL NOT NULL,
    total_ms REAL,
    dns_ms REAL,
    tcp_ms REAL,
    tls_ms REAL,
    ttfb_ms REAL,
    download_ms REAL,
    size_bytes INTEGER,
    redirects INTEGER NOT NULL DEFAULT 0,
    anomaly_score REAL NOT NULL DEFAULT 0,
    latency_state TEXT,
    cert_days_left INTEGER,
    cert_valid_to TEXT,
    response_hash TEXT,
    body_match INTEGER,
    error_code TEXT
  );

  CREATE TABLE IF NOT EXISTS user_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    report_type TEXT NOT NULL,
    message TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_user_sites_site_id ON user_sites(site_id);
  CREATE INDEX IF NOT EXISTS idx_account_sites_site_id ON account_sites(site_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_account_id ON sessions(account_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
`);

ensureAccountNicknameColumn();
ensureAccountOauthSubjectColumn();
ensureAccountOauthSubjectIndex();
ensureAccountPasswordHashColumn();

const DEFAULT_USERS = [
  {
    name: 'Игровой кабинет',
    focus: 'Мониторинг игровых порталов, страниц статуса и связанных сервисов.'
  },
  {
    name: 'Документация',
    focus: 'Мониторинг документации, обучающих порталов и баз знаний.'
  },
  {
    name: 'Общий кабинет',
    focus: 'Мониторинг публичных веб-ресурсов общего назначения.'
  }
];

const DEMO_SITES = [
  {
    userName: 'Игровой кабинет',
    site: {
      name: 'Minecraft',
      url: 'https://www.minecraft.net/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: 'Игровой кабинет',
    site: {
      name: 'Chess.com',
      url: 'https://www.chess.com/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 4000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: 'Документация',
    site: {
      name: 'Node.js',
      url: 'https://nodejs.org/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Node.js',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: 'Документация',
    site: {
      name: 'Wikipedia',
      url: 'https://www.wikipedia.org/',
      profile: 'deep',
      intervalSec: 120,
      timeoutMs: 12000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Wikipedia',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: 'Общий кабинет',
    site: {
      name: 'Example Domain',
      url: 'https://example.com/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 4000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Example Domain',
      paused: 0,
      modules: ['availability', 'latency', 'content']
    }
  }
];

const ADDITIONAL_DEMO_SITES = [
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Yandex',
      url: 'https://yandex.ru/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'VK',
      url: 'https://vk.com/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Dzen',
      url: 'https://dzen.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Mail.ru',
      url: 'https://mail.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Ozon',
      url: 'https://www.ozon.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Ozon',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Wildberries',
      url: 'https://www.wildberries.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Wildberries',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Avito',
      url: 'https://www.avito.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Авито',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Gosuslugi',
      url: 'https://www.gosuslugi.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 9000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Госуслуги',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Kinopoisk',
      url: 'https://www.kinopoisk.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Кинопоиск',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: '2GIS',
      url: 'https://2gis.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'MTS',
      url: 'https://mts.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'MegaFon',
      url: 'https://megafon.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Beeline',
      url: 'https://beeline.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'T2',
      url: 'https://t2.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Rostelecom',
      url: 'https://www.rostelecom.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 8000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Ростелеком',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Dom.ru',
      url: 'https://dom.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[2].name,
    site: {
      name: 'Yota',
      url: 'https://www.yota.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: '',
      paused: 0,
      modules: ['availability', 'latency', 'tls']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Steam',
      url: 'https://store.steampowered.com/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Steam',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Epic Games Store',
      url: 'https://store.epicgames.com/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Epic Games',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'VK Play',
      url: 'https://vkplay.ru/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'VK Play',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Twitch',
      url: 'https://www.twitch.tv/',
      profile: 'fast',
      intervalSec: 30,
      timeoutMs: 5000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Twitch',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Riot Games',
      url: 'https://www.riotgames.com/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Riot',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Battle.net',
      url: 'https://battle.net/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Battle.net',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'GOG',
      url: 'https://www.gog.com/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'GOG',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  },
  {
    userName: DEFAULT_USERS[0].name,
    site: {
      name: 'Lesta Games',
      url: 'https://lesta.ru/',
      profile: 'balanced',
      intervalSec: 60,
      timeoutMs: 7000,
      expectedStatusMin: 200,
      expectedStatusMax: 399,
      expectedBodyContains: 'Lesta',
      paused: 0,
      modules: ['availability', 'latency', 'tls', 'content']
    }
  }
];

const ALL_DEMO_SITES = [...DEMO_SITES, ...ADDITIONAL_DEMO_SITES].map(normalizeDemoSiteEntry);

function normalizeDemoSiteEntry(entry) {
  const normalizedEntry = sanitizeDemoContentConfig(entry);

  if (normalizedEntry.site?.name === 'Kinopoisk') {
    return {
      ...normalizedEntry,
      site: {
        ...normalizedEntry.site,
        expectedBodyContains: '',
        modules: ['availability', 'latency', 'tls']
      }
    };
  }

  if (normalizedEntry.site?.name === 'Rostelecom') {
    return {
      ...normalizedEntry,
      site: {
        ...normalizedEntry.site,
        url: 'https://www.company.rt.ru/',
        legacyUrls: ['https://www.rostelecom.ru/'],
        expectedBodyContains: '',
        modules: ['availability', 'latency', 'tls']
      }
    };
  }

  return normalizedEntry;
}

function sanitizeDemoContentConfig(entry) {
  const expectedBodyContains = sanitizeExpectedBodyContains(entry.site?.expectedBodyContains);

  return {
    ...entry,
    site: {
      ...entry.site,
      expectedBodyContains,
      modules: normalizeContentModules(entry.site?.modules ?? [], expectedBodyContains)
    }
  };
}

const countSitesStatement = db.prepare('SELECT COUNT(*) AS count FROM sites');
const countUsersStatement = db.prepare('SELECT COUNT(*) AS count FROM users');
const countUserSitesStatement = db.prepare('SELECT COUNT(*) AS count FROM user_sites');
const getAppStateStatement = db.prepare('SELECT value FROM app_state WHERE key = :key');
const setAppStateStatement = db.prepare(`
  INSERT INTO app_state (key, value)
  VALUES (:key, :value)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);
const allSitesStatement = db.prepare('SELECT id, url FROM sites ORDER BY id');
const siteByUrlStatement = db.prepare('SELECT id FROM sites WHERE url = :url');
const updateDemoSiteConfigStatement = db.prepare(`
  UPDATE sites
  SET
    url = :url,
    profile = :profile,
    interval_sec = :interval_sec,
    timeout_ms = :timeout_ms,
    expected_status_min = :expected_status_min,
    expected_status_max = :expected_status_max,
    expected_body_contains = :expected_body_contains,
    modules = :modules,
    adaptive_interval_sec = CASE
      WHEN adaptive_interval_sec IS NULL OR adaptive_interval_sec > :interval_sec THEN :interval_sec
      ELSE adaptive_interval_sec
    END,
    next_check_at = :next_check_at,
    updated_at = :updated_at
  WHERE url = :match_url
`);
const attachUserSiteStatement = db.prepare(`
  INSERT OR IGNORE INTO user_sites (user_id, site_id, created_at)
  VALUES (:user_id, :site_id, :created_at)
`);
const attachAccountSiteStatement = db.prepare(`
  INSERT OR IGNORE INTO account_sites (account_id, site_id, created_at)
  VALUES (:account_id, :site_id, :created_at)
`);
const detachUserSiteStatement = db.prepare(`
  DELETE FROM user_sites
  WHERE user_id = :user_id AND site_id = :site_id
`);
const detachAccountSiteStatement = db.prepare(`
  DELETE FROM account_sites
  WHERE account_id = :account_id AND site_id = :site_id
`);
const userOwnsSiteStatement = db.prepare(`
  SELECT 1 AS ok
  FROM user_sites
  WHERE user_id = :user_id AND site_id = :site_id
  LIMIT 1
`);
const accountOwnsSiteStatement = db.prepare(`
  SELECT 1 AS ok
  FROM account_sites
  WHERE account_id = :account_id AND site_id = :site_id
  LIMIT 1
`);
const userSiteOwnersCountStatement = db.prepare('SELECT COUNT(*) AS count FROM user_sites WHERE site_id = :site_id');
const accountSiteOwnersCountStatement = db.prepare('SELECT COUNT(*) AS count FROM account_sites WHERE site_id = :site_id');
const deleteGlobalSiteStatement = db.prepare('DELETE FROM sites WHERE id = :id');

const listUsersStatement = db.prepare(`
  SELECT
    u.*,
    COUNT(us.site_id) AS site_count
  FROM users u
  LEFT JOIN user_sites us ON us.user_id = u.id
  GROUP BY u.id
  ORDER BY u.id
`);

const userByIdStatement = db.prepare(`
  SELECT
    u.*,
    COUNT(us.site_id) AS site_count
  FROM users u
  LEFT JOIN user_sites us ON us.user_id = u.id
  WHERE u.id = :id
  GROUP BY u.id
`);

const userByNameStatement = db.prepare(`
  SELECT
    u.*,
    COUNT(us.site_id) AS site_count
  FROM users u
  LEFT JOIN user_sites us ON us.user_id = u.id
  WHERE LOWER(u.name) = LOWER(:name)
  GROUP BY u.id
  LIMIT 1
`);

const createUserStatement = db.prepare(`
  INSERT INTO users (
    name,
    focus,
    created_at,
    updated_at
  ) VALUES (
    :name,
    :focus,
    :created_at,
    :updated_at
  )
`);

const listAccountsStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  GROUP BY a.id
  ORDER BY a.last_login_at DESC, a.id DESC
`);

const accountByIdStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  WHERE a.id = :id
  GROUP BY a.id
`);

const accountByIdentityStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  WHERE LOWER(a.provider) = LOWER(:provider) AND LOWER(a.email) = LOWER(:email)
  GROUP BY a.id
  LIMIT 1
`);

const accountByProviderNicknameStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  WHERE LOWER(a.provider) = LOWER(:provider) AND LOWER(a.nickname) = LOWER(:nickname)
  GROUP BY a.id
  LIMIT 1
`);

const directAccountByIdentifierStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  WHERE LOWER(a.provider) = 'direct'
    AND (
      LOWER(a.email) = LOWER(:identifier)
      OR LOWER(a.nickname) = LOWER(:identifier)
    )
  GROUP BY a.id
  LIMIT 1
`);

const accountByOauthSubjectStatement = db.prepare(`
  SELECT
    a.*,
    COUNT(acs.site_id) AS site_count
  FROM accounts a
  LEFT JOIN account_sites acs ON acs.account_id = a.id
  WHERE LOWER(a.provider) = LOWER(:provider) AND a.oauth_subject = :oauth_subject
  GROUP BY a.id
  LIMIT 1
`);

const createAccountStatement = db.prepare(`
  INSERT INTO accounts (
    provider,
    oauth_subject,
    email,
    password_hash,
    display_name,
    nickname,
    focus,
    created_at,
    updated_at,
    last_login_at
  ) VALUES (
    :provider,
    :oauth_subject,
    :email,
    :password_hash,
    :display_name,
    :nickname,
    :focus,
    :created_at,
    :updated_at,
    :last_login_at
  )
`);

const updateAccountStatement = db.prepare(`
  UPDATE accounts
  SET
    oauth_subject = CASE
      WHEN TRIM(COALESCE(:oauth_subject, '')) <> '' THEN :oauth_subject
      ELSE oauth_subject
    END,
    password_hash = CASE
      WHEN TRIM(COALESCE(:password_hash, '')) <> '' THEN :password_hash
      ELSE password_hash
    END,
    display_name = :display_name,
    nickname = :nickname,
    focus = :focus,
    updated_at = :updated_at,
    last_login_at = :last_login_at
  WHERE id = :id
`);

const updateAccountProfileStatement = db.prepare(`
  UPDATE accounts
  SET
    email = :email,
    display_name = :display_name,
    nickname = :nickname,
    updated_at = :updated_at
  WHERE id = :id
`);

const createSessionStatement = db.prepare(`
  INSERT INTO sessions (
    id,
    account_id,
    provider,
    created_at,
    updated_at,
    expires_at
  ) VALUES (
    :id,
    :account_id,
    :provider,
    :created_at,
    :updated_at,
    :expires_at
  )
`);

const sessionByIdStatement = db.prepare(`
  SELECT
    s.*,
    a.id AS account_row_id,
    a.provider AS account_provider,
    a.oauth_subject AS account_oauth_subject,
    a.email AS account_email,
    a.password_hash AS account_password_hash,
    a.display_name AS account_display_name,
    a.nickname AS account_nickname,
    a.focus AS account_focus,
    a.created_at AS account_created_at,
    a.updated_at AS account_updated_at,
    a.last_login_at AS account_last_login_at,
    (
      SELECT COUNT(*)
      FROM account_sites acs
      WHERE acs.account_id = a.id
    ) AS site_count
  FROM sessions s
  INNER JOIN accounts a ON a.id = s.account_id
  WHERE s.id = :id
  LIMIT 1
`);

const deleteSessionStatement = db.prepare('DELETE FROM sessions WHERE id = :id');

const createSiteStatement = db.prepare(`
  INSERT INTO sites (
    name,
    url,
    profile,
    interval_sec,
    timeout_ms,
    expected_status_min,
    expected_status_max,
    expected_body_contains,
    modules,
    paused,
    adaptive_interval_sec,
    next_check_at,
    created_at,
    updated_at
  ) VALUES (
    :name,
    :url,
    :profile,
    :interval_sec,
    :timeout_ms,
    :expected_status_min,
    :expected_status_max,
    :expected_body_contains,
    :modules,
    :paused,
    :adaptive_interval_sec,
    :next_check_at,
    :created_at,
    :updated_at
  )
`);
const toggleSiteStatement = db.prepare(`
  UPDATE sites
  SET
    paused = CASE paused WHEN 1 THEN 0 ELSE 1 END,
    updated_at = :updated_at,
    next_check_at = :next_check_at
  WHERE id = :id
`);

const insertCheckStatement = db.prepare(`
  INSERT INTO checks (
    site_id,
    started_at,
    finished_at,
    ok,
    state,
    issue,
    status_code,
    availability,
    total_ms,
    dns_ms,
    tcp_ms,
    tls_ms,
    ttfb_ms,
    download_ms,
    size_bytes,
    redirects,
    anomaly_score,
    latency_state,
    cert_days_left,
    cert_valid_to,
    response_hash,
    body_match,
    error_code
  ) VALUES (
    :site_id,
    :started_at,
    :finished_at,
    :ok,
    :state,
    :issue,
    :status_code,
    :availability,
    :total_ms,
    :dns_ms,
    :tcp_ms,
    :tls_ms,
    :ttfb_ms,
    :download_ms,
    :size_bytes,
    :redirects,
    :anomaly_score,
    :latency_state,
    :cert_days_left,
    :cert_valid_to,
    :response_hash,
    :body_match,
    :error_code
  )
`);

const updateSiteAfterCheckStatement = db.prepare(`
  UPDATE sites
  SET
    baseline_ms = :baseline_ms,
    deviation_ms = :deviation_ms,
    adaptive_interval_sec = :adaptive_interval_sec,
    last_checked_at = :last_checked_at,
    last_status = :last_status,
    last_state = :last_state,
    last_issue = :last_issue,
    last_total_ms = :last_total_ms,
    last_status_code = :last_status_code,
    last_anomaly_score = :last_anomaly_score,
    last_cert_days_left = :last_cert_days_left,
    consecutive_failures = :consecutive_failures,
    next_check_at = :next_check_at,
    updated_at = :updated_at
  WHERE id = :id
`);

const recentChecksStatement = db.prepare(`
  SELECT *
  FROM checks
  WHERE site_id = :site_id
  ORDER BY id DESC
  LIMIT :limit
`);

const insertUserReportStatement = db.prepare(`
  INSERT INTO user_reports (
    site_id,
    report_type,
    message,
    created_at
  ) VALUES (
    :site_id,
    :report_type,
    :message,
    :created_at
  )
`);

const recentUserReportsStatement = db.prepare(`
  SELECT *
  FROM user_reports
  WHERE site_id = :site_id
  ORDER BY id DESC
  LIMIT :limit
`);

const checkByIdStatement = db.prepare('SELECT * FROM checks WHERE id = :id');
const userReportByIdStatement = db.prepare('SELECT * FROM user_reports WHERE id = :id');
const listMonitoredSitesStatement = db.prepare('SELECT * FROM sites ORDER BY id');

const SITE_SELECT = `
  SELECT
    s.*,
    (
      SELECT ROUND(AVG(c.ok) * 100, 2)
      FROM checks c
      WHERE c.site_id = s.id AND c.started_at >= :cutoff
    ) AS availability_24h,
    (
      SELECT COUNT(*)
      FROM checks c
      WHERE c.site_id = s.id
    ) AS checks_count,
    (
      SELECT COUNT(*)
      FROM user_reports r
      WHERE r.site_id = s.id AND r.report_type = 'down' AND r.created_at >= :cutoff
    ) AS user_down_reports_24h,
    (
      SELECT COUNT(*)
      FROM user_reports r
      WHERE r.site_id = s.id AND r.report_type = 'up' AND r.created_at >= :cutoff
    ) AS user_up_reports_24h,
    (
      SELECT r.report_type
      FROM user_reports r
      WHERE r.site_id = s.id
      ORDER BY r.id DESC
      LIMIT 1
    ) AS last_user_report_type,
    (
      SELECT r.created_at
      FROM user_reports r
      WHERE r.site_id = s.id
      ORDER BY r.id DESC
      LIMIT 1
    ) AS last_user_report_at,
    (
      SELECT r.message
      FROM user_reports r
      WHERE r.site_id = s.id
      ORDER BY r.id DESC
      LIMIT 1
    ) AS last_user_report_message,
    (
      SELECT COUNT(*)
      FROM user_sites us2
      WHERE us2.site_id = s.id
    ) AS public_owner_count,
    (
      SELECT COUNT(*)
      FROM account_sites acs2
      WHERE acs2.site_id = s.id
    ) AS account_owner_count,
    (
      SELECT COUNT(*)
      FROM account_sites acs3
      WHERE acs3.site_id = s.id AND acs3.account_id = :account_id
    ) AS saved_in_account
`;

const listGlobalSitesStatement = db.prepare(`
  ${SITE_SELECT}
  FROM sites s
  WHERE EXISTS (
    SELECT 1
    FROM user_sites us
    WHERE us.site_id = s.id
  )
  ORDER BY
    CASE s.last_state
      WHEN 'down' THEN 0
      WHEN 'degraded' THEN 1
      WHEN 'up' THEN 2
      ELSE 3
    END,
    s.created_at DESC
`);

const listAccountSitesStatement = db.prepare(`
  ${SITE_SELECT}
  FROM sites s
  INNER JOIN account_sites acs ON acs.site_id = s.id
  WHERE acs.account_id = :account_id_filter
  ORDER BY
    CASE s.last_state
      WHEN 'down' THEN 0
      WHEN 'degraded' THEN 1
      WHEN 'up' THEN 2
      ELSE 3
    END,
    s.created_at DESC
`);

const siteByIdStatement = db.prepare(`
  ${SITE_SELECT}
  FROM sites s
  WHERE s.id = :id
`);

seedDefaultData();

export function listUsers() {
  return listUsersStatement.all().map(mapUserRow);
}

export function getUserById(id) {
  const row = userByIdStatement.get({ id: Number(id) });
  return row ? mapUserRow(row) : null;
}

export function createUser(input) {
  const name = String(input.name ?? '').trim().slice(0, 80);
  const focus = String(input.focus ?? '').trim().slice(0, 240);
  if (!name) {
    throw new Error('User name is required.');
  }

  const existing = userByNameStatement.get({ name });
  if (existing) {
    return mapUserRow(existing);
  }

  const now = new Date().toISOString();
  const result = createUserStatement.run({
    name,
    focus,
    created_at: now,
    updated_at: now
  });

  return getUserById(result.lastInsertRowid);
}

export function listAccounts() {
  return listAccountsStatement.all().map(mapAccountRow);
}

export function getAccountById(id) {
  const row = accountByIdStatement.get({ id: Number(id) });
  return row ? mapAccountRow(row) : null;
}

export function createOrGetAccount(input) {
  const provider = normalizeProvider(input.provider);
  const oauthSubject = String(input.subject ?? '').trim().slice(0, 191);
  const passwordHash = String(input.passwordHash ?? '').trim();
  const email = normalizeEmail(input.email);
  const displayName = String(input.name ?? '').trim().slice(0, 80) || email.split('@')[0] || 'User';
  const rawNickname = String(input.nickname ?? '').trim().slice(0, 80);
  const nickname = normalizeNickname(rawNickname, email, displayName);
  const focus = String(input.focus ?? '').trim().slice(0, 240);

  if (!email) {
    throw new Error('Email is required for sign-in.');
  }

  if (oauthSubject) {
    const oauthAccount = accountByOauthSubjectStatement.get({ provider, oauth_subject: oauthSubject });
    if (oauthAccount) {
      const account = mapAccountRow(oauthAccount);
      const now = new Date().toISOString();
      updateAccountStatement.run({
        id: account.id,
        oauth_subject: oauthSubject,
        password_hash: passwordHash,
        display_name: displayName,
        nickname: rawNickname || account.nickname || buildFallbackNickname(email, displayName),
        focus: focus || account.focus,
        updated_at: now,
        last_login_at: now
      });

      if (account.email !== email) {
        updateAccountProfileStatement.run({
          id: account.id,
          email,
          display_name: displayName,
          nickname: rawNickname || account.nickname || buildFallbackNickname(email, displayName),
          updated_at: now
        });
      }

      return getAccountById(account.id);
    }
  }

  const existing = accountByIdentityStatement.get({ provider, email });
  const now = new Date().toISOString();
  if (existing) {
    const account = mapAccountRow(existing);
    updateAccountStatement.run({
      id: account.id,
      oauth_subject: oauthSubject,
      password_hash: passwordHash,
      display_name: displayName,
      nickname: rawNickname || account.nickname || buildFallbackNickname(email, displayName),
      focus: focus || account.focus,
      updated_at: now,
      last_login_at: now
    });

    return getAccountById(account.id);
  }

  const result = createAccountStatement.run({
    provider,
    oauth_subject: oauthSubject,
    email,
    password_hash: passwordHash,
    display_name: displayName,
    nickname,
    focus,
    created_at: now,
    updated_at: now,
    last_login_at: now
  });

  return getAccountById(result.lastInsertRowid);
}

export function registerDirectAccount(input) {
  const email = normalizeEmail(input.email);
  const password = String(input.password ?? '');
  const rawNickname = String(input.nickname ?? '').trim().slice(0, 80);
  const name = String(input.name ?? '').trim();
  if (!email) {
    throw new Error('Email is required for registration.');
  }
  if (!rawNickname) {
    const error = new Error('Nickname is required for registration.');
    error.code = 'ACCOUNT_NICKNAME_REQUIRED';
    throw error;
  }
  if (!name) {
    const error = new Error('Name is required for registration.');
    error.code = 'ACCOUNT_NAME_REQUIRED';
    throw error;
  }
  if (password.length < 8) {
    const error = new Error('Password must be at least 8 characters long.');
    error.code = 'DIRECT_PASSWORD_TOO_SHORT';
    throw error;
  }

  const existing = accountByIdentityStatement.get({ provider: 'direct', email });
  if (existing) {
    const error = new Error('Account with this email already exists.');
    error.code = 'ACCOUNT_EMAIL_TAKEN';
    throw error;
  }

  const nicknameConflict = accountByProviderNicknameStatement.get({
    provider: 'direct',
    nickname: rawNickname
  });
  if (nicknameConflict) {
    const error = new Error('Account with this nickname already exists.');
    error.code = 'ACCOUNT_NICKNAME_TAKEN';
    throw error;
  }

  return createOrGetAccount({
    provider: 'direct',
    email,
    passwordHash: hashPassword(password),
    nickname: rawNickname,
    name
  });
}

export function authenticateDirectAccount(input) {
  const identifier = String(input.identifier ?? '').trim().slice(0, 160);
  const password = String(input.password ?? '');
  if (!identifier || !password) {
    return null;
  }

  const row = directAccountByIdentifierStatement.get({ identifier });
  if (!row) {
    return null;
  }

  const account = mapAccountRow(row);
  if (!verifyPassword(password, row.password_hash)) {
    return null;
  }

  const now = new Date().toISOString();
  updateAccountStatement.run({
    id: account.id,
    oauth_subject: account.oauthSubject,
    password_hash: '',
    display_name: account.name,
    nickname: account.nickname,
    focus: account.focus,
    updated_at: now,
    last_login_at: now
  });

  return getAccountById(account.id);
}

export function updateAccountProfile(accountId, input) {
  const numericAccountId = Number(accountId);
  const currentAccount = getAccountById(numericAccountId);
  if (!currentAccount) {
    return null;
  }

  const email = normalizeEmail(input.email ?? currentAccount.email);
  const displayName =
    String(input.name ?? '').trim().slice(0, 80) || currentAccount.name || email.split('@')[0] || 'User';
  const rawNickname = String(input.nickname ?? '').trim().slice(0, 80);
  const nickname = normalizeNickname(rawNickname, email, displayName);

  if (!email) {
    throw new Error('Email is required for profile update.');
  }

  const conflictingAccount = accountByIdentityStatement.get({
    provider: currentAccount.provider,
    email
  });
  if (conflictingAccount && Number(conflictingAccount.id) !== numericAccountId) {
    const error = new Error('Account with this email already exists.');
    error.code = 'ACCOUNT_EMAIL_TAKEN';
    throw error;
  }

  if (currentAccount.provider === 'direct') {
    const conflictingNicknameAccount = accountByProviderNicknameStatement.get({
      provider: currentAccount.provider,
      nickname
    });
    if (conflictingNicknameAccount && Number(conflictingNicknameAccount.id) !== numericAccountId) {
      const error = new Error('Account with this nickname already exists.');
      error.code = 'ACCOUNT_NICKNAME_TAKEN';
      throw error;
    }
  }

  updateAccountProfileStatement.run({
    id: numericAccountId,
    email,
    display_name: displayName,
    nickname,
    updated_at: new Date().toISOString()
  });

  return getAccountById(numericAccountId);
}

export function createSessionForAccount(accountId, provider) {
  const account = getAccountById(accountId);
  if (!account) {
    throw new Error('Account not found.');
  }

  const token = randomUUID();
  const now = new Date();
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_DAYS * 86_400_000).toISOString();

  createSessionStatement.run({
    id: token,
    account_id: account.id,
    provider: normalizeProvider(provider ?? account.provider),
    created_at: createdAt,
    updated_at: createdAt,
    expires_at: expiresAt
  });

  return {
    token,
    provider: normalizeProvider(provider ?? account.provider),
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    user: account
  };
}

export function getSessionById(sessionId) {
  const token = String(sessionId ?? '').trim();
  if (!token) {
    return null;
  }

  const row = sessionByIdStatement.get({ id: token });
  if (!row) {
    return null;
  }

  if (Date.parse(row.expires_at) <= Date.now()) {
    deleteSessionStatement.run({ id: token });
    return null;
  }

  return mapSessionRow(row);
}

export function deleteSession(sessionId) {
  if (!sessionId) {
    return;
  }

  deleteSessionStatement.run({ id: String(sessionId) });
}
export function listGlobalSites(accountId = null) {
  return listGlobalSitesStatement.all({
    cutoff: buildCutoff(),
    account_id: Number(accountId) || 0
  }).map(mapSiteRow);
}

export function listMonitoredSites() {
  return listMonitoredSitesStatement.all().map(mapSiteRow);
}

export function getSiteById(id, accountId = null) {
  const row = siteByIdStatement.get({
    id: Number(id),
    cutoff: buildCutoff(),
    account_id: Number(accountId) || 0
  });
  return row ? mapSiteRow(row) : null;
}

export function userOwnsSite(userId, siteId) {
  return Boolean(userOwnsSiteStatement.get({ user_id: Number(userId), site_id: Number(siteId) }));
}

export function accountOwnsSite(accountId, siteId) {
  return Boolean(accountOwnsSiteStatement.get({ account_id: Number(accountId), site_id: Number(siteId) }));
}

export function createSiteForUser(userId, site) {
  const numericUserId = Number(userId);
  const owner = getUserById(numericUserId);
  if (!owner) {
    throw new Error('User not found.');
  }

  const now = new Date().toISOString();
  const existingSite = siteByUrlStatement.get({ url: site.url });
  if (existingSite) {
    attachUserSiteStatement.run({
      user_id: numericUserId,
      site_id: existingSite.id,
      created_at: now
    });

    return getSiteById(existingSite.id);
  }

  const result = createSiteStatement.run({
    name: site.name,
    url: site.url,
    profile: site.profile,
    interval_sec: site.intervalSec,
    timeout_ms: site.timeoutMs,
    expected_status_min: site.expectedStatusMin,
    expected_status_max: site.expectedStatusMax,
    expected_body_contains: site.expectedBodyContains,
    modules: serializeModules(site.modules),
    paused: site.paused,
    adaptive_interval_sec: site.intervalSec,
    next_check_at: now,
    created_at: now,
    updated_at: now
  });

  attachUserSiteStatement.run({
    user_id: numericUserId,
    site_id: result.lastInsertRowid,
    created_at: now
  });

  return getSiteById(result.lastInsertRowid);
}

export function saveSiteForAccount(accountId, site) {
  const numericAccountId = Number(accountId);
  const account = getAccountById(numericAccountId);
  if (!account) {
    throw new Error('Account not found.');
  }

  const now = new Date().toISOString();
  const existingSite = siteByUrlStatement.get({ url: site.url });
  if (existingSite) {
    attachAccountSiteStatement.run({
      account_id: numericAccountId,
      site_id: existingSite.id,
      created_at: now
    });

    return getSiteById(existingSite.id, numericAccountId);
  }

  const result = createSiteStatement.run({
    name: site.name,
    url: site.url,
    profile: site.profile,
    interval_sec: site.intervalSec,
    timeout_ms: site.timeoutMs,
    expected_status_min: site.expectedStatusMin,
    expected_status_max: site.expectedStatusMax,
    expected_body_contains: site.expectedBodyContains,
    modules: serializeModules(site.modules),
    paused: site.paused,
    adaptive_interval_sec: site.intervalSec,
    next_check_at: now,
    created_at: now,
    updated_at: now
  });

  attachAccountSiteStatement.run({
    account_id: numericAccountId,
    site_id: result.lastInsertRowid,
    created_at: now
  });

  return getSiteById(result.lastInsertRowid, numericAccountId);
}

export function saveExistingSiteForAccount(accountId, siteId) {
  const numericAccountId = Number(accountId);
  const account = getAccountById(numericAccountId);
  if (!account) {
    throw new Error('Account not found.');
  }

  const site = getSiteById(siteId, numericAccountId);
  if (!site) {
    throw new Error('Site not found.');
  }

  attachAccountSiteStatement.run({
    account_id: numericAccountId,
    site_id: site.id,
    created_at: new Date().toISOString()
  });

  return getSiteById(site.id, numericAccountId);
}

export function detachSiteFromAccount(accountId, siteId) {
  const numericAccountId = Number(accountId);
  const numericSiteId = Number(siteId);
  const changes = detachAccountSiteStatement.run({
    account_id: numericAccountId,
    site_id: numericSiteId
  }).changes;

  if (changes === 0) {
    return {
      detached: false,
      removedGlobally: false
    };
  }

  const userOwnersLeft = Number(userSiteOwnersCountStatement.get({ site_id: numericSiteId })?.count ?? 0);
  const accountOwnersLeft = Number(accountSiteOwnersCountStatement.get({ site_id: numericSiteId })?.count ?? 0);
  if (userOwnersLeft + accountOwnersLeft === 0) {
    deleteGlobalSiteStatement.run({ id: numericSiteId });
  }

  return {
    detached: true,
    removedGlobally: userOwnersLeft + accountOwnersLeft === 0
  };
}

export function toggleSite(id) {
  const now = new Date().toISOString();
  const changes = toggleSiteStatement.run({
    id: Number(id),
    updated_at: now,
    next_check_at: now
  }).changes;

  return changes > 0 ? getSiteById(id) : null;
}

export function recordCheck(site, check) {
  const inserted = insertCheckStatement.run({
    site_id: site.id,
    started_at: check.startedAt,
    finished_at: check.finishedAt,
    ok: check.ok ? 1 : 0,
    state: check.state,
    issue: check.issue,
    status_code: check.statusCode,
    availability: check.availability,
    total_ms: check.totalMs,
    dns_ms: check.dnsMs,
    tcp_ms: check.tcpMs,
    tls_ms: check.tlsMs,
    ttfb_ms: check.ttfbMs,
    download_ms: check.downloadMs,
    size_bytes: check.sizeBytes,
    redirects: check.redirects,
    anomaly_score: check.anomalyScore,
    latency_state: check.latencyState,
    cert_days_left: check.certDaysLeft,
    cert_valid_to: check.certValidTo,
    response_hash: check.responseHash,
    body_match: check.bodyMatch ? 1 : 0,
    error_code: check.errorCode
  });

  updateSiteAfterCheckStatement.run({
    id: site.id,
    baseline_ms: check.baselineMs,
    deviation_ms: check.deviationMs,
    adaptive_interval_sec: check.adaptiveIntervalSec,
    last_checked_at: check.finishedAt,
    last_status: check.ok ? 'ok' : 'fail',
    last_state: check.state,
    last_issue: check.issue,
    last_total_ms: check.totalMs,
    last_status_code: check.statusCode,
    last_anomaly_score: check.anomalyScore,
    last_cert_days_left: check.certDaysLeft,
    consecutive_failures: check.consecutiveFailures,
    next_check_at: check.nextCheckAt,
    updated_at: check.finishedAt
  });

  const saved = checkByIdStatement.get({ id: inserted.lastInsertRowid });
  return mapCheckRow(saved);
}

export function createUserReport(siteId, report) {
  const now = new Date().toISOString();
  const inserted = insertUserReportStatement.run({
    site_id: Number(siteId),
    report_type: report.reportType,
    message: report.message,
    created_at: now
  });

  return mapUserReportRow(userReportByIdStatement.get({ id: inserted.lastInsertRowid }));
}

export function getRecentChecks(siteId, limit = 12) {
  return recentChecksStatement.all({
    site_id: Number(siteId),
    limit: Math.max(1, Math.min(100, Number(limit) || 12))
  }).map(mapCheckRow);
}

export function getRecentUserReports(siteId, limit = 6) {
  return recentUserReportsStatement.all({
    site_id: Number(siteId),
    limit: Math.max(1, Math.min(100, Number(limit) || 6))
  }).map(mapUserReportRow);
}

export function getDashboardData(mode, accountId) {
  const viewMode = mode === 'me' ? 'me' : 'global';
  const currentUser = getAccountById(accountId);

  if (viewMode === 'me' && !currentUser) {
    return {
      viewMode,
      currentUser: null,
      requiresAuth: true,
      scopeLabel: 'Личный кабинет',
      summary: {
        totalSites: 0,
        activeSites: 0,
        downSites: 0,
        degradedSites: 0,
        averageLatency: null,
        crowdDownSignals: 0
      },
      sites: []
    };
  }

  const sourceSites = viewMode === 'global'
    ? listGlobalSites(currentUser?.id ?? 0)
    : listAccountSites(currentUser.id);

  const sites = sourceSites.map((site) => ({
    ...site,
    recentResults: getRecentChecks(site.id, 16),
    recentUserReports: getRecentUserReports(site.id, 6)
  }));

  return buildDashboardPayload(viewMode, currentUser, sites);
}
function listAccountSites(accountId) {
  return listAccountSitesStatement.all({
    cutoff: buildCutoff(),
    account_id: Number(accountId) || 0,
    account_id_filter: Number(accountId)
  }).map(mapSiteRow);
}

function buildDashboardPayload(viewMode, currentUser, sites) {
  const activeSites = sites.filter((site) => !site.paused);
  const downSites = sites.filter((site) => site.lastState === 'down');
  const degradedSites = sites.filter((site) => site.lastState === 'degraded');
  const latencyValues = activeSites
    .map((site) => site.lastTotalMs)
    .filter((value) => value != null);
  const crowdDownSignals = sites.reduce((sum, site) => sum + Number(site.userDownReports24h ?? 0), 0);

  const averageLatency = latencyValues.length > 0
    ? Number((latencyValues.reduce((sum, value) => sum + value, 0) / latencyValues.length).toFixed(2))
    : null;

  return {
    viewMode,
    currentUser,
    requiresAuth: false,
    scopeLabel: viewMode === 'global' ? 'Глобальная лента' : 'Личный кабинет',
    summary: {
      totalSites: sites.length,
      activeSites: activeSites.length,
      downSites: downSites.length,
      degradedSites: degradedSites.length,
      averageLatency,
      crowdDownSignals
    },
    sites
  };
}

function mapUserRow(row) {
  return {
    id: row.id,
    name: row.name,
    focus: row.focus ?? '',
    siteCount: row.site_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapAccountRow(row) {
  return {
    id: row.id,
    provider: row.provider,
    oauthSubject: row.oauth_subject ?? '',
    email: row.email,
    name: row.display_name,
    nickname: normalizeNickname(row.nickname, row.email, row.display_name),
    focus: row.focus ?? '',
    siteCount: Number(row.site_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at
  };
}

function mapSessionRow(row) {
  return {
    token: row.id,
    provider: row.provider,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    user: {
      id: row.account_row_id,
      provider: row.account_provider,
      oauthSubject: row.account_oauth_subject ?? '',
      email: row.account_email,
      name: row.account_display_name,
      nickname: normalizeNickname(row.account_nickname, row.account_email, row.account_display_name),
      focus: row.account_focus ?? '',
      siteCount: Number(row.site_count ?? 0),
      createdAt: row.account_created_at,
      updatedAt: row.account_updated_at,
      lastLoginAt: row.account_last_login_at
    }
  };
}

function mapSiteRow(row) {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    profile: row.profile,
    intervalSec: row.interval_sec,
    timeoutMs: row.timeout_ms,
    expectedStatusMin: row.expected_status_min,
    expectedStatusMax: row.expected_status_max,
    expectedBodyContains: row.expected_body_contains ?? '',
    modules: parseModules(row.modules),
    paused: Boolean(row.paused),
    baselineMs: row.baseline_ms,
    deviationMs: row.deviation_ms,
    adaptiveIntervalSec: row.adaptive_interval_sec ?? row.interval_sec,
    lastCheckedAt: row.last_checked_at,
    lastStatus: row.last_status,
    lastState: row.last_state ?? 'pending',
    lastIssue: row.last_issue,
    lastTotalMs: row.last_total_ms,
    lastStatusCode: row.last_status_code,
    lastAnomalyScore: row.last_anomaly_score,
    lastCertDaysLeft: row.last_cert_days_left,
    consecutiveFailures: row.consecutive_failures,
    nextCheckAt: row.next_check_at,
    availability24h: row.availability_24h,
    checksCount: row.checks_count,
    publicOwnerCount: Number(row.public_owner_count ?? 0),
    accountOwnerCount: Number(row.account_owner_count ?? 0),
    ownerCount: Number(row.public_owner_count ?? 0) + Number(row.account_owner_count ?? 0),
    isPublic: Number(row.public_owner_count ?? 0) > 0,
    viewerSaved: Number(row.saved_in_account ?? 0) > 0,
    userDownReports24h: row.user_down_reports_24h,
    userUpReports24h: row.user_up_reports_24h,
    lastUserReportType: row.last_user_report_type,
    lastUserReportAt: row.last_user_report_at,
    lastUserReportMessage: row.last_user_report_message ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapCheckRow(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ok: Boolean(row.ok),
    state: row.state,
    issue: row.issue,
    statusCode: row.status_code,
    availability: row.availability,
    totalMs: row.total_ms,
    dnsMs: row.dns_ms,
    tcpMs: row.tcp_ms,
    tlsMs: row.tls_ms,
    ttfbMs: row.ttfb_ms,
    downloadMs: row.download_ms,
    sizeBytes: row.size_bytes,
    redirects: row.redirects,
    anomalyScore: row.anomaly_score,
    latencyState: row.latency_state,
    certDaysLeft: row.cert_days_left,
    certValidTo: row.cert_valid_to,
    responseHash: row.response_hash,
    bodyMatch: Boolean(row.body_match),
    errorCode: row.error_code
  };
}

function mapUserReportRow(row) {
  return {
    id: row.id,
    siteId: row.site_id,
    reportType: row.report_type,
    message: row.message ?? '',
    createdAt: row.created_at
  };
}

function buildCutoff() {
  return new Date(Date.now() - 86_400_000).toISOString();
}

function seedDefaultData() {
  ensureDefaultUsers();
  ensureInitialAssignments();
  ensureDemoSites();
}

function ensureDefaultUsers() {
  const count = Number(countUsersStatement.get()?.count ?? 0);
  if (count > 0) {
    return;
  }

  for (const user of DEFAULT_USERS) {
    createUser(user);
  }
}

function ensureInitialAssignments() {
  const sitesCount = Number(countSitesStatement.get()?.count ?? 0);
  const userSitesCount = Number(countUserSitesStatement.get()?.count ?? 0);
  if (sitesCount === 0 || userSitesCount > 0) {
    return;
  }

  const usersByName = new Map(listUsers().map((user) => [user.name, user]));
  const fallbackUser = usersByName.get('Общий кабинет') ?? listUsers()[0];
  if (!fallbackUser) {
    return;
  }

  const now = new Date().toISOString();
  for (const row of allSitesStatement.all()) {
    const owner = chooseOwnerForUrl(row.url, usersByName) ?? fallbackUser;
    attachUserSiteStatement.run({
      user_id: owner.id,
      site_id: row.id,
      created_at: now
    });
  }
}

function ensureDemoSites() {
  const alreadySeeded = getAppStateStatement.get({ key: 'demo_sites_seeded_v5' })?.value === '1';
  if (alreadySeeded) {
    syncDemoSiteConfigs();
    return;
  }

  const usersByName = new Map(listUsers().map((user) => [user.name, user]));
  for (const entry of ALL_DEMO_SITES) {
    const owner = usersByName.get(entry.userName);
    if (!owner) {
      continue;
    }

    createSiteForUser(owner.id, entry.site);
  }

  setAppStateStatement.run({
    key: 'demo_sites_seeded_v5',
    value: '1'
  });

  syncDemoSiteConfigs();
}

function syncDemoSiteConfigs() {
  const now = new Date().toISOString();

  for (const entry of ALL_DEMO_SITES) {
    const matchUrls = [entry.site.url, ...(entry.site.legacyUrls ?? [])];

    for (const matchUrl of matchUrls) {
      const result = updateDemoSiteConfigStatement.run({
        match_url: matchUrl,
        url: entry.site.url,
        profile: entry.site.profile,
        interval_sec: entry.site.intervalSec,
        timeout_ms: entry.site.timeoutMs,
        expected_status_min: entry.site.expectedStatusMin,
        expected_status_max: entry.site.expectedStatusMax,
        expected_body_contains: entry.site.expectedBodyContains,
        modules: serializeModules(entry.site.modules),
        next_check_at: now,
        updated_at: now
      });

      if (result.changes > 0) {
        break;
      }
    }
  }
}
function chooseOwnerForUrl(url, usersByName) {
  const normalized = String(url).toLowerCase();
  if (normalized.includes('minecraft') || normalized.includes('chess.com')) {
    return usersByName.get('Игровой кабинет') ?? null;
  }

  if (normalized.includes('nodejs.org') || normalized.includes('wikipedia.org')) {
    return usersByName.get('Документация') ?? null;
  }

  return usersByName.get('Общий кабинет') ?? null;
}

function normalizeProvider(value) {
  const provider = String(value ?? 'direct').trim().toLowerCase();
  return ['google', 'github', 'direct'].includes(provider) ? provider : 'direct';
}

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase().slice(0, 160);
}

function ensureAccountNicknameColumn() {
  const columns = db.prepare('PRAGMA table_info(accounts)').all();
  const hasNickname = columns.some((column) => column.name === 'nickname');
  if (!hasNickname) {
    db.exec(`ALTER TABLE accounts ADD COLUMN nickname TEXT NOT NULL DEFAULT ''`);
  }

  db.exec(`
    UPDATE accounts
    SET nickname = CASE
      WHEN TRIM(COALESCE(nickname, '')) <> '' THEN nickname
      WHEN INSTR(email, '@') > 1 THEN SUBSTR(email, 1, INSTR(email, '@') - 1)
      WHEN TRIM(COALESCE(display_name, '')) <> '' THEN display_name
      ELSE 'user'
    END
    WHERE TRIM(COALESCE(nickname, '')) = ''
  `);
}

function ensureAccountOauthSubjectColumn() {
  const columns = db.prepare('PRAGMA table_info(accounts)').all();
  const hasOauthSubject = columns.some((column) => column.name === 'oauth_subject');
  if (!hasOauthSubject) {
    db.exec(`ALTER TABLE accounts ADD COLUMN oauth_subject TEXT NOT NULL DEFAULT ''`);
  }
}

function ensureAccountOauthSubjectIndex() {
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_provider_oauth_subject_unique
    ON accounts(provider, oauth_subject)
    WHERE TRIM(COALESCE(oauth_subject, '')) <> ''
  `);
}

function ensureAccountPasswordHashColumn() {
  const columns = db.prepare('PRAGMA table_info(accounts)').all();
  const hasPasswordHash = columns.some((column) => column.name === 'password_hash');
  if (!hasPasswordHash) {
    db.exec(`ALTER TABLE accounts ADD COLUMN password_hash TEXT NOT NULL DEFAULT ''`);
  }
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const normalizedHash = String(storedHash ?? '').trim();
  if (!normalizedHash.includes(':')) {
    return false;
  }

  const [salt, expectedHex] = normalizedHash.split(':');
  if (!salt || !expectedHex) {
    return false;
  }

  const expected = Buffer.from(expectedHex, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function normalizeNickname(value, email, displayName) {
  const nickname = String(value ?? '').trim().slice(0, 80);
  return nickname || buildFallbackNickname(email, displayName);
}

function buildFallbackNickname(email, displayName) {
  const normalizedEmail = String(email ?? '').trim();
  if (normalizedEmail.includes('@')) {
    const localPart = normalizedEmail.split('@')[0]?.trim();
    if (localPart) {
      return localPart.slice(0, 80);
    }
  }

  const normalizedName = String(displayName ?? '').trim();
  return normalizedName.slice(0, 80) || 'user';
}
