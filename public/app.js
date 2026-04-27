const THEME_STORAGE_KEY = 'adaptive-web-monitor-theme';
const SESSION_STORAGE_KEY = 'adaptive-web-monitor-session';
const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
const faviconCache = new Map();

const state = {
  page: document.body.dataset.page || 'global',
  meta: null,
  dashboard: null,
  profileSystem: null,
  session: null,
  expandedSiteId: null,
  authMode: document.body.dataset.page === 'register' ? 'register' : 'login',
  selectedProvider: 'google',
  refreshTimeout: null,
  pendingDashboardRefresh: false,
  eventSource: null,
  themeMode: 'auto',
  authFlash: '',
  filters: {
    search: '',
    status: 'all',
    profile: 'all',
    modules: []
  }
};

const refs = {
  topbar: query('.topbar'),
  compactTopbar: query('.compact-topbar'),
  heroSection: query('.hero'),
  sitesGrid: query('#sites-grid'),
  sitesTitle: query('#sites-title'),
  summaryGrid: query('#summary-grid'),
  lastSyncLabel: query('#last-sync'),
  globalAuthStatus: query('#global-auth-status'),
  globalGrid: query('#global-grid'),
  globalAuthPromo: query('#global-auth-promo'),
  heroLoginLink: query('#hero-login-link'),
  heroRegisterLink: query('#hero-register-link'),
  heroCabinetCta: query('#hero-cabinet-cta'),
  heroCabinetLink: query('#hero-cabinet-link'),
  heroAuthNote: query('#hero-auth-note'),
  siteBuilderModal: query('#site-builder-modal'),
  profileEditorModal: query('#profile-editor-modal'),
  logoutConfirmModal: query('#logout-confirm-modal'),
  siteSearchModal: query('#site-search-modal'),
  siteFiltersModal: query('#site-filters-modal'),
  siteSearchForm: query('#site-search-form'),
  siteFiltersForm: query('#site-filters-form'),
  siteSearchInput: query('#site-search-input'),
  siteStatusFilter: query('#site-status-filter'),
  siteProfileFilter: query('#site-profile-filter'),
  siteProfileFilterField: query('#site-profile-filter-field'),
  siteModulesFilter: query('#site-modules-filter'),
  siteResetFilters: query('#site-reset-filters'),
  sitesResultsInfo: query('#sites-results-info'),
  form: query('#site-form'),
  nameInput: query('#name'),
  urlInput: query('#url'),
  profileSelect: query('#profile'),
  intervalInput: query('#intervalSec'),
  timeoutInput: query('#timeoutMs'),
  statusMinInput: query('#expectedStatusMin'),
  statusMaxInput: query('#expectedStatusMax'),
  bodyInput: query('#expectedBodyContains'),
  modulesContainer: query('#modules'),
  formMessage: query('#form-message'),
  submitButton: query('#submit-button'),
  providerSwitcher: query('#provider-switcher'),
  authOauthActions: query('#auth-oauth-actions'),
  authForm: query('#auth-form'),
  authIdentifierInput: query('#auth-identifier'),
  authNicknameInput: query('#auth-nickname'),
  authNameInput: query('#auth-name'),
  authEmailInput: query('#auth-email'),
  authPasswordInput: query('#auth-password'),
  authConfirmPasswordInput: query('#auth-confirm-password'),
  authFocusInput: query('#auth-focus'),
  authSubmitButton: query('#auth-submit'),
  logoutButton: query('#logout-button'),
  authStatus: query('#auth-status'),
  authMessage: query('#auth-message'),
  authPanelTitle: query('#auth-panel-title'),
  authPanelNote: query('#auth-panel-note'),
  cabinetName: query('#cabinet-name'),
  cabinetFocus: query('#cabinet-focus'),
  profileIdentity: query('#profile-identity'),
  profileFeedback: query('#profile-feedback'),
  portfolioInsightTitle: query('#portfolio-insight-title'),
  portfolioInsightText: query('#portfolio-insight-text'),
  siteOwnerNote: query('#site-owner-note'),
  profileAvatars: queryAll('.profile-avatar'),
  cabinetLinks: queryAll('[data-cabinet-link]'),
  headerCabinetLinks: queryAll('[data-header-cabinet-link]'),
  profileLinks: queryAll('[data-profile-link]'),
  themeDropdowns: queryAll('[data-theme-dropdown]'),
  themeCurrentLabels: queryAll('[data-theme-current]')
};

const formatDateTime = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'short',
  timeStyle: 'medium'
});

void init();

async function init() {
  initializeTheme();
  initializePageChrome();
  consumeOAuthHashResult();
  bindEvents();

  await loadMeta();
  const redirected = await loadSession();
  if (redirected) {
    return;
  }

  flushAuthFlash();

  if (refs.profileSelect) {
    applyProfileDefaults(refs.profileSelect.value || 'balanced');
  }

  if (state.page === 'profile' && state.session) {
    await loadProfileSystem();
  }

  if (shouldLoadDashboard()) {
    await loadDashboard();
    connectStream();

    setInterval(() => {
      if (!document.hidden && !isAnyModalOpenEnhanced()) {
        void loadDashboard();
      }
    }, 30_000);
  }
}

function bindEvents() {
  refs.form?.addEventListener('submit', handleFormSubmit);
  refs.authForm?.addEventListener('submit', handleAuthSubmit);
  refs.logoutButton?.addEventListener('click', handleLogout);
  refs.profileSelect?.addEventListener('change', () => {
    applyProfileDefaults(refs.profileSelect.value);
  });
  refs.sitesGrid?.addEventListener('click', handleSiteGridAction);
  refs.authOauthActions?.addEventListener('click', handleOAuthAction);
  refs.siteSearchForm?.addEventListener('submit', handleSearchSubmit);
  refs.siteFiltersForm?.addEventListener('submit', handleFiltersSubmit);
  refs.siteResetFilters?.addEventListener('click', resetSiteFilters);
  document.addEventListener('click', handleThemeDropdownClick);
  document.addEventListener('click', handleSectionNavigation);
  document.addEventListener('click', handleModalClick);
  document.addEventListener('keydown', handleModalKeydownEnhanced);
  window.addEventListener('scroll', updateStickyHeaderState, { passive: true });
  window.addEventListener('resize', updateStickyHeaderState);
  window.addEventListener('resize', syncExpandedCardHeights);

  systemThemeQuery.addEventListener('change', () => {
    if (state.themeMode === 'auto') {
      applyThemeModeEnhanced('auto', false);
    }
  });
}

function initializePageChrome() {
  const hasHero = Boolean(refs.heroSection);
  document.body.classList.toggle('has-hero', hasHero);
  updateStickyHeaderState();
}

function updateStickyHeaderState() {
  if (!refs.topbar || !refs.heroSection) {
    document.body.classList.remove('has-sticky-header');
    return;
  }

  const triggerOffset = Math.min(220, Math.max(88, refs.heroSection.offsetHeight * 0.32));
  const isStickyVisible = window.scrollY > triggerOffset;
  document.body.classList.toggle('has-sticky-header', isStickyVisible);
}

async function loadMeta() {
  const response = await apiFetch('/api/meta');
  state.meta = await response.json();

  renderProfileOptions();
  renderModuleOptions(state.meta.profiles.find((profile) => profile.id === 'balanced')?.modules ?? []);
  renderProviderButtons();
  renderProfileFilterOptions();
  syncSiteFilterControls();
  renderAuthPanelEnhanced();
}

async function loadSession() {
  const token = localStorage.getItem(SESSION_STORAGE_KEY);
  if (!token) {
    state.session = null;
    syncNavigationEnhanced();
    renderAuthState();
    renderAuthPanelEnhanced();
    renderGlobalAuthPrompt();
    return enforceAccessRules();
  }

  const response = await fetch('/api/auth/session', {
    headers: {
      'x-session-token': token
    }
  });

  const payload = await response.json();
  state.session = payload.session ?? null;

  if (!state.session) {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } else {
    state.selectedProvider = state.session.user.provider;
  }

  syncNavigationEnhanced();
  syncAuthFormFields();
  renderAuthState();
  renderAuthPanelEnhanced();
  renderGlobalAuthPrompt();
  renderProfileIdentityEnhanced();
  return enforceAccessRules();
}

async function loadProfileSystem() {
  if (state.page !== 'profile' || !state.session) {
    state.profileSystem = null;
    renderProfileIdentityEnhanced();
    return;
  }

  try {
    const response = await apiFetch('/api/profile/system');
    if (!response.ok) {
      throw new Error('Failed to load profile system details');
    }

    state.profileSystem = await response.json();
  } catch {
    state.profileSystem = null;
  }

  renderProfileIdentityEnhanced();
}

async function loadDashboard() {
  if (!shouldLoadDashboard()) {
    return;
  }

  const response = await apiFetch(`/api/dashboard?mode=${getDashboardMode()}`);
  state.dashboard = await response.json();

  renderGlobalAuthPrompt();
  renderCabinetHeader();
  renderProfileIdentityEnhanced();
  renderPortfolioInsight();
  renderSummary();
  syncSiteFilterControls();
  renderSites();
  updateFormAvailability();

  if (refs.lastSyncLabel) {
    refs.lastSyncLabel.textContent = `Синхронизировано: ${formatDateTime.format(new Date())}`;
  }
}

function shouldLoadDashboard() {
  return state.page === 'global' || state.page === 'cabinet';
}

function getDashboardMode() {
  return state.page === 'global' ? 'global' : 'me';
}

function syncNavigationEnhanced() {
  const cabinetHref = state.session ? '/cabinet.html' : `/auth.html?next=${encodeURIComponent('/cabinet.html')}`;
  const profileHref = state.session ? '/profile.html' : `/auth.html?next=${encodeURIComponent('/profile.html')}`;
  const avatarLabel = state.session?.user?.name?.trim()?.charAt(0)?.toUpperCase() || 'П';

  for (const link of refs.cabinetLinks) {
    link.href = cabinetHref;
  }

  for (const link of refs.profileLinks) {
    link.href = profileHref;
  }

  const hideHeaderCabinetLink = state.page === 'global' && Boolean(state.session);
  for (const link of refs.headerCabinetLinks) {
    link.hidden = hideHeaderCabinetLink;
  }

  for (const avatar of refs.profileAvatars) {
    avatar.textContent = avatarLabel;
  }
}

function enforceAccessRules() {
  const protectedPath = state.page === 'cabinet' || state.page === 'profile';
  const authPath = state.page === 'auth' || state.page === 'register';

  if (protectedPath && !state.session) {
    const next = `${window.location.pathname}${window.location.hash}`;
    window.location.replace(`/auth.html?next=${encodeURIComponent(next)}`);
    return true;
  }

  if (authPath && state.session) {
    window.location.replace(getPostAuthDestination('/cabinet.html'));
    return true;
  }

  return false;
}

function getPostAuthDestination(fallbackPath = '/cabinet.html') {
  const next = new URLSearchParams(window.location.search).get('next');
  if (typeof next === 'string' && next.startsWith('/') && !next.startsWith('//')) {
    return next;
  }

  return fallbackPath;
}

function consumeOAuthHashResult() {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  if (!hash) {
    return;
  }

  const params = new URLSearchParams(hash);
  const sessionToken = String(params.get('session_token') ?? '').trim();
  const authError = String(params.get('auth_error') ?? '').trim();

  if (sessionToken) {
    localStorage.setItem(SESSION_STORAGE_KEY, sessionToken);
    state.authFlash = 'Вход выполнен.';
  } else if (authError) {
    state.authFlash = authError;
  } else {
    return;
  }

  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
}

function flushAuthFlash() {
  if (!state.authFlash) {
    return;
  }

  setAuthState(false, state.authFlash, state.authFlash !== 'Вход выполнен.');
  state.authFlash = '';
}

function startOAuthFlow(provider) {
  const safeProvider = provider === 'google' || provider === 'github' ? provider : '';
  if (!safeProvider) {
    return;
  }

  const next = getPostAuthDestination('/cabinet.html');
  window.location.assign(`/api/auth/${safeProvider}/start?next=${encodeURIComponent(next)}`);
}

