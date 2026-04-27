import {
  AI_CACHE_TTL_MS,
  OLLAMA_API_URL,
  OLLAMA_MODEL,
  OLLAMA_TIMEOUT_MS
} from '../config.js';

const insightCache = new Map();
const inFlightInsights = new Map();

const insightSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['portfolioInsight', 'siteInsights'],
  properties: {
    portfolioInsight: insightObjectSchema(),
    siteInsights: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['siteId', 'severity', 'title', 'text', 'nextStep'],
        properties: {
          siteId: { type: 'integer' },
          severity: { type: 'string', enum: ['critical', 'warning', 'stable'] },
          title: { type: 'string' },
          text: { type: 'string' },
          nextStep: { type: 'string' }
        }
      }
    }
  }
};

export async function enrichDashboardWithInsights(dashboard) {
  const fallbackDashboard = buildFallbackDashboard(dashboard);
  const snapshot = buildAiSnapshot(dashboard, fallbackDashboard);
  const cacheKey = JSON.stringify(snapshot);
  const now = Date.now();
  const cached = insightCache.get(cacheKey);

  if (cached && cached.expiresAt > now) {
    return applyInsightPayload(fallbackDashboard, cached.payload);
  }

  if (!inFlightInsights.has(cacheKey)) {
    inFlightInsights.set(
      cacheKey,
      requestInsightPayload(snapshot)
        .then((payload) => {
          if (!payload) {
            return null;
          }

          insightCache.set(cacheKey, {
            payload,
            expiresAt: Date.now() + AI_CACHE_TTL_MS
          });
          pruneExpiredCacheEntries();
          return payload;
        })
        .catch(() => null)
        .finally(() => {
          inFlightInsights.delete(cacheKey);
        })
    );
  }

  if (cached?.payload) {
    return applyInsightPayload(fallbackDashboard, cached.payload);
  }

  return fallbackDashboard;
}

export function buildSiteInsight(site, user) {
  return buildFallbackSiteInsight(site, user);
}

export function buildPortfolioInsight(sites, user, viewMode = 'me') {
  return buildFallbackPortfolioInsight(sites, user, viewMode);
}

function buildFallbackDashboard(dashboard) {
  const sites = dashboard.sites.map((site) => ({
    ...site,
    aiInsight: buildFallbackSiteInsight(site, dashboard.currentUser)
  }));

  return {
    ...dashboard,
    summary: {
      ...dashboard.summary,
      attentionSites: sites.filter((site) => site.aiInsight.severity !== 'stable').length
    },
    portfolioInsight: buildFallbackPortfolioInsight(sites, dashboard.currentUser, dashboard.viewMode),
    sites
  };
}

function buildAiSnapshot(dashboard, fallbackDashboard) {
  return {
    viewMode: dashboard.viewMode,
    currentUser: dashboard.currentUser
      ? {
          id: dashboard.currentUser.id,
          name: dashboard.currentUser.name,
          focus: dashboard.currentUser.focus ?? ''
        }
      : null,
    summary: {
      totalSites: dashboard.summary?.totalSites ?? dashboard.sites.length,
      downSites: dashboard.summary?.downSites ?? 0,
      degradedSites: dashboard.summary?.degradedSites ?? 0,
      healthySites: dashboard.summary?.healthySites ?? 0
    },
    sites: dashboard.sites.map((site) => {
      const latest = site.recentResults?.[0] ?? null;
      const fallbackInsight = fallbackDashboard.sites.find((item) => item.id === site.id)?.aiInsight ?? null;

      return {
        id: site.id,
        name: site.name,
        url: site.url,
        profile: site.profile,
        isPublic: site.isPublic,
        paused: site.paused,
        lastState: site.lastState,
        lastIssue: site.lastIssue ?? '',
        availability24h: site.availability24h,
        lastTotalMs: site.lastTotalMs,
        lastStatusCode: site.lastStatusCode,
        lastAnomalyScore: site.lastAnomalyScore,
        lastCertDaysLeft: site.lastCertDaysLeft,
        adaptiveIntervalSec: site.adaptiveIntervalSec,
        userDownReports24h: site.userDownReports24h ?? 0,
        userUpReports24h: site.userUpReports24h ?? 0,
        modules: site.modules ?? [],
        latestPhases: latest
          ? {
              dnsMs: latest.dnsMs ?? 0,
              tcpMs: latest.tcpMs ?? 0,
              tlsMs: latest.tlsMs ?? 0,
              ttfbMs: latest.ttfbMs ?? 0,
              downloadMs: latest.downloadMs ?? 0
            }
          : null,
        recentTrend: (site.recentResults ?? []).slice(0, 6).map((result) => ({
          state: result.state,
          totalMs: result.totalMs,
          statusCode: result.statusCode
        })),
        fallbackInsight
      };
    })
  };
}