function syncAuthFormFields() {
  const user = state.session?.user ?? null;
  if (!user) {
    return;
  }

  if (refs.authNicknameInput) {
    refs.authNicknameInput.value = getProfileNicknameEnhanced(user);
  }
  if (refs.authNameInput) {
    refs.authNameInput.value = user.name ?? '';
  }
  if (refs.authEmailInput) {
    refs.authEmailInput.value = user.email ?? '';
  }
}

function renderProfileOptions() {
  if (!refs.profileSelect || !state.meta) {
    return;
  }

  refs.profileSelect.innerHTML = state.meta.profiles
    .map((profile) => `<option value="${profile.id}">${escapeHtml(profile.label)}</option>`)
    .join('');
}

function renderProfileFilterOptions() {
  if (!refs.siteProfileFilter || !state.meta) {
    return;
  }

  const currentValue = refs.siteProfileFilter.value || 'all';
  refs.siteProfileFilter.innerHTML = [
    '<option value="all">Все профили</option>',
    ...state.meta.profiles.map((profile) => `<option value="${profile.id}">${escapeHtml(profile.label)}</option>`)
  ].join('');
  refs.siteProfileFilter.value = currentValue;

  if (refs.siteProfileFilterField) {
    refs.siteProfileFilterField.hidden = state.page !== 'global';
  }
}

function renderProviderButtons() {
  if (!refs.authOauthActions || !state.meta || state.page !== 'auth') {
    return;
  }

  refs.authOauthActions.innerHTML = state.meta.authProviders
    .map((provider) => {
      return `
        <button type="button" class="secondary-button oauth-button" data-oauth-provider="${provider.id}">
          ${escapeHtml(provider.label)}
        </button>
      `;
    })
    .join('');
}

function renderModuleOptions(selectedModules) {
  if (!refs.modulesContainer || !state.meta) {
    return;
  }

  const normalizedModules = Array.isArray(selectedModules) ? selectedModules : [];
  refs.modulesContainer.innerHTML = state.meta.modules
    .map((moduleDefinition) => {
      const checked = normalizedModules.includes(moduleDefinition.id) ? 'checked' : '';
      const localizedModule = getLocalizedModuleMeta(moduleDefinition);
      return `
        <label class="module-option">
          <span class="module-option__copy">
            <strong>${escapeHtml(localizedModule.label)}</strong>
            <p>${escapeHtml(localizedModule.description)}</p>
          </span>
          <input type="checkbox" name="module" value="${moduleDefinition.id}" ${checked} />
        </label>
      `;
    })
    .join('');
}

function renderFilterModuleOptions(selectedModules) {
  if (!refs.siteModulesFilter || !state.meta) {
    return;
  }

  const normalizedModules = Array.isArray(selectedModules) ? selectedModules : [];
  refs.siteModulesFilter.innerHTML = state.meta.modules
    .map((moduleDefinition) => {
      const checked = normalizedModules.includes(moduleDefinition.id) ? 'checked' : '';
      const localizedModule = getLocalizedModuleMeta(moduleDefinition);
      return `
        <label class="module-option module-option--filter">
          <span class="module-option__copy">
            <strong>${escapeHtml(localizedModule.label)}</strong>
            <p>${escapeHtml(localizedModule.description)}</p>
          </span>
          <input type="checkbox" name="site-filter-module" value="${moduleDefinition.id}" ${checked} />
        </label>
      `;
    })
    .join('');
}

function renderGlobalAuthPrompt() {
  const user = state.session?.user ?? null;
  if (refs.globalAuthStatus) {
    refs.globalAuthStatus.textContent = user
      ? `Ваши добавленные сайты найдете в ЛК, ${user.name}.`
      : 'Авторизуйтесь, чтобы сохранять сайты в личный кабинет и управлять своим набором ресурсов.';
  }

  if (refs.globalAuthPromo) {
    refs.globalAuthPromo.hidden = Boolean(user);
  }

  if (refs.globalGrid) {
    refs.globalGrid.hidden = Boolean(user);
  }

  if (refs.heroLoginLink) {
    refs.heroLoginLink.hidden = Boolean(user);
    refs.heroLoginLink.style.display = user ? 'none' : '';
  }

  if (refs.heroRegisterLink) {
    refs.heroRegisterLink.hidden = Boolean(user);
    refs.heroRegisterLink.style.display = user ? 'none' : '';
  }

  if (refs.heroCabinetCta) {
    refs.heroCabinetCta.hidden = !user;
    refs.heroCabinetCta.style.display = user ? 'grid' : 'none';
  }

  if (refs.heroAuthNote) {
    refs.heroAuthNote.textContent = user ? 'Ваши добавленные сайты найдете в ЛК.' : '';
  }

  if (refs.heroCabinetLink) {
    refs.heroCabinetLink.textContent = 'Перейти в ЛК';
  }
}

renderAuthState = function renderAuthStateOverride() {
  if (!refs.authStatus) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.authStatus.innerHTML = `
      <h3>Гость</h3>
      <p class="muted">Войдите через выбранный провайдер или создайте профиль, чтобы открыть личный кабинет.</p>
    `;
    if (refs.logoutButton) {
      refs.logoutButton.hidden = true;
    }
    return;
  }

  refs.authStatus.innerHTML = `
    <h3>${escapeHtml(user.name)}</h3>
    <p class="muted">${escapeHtml(user.email)} • ${escapeHtml(user.provider)}</p>
    <div class="account-stats">
      <div class="stat-chip">
        <span>Сайтов в ЛК</span>
        <strong>${escapeHtml(String(user.siteCount ?? 0))}</strong>
      </div>
      <div class="stat-chip">
        <span>Последний вход</span>
        <strong>${escapeHtml(formatDate(user.lastLoginAt))}</strong>
      </div>
    </div>
  `;

  if (refs.logoutButton) {
    refs.logoutButton.hidden = false;
  }
};

function renderAuthPanel() {
  if (!refs.authPanelTitle || !refs.authPanelNote || !refs.authSubmitButton) {
    return;
  }

  const user = state.session?.user ?? null;
  const providerLabel = getSelectedProviderLabel();

  if (state.page === 'profile' && user) {
    refs.authPanelTitle.textContent = 'Настройки профиля';
    refs.authPanelNote.textContent = 'Имя и email для вашего профиля.';
    if (refs.authNameInput) {
      refs.authNameInput.required = false;
    }
    refs.authSubmitButton.textContent = 'Сохранить профиль';
    return;
  }

  if (state.authMode === 'register') {
    refs.authPanelTitle.textContent = 'Регистрация';
    refs.authPanelNote.textContent = 'Создание нового профиля.';
    if (refs.authNameInput) {
      refs.authNameInput.required = true;
    }
    refs.authSubmitButton.textContent = `Создать профиль через ${providerLabel}`;
    return;
  }

  refs.authPanelTitle.textContent = 'Авторизация';
  refs.authPanelNote.textContent = 'Вход в личный кабинет.';
  if (refs.authNameInput) {
    refs.authNameInput.required = false;
  }
  refs.authSubmitButton.textContent = `Войти через ${providerLabel}`;
}

function renderCabinetHeader() {
  if (state.page !== 'cabinet') {
    return;
  }

  if (!refs.cabinetName) {
    return;
  }

  const user = state.session?.user ?? null;
  if (user) {
    refs.cabinetName.textContent = user.name;

    if (refs.siteOwnerNote) {
      refs.siteOwnerNote.textContent = `Новый ресурс будет сохранен в ЛК пользователя ${user.name}.`;
    }

    if (refs.sitesTitle) {
      refs.sitesTitle.textContent = `Сайты ${user.name}`;
    }
    return;
  }

  refs.cabinetName.textContent = 'Личный кабинет';

  if (refs.siteOwnerNote) {
    refs.siteOwnerNote.textContent = 'Добавление сайта доступно после входа.';
  }

  if (refs.sitesTitle) {
    refs.sitesTitle.textContent = 'Сайты личного кабинета';
  }
}

function renderProfileIdentity() {
  if (!refs.profileIdentity) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.profileIdentity.innerHTML = '';
    return;
  }

  const nickname = getProfileNickname(user);
  const system = state.profileSystem;
  const infoItems = [
    ['Никнейм', nickname],
    ['Имя', user.name],
    ['Почта', user.email],
    ['Провайдер сети', system?.networkProvider || 'Определяется'],
    ['Статус', 'Активен'],
    ['Внутренний IP', system?.internalIp || 'Не определен'],
    ['Внешний IP', system?.externalIp || 'Определяется'],
    ['Сетевой адаптер', system?.adapter || 'Не определен'],
    ['Способ входа', formatProfileAuthMethod(user.provider)],
    ['Имя устройства', system?.hostname || 'Не определено'],
    ['Последний вход', formatDate(user.lastLoginAt)]
  ];

  refs.profileIdentity.innerHTML = `
      <article class="profile-identity-card">
        <div class="profile-identity-head">
          <div class="profile-identity-mark">${escapeHtml((user.name || nickname || 'U').charAt(0).toUpperCase())}</div>
          <div class="profile-identity-copy">
            <p class="eyebrow">Информация</p>
            <strong>${escapeHtml(user.name)}</strong>
            <code>${escapeHtml(user.email)}</code>
          </div>
        </div>
        <div class="profile-info-grid">
          ${infoItems
            .map(
              ([label, value]) => `
                <div class="profile-info-item">
                  <span>${escapeHtml(label)}</span>
                  <strong>${escapeHtml(value)}</strong>
                </div>
              `
            )
            .join('')}
        </div>
      </article>
    `;
}

function renderPortfolioInsight() {
  if (!refs.portfolioInsightTitle || !refs.portfolioInsightText) {
    return;
  }

  const insight = state.dashboard?.portfolioInsight;
  if (!insight) {
    refs.portfolioInsightTitle.className = '';
    refs.portfolioInsightTitle.textContent = 'AI-анализ вкладки';
    refs.portfolioInsightText.textContent = 'После загрузки AI-помощник покажет сводку по текущему режиму мониторинга.';
    return;
  }

  refs.portfolioInsightTitle.textContent = insight.title;
  refs.portfolioInsightText.textContent = insight.text;
  refs.portfolioInsightTitle.className = `portfolio-title severity-${insight.severity}`;
}

function renderSummary() {
  if (!refs.summaryGrid) {
    return;
  }

  const summary = state.dashboard?.summary;
  if (!summary) {
    refs.summaryGrid.innerHTML = '';
    return;
  }

  const cards = [
    { title: 'Сайтов', value: summary.totalSites },
    { title: 'Активных', value: summary.activeSites },
    { title: 'Проблемных', value: summary.downSites + summary.degradedSites },
    { title: 'Средняя задержка', value: summary.averageLatency == null ? '—' : `${Math.round(summary.averageLatency)} мс` },
    { title: 'Жалоб 24ч', value: summary.crowdDownSignals ?? 0 },
    { title: 'AI-фокус', value: summary.attentionSites ?? 0 }
  ];

  refs.summaryGrid.innerHTML = cards
    .map((card) => {
      return `
        <article class="summary-card">
          <p class="summary-title">${escapeHtml(card.title)}</p>
          <strong class="summary-value">${escapeHtml(String(card.value))}</strong>
        </article>
      `;
    })
    .join('');
}

function renderSitesLegacy() {
  if (!refs.sitesGrid) {
    return;
  }

  const visibleSites = getVisibleSites();
  if (visibleSites.length === 0) {
    refs.sitesGrid.innerHTML = getEmptySitesMarkup();
    renderSitesResultsInfo(0, (state.dashboard?.sites ?? []).length);
    return;
  }

  refs.sitesGrid.innerHTML = visibleSites
    .map((site) => {
      const latest = site.recentResults[0] ?? null;
      const badge = getBadge(site);

      return `
        <article class="card site-card state-${badge.kind}">
          <header class="site-header">
            <div>
              <span class="status-badge ${badge.kind}">${escapeHtml(badge.label)}</span>
              <h3>${escapeHtml(site.name)}</h3>
              <a class="site-url" href="${escapeAttribute(site.url)}" target="_blank" rel="noreferrer">${escapeHtml(site.url)}</a>
            </div>
            <div class="site-actions">
              ${renderSiteActions(site)}
            </div>
          </header>

          <div class="metric-row">
            <div class="metric">
              <span>24ч доступность</span>
              <strong>${formatPercent(site.availability24h)}</strong>
            </div>
            <div class="metric">
              <span>Последний отклик</span>
              <strong>${formatDuration(site.lastTotalMs)}</strong>
            </div>
            <div class="metric">
              <span>Адаптивный интервал</span>
              <strong>${site.adaptiveIntervalSec ? `${site.adaptiveIntervalSec} сек` : '—'}</strong>
            </div>
            <div class="metric">
              <span>Аномалия</span>
              <strong>${site.lastAnomalyScore == null ? '—' : site.lastAnomalyScore.toFixed(2)}</strong>
            </div>
          </div>

          <canvas class="sparkline" width="640" height="84" data-site-id="${site.id}"></canvas>

          ${renderPhases(latest)}
          ${renderAIInsight(site.aiInsight)}

          <p class="issue-box">${escapeHtml(site.lastIssue || 'Критических замечаний нет. Ресурс находится под наблюдением.')}</p>

          <div class="crowd-panel">
            <div class="crowd-summary">
              <span class="crowd-pill down">Сбоев 24ч: ${site.userDownReports24h ?? 0}</span>
              <span class="crowd-pill up">Подтверждений работы 24ч: ${site.userUpReports24h ?? 0}</span>
              <span class="crowd-pill neutral">${escapeHtml(getCrowdHeadline(site))}</span>
            </div>
            <div class="crowd-actions">
              <button class="secondary-button" data-action="report-down" data-site-id="${site.id}">Сообщить: не работает</button>
              <button class="secondary-button" data-action="report-up" data-site-id="${site.id}">Сообщить: работает</button>
            </div>
            ${renderUserReports(site.recentUserReports)}
          </div>

          <div class="chip-row">
            <span class="profile-chip">${escapeHtml(getProfileLabel(site.profile))}</span>
            <span class="profile-chip">${site.isPublic ? 'Public' : 'Personal'}</span>
            ${site.modules.map((moduleId) => `<span class="module-chip">${escapeHtml(getModuleLabel(moduleId))}</span>`).join('')}
          </div>

          <footer class="site-footer muted">
            <span>Последняя проверка: ${formatDate(site.lastCheckedAt)}</span>
            <span>Следующая проверка: ${formatDate(site.nextCheckAt)}</span>
          </footer>
        </article>
      `;
    })
    .join('');

  for (const site of visibleSites) {
    const canvas = refs.sitesGrid.querySelector(`canvas[data-site-id="${site.id}"]`);
    if (canvas) {
      drawSparkline(canvas, site.recentResults);
    }
  }

  renderSitesResultsInfo(visibleSites.length, (state.dashboard?.sites ?? []).length);
}

function getVisibleSites() {
  const sites = state.dashboard?.sites ?? [];
  return sites.filter(matchesSiteFilters);
}

function matchesSiteFilters(site) {
  const search = state.filters.search.trim().toLowerCase();
  const status = state.filters.status;
  const profile = state.filters.profile;
  const modules = state.filters.modules;
  const badgeKind = getBadge(site).kind;

  if (search) {
    const haystack = `${site.name} ${site.url}`.toLowerCase();
    if (!haystack.includes(search)) {
      return false;
    }
  }

  if (status !== 'all') {
    if (status === 'problem') {
      if (badgeKind !== 'degraded' && badgeKind !== 'down') {
        return false;
      }
    } else if (badgeKind !== status) {
      return false;
    }
  }

  if (state.page === 'global' && profile !== 'all' && site.profile !== profile) {
    return false;
  }

  if (modules.length > 0 && !modules.every((moduleId) => site.modules.includes(moduleId))) {
    return false;
  }

  return true;
}

function getEmptySitesMarkup() {
  if (state.page === 'global') {
    return hasActiveSiteFilters()
      ? '<div class="empty-state">По выбранным фильтрам сайты не найдены.</div>'
      : '<div class="empty-state">В глобальной ленте пока нет сайтов.</div>';
  }

  return hasActiveSiteFilters()
    ? '<div class="empty-state">По выбранным фильтрам сайты не найдены.</div>'
    : '<div class="empty-state">В личном кабинете пока нет сайтов.</div>';
}

function hasActiveSiteFilters() {
  return (
    state.filters.search.trim() !== '' ||
    state.filters.status !== 'all' ||
    (state.page === 'global' && state.filters.profile !== 'all') ||
    state.filters.modules.length > 0
  );
}

function renderSitesResultsInfo(visibleCount, totalCount) {
  if (!refs.sitesResultsInfo) {
    return;
  }

  if (hasActiveSiteFilters()) {
    refs.sitesResultsInfo.textContent = `Найдено: ${visibleCount} из ${totalCount}`;
    return;
  }

  refs.sitesResultsInfo.textContent = `${totalCount} сайтов`;
}

function renderSiteActions(site) {
  const buttons = [`<button class="secondary-button" data-action="check" data-site-id="${site.id}">Проверить</button>`];

  if (state.page === 'global') {
    if (state.session && !site.viewerSaved) {
      buttons.push(`<button class="primary-button" data-action="save" data-site-id="${site.id}">В ЛК</button>`);
    } else if (state.session && site.viewerSaved) {
      buttons.push('<button class="secondary-button" type="button" disabled>Уже в ЛК</button>');
    }
    return buttons.join('');
  }

  if (site.isPublic) {
    buttons.push(`<button class="danger-button" data-action="delete" data-site-id="${site.id}">Убрать из ЛК</button>`);
    return buttons.join('');
  }

  buttons.push(`<button class="secondary-button" data-action="toggle" data-site-id="${site.id}">${site.paused ? 'Возобновить' : 'Пауза'}</button>`);
  buttons.push(`<button class="danger-button" data-action="delete" data-site-id="${site.id}">Удалить</button>`);
  return buttons.join('');
}

function renderPhases(latest) {
  if (!latest || latest.totalMs == null) {
    return '<div class="empty-state">Замеры появятся после первой проверки.</div>';
  }

  const phases = [
    ['DNS', latest.dnsMs],
    ['TCP', latest.tcpMs],
    ['TLS', latest.tlsMs],
    ['TTFB', latest.ttfbMs],
    ['Load', latest.downloadMs]
  ].filter(([, value]) => value != null && value > 0);

  if (phases.length === 0) {
    return '<div class="empty-state">Недостаточно фазовых данных для последнего запроса.</div>';
  }

  return `
    <div class="phase-strip">
      ${phases
        .map(([label, value]) => {
          const share = Math.max(8, Math.min(100, (value / latest.totalMs) * 100));
          return `
            <div class="phase" style="--share:${share}%">
              <span>${label}</span>
              <strong>${formatDuration(value)}</strong>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderAIInsight(insight) {
  if (!insight) {
    return '';
  }

  return `
    <section class="ai-card severity-${insight.severity}">
      <p class="eyebrow">AI-анализ</p>
      <h4>${escapeHtml(insight.title)}</h4>
      <p>${escapeHtml(insight.text)}</p>
      <p class="ai-next"><strong>Следующий шаг:</strong> ${escapeHtml(insight.nextStep)}</p>
    </section>
  `;
}

function renderUserReports(reports) {
  if (!reports || reports.length === 0) {
    return '<div class="report-empty">Пользовательских сообщений пока нет.</div>';
  }

  return `
    <div class="report-list">
      ${reports
        .map((report) => {
          return `
            <article class="report-item">
              <div class="report-head">
                <span class="report-badge ${report.reportType}">${escapeHtml(getReportTypeLabel(report.reportType))}</span>
                <time class="muted">${formatDate(report.createdAt)}</time>
              </div>
              <p>${escapeHtml(report.message || getDefaultReportMessage(report.reportType))}</p>
            </article>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderCrowdSummary(site) {
  const { downCount, upCount } = getCrowdCounts(site);

  if (downCount === 0 && upCount === 0) {
    return '<span class="crowd-pill neutral">Пользовательских сигналов пока нет</span>';
  }

  return `
    <span class="crowd-pill down">Сбоев 24ч: ${downCount}</span>
    <span class="crowd-pill up">Подтверждений работы 24ч: ${upCount}</span>
  `;
}

async function handleAuthSubmit(event) {
  event.preventDefault();

  const isProfileUpdate = state.page === 'profile' && Boolean(state.session);
  const isRegisterFlow = !isProfileUpdate && state.authMode === 'register';
  if (isRegisterFlow) {
    const password = refs.authPasswordInput?.value ?? '';
    const confirmPassword = refs.authConfirmPasswordInput?.value ?? '';
    if (password !== confirmPassword) {
      setAuthState(false, 'Пароли не совпадают.', true);
      refs.authConfirmPasswordInput?.focus();
      return;
    }
  }
  const pendingMessage = isProfileUpdate
    ? 'Сохраняю профиль...'
    : isRegisterFlow
      ? `Создаю профиль через ${getSelectedProviderLabel()}...`
      : `Выполняю вход через ${getSelectedProviderLabel()}...`;

  setAuthState(true, pendingMessage);

  try {
    const authPath = isProfileUpdate
      ? '/api/profile'
      : isRegisterFlow
        ? '/api/auth/direct/register'
        : '/api/auth/direct/login';
    const response = await apiFetch(authPath, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(
        isProfileUpdate
          ? {
              nickname: refs.authNicknameInput?.value.trim() ?? '',
              name: refs.authNameInput?.value.trim() ?? '',
              email: refs.authEmailInput?.value.trim() ?? ''
            }
          : isRegisterFlow
            ? {
                nickname: refs.authNicknameInput?.value.trim() ?? '',
                name: refs.authNameInput?.value.trim() ?? '',
                email: refs.authEmailInput?.value.trim() ?? '',
                password: refs.authPasswordInput?.value ?? ''
              }
            : {
                identifier: refs.authIdentifierInput?.value.trim() ?? '',
                password: refs.authPasswordInput?.value ?? ''
            }
      )
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || payload.details || 'Не удалось выполнить вход');
    }

    state.session = payload.session;
    state.selectedProvider = payload.session.user.provider;
    if (payload.session?.token) {
      localStorage.setItem(SESSION_STORAGE_KEY, payload.session.token);
    }
    syncNavigationEnhanced();
    syncAuthFormFields();
    renderAuthState();
    renderAuthPanelEnhanced();
    if (state.page === 'profile') {
      await loadProfileSystem();
    }
    renderGlobalAuthPrompt();

    if (isProfileUpdate) {
      setProfileFeedback('Профиль сохранен.');
      closeModalEnhanced('profile-editor');
      setAuthState(false, 'Профиль сохранен.');
      if (shouldLoadDashboard()) {
        await loadDashboard();
      }
      return;
    }

    setAuthState(false, isRegisterFlow ? 'Профиль создан.' : 'Вход выполнен.');
    window.location.assign(getPostAuthDestination('/cabinet.html'));
  } catch (error) {
    setAuthState(false, error.message, true);
  }
}

async function handleLogout() {
  try {
    await apiFetch('/api/auth/logout', { method: 'POST' });
  } finally {
    state.session = null;
    state.dashboard = null;
    localStorage.removeItem(SESSION_STORAGE_KEY);
    syncNavigationEnhanced();

    if (state.page === 'cabinet' || state.page === 'profile') {
      window.location.replace('/auth.html');
      return;
    }

    renderAuthState();
    renderAuthPanelEnhanced();
    renderGlobalAuthPrompt();
    if (shouldLoadDashboard()) {
      await loadDashboard();
    }
  }
}

async function handleFormSubmit(event) {
  event.preventDefault();

  if (!state.session) {
    setFormState(false, 'Добавление доступно только после входа.', true);
    return;
  }

  setFormState(true, 'Сохраняю ресурс в личный кабинет...');

  try {
    const payload = {
      name: refs.nameInput?.value.trim() ?? '',
      url: refs.urlInput?.value.trim() ?? '',
      profile: refs.profileSelect?.value ?? 'balanced',
      intervalSec: Number(refs.intervalInput?.value),
      timeoutMs: Number(refs.timeoutInput?.value),
      expectedStatusMin: Number(refs.statusMinInput?.value),
      expectedStatusMax: Number(refs.statusMaxInput?.value),
      expectedBodyContains: refs.bodyInput?.value.trim() ?? '',
      modules: getSelectedModules()
    };

    const response = await apiFetch('/api/sites', {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || result.details || 'Не удалось сохранить ресурс');
    }

    refs.form?.reset();
    if (refs.profileSelect) {
      refs.profileSelect.value = 'balanced';
    }
    if (refs.statusMinInput) {
      refs.statusMinInput.value = '200';
    }
    if (refs.statusMaxInput) {
      refs.statusMaxInput.value = '399';
    }

    applyProfileDefaults('balanced');
    closeModalEnhanced('site-builder');
    setFormState(false, 'Ресурс добавлен в ЛК.');
    await loadSession();
    await loadDashboard();
  } catch (error) {
    setFormState(false, error.message, true);
  }
}

async function handleSiteActionLegacy(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) {
    return;
  }

  const siteId = button.dataset.siteId;
  const action = button.dataset.action;

  if (action === 'delete') {
    const message = state.page === 'cabinet' ? 'Убрать сайт из личного кабинета?' : 'Удалить сайт?';
    if (!window.confirm(message)) {
      return;
    }
  }

  if (action === 'report-down' || action === 'report-up') {
    await submitUserReport(siteId, action === 'report-down' ? 'down' : 'up');
    return;
  }

  button.disabled = true;

  try {
    let response;
    if (action === 'delete') {
      response = await apiFetch(`/api/sites/${siteId}`, { method: 'DELETE' });
    } else {
      response = await apiFetch(`/api/sites/${siteId}/${action}`, { method: 'POST' });
    }

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || payload.details || 'Операция не выполнена');
    }

    await loadSession();
    await loadDashboard();
  } catch (error) {
    window.alert(error.message);
  } finally {
    button.disabled = false;
  }
}