async function requestInsightPayload(snapshot) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);

  try {
    const response = await fetch(`${OLLAMA_API_URL}/api/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        think: false,
        keep_alive: '10m',
        format: insightSchema,
        options: {
          temperature: 0.15
        },
        messages: [
          {
            role: 'system',
            content: [
              'Ты анализируешь мониторинг веб-ресурсов для SRE-панели.',
              'Верни только JSON по схеме.',
              'Пиши на русском.',
              'Без markdown, без пояснений вне JSON, без мыслительного трейса.',
              'Для каждого сайта оцени severity: critical, warning или stable.',
              'title должен быть коротким.',
              'text и nextStep делай конкретными, но компактными.',
              'Опирайся только на входные данные.',
              'Если данных мало, будь аккуратен и не выдумывай причины.'
            ].join(' ')
          },
          {
            role: 'user',
            content: [
              'Сформируй portfolioInsight и siteInsights.',
              'Для каждого siteId нужен ровно один insight.',
              'Используй эту JSON-схему:',
              JSON.stringify(insightSchema),
              'Вот данные мониторинга:',
              JSON.stringify(snapshot)
            ].join('\n')
          }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error(`Ollama request failed with status ${response.status}`);
    }

    const payload = await response.json();
    const content = payload?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw new Error('Ollama returned an empty insight payload');
    }

    return normalizeInsightPayload(JSON.parse(content));
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeInsightPayload(payload) {
  const normalized = {
    portfolioInsight: normalizeInsightObject(payload?.portfolioInsight),
    siteInsights: Array.isArray(payload?.siteInsights)
      ? payload.siteInsights
          .map((item) => ({
            siteId: Number(item?.siteId),
            ...normalizeInsightObject(item)
          }))
          .filter((item) => Number.isInteger(item.siteId))
      : []
  };

  if (!normalized.portfolioInsight) {
    throw new Error('Insight payload does not contain a valid portfolio insight');
  }

  return normalized;
}

function normalizeInsightObject(value) {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const severity = normalizeSeverity(value.severity);
  const title = normalizeCompactText(value.title, 90);
  const text = normalizeCompactText(value.text, 280);
  const nextStep = normalizeCompactText(value.nextStep, 280);

  if (!title || !text || !nextStep) {
    return null;
  }

  return {
    severity,
    title,
    text,
    nextStep
  };
}

function normalizeSeverity(value) {
  return value === 'critical' || value === 'warning' || value === 'stable' ? value : 'warning';
}

function normalizeCompactText(value, maxLength) {
  if (typeof value !== 'string') {
    return '';
  }

  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function applyInsightPayload(fallbackDashboard, payload) {
  const insightMap = new Map(payload.siteInsights.map((item) => [item.siteId, item]));
  const sites = fallbackDashboard.sites.map((site) => ({
    ...site,
    aiInsight: insightMap.get(site.id) ?? site.aiInsight
  }));

  return {
    ...fallbackDashboard,
    summary: {
      ...fallbackDashboard.summary,
      attentionSites: sites.filter((site) => site.aiInsight.severity !== 'stable').length
    },
    portfolioInsight: payload.portfolioInsight ?? fallbackDashboard.portfolioInsight,
    sites
  };
}

function pruneExpiredCacheEntries() {
  const now = Date.now();
  for (const [key, entry] of insightCache.entries()) {
    if (entry.expiresAt <= now) {
      insightCache.delete(key);
    }
  }
}

function buildFallbackSiteInsight(site, user) {
  const latest = site.recentResults?.[0] ?? null;
  const userDownReports = Number(site.userDownReports24h ?? 0);
  const userUpReports = Number(site.userUpReports24h ?? 0);
  const dominantPhase = latest ? detectDominantPhase(latest) : null;
  const focusHint = user?.focus ? `Фокус пользователя: ${user.focus}` : null;

  if (site.lastState === 'down' && userDownReports > 0) {
    return {
      severity: 'critical',
      title: 'Сбой подтвержден автоматикой и пользователями',
      text: `Ресурс недоступен, и за последние 24 часа зафиксировано ${userDownReports} пользовательских сигналов о проблеме.`,
      nextStep: buildIncidentAction(site, dominantPhase, focusHint)
    };
  }

  if (site.lastState === 'down') {
    return {
      severity: 'critical',
      title: 'Автоматика фиксирует недоступность',
      text: userUpReports > 0
        ? 'Автоматика видит сбой, но ранее были сигналы о восстановлении. Возможен плавающий инцидент.'
        : 'Автоматическая проверка не получила штатный ответ от ресурса. Пользовательских подтверждений пока мало или нет.',
      nextStep: buildIncidentAction(site, dominantPhase, focusHint)
    };
  }

  if (userDownReports >= 2 && site.lastState === 'up') {
    return {
      severity: 'warning',
      title: 'Есть жалобы пользователей без полного сбоя',
      text: 'Ситуация похожа на частичную или региональную деградацию, которую текущий probe не воспроизводит из точки наблюдения.',
      nextStep: 'Проверьте доступность из других сетей, регионов, CDN-узлов, браузеров и сценариев авторизации.'
    };
  }

  if (site.lastState === 'degraded') {
    if (site.lastAnomalyScore != null && site.lastAnomalyScore >= 2) {
      return {
        severity: 'warning',
        title: 'Обнаружен всплеск задержки',
        text: `Сервис отвечает, но заметно отклоняется от базовой линии. Оценка аномалии: ${site.lastAnomalyScore.toFixed(2)}.`,
        nextStep: dominantPhase
          ? `Основная зона риска сейчас: ${dominantPhase.label}. Проверьте этот участок цепочки раньше остальных.`
          : 'Сравните последние ответы, загрузку сервера и недавние изменения конфигурации.'
      };
    }

    return {
      severity: 'warning',
      title: 'Ресурс работает нестабильно',
      text: 'Полного отказа нет, но система фиксирует деградацию качества ответа.',
      nextStep: buildIncidentAction(site, dominantPhase, focusHint)
    };
  }

  if (site.lastCertDaysLeft != null && site.lastCertDaysLeft < 14) {
    return {
      severity: 'warning',
      title: 'Истекает срок TLS-сертификата',
      text: `До истечения сертификата осталось ${site.lastCertDaysLeft} дней. Это еще не инцидент, но уже риск.`,
      nextStep: 'Запланируйте перевыпуск сертификата и проверьте цепочку доверия до начала реальных сбоев.'
    };
  }

  return {
    severity: 'stable',
    title: 'Ресурс выглядит стабильным',
    text: userUpReports > 0
      ? 'Автоматический мониторинг и пользовательские сигналы подтверждают, что ресурс доступен.'
      : 'Критических отклонений по доступности и производительности не обнаружено.',
    nextStep: focusHint
      ? `${focusHint} Продолжайте наблюдение и сравнивайте новые замеры с текущей базовой линией.`
      : 'Продолжайте регулярный мониторинг и отслеживайте аномалии на графике отклика.'
  };
}

function buildFallbackPortfolioInsight(sites, user, viewMode = 'me') {
  if (viewMode === 'global') {
    if (sites.length === 0) {
      return {
        severity: 'warning',
        title: 'Глобальная лента пока пуста',
        text: 'В глобальном каталоге еще нет публичных сайтов для мониторинга.',
        nextStep: 'Добавьте публичные ресурсы или дождитесь появления данных в общей ленте.'
      };
    }

    const downSites = sites.filter((site) => site.lastState === 'down');
    const degradedSites = sites.filter((site) => site.lastState === 'degraded');
    if (downSites.length > 0) {
      return {
        severity: 'critical',
        title: 'В глобальной ленте есть критические инциденты',
        text: `Сейчас недоступны ${downSites.length} публичных ресурсов. Начните с объектов, по которым совпадают автоматические ошибки и жалобы пользователей.`,
        nextStep: 'Откройте проблемные ресурсы и проверьте, где автоматический сбой совпадает с пользовательскими сигналами.'
      };
    }

    if (degradedSites.length > 0) {
      return {
        severity: 'warning',
        title: 'Глобальная лента требует внимания',
        text: 'Полных отказов нет, но есть признаки деградации производительности на части публичных ресурсов.',
        nextStep: 'Разберите ресурсы с деградацией и сравните текущие задержки с базовой линией.'
      };
    }

    return {
      severity: 'stable',
      title: 'Глобальная лента выглядит стабильно',
      text: 'Критических отклонений по публичным ресурсам сейчас не обнаружено.',
      nextStep: 'Продолжайте наблюдение и отслеживайте новые отклонения по мере поступления замеров.'
    };
  }

  if (!user) {
    return {
      severity: 'warning',
      title: 'Требуется вход в ЛК',
      text: 'Авторизуйтесь, чтобы увидеть личный список сайтов и рекомендации по нему.',
      nextStep: 'Войдите в аккаунт и добавьте хотя бы один сайт в личный кабинет.'
    };
  }

  if (sites.length === 0) {
    return {
      severity: 'warning',
      title: `Личный кабинет "${user.name}" пока пуст`,
      text: 'Сохраните хотя бы один сайт в ЛК, и сервис начнет строить персональные рекомендации.',
      nextStep: 'Добавьте первый сайт и дождитесь первых проверок.'
    };
  }

  const downSites = sites.filter((site) => site.lastState === 'down');
  const degradedSites = sites.filter((site) => site.lastState === 'degraded');
  const crowdSignals = sites.reduce((sum, site) => sum + Number(site.userDownReports24h ?? 0), 0);

  if (downSites.length > 0) {
    return {
      severity: 'critical',
      title: `В ЛК "${user.name}" есть критические инциденты`,
      text: `Сейчас недоступны ${downSites.length} ресурсов. Начните разбор с объектов, где автоматический сбой совпадает с пользовательскими жалобами.`,
      nextStep: 'Разберите недоступные ресурсы сверху вниз и проверьте совпадение с жалобами пользователей.'
    };
  }

  if (degradedSites.length > 0 || crowdSignals > 0) {
    return {
      severity: 'warning',
      title: `ЛК "${user.name}" требует внимания`,
      text: 'Обнаружены деградации или пользовательские сигналы. Стоит проверить производительность, региональную доступность и недавние изменения.',
      nextStep: 'Проверьте ресурсы с деградацией, а затем объекты с пользовательскими сигналами.'
    };
  }

  return {
    severity: 'stable',
    title: `ЛК "${user.name}" стабилен`,
    text: 'Критических отклонений не обнаружено. Текущее состояние можно использовать как базовую линию для следующих сравнений.',
    nextStep: 'Продолжайте мониторинг и следите за трендом задержек.'
  };
}

function buildIncidentAction(site, dominantPhase, focusHint) {
  if (site.lastStatusCode != null) {
    if (site.lastStatusCode >= 500) {
      return 'Проверьте backend-логи, недавние релизы и состояние upstream-сервисов: ошибка похожа на серверную.';
    }

    if (site.lastStatusCode === 429 || site.lastStatusCode === 403) {
      return 'Проверьте лимиты, WAF, правила доступа и защитные механизмы. Запрос может блокироваться политикой безопасности.';
    }
  }

  if (dominantPhase) {
    return `Основная зона риска сейчас: ${dominantPhase.label}. Проверьте этот этап соединения и близкие к нему компоненты. ${focusHint ?? ''}`.trim();
  }

  return `Проверьте сетевую доступность, DNS, прокси, балансировщик и последние изменения инфраструктуры. ${focusHint ?? ''}`.trim();
}

function detectDominantPhase(latest) {
  const phases = [
    { label: 'DNS', value: latest.dnsMs ?? 0 },
    { label: 'TCP', value: latest.tcpMs ?? 0 },
    { label: 'TLS', value: latest.tlsMs ?? 0 },
    { label: 'TTFB', value: latest.ttfbMs ?? 0 },
    { label: 'Download', value: latest.downloadMs ?? 0 }
  ].filter((phase) => phase.value > 0);

  if (phases.length === 0) {
    return null;
  }

  return phases.reduce((maxPhase, phase) => (phase.value > maxPhase.value ? phase : maxPhase));
}

function insightObjectSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['severity', 'title', 'text', 'nextStep'],
    properties: {
      severity: { type: 'string', enum: ['critical', 'warning', 'stable'] },
      title: { type: 'string' },
      text: { type: 'string' },
      nextStep: { type: 'string' }
    }
  };
}