async function handleSiteGridAction(event) {
  const actionButton = event.target.closest('button[data-action]');
  if (actionButton) {
    const siteId = actionButton.dataset.siteId;
    const action = actionButton.dataset.action;

    if (action === 'delete') {
      const message = state.page === 'cabinet' ? 'Убрать сайт из личного кабинета?' : 'Удалить сайт?';
      if (!window.confirm(message)) {
        return;
      }
    }

    if (action === 'report-down' || action === 'report-up') {
      await submitUserReport(siteId, action === 'report-down' ? 'down' : 'up');
      return;
    }

    actionButton.disabled = true;

    try {
      let response;
      if (action === 'delete') {
        response = await apiFetch(`/api/sites/${siteId}`, { method: 'DELETE' });
      } else {
        response = await apiFetch(`/api/sites/${siteId}/${action}`, { method: 'POST' });
      }

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || payload.details || 'Операция не выполнена');
      }

      await loadSession();
      await loadDashboard();
    } catch (error) {
      window.alert(error.message);
    } finally {
      actionButton.disabled = false;
    }

    return;
  }

  const toggleButton = event.target.closest('[data-site-toggle]');
  if (toggleButton) {
    toggleExpandedSite(toggleButton.dataset.siteToggle);
    return;
  }
}

async function submitUserReport(siteId, reportType) {
  const message = window.prompt(
    reportType === 'down'
      ? 'Опишите проблему пользователя. Поле можно оставить пустым.'
      : 'Опишите, что ресурс снова работает. Поле можно оставить пустым.',
    ''
  );

  if (message === null) {
    return;
  }

  const response = await apiFetch(`/api/sites/${siteId}/report`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      reportType,
      message: message.trim()
    })
  });

  const result = await response.json();
  if (!response.ok) {
    window.alert(result.error || result.details || 'Не удалось сохранить пользовательский сигнал');
    return;
  }

  await loadDashboard();
}

function handleOAuthAction(event) {
  const button = event.target.closest('[data-oauth-provider]');
  if (!button) {
    return;
  }

  state.selectedProvider = button.dataset.oauthProvider;
  startOAuthFlow(state.selectedProvider);
}

function handleSectionNavigation(event) {
  const button = event.target.closest('[data-nav-target]');
  if (!button) {
    return;
  }

  const target = button.dataset.navTarget;
  if (!target) {
    return;
  }

  const authMode = button.dataset.authModeTarget;
  if (authMode) {
    state.authMode = authMode === 'register' ? 'register' : 'login';
    renderAuthPanelEnhanced();
  }

  if (target === 'profile-editor') {
    const editor = document.getElementById('profile-editor');
    if (editor) {
      editor.hidden = false;
    }
  }

  scrollToSection(target);
}

function syncSiteFilterControls() {
  if (refs.siteSearchInput) {
    refs.siteSearchInput.value = state.filters.search;
  }
  if (refs.siteStatusFilter) {
    refs.siteStatusFilter.value = state.filters.status;
  }
  if (refs.siteProfileFilter) {
    refs.siteProfileFilter.value = state.page === 'global' ? state.filters.profile : 'all';
  }
  if (refs.siteProfileFilterField) {
    refs.siteProfileFilterField.hidden = state.page !== 'global';
  }
  renderFilterModuleOptions(state.filters.modules);
}

function applySiteFiltersFromControls() {
  state.filters.search = refs.siteSearchInput?.value ?? '';
  state.filters.status = refs.siteStatusFilter?.value ?? 'all';
  state.filters.profile = state.page === 'global' ? refs.siteProfileFilter?.value ?? 'all' : 'all';
  state.filters.modules = getSelectedFilterModules();
  renderSites();
}

function handleSearchSubmit(event) {
  event.preventDefault();
  state.filters.search = refs.siteSearchInput?.value ?? '';
  closeModalEnhanced('search');
  renderSites();
}

function handleFiltersSubmit(event) {
  event.preventDefault();
  applySiteFiltersFromControls();
  closeModalEnhanced('filters');
}

function resetSiteFilters() {
  state.filters.search = '';
  state.filters.status = 'all';
  state.filters.profile = 'all';
  state.filters.modules = [];
  syncSiteFilterControls();
  renderSites();
}

function handleModalClick(event) {
  const openButton = event.target.closest('[data-modal-open]');
  if (openButton) {
    openModalEnhanced(openButton.dataset.modalOpen);
    return;
  }

  const closeButton = event.target.closest('[data-modal-close]');
  if (closeButton) {
    closeModalEnhanced();
    return;
  }

  if (event.target.classList.contains('modal-shell')) {
    closeModalEnhanced();
  }
}

function handleModalKeydown(event) {
  if (event.key !== 'Escape') {
    return;
  }

  closeModal();
}

function openModal(kind) {
  const modal = getModalByKind(kind);
  if (!modal) {
    return;
  }

  closeModal();
  syncSiteFilterControls();
  modal.hidden = false;
  document.body.classList.add('modal-open');

  const focusTarget = kind === 'search'
    ? refs.siteSearchInput
    : kind === 'site-builder'
      ? refs.nameInput
      : refs.siteStatusFilter;
  window.setTimeout(() => focusTarget?.focus(), 0);
}

function closeModal(kind) {
  const modals = kind ? [getModalByKind(kind)] : [refs.siteBuilderModal, refs.siteSearchModal, refs.siteFiltersModal];
  for (const modal of modals) {
    if (modal) {
      modal.hidden = true;
    }
  }

  if (
    (refs.siteBuilderModal?.hidden ?? true) &&
    (refs.siteSearchModal?.hidden ?? true) &&
    (refs.siteFiltersModal?.hidden ?? true)
  ) {
    document.body.classList.remove('modal-open');
    if (state.pendingDashboardRefresh) {
      state.pendingDashboardRefresh = false;
      void resumeDeferredDashboardRefresh();
    }
  }
}

function getModalByKind(kind) {
  if (kind === 'site-builder') {
    return refs.siteBuilderModal;
  }
  if (kind === 'search') {
    return refs.siteSearchModal;
  }
  if (kind === 'filters') {
    return refs.siteFiltersModal;
  }

  return null;
}

function connectStream() {
  if (!window.EventSource || !shouldLoadDashboard()) {
    return;
  }

  state.eventSource?.close();
  state.eventSource = new EventSource('/api/stream');
  const refresh = () => scheduleRefresh();

  state.eventSource.addEventListener('check-finished', refresh);
  state.eventSource.addEventListener('sites-changed', refresh);
  state.eventSource.addEventListener('user-report', refresh);
  state.eventSource.addEventListener('auth-changed', refresh);
  state.eventSource.addEventListener('engine-error', refresh);
  state.eventSource.onerror = () => {
    state.eventSource?.close();
    setTimeout(connectStream, 5_000);
  };
}

function scheduleRefresh() {
  if (isAnyModalOpenEnhanced()) {
    state.pendingDashboardRefresh = true;
    return;
  }

  clearTimeout(state.refreshTimeout);
  state.refreshTimeout = setTimeout(async () => {
    const redirected = await loadSession();
    if (!redirected && shouldLoadDashboard()) {
      await loadDashboard();
    }
  }, 500);
}

async function resumeDeferredDashboardRefresh() {
  const redirected = await loadSession();
  if (!redirected && shouldLoadDashboard()) {
    await loadDashboard();
  }
}

function applyProfileDefaults(profileId) {
  if (!refs.intervalInput || !refs.timeoutInput || !state.meta) {
    return;
  }

  const profile = state.meta.profiles.find((item) => item.id === profileId) ?? state.meta.profiles[0];
  if (!profile) {
    return;
  }

  refs.intervalInput.value = profile.intervalSec;
  refs.timeoutInput.value = profile.timeoutMs;
  renderModuleOptions(profile.modules);
}

function updateFormAvailability() {
  if (!refs.form || !refs.submitButton) {
    return;
  }

  const enabled = Boolean(state.session);
  const controls = refs.form.querySelectorAll('input, textarea, select, button');
  for (const control of controls) {
    control.disabled = !enabled;
  }

  refs.form.classList.toggle('form-disabled', !enabled);
  refs.submitButton.disabled = !enabled;
}

function getSelectedModules() {
  if (!refs.form) {
    return [];
  }

  return Array.from(refs.form.querySelectorAll('input[name="module"]:checked')).map((input) => input.value);
}

function getSelectedFilterModules() {
  if (!refs.siteFiltersForm) {
    return [];
  }

  return Array.from(refs.siteFiltersForm.querySelectorAll('input[name="site-filter-module"]:checked')).map((input) => input.value);
}

function getBadge(site) {
  if (site.paused) {
    return { kind: 'paused', label: 'Пауза' };
  }

  switch (site.lastState) {
    case 'up':
      return { kind: 'up', label: 'Норма' };
    case 'degraded':
      return { kind: 'degraded', label: 'Деградация' };
    case 'down':
      return { kind: 'down', label: 'Сбой' };
    default:
      return { kind: 'up', label: 'Норма' };
  }
}

function getCrowdHeadline(site) {
  const { downCount, upCount } = getCrowdCounts(site);

  if (downCount === 0 && upCount === 0) {
    return 'Пользовательских сигналов пока нет';
  }

  if (downCount > upCount) {
    return 'Пользователи чаще сообщают о сбоях';
  }

  if (upCount > downCount) {
    return 'Пользователи чаще подтверждают работу';
  }

  return 'Сигналы пользователей разделились поровну';
}

function getCrowdCounts(site) {
  const baseDownCount = Number(site.userDownReports24h ?? 0);
  const baseUpCount = Number(site.userUpReports24h ?? 0);
  const reports = Array.isArray(site.recentUserReports) ? site.recentUserReports : [];
  const cutoffTime = Date.now() - 86_400_000;

  let derivedDownCount = 0;
  let derivedUpCount = 0;

  for (const report of reports) {
    const createdAt = Date.parse(report.createdAt ?? '');
    if (!Number.isFinite(createdAt) || createdAt < cutoffTime) {
      continue;
    }

    if (report.reportType === 'down') {
      derivedDownCount += 1;
      continue;
    }

    if (report.reportType === 'up') {
      derivedUpCount += 1;
    }
  }

  return {
    downCount: Math.max(baseDownCount, derivedDownCount),
    upCount: Math.max(baseUpCount, derivedUpCount)
  };
}

function getProfileLabel(profileId) {
  return state.meta?.profiles.find((profile) => profile.id === profileId)?.label ?? profileId;
}

function getModuleLabel(moduleId) {
  const moduleDefinition = state.meta?.modules.find((item) => item.id === moduleId);
  return getLocalizedModuleMeta(moduleDefinition ?? { id: moduleId, label: moduleId, description: '' }).label;
}

function getLocalizedModuleMeta(moduleDefinition) {
  const fallback = {
    label: moduleDefinition?.label ?? moduleDefinition?.id ?? '',
    description: moduleDefinition?.description ?? ''
  };

  switch (moduleDefinition?.id) {
    case 'availability':
      return {
        label: 'Доступность',
        description: 'Проверяет код ответа и сетевую доступность ресурса.'
      };
    case 'latency':
      return {
        label: 'Задержка',
        description: 'Отслеживает аномалии времени ответа относительно обычного уровня.'
      };
    case 'tls':
      return {
        label: 'TLS',
        description: 'Следит за сроком действия сертификата HTTPS.'
      };
    case 'content':
      return {
        label: 'Контент',
        description: 'Проверяет наличие ожидаемого текстового фрагмента в ответе.'
      };
    default:
      return fallback;
  }
}

function getReportTypeLabel(reportType) {
  return reportType === 'down' ? 'Сбой' : 'Работает';
}

function getDefaultReportMessage(reportType) {
  return reportType === 'down'
    ? 'Пользователь подтвердил, что ресурс недоступен.'
    : 'Пользователь подтвердил, что ресурс снова работает.';
}

function getSelectedProviderLabel() {
  return state.meta?.authProviders.find((provider) => provider.id === state.selectedProvider)?.label ?? state.selectedProvider;
}

function setFormState(isBusy, message, isError = false) {
  if (!refs.submitButton || !refs.formMessage) {
    return;
  }

  refs.submitButton.disabled = isBusy || !state.session;
  refs.formMessage.textContent = message;
  refs.formMessage.style.color = isError ? 'var(--down)' : 'var(--muted)';
}

function setAuthState(isBusy, message, isError = false) {
  if (!refs.authSubmitButton || !refs.authMessage) {
    return;
  }

  refs.authSubmitButton.disabled = isBusy;
  refs.authMessage.textContent = message;
  refs.authMessage.style.color = isError ? 'var(--down)' : 'var(--muted)';
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (state.session?.token) {
    headers.set('x-session-token', state.session.token);
  }

  return fetch(path, {
    ...options,
    headers
  });
}

function initializeTheme() {
  const storedMode = localStorage.getItem(THEME_STORAGE_KEY) || 'auto';
  applyThemeModeEnhanced(storedMode, false);
}

function handleThemeAction(event) {
  const button = event.target.closest('[data-theme-mode]');
  if (!button) {
    return;
  }

  applyThemeModeEnhanced(button.dataset.themeMode, true);
}

function applyThemeMode(mode, persist) {
  const normalizedMode = ['auto', 'light', 'dark'].includes(mode) ? mode : 'auto';
  const resolvedTheme = resolveTheme(normalizedMode);

  state.themeMode = normalizedMode;
  document.documentElement.dataset.themeMode = normalizedMode;
  document.documentElement.dataset.theme = resolvedTheme;

  if (persist) {
    localStorage.setItem(THEME_STORAGE_KEY, normalizedMode);
  }

  updateThemeButtons();
  if (state.dashboard) {
    renderSites();
  }
}

function resolveTheme(mode) {
  if (mode === 'auto') {
    return systemThemeQuery.matches ? 'dark' : 'light';
  }

  return mode;
}

function updateThemeButtons() {
  if (!refs.themeSwitcher) {
    return;
  }

  const buttons = refs.themeSwitcher.querySelectorAll('[data-theme-mode]');
  for (const button of buttons) {
    const isActive = button.dataset.themeMode === state.themeMode;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  }
}

function updateProviderButtons() {
  if (!refs.providerSwitcher) {
    return;
  }

  const buttons = refs.providerSwitcher.querySelectorAll('[data-provider]');
  for (const button of buttons) {
    const isActive = button.dataset.provider === state.selectedProvider;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  }
}

function renderSites() {
  if (!refs.sitesGrid) {
    return;
  }

  const visibleSites = getVisibleSites();
  const visibleIds = new Set(visibleSites.map((site) => String(site.id)));
  if (state.expandedSiteId != null && !visibleIds.has(String(state.expandedSiteId))) {
    state.expandedSiteId = null;
  }

  if (visibleSites.length === 0) {
    refs.sitesGrid.innerHTML = getEmptySitesMarkup();
    renderSitesResultsInfo(0, (state.dashboard?.sites ?? []).length);
    return;
  }

  const expandedSite = state.expandedSiteId == null
    ? null
    : visibleSites.find((site) => String(site.id) === String(state.expandedSiteId)) ?? null;
  const orderedSites = expandedSite
    ? [expandedSite, ...visibleSites.filter((site) => String(site.id) !== String(expandedSite.id))]
    : visibleSites;

  refs.sitesGrid.innerHTML = orderedSites
    .map((site) => {
      const isExpanded = expandedSite != null && String(site.id) === String(expandedSite.id);
      return isExpanded ? renderExpandedSiteCard(site) : renderCollapsedSiteCard(site);
    })
    .join('');

  for (const site of orderedSites) {
    const canvas = refs.sitesGrid.querySelector(`canvas[data-site-id="${site.id}"]`);
    if (canvas) {
      drawSparkline(canvas, site.recentResults);
    }
  }

  syncExpandedCrowdPanels(orderedSites);
  syncExpandedCardHeights();

  renderSitesResultsInfo(visibleSites.length, (state.dashboard?.sites ?? []).length);
}

function syncExpandedCrowdPanels(sites) {
  for (const site of sites) {
    const article = refs.sitesGrid?.querySelector(`.site-card--expanded[data-site-id="${site.id}"]`);
    if (!article) {
      continue;
    }

    const summary = article.querySelector('.crowd-summary');
    if (summary) {
      summary.innerHTML = renderCrowdSummary(site);
    }
  }
}

function syncExpandedCardHeights() {
  const expandedCards = refs.sitesGrid?.querySelectorAll('.site-card--expanded') ?? [];
  const useMeasuredHeight = window.innerWidth > 1160;

  for (const card of expandedCards) {
    if (!useMeasuredHeight) {
      card.style.removeProperty('--expanded-column-height');
      continue;
    }

    const primaryColumn = card.querySelector('.site-expanded-primary');
    if (!primaryColumn) {
      card.style.removeProperty('--expanded-column-height');
      continue;
    }

    const columnHeight = Math.ceil(primaryColumn.getBoundingClientRect().height);
    if (columnHeight > 0) {
      card.style.setProperty('--expanded-column-height', `${columnHeight}px`);
    }
  }
}

function renderCollapsedSiteCard(site) {
  const badge = getBadge(site);

  return `
    <article class="card site-card site-card--collapsed state-${badge.kind}" data-site-id="${site.id}">
      <button
        type="button"
        class="site-tile-button"
        data-site-toggle="${site.id}"
        aria-expanded="false"
        aria-label="Open site details for ${escapeAttribute(site.name)}"
      >
        <div class="site-tile-top">
          <div class="site-tile-brand">
            ${renderSiteLogo(site)}
            <span class="site-tile-name">${escapeHtml(site.name)}</span>
          </div>
          <span class="site-tile-status site-tile-status--${badge.kind}" aria-hidden="true"></span>
        </div>
        <canvas class="sparkline sparkline--tile" width="320" height="72" data-site-id="${site.id}"></canvas>
      </button>
    </article>
  `;
}

function renderExpandedSiteCardLegacy(site) {
  const latest = site.recentResults[0] ?? null;
  const badge = getBadge(site);

  return `
    <article class="card site-card site-card--expanded state-${badge.kind}" data-site-id="${site.id}">
      <header class="site-expanded-header">
        <div class="site-expanded-main">
          <div class="site-expanded-title-row">
            <div class="site-expanded-heading">
              <span class="status-badge ${badge.kind}">${escapeHtml(badge.label)}</span>
              <span class="site-expanded-title-wrap">
                <strong>${escapeHtml(site.name)}</strong>
                <a class="site-url" href="${escapeAttribute(site.url)}" target="_blank" rel="noreferrer">${escapeHtml(site.url)}</a>
              </span>
            </div>
            <div class="site-actions site-actions--inline">
              ${renderSiteActions(site)}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="site-close-button"
          data-site-toggle="${site.id}"
          aria-expanded="true"
          aria-label="Close site details for ${escapeAttribute(site.name)}"
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>

      <div class="metric-row metric-row--expanded">
        <div class="metric">
          <span>24ч доступность</span>
          <strong>${formatPercent(site.availability24h)}</strong>
        </div>
        <div class="metric">
          <span>Последний отклик</span>
          <strong>${formatDuration(site.lastTotalMs)}</strong>
        </div>
        <div class="metric">
          <span>Адаптивный интервал</span>
          <strong>${site.adaptiveIntervalSec ? `${site.adaptiveIntervalSec} сек` : '—'}</strong>
        </div>
        <div class="metric">
          <span>Аномалия</span>
          <strong>${site.lastAnomalyScore == null ? '—' : site.lastAnomalyScore.toFixed(2)}</strong>
        </div>
      </div>

      <canvas class="sparkline" width="640" height="84" data-site-id="${site.id}"></canvas>

      ${renderPhases(latest)}
      ${renderAIInsight(site.aiInsight)}

      <p class="issue-box">${escapeHtml(site.lastIssue || 'Критических замечаний нет. Ресурс находится под наблюдением.')}</p>

      <div class="crowd-panel">
        <div class="crowd-summary">
          <span class="crowd-pill down">Сбоев 24ч: ${site.userDownReports24h ?? 0}</span>
          <span class="crowd-pill up">Подтверждений работы 24ч: ${site.userUpReports24h ?? 0}</span>
          <span class="crowd-pill neutral">${escapeHtml(getCrowdHeadline(site))}</span>
        </div>
        <div class="crowd-actions">
          <button class="secondary-button" data-action="report-down" data-site-id="${site.id}">Сообщить: не работает</button>
          <button class="secondary-button" data-action="report-up" data-site-id="${site.id}">Сообщить: работает</button>
        </div>
        ${renderUserReports(site.recentUserReports)}
      </div>

      <div class="chip-row">
        <span class="profile-chip">${escapeHtml(getProfileLabel(site.profile))}</span>
        <span class="profile-chip">${site.isPublic ? 'Public' : 'Personal'}</span>
        ${site.modules.map((moduleId) => `<span class="module-chip">${escapeHtml(getModuleLabel(moduleId))}</span>`).join('')}
      </div>

      <footer class="site-footer muted">
        <span>Последняя проверка: ${formatDate(site.lastCheckedAt)}</span>
        <span>Следующая проверка: ${formatDate(site.nextCheckAt)}</span>
      </footer>
    </article>
  `;
}

function toggleExpandedSite(siteId) {
  if (!siteId) {
    return;
  }

  state.expandedSiteId = String(state.expandedSiteId) === String(siteId) ? null : String(siteId);
  renderSites();
}

function getSiteFaviconUrl(site) {
  try {
    const url = new URL(site.url);
    return new URL('/favicon.ico', url.origin).href;
  } catch {
    return '';
  }
}

function getSiteMonogram(site) {
  const source = String(site.name || site.url || '?').trim();
  return source.charAt(0).toUpperCase() || '?';
}

function renderSiteLogo(site, variantClass = '') {
  const monogram = getSiteMonogram(site);
  const faviconUrl = getSiteFaviconUrl(site);
  const logoClass = variantClass ? `site-logo ${variantClass}` : 'site-logo';
  const faviconState = ensureFaviconState(faviconUrl);
  const faviconKey = getFaviconKey(faviconUrl);
  const isLoaded = faviconState === 'loaded';

  return `
    <div class="${logoClass}" data-favicon-key="${escapeAttribute(faviconKey)}" data-ready="${isLoaded ? 'true' : 'false'}">
      ${isLoaded ? `<span class="site-logo-image-shell" style="background-image:url('${escapeAttribute(faviconUrl)}')"></span>` : ''}
      <span class="site-logo-fallback">${escapeHtml(monogram)}</span>
    </div>
  `;
}

function ensureFaviconState(faviconUrl) {
  if (!faviconUrl) {
    return 'missing';
  }

  const cached = faviconCache.get(faviconUrl);
  if (cached) {
    return cached;
  }

  faviconCache.set(faviconUrl, 'loading');

  const image = new Image();
  image.referrerPolicy = 'no-referrer';
  image.onload = () => {
    faviconCache.set(faviconUrl, 'loaded');
    syncRenderedSiteLogos(faviconUrl);
  };
  image.onerror = () => {
    faviconCache.set(faviconUrl, 'error');
    syncRenderedSiteLogos(faviconUrl);
  };
  image.src = faviconUrl;

  return 'loading';
}

function getFaviconKey(faviconUrl) {
  return faviconUrl ? encodeURIComponent(faviconUrl) : '';
}

function syncRenderedSiteLogos(faviconUrl) {
  if (!refs.sitesGrid || !faviconUrl) {
    return;
  }

  const state = faviconCache.get(faviconUrl);
  const faviconKey = getFaviconKey(faviconUrl);
  const logos = refs.sitesGrid.querySelectorAll(`.site-logo[data-favicon-key="${faviconKey}"]`);

  for (const logo of logos) {
    const existingShell = logo.querySelector('.site-logo-image-shell');

    if (state === 'loaded') {
      logo.dataset.ready = 'true';
      if (!existingShell) {
        const shell = document.createElement('span');
        shell.className = 'site-logo-image-shell';
        shell.style.backgroundImage = `url("${faviconUrl}")`;
        logo.insertBefore(shell, logo.firstChild);
      }
      continue;
    }

    logo.dataset.ready = 'false';
    existingShell?.remove();
  }
}

function renderExpandedSiteCardArchive(site) {
  const latest = site.recentResults[0] ?? null;
  const badge = getBadge(site);

  return `
    <article class="card site-card site-card--expanded state-${badge.kind}" data-site-id="${site.id}">
      <header class="site-expanded-header">
        <div class="site-expanded-main">
          <div class="site-expanded-heading">
            <span class="status-badge ${badge.kind}">${escapeHtml(badge.label)}</span>
            <span class="site-expanded-title-wrap">
              <strong>${escapeHtml(site.name)}</strong>
              <a class="site-url" href="${escapeAttribute(site.url)}" target="_blank" rel="noreferrer">${escapeHtml(site.url)}</a>
            </span>
          </div>
        </div>
        <div class="site-expanded-tools">
          <div class="site-actions">
            ${renderSiteActions(site)}
          </div>
          <button
            type="button"
            class="site-close-button"
            data-site-toggle="${site.id}"
            aria-expanded="true"
            aria-label="Close site details for ${escapeAttribute(site.name)}"
          >
            <span aria-hidden="true">&times;</span>
          </button>
        </div>
      </header>

      <div class="site-expanded-shell">
        <section class="site-expanded-primary">
          <div class="metric-row metric-row--expanded">
            <div class="metric">
              <span>24ч доступность</span>
              <strong>${formatPercent(site.availability24h)}</strong>
            </div>
            <div class="metric">
              <span>Последний отклик</span>
              <strong>${formatDuration(site.lastTotalMs)}</strong>
            </div>
            <div class="metric">
              <span>Интервал</span>
              <strong>${site.adaptiveIntervalSec ? `${site.adaptiveIntervalSec} сек` : '—'}</strong>
            </div>
            <div class="metric">
              <span>Аномалия</span>
              <strong>${site.lastAnomalyScore == null ? '—' : site.lastAnomalyScore.toFixed(2)}</strong>
            </div>
          </div>

          <canvas class="sparkline" width="640" height="84" data-site-id="${site.id}"></canvas>

          <div class="site-expanded-meta">
            <div class="chip-row">
              <span class="profile-chip">${escapeHtml(getProfileLabel(site.profile))}</span>
              <span class="profile-chip">${site.isPublic ? 'Public' : 'Personal'}</span>
              ${site.modules.map((moduleId) => `<span class="module-chip">${escapeHtml(getModuleLabel(moduleId))}</span>`).join('')}
            </div>
            <footer class="site-footer site-footer--compact muted">
              <span>Последняя проверка: ${formatDate(site.lastCheckedAt)}</span>
              <span>Следующая проверка: ${formatDate(site.nextCheckAt)}</span>
            </footer>
          </div>
        </section>

        <section class="site-expanded-secondary">
          ${renderAIInsight(site.aiInsight)}
          <p class="issue-box">${escapeHtml(site.lastIssue || 'Критических замечаний нет. Ресурс находится под наблюдением.')}</p>
          ${renderPhases(latest)}
        </section>
      </div>

      <div class="crowd-panel crowd-panel--expanded">
        <div class="crowd-summary">
          <span class="crowd-pill down">Сбоев 24ч: ${site.userDownReports24h ?? 0}</span>
          <span class="crowd-pill up">Подтверждений работы 24ч: ${site.userUpReports24h ?? 0}</span>
          <span class="crowd-pill neutral">${escapeHtml(getCrowdHeadline(site))}</span>
        </div>
        <div class="crowd-actions">
          <button class="secondary-button" data-action="report-down" data-site-id="${site.id}">Сообщить: не работает</button>
          <button class="secondary-button" data-action="report-up" data-site-id="${site.id}">Сообщить: работает</button>
        </div>
        ${renderUserReports(site.recentUserReports)}
      </div>
    </article>
  `;
}

function renderExpandedSiteCard(site) {
  const latest = site.recentResults[0] ?? null;
  const badge = getBadge(site);

  return `
    <article class="card site-card site-card--expanded state-${badge.kind}" data-site-id="${site.id}">
      <header class="site-expanded-header">
        <div class="site-expanded-main">
          <div class="site-expanded-title-row">
            <div class="site-expanded-heading">
              <span class="status-badge ${badge.kind}">${escapeHtml(badge.label)}</span>
              ${renderSiteLogo(site, 'site-logo--header')}
              <span class="site-expanded-title-wrap">
                <strong>${escapeHtml(site.name)}</strong>
                <a class="site-url" href="${escapeAttribute(site.url)}" target="_blank" rel="noreferrer">${escapeHtml(site.url)}</a>
              </span>
            </div>
            <div class="site-actions site-actions--inline">
              ${renderSiteActions(site)}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="site-close-button"
          data-site-toggle="${site.id}"
          aria-expanded="true"
          aria-label="Close site details for ${escapeAttribute(site.name)}"
        >
          <span aria-hidden="true">&times;</span>
        </button>
      </header>

      <div class="site-expanded-shell">
        <section class="site-expanded-primary">
          <div class="metric-row metric-row--expanded">
            <div class="metric">
              <span>24ч доступность</span>
              <strong>${formatPercent(site.availability24h)}</strong>
            </div>
            <div class="metric">
              <span>Последний отклик</span>
              <strong>${formatDuration(site.lastTotalMs)}</strong>
            </div>
            <div class="metric">
              <span>Интервал</span>
              <strong>${site.adaptiveIntervalSec ? `${site.adaptiveIntervalSec} сек` : '—'}</strong>
            </div>
            <div class="metric">
              <span>Аномалия</span>
              <strong>${site.lastAnomalyScore == null ? '—' : site.lastAnomalyScore.toFixed(2)}</strong>
            </div>
          </div>

          <canvas class="sparkline" width="640" height="84" data-site-id="${site.id}"></canvas>

          <div class="site-expanded-meta">
            <div class="chip-row">
              <span class="profile-chip">${escapeHtml(getProfileLabel(site.profile))}</span>
              <span class="profile-chip">${site.isPublic ? 'Public' : 'Personal'}</span>
              ${site.modules.map((moduleId) => `<span class="module-chip">${escapeHtml(getModuleLabel(moduleId))}</span>`).join('')}
            </div>
            <footer class="site-footer site-footer--compact muted">
              <span>Последняя проверка: ${formatDate(site.lastCheckedAt)}</span>
              <span>Следующая проверка: ${formatDate(site.nextCheckAt)}</span>
            </footer>
            <div class="site-expanded-phases">
              ${renderPhases(latest)}
            </div>
          </div>
        </section>

        <section class="site-expanded-secondary">
          ${renderAIInsight(site.aiInsight)}
          <p class="issue-box">${escapeHtml(site.lastIssue || 'Критических замечаний нет. Ресурс находится под наблюдением.')}</p>
        </section>
      </div>

      <div class="crowd-panel crowd-panel--expanded">
        <div class="crowd-summary">
          ${renderCrowdSummary(site)}
        </div>
        <div class="crowd-actions">
          <button class="secondary-button" data-action="report-down" data-site-id="${site.id}">Сообщить: не работает</button>
          <button class="secondary-button" data-action="report-up" data-site-id="${site.id}">Сообщить: работает</button>
        </div>
        ${renderUserReports(site.recentUserReports)}
      </div>
    </article>
  `;
}

function scrollToSection(sectionId) {
  const section = document.getElementById(sectionId);
  if (!section) {
    return;
  }

  section.scrollIntoView({
    behavior: 'smooth',
    block: 'start'
  });
}

function drawSparkline(canvas, results) {
  const context = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const plotted = results
    .slice()
    .reverse()
    .filter((result) => result.totalMs != null);
  const values = plotted.map((result) => result.totalMs);
  const palette = getChartPalette();

  context.clearRect(0, 0, width, height);

  if (values.length === 0) {
    context.fillStyle = palette.text;
    context.font = '14px Bahnschrift';
    context.fillText('Нет данных', 16, 42);
    return;
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = 12;
  const plotWidth = width - padding * 2;
  const plotHeight = height - padding * 2;
  const spread = Math.max(1, max - min);

  context.strokeStyle = palette.grid;
  context.lineWidth = 1;
  for (let step = 0; step < 3; step += 1) {
    const y = padding + (plotHeight / 2) * step;
    context.beginPath();
    context.moveTo(padding, y);
    context.lineTo(width - padding, y);
    context.stroke();
  }

  context.beginPath();
  plotted.forEach((result, index) => {
    const x = padding + (plotWidth / Math.max(1, plotted.length - 1)) * index;
    const y = height - padding - ((result.totalMs - min) / spread) * plotHeight;
    if (index === 0) {
      context.moveTo(x, y);
    } else {
      context.lineTo(x, y);
    }
  });
  context.strokeStyle = palette.line;
  context.lineWidth = 3;
  context.stroke();

  plotted.forEach((result, index) => {
    const x = padding + (plotWidth / Math.max(1, plotted.length - 1)) * index;
    const y = height - padding - ((result.totalMs - min) / spread) * plotHeight;
    context.beginPath();
    context.arc(x, y, 3.6, 0, Math.PI * 2);
    context.fillStyle = result.state === 'down' ? '#c43f32' : result.state === 'degraded' ? '#c87f14' : '#1f8a5a';
    context.fill();
  });
}

function getChartPalette() {
  const styles = getComputedStyle(document.documentElement);
  return {
    grid: styles.getPropertyValue('--chart-grid').trim(),
    line: styles.getPropertyValue('--chart-line').trim(),
    text: styles.getPropertyValue('--chart-text').trim()
  };
}

function formatDuration(value) {
  if (value == null) {
    return '—';
  }

  return `${Math.round(value)} мс`;
}

function formatPercent(value) {
  if (value == null) {
    return '—';
  }

  return `${Number(value).toFixed(1)}%`;
}

function formatDate(value) {
  if (!value) {
    return '—';
  }

  return formatDateTime.format(new Date(value));
}

function getProfileNickname(user) {
  const source = String(user?.email ?? '').trim();
  if (!source.includes('@')) {
    return user?.name ?? 'user';
  }

  return source.split('@')[0] || user?.name || 'user';
}

function formatProfileAuthMethod(provider) {
  const normalized = String(provider ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'password' || normalized === 'direct') {
    return 'Email и пароль';
  }

  if (normalized === 'google') {
    return 'Google';
  }

  if (normalized === 'yandex') {
    return 'Yandex';
  }

  return provider;
}

function isAnyModalOpen() {
  return [refs.siteBuilderModal, refs.siteSearchModal, refs.siteFiltersModal].some((modal) => modal && !modal.hidden);
}

function syncNavigation() {
  const cabinetHref = state.session ? '/cabinet.html' : `/auth.html?next=${encodeURIComponent('/cabinet.html')}`;
  const profileHref = state.session ? '/profile.html' : `/auth.html?next=${encodeURIComponent('/profile.html')}`;
  const avatarSource = state.session?.user ? getProfileNicknameEnhanced(state.session.user) || state.session.user.name : '';
  const avatarLabel = avatarSource.trim().charAt(0).toUpperCase() || 'П';

  for (const link of refs.cabinetLinks) {
    link.href = cabinetHref;
  }

  for (const link of refs.profileLinks) {
    link.href = profileHref;
  }

  const hideHeaderCabinetLink = state.page === 'global' && Boolean(state.session);
  for (const link of refs.headerCabinetLinks) {
    link.hidden = hideHeaderCabinetLink;
  }

  for (const avatar of refs.profileAvatars) {
    avatar.textContent = avatarLabel;
  }
}

function renderAuthPanelLegacyEnhanced() {
  if (!refs.authPanelTitle || !refs.authPanelNote || !refs.authSubmitButton) {
    return;
  }

  const user = state.session?.user ?? null;
  const providerLabel = getSelectedProviderLabel();

  if (state.page === 'profile' && user) {
    refs.authPanelTitle.textContent = 'Настройки профиля';
    refs.authPanelNote.textContent = 'Никнейм, имя и email для вашего профиля.';
    if (refs.authNicknameInput) {
      refs.authNicknameInput.required = false;
    }
    if (refs.authNameInput) {
      refs.authNameInput.required = false;
    }
    refs.authSubmitButton.textContent = 'Сохранить профиль';
    return;
  }

  if (state.authMode === 'register') {
    refs.authPanelTitle.textContent = 'Регистрация';
    refs.authPanelNote.textContent = 'Создание нового профиля.';
    if (refs.authNameInput) {
      refs.authNameInput.required = true;
    }
    refs.authSubmitButton.textContent = `Создать профиль через ${providerLabel}`;
    return;
  }

  refs.authPanelTitle.textContent = 'Авторизация';
  refs.authPanelNote.textContent = 'Вход в личный кабинет.';
  if (refs.authNameInput) {
    refs.authNameInput.required = false;
  }
  refs.authSubmitButton.textContent = `Войти через ${providerLabel}`;
}

renderAuthPanelEnhanced = function renderAuthPanelEnhancedOverride() {
  if (!refs.authPanelTitle || !refs.authPanelNote || !refs.authSubmitButton) {
    return;
  }

  const user = state.session?.user ?? null;
  if (state.page === 'profile' && user) {
    refs.authPanelTitle.textContent = 'Настройки профиля';
    refs.authPanelNote.textContent = 'Никнейм, имя и email для вашего профиля.';
    if (refs.authNicknameInput) {
      refs.authNicknameInput.required = false;
    }
    if (refs.authNameInput) {
      refs.authNameInput.required = false;
    }
    refs.authSubmitButton.textContent = 'Сохранить профиль';
    return;
  }

  if (state.authMode === 'register') {
    refs.authPanelTitle.textContent = 'Регистрация';
    refs.authPanelNote.textContent = isOauthProvider
      ? `После нажатия откроется ${providerLabel} для авторизации.`
      : 'Создание нового профиля.';
    if (refs.authNameInput) {
      refs.authNameInput.required = !isOauthProvider;
    }
    refs.authSubmitButton.textContent = isOauthProvider
      ? `Продолжить через ${providerLabel}`
      : `Создать профиль через ${providerLabel}`;
    return;
  }

  refs.authPanelTitle.textContent = 'Авторизация';
  refs.authPanelNote.textContent = isOauthProvider
    ? `После нажатия откроется ${providerLabel} для подтверждения входа.`
    : 'Вход в личный кабинет.';
  if (refs.authNameInput) {
    refs.authNameInput.required = false;
  }
  refs.authSubmitButton.textContent = isOauthProvider
    ? `Продолжить через ${providerLabel}`
    : `Войти через ${providerLabel}`;
};

function renderProfileIdentityLegacy() {
  if (!refs.profileIdentity) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.profileIdentity.innerHTML = '';
    return;
  }

  const nickname = getProfileNicknameEnhanced(user);
  const system = state.profileSystem;
  const userInfoItems = [
    ['Никнейм', nickname],
    ['Имя', user.name || 'Не указано'],
    ['Почта', user.email],
    ['Способ входа', formatProfileAuthMethod(user.provider)],
    ['Статус', 'Активен'],
    ['Последний вход', formatDate(user.lastLoginAt)]
  ];
  const networkInfoItems = [
    ['Внешний IP', system?.externalIp || 'Определяется'],
    ['Внутренний IP', system?.internalIp || 'Не определен'],
    ['Сетевой адаптер', system?.adapter || 'Не определен'],
    ['Имя устройства', system?.hostname || 'Не определено'],
    ['Интернет-провайдер', system?.networkProvider || 'Определяется']
  ];

  refs.profileIdentity.innerHTML = `
    <article class="profile-identity-card profile-identity-card--wide">
      <div class="profile-identity-head">
        <div class="profile-identity-mark">${escapeHtml((nickname || user.name || 'U').charAt(0).toUpperCase())}</div>
        <div class="profile-identity-copy">
          <strong>${escapeHtml(nickname)}</strong>
          <p>${escapeHtml(user.name || 'Без имени')}</p>
        </div>
        <button type="button" class="secondary-button" data-modal-open="profile-editor">Редактировать</button>
      </div>

      <div class="profile-detail-panels">
        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Пользователь</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(userInfoItems)}
          </div>
        </section>

        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Настройки сети</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(networkInfoItems)}
          </div>
        </section>
      </div>
    </article>
  `;
}

function handleModalKeydownEnhanced(event) {
  if (event.key !== 'Escape') {
    return;
  }

  closeThemeDropdowns();
  closeModalEnhanced();
}

function openModalEnhanced(kind) {
  const modal = getModalByKindEnhanced(kind);
  if (!modal) {
    return;
  }

  closeThemeDropdowns();
  closeModalEnhanced();
  syncSiteFilterControls();
  if (kind === 'profile-editor') {
    syncAuthFormFields();
    setAuthState(false, '');
  }
  modal.hidden = false;
  document.body.classList.add('modal-open');

  const focusTarget =
    kind === 'search'
      ? refs.siteSearchInput
      : kind === 'site-builder'
        ? refs.nameInput
        : kind === 'profile-editor'
          ? refs.authNicknameInput ?? refs.authNameInput
          : kind === 'logout-confirm'
            ? refs.logoutButton
          : refs.siteStatusFilter;
  window.setTimeout(() => focusTarget?.focus(), 0);
}

function closeModalEnhanced(kind) {
  const modals = kind
    ? [getModalByKindEnhanced(kind)]
    : [refs.siteBuilderModal, refs.profileEditorModal, refs.logoutConfirmModal, refs.siteSearchModal, refs.siteFiltersModal];

  for (const modal of modals) {
    if (modal) {
      modal.hidden = true;
    }
  }

  if (
    (refs.siteBuilderModal?.hidden ?? true) &&
    (refs.profileEditorModal?.hidden ?? true) &&
    (refs.logoutConfirmModal?.hidden ?? true) &&
    (refs.siteSearchModal?.hidden ?? true) &&
    (refs.siteFiltersModal?.hidden ?? true)
  ) {
    document.body.classList.remove('modal-open');
    if (state.pendingDashboardRefresh) {
      state.pendingDashboardRefresh = false;
      void resumeDeferredDashboardRefresh();
    }
  }
}

function getModalByKindEnhanced(kind) {
  if (kind === 'site-builder') {
    return refs.siteBuilderModal;
  }
  if (kind === 'profile-editor') {
    return refs.profileEditorModal;
  }
  if (kind === 'logout-confirm') {
    return refs.logoutConfirmModal;
  }
  if (kind === 'search') {
    return refs.siteSearchModal;
  }
  if (kind === 'filters') {
    return refs.siteFiltersModal;
  }

  return null;
}

function handleThemeDropdownClick(event) {
  const toggle = event.target.closest('[data-theme-toggle]');
  if (toggle) {
    const dropdown = toggle.closest('[data-theme-dropdown]');
    const shouldOpen = !dropdown?.classList.contains('is-open');
    closeThemeDropdowns();
    if (dropdown && shouldOpen) {
      setThemeDropdownOpen(dropdown, true);
    }
    return;
  }

  const option = event.target.closest('.theme-dropdown-option[data-theme-mode]');
  if (option) {
    applyThemeModeEnhanced(option.dataset.themeMode, true);
    closeThemeDropdowns();
    return;
  }

  if (!event.target.closest('[data-theme-dropdown]')) {
    closeThemeDropdowns();
  }
}

function applyThemeModeEnhanced(mode, persist) {
  const normalizedMode = ['auto', 'light', 'dark'].includes(mode) ? mode : 'auto';
  const resolvedTheme = resolveTheme(normalizedMode);

  state.themeMode = normalizedMode;
  document.documentElement.dataset.themeMode = normalizedMode;
  document.documentElement.dataset.theme = resolvedTheme;

  if (persist) {
    localStorage.setItem(THEME_STORAGE_KEY, normalizedMode);
  }

  updateThemeButtonsEnhanced();
  if (state.dashboard) {
    renderSites();
  }
}

function updateThemeButtonsEnhanced() {
  updateThemeDropdowns();
}

function updateThemeDropdowns() {
  const currentLabel = getThemeModeLabel(state.themeMode);
  for (const label of refs.themeCurrentLabels) {
    label.textContent = currentLabel;
  }

  for (const dropdown of refs.themeDropdowns) {
    const options = dropdown.querySelectorAll('.theme-dropdown-option[data-theme-mode]');
    for (const option of options) {
      const isActive = option.dataset.themeMode === state.themeMode;
      option.classList.toggle('is-active', isActive);
      option.setAttribute('aria-pressed', String(isActive));
    }
  }
}

function closeThemeDropdowns() {
  for (const dropdown of refs.themeDropdowns) {
    setThemeDropdownOpen(dropdown, false);
  }
}

function setThemeDropdownOpen(dropdown, isOpen) {
  if (!dropdown) {
    return;
  }

  dropdown.classList.toggle('is-open', isOpen);
  const button = dropdown.querySelector('[data-theme-toggle]');
  const menu = dropdown.querySelector('[data-theme-menu]');
  if (button) {
    button.setAttribute('aria-expanded', String(isOpen));
  }
  if (menu) {
    menu.hidden = !isOpen;
  }
}

function getProfileNicknameEnhanced(user) {
  const explicitNickname = String(user?.nickname ?? '').trim();
  if (explicitNickname) {
    return explicitNickname;
  }

  const source = String(user?.email ?? '').trim();
  if (!source.includes('@')) {
    return user?.name ?? 'user';
  }

  return source.split('@')[0] || user?.name || 'user';
}

function getThemeModeLabel(mode) {
  if (mode === 'light') {
    return 'Светлая';
  }

  if (mode === 'dark') {
    return 'Тёмная';
  }

  return 'Авто';
}

function renderProfileIdentityV2Old() {
  if (!refs.profileIdentity) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.profileIdentity.innerHTML = '';
    return;
  }

  const nickname = getProfileNicknameEnhanced(user);
  const system = state.profileSystem;
  const userInfoItems = [
    ['Никнейм', nickname],
    ['Имя', user.name || 'Не указано'],
    ['Почта', user.email],
    ['Способ входа', formatProfileAuthMethod(user.provider)],
    ['Статус', 'Активен'],
    ['Последний вход', formatDate(user.lastLoginAt)]
  ];
  const networkInfoItems = [
    ['Внешний IP', system?.externalIp || 'Определяется'],
    ['Внутренний IP', system?.internalIp || 'Не определен'],
    ['Сетевой адаптер', system?.adapter || 'Не определен'],
    ['Имя устройства', system?.hostname || 'Не определено'],
    ['Интернет-провайдер', system?.networkProvider || 'Определяется']
  ];
  const heroPills = [
    formatProfileAuthMethod(user.provider),
    'Активен',
    system?.networkProvider || system?.hostname || 'Adaptive Web Monitor'
  ].filter(Boolean);

  refs.profileIdentity.innerHTML = `
    <article class="profile-identity-card profile-identity-card--wide">
      <div class="profile-identity-head">
        <div class="profile-identity-main">
          <div class="profile-identity-mark">${escapeHtml((nickname || user.name || 'U').charAt(0).toUpperCase())}</div>
          <div class="profile-identity-copy">
            <p class="eyebrow">Информация</p>
            <strong>${escapeHtml(nickname)}</strong>
            <p>${escapeHtml(user.name || 'Без имени')}</p>
            <code class="profile-identity-email">${escapeHtml('Активен')}</code>
          </div>
        </div>
        <div class="profile-identity-actions">
          <div class="profile-identity-meta">
            ${heroPills
              .map((value, index) => {
                const modifier = index === 1 ? ' profile-identity-pill--accent' : '';
                return `<span class="profile-identity-pill${modifier}">${escapeHtml(value)}</span>`;
              })
              .join('')}
          </div>
          <button type="button" class="secondary-button" data-modal-open="profile-editor">Редактировать</button>
        </div>
      </div>

      <div class="profile-detail-panels">
        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Пользователь</p>
            <h3>Информация о пользователе</h3>
            <p>Базовые данные аккаунта, вход и статус.</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(userInfoItems)}
          </div>
        </section>

        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Сеть</p>
            <h3>Сетевые данные</h3>
            <p>Устройство, адаптеры и внешний контур подключения.</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(networkInfoItems)}
          </div>
        </section>
      </div>
    </article>
  `;
}

function renderProfileIdentityEnhanced() {
  if (!refs.profileIdentity) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.profileIdentity.innerHTML = '';
    return;
  }

  const nickname = getProfileNicknameEnhanced(user);
  const system = state.profileSystem;
  const userInfoItems = [
    ['Никнейм', nickname],
    ['Имя', user.name || 'Не указано'],
    ['Почта', user.email],
    ['Способ входа', formatProfileAuthMethod(user.provider)],
    ['Статус', 'Активен'],
    ['Последний вход', formatDate(user.lastLoginAt)]
  ];
  const networkInfoItems = [
    ['Внешний IP', system?.externalIp || 'Определяется'],
    ['Внутренний IP', system?.internalIp || 'Не определен'],
    ['Сетевой адаптер', system?.adapter || 'Не определен'],
    ['Имя устройства', system?.hostname || 'Не определено'],
    ['Интернет-провайдер', system?.networkProvider || 'Определяется']
  ];
  const heroPills = [
    formatProfileAuthMethod(user.provider),
    'Активен',
    system?.networkProvider || system?.hostname || 'Adaptive Web Monitor'
  ].filter(Boolean);

  refs.profileIdentity.innerHTML = `
    <article class="profile-identity-card profile-identity-card--wide">
      <div class="profile-identity-head">
        <div class="profile-identity-main">
          <div class="profile-identity-mark">${escapeHtml((nickname || user.name || 'U').charAt(0).toUpperCase())}</div>
          <div class="profile-identity-copy">
            <p class="eyebrow">Информация</p>
            <strong>${escapeHtml(nickname)}</strong>
            <p>${escapeHtml(user.name || 'Без имени')}</p>
            <code class="profile-identity-email">${escapeHtml('Активен')}</code>
          </div>
        </div>
        <div class="profile-identity-actions">
          <div class="profile-identity-meta">
            ${heroPills
              .map((value, index) => {
                const modifier = index === 1 ? ' profile-identity-pill--accent' : '';
                return `<span class="profile-identity-pill${modifier}">${escapeHtml(value)}</span>`;
              })
              .join('')}
          </div>
          <div class="profile-identity-buttons">
            <button type="button" class="secondary-button" data-modal-open="profile-editor">Редактировать</button>
            <button type="button" class="danger-button" data-modal-open="logout-confirm">Выйти</button>
          </div>
        </div>
      </div>

      <div class="profile-detail-panels">
        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Пользователь</p>
            <h3>Информация о пользователе</h3>
            <p>Базовые данные аккаунта, вход и статус.</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(userInfoItems)}
          </div>
        </section>

        <section class="profile-detail-panel">
          <div class="profile-detail-panel__head">
            <p class="eyebrow">Сеть</p>
            <h3>Сетевые данные</h3>
            <p>Устройство, адаптеры и внешний контур подключения.</p>
          </div>
          <div class="profile-info-grid">
            ${renderProfileInfoItems(networkInfoItems)}
          </div>
        </section>
      </div>
    </article>
  `;
}

function renderProfileInfoItems(items) {
  return items
    .map(
      ([label, value]) => `
        <div class="profile-info-item">
          <span>${escapeHtml(label)}</span>
          <strong>${escapeHtml(value)}</strong>
        </div>
      `
    )
    .join('');
}

function setProfileFeedback(message) {
  if (!refs.profileFeedback) {
    return;
  }

  refs.profileFeedback.textContent = message;
}

function isAnyModalOpenEnhanced() {
  return [refs.siteBuilderModal, refs.profileEditorModal, refs.logoutConfirmModal, refs.siteSearchModal, refs.siteFiltersModal].some(
    (modal) => modal && !modal.hidden
  );
}

function renderAuthState() {
  if (!refs.authStatus) {
    return;
  }

  const user = state.session?.user ?? null;
  if (!user) {
    refs.authStatus.innerHTML = `
      <h3>Гость</h3>
      <p class="muted">Войдите по логину или почте и паролю, либо используйте Google или GitHub.</p>
    `;
    if (refs.logoutButton) {
      refs.logoutButton.hidden = true;
    }
    return;
  }

  refs.authStatus.innerHTML = `
    <h3>${escapeHtml(user.name)}</h3>
    <p class="muted">${escapeHtml(user.email)} • ${escapeHtml(formatProfileAuthMethod(user.provider))}</p>
    <div class="account-stats">
      <div class="stat-chip">
        <span>Сайтов в ЛК</span>
        <strong>${escapeHtml(String(user.siteCount ?? 0))}</strong>
      </div>
      <div class="stat-chip">
        <span>Последний вход</span>
        <strong>${escapeHtml(formatDate(user.lastLoginAt))}</strong>
      </div>
    </div>
  `;

  if (refs.logoutButton) {
    refs.logoutButton.hidden = false;
  }
}

function renderAuthPanelEnhanced() {
  if (!refs.authPanelTitle || !refs.authPanelNote || !refs.authSubmitButton) {
    return;
  }

  const user = state.session?.user ?? null;
  if (state.page === 'profile' && user) {
    refs.authPanelTitle.textContent = 'Настройки профиля';
    refs.authPanelNote.textContent = 'Никнейм, имя и email для вашего профиля.';
    if (refs.authNicknameInput) {
      refs.authNicknameInput.required = false;
    }
    if (refs.authNameInput) {
      refs.authNameInput.required = false;
    }
    refs.authSubmitButton.textContent = 'Сохранить профиль';
    return;
  }

  if (state.authMode === 'register') {
    refs.authPanelTitle.textContent = 'Регистрация';
    refs.authPanelNote.textContent = 'Прямое создание нового профиля с подтверждением пароля.';
    if (refs.authNicknameInput) {
      refs.authNicknameInput.required = true;
    }
    if (refs.authNameInput) {
      refs.authNameInput.required = true;
    }
    refs.authSubmitButton.textContent = 'Создать профиль';
    return;
  }

  refs.authPanelTitle.textContent = 'Авторизация';
  refs.authPanelNote.textContent = 'Вход по логину или почте и паролю. Ниже доступны Google и GitHub.';
  refs.authSubmitButton.textContent = 'Войти';
}

handleAuthSubmit = async function handleAuthSubmitOverride(event) {
  event.preventDefault();

  const isProfileUpdate = state.page === 'profile' && Boolean(state.session);
  const isRegisterFlow = !isProfileUpdate && state.authMode === 'register';

  if (isRegisterFlow) {
    const password = refs.authPasswordInput?.value ?? '';
    const confirmPassword = refs.authConfirmPasswordInput?.value ?? '';
    if (password !== confirmPassword) {
      setAuthState(false, 'Пароли не совпадают.', true);
      refs.authConfirmPasswordInput?.focus();
      return;
    }
  }

  const pendingMessage = isProfileUpdate
    ? 'Сохраняю профиль...'
    : isRegisterFlow
      ? 'Создаю профиль...'
      : 'Выполняю вход...';

  setAuthState(true, pendingMessage);

  try {
    const authPath = isProfileUpdate
      ? '/api/profile'
      : isRegisterFlow
        ? '/api/auth/direct/register'
        : '/api/auth/direct/login';

    const payloadBody = isProfileUpdate
      ? {
          nickname: refs.authNicknameInput?.value.trim() ?? '',
          name: refs.authNameInput?.value.trim() ?? '',
          email: refs.authEmailInput?.value.trim() ?? ''
        }
      : isRegisterFlow
        ? {
            nickname: refs.authNicknameInput?.value.trim() ?? '',
            name: refs.authNameInput?.value.trim() ?? '',
            email: refs.authEmailInput?.value.trim() ?? '',
            password: refs.authPasswordInput?.value ?? ''
          }
        : {
            identifier: refs.authIdentifierInput?.value.trim() ?? '',
            password: refs.authPasswordInput?.value ?? ''
          };

    const response = await apiFetch(authPath, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(payloadBody)
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || payload.details || 'Не удалось выполнить вход');
    }

    state.session = payload.session;
    state.selectedProvider = payload.session.user.provider;
    if (payload.session?.token) {
      localStorage.setItem(SESSION_STORAGE_KEY, payload.session.token);
    }

    syncNavigationEnhanced();
    syncAuthFormFields();
    renderAuthState();
    renderAuthPanelEnhanced();
    if (state.page === 'profile') {
      await loadProfileSystem();
    }
    renderGlobalAuthPrompt();

    if (isProfileUpdate) {
      setProfileFeedback('Профиль сохранен.');
      closeModalEnhanced('profile-editor');
      setAuthState(false, 'Профиль сохранен.');
      if (shouldLoadDashboard()) {
        await loadDashboard();
      }
      return;
    }

    setAuthState(false, isRegisterFlow ? 'Профиль создан.' : 'Вход выполнен.');
    window.location.assign(getPostAuthDestination('/cabinet.html'));
  } catch (error) {
    setAuthState(false, error.message, true);
  }
};

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttribute(value) {
  return escapeHtml(value);
}

function query(selector) {
  return document.querySelector(selector);
}

function queryAll(selector) {
  return Array.from(document.querySelectorAll(selector));
}
