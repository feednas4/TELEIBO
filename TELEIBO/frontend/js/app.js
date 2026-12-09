// TELEIBO — application bootstrap: shell, routing, appearance and realtime.
import {
  state, on, emit, loadToken, saveToken, clearAuth, getChat, removeChat, totalUnread,
  rememberAccount, forgetAccount, forgetAccountByToken, readJSON, storeJSON,
} from './state.js';
import { api, socketUrl } from './api.js';
import { icon, logo } from './icons.js';
import { t, setLang, getLang } from './i18n.js';
import {
  esc, escAttr, qs, qsa, avatar, toast, toastError, closeAllLayers, isMobile,
} from './ui.js';
import { renderAuth } from './auth.js';
import {
  initChats, renderSidebar, renderChatList, refreshChats, renderArchiveView,
  applyChatUpdate, noteMessage,
} from './chats.js';
import {
  initChat, openChat, closeChat, refreshCurrentChat, onMessageNew, onMessageUpdate,
  onMessageDelete, onMessageReaction, onMessageViews, onRead, onDelivered, onTyping,
  onPresence,
} from './chat.js';
import {
  initCalls, renderCallsView, handleCallEvent, closeActiveCall,
} from './calls.js';
import {
  lockHiddenChats, renderHiddenView, renderSettingsView, saveSettings,
  openStickerManager,
} from './panels.js';
import { renderContactsView, renderProfileView } from './views.js';
import { bindStoryStrip, refreshStoryStrip, setNetworkHint } from './stories.js';
import { loadStickers } from './emoji.js';

let shellBound = false;
let routeBound = false;
let socket = null;
let socketTimer = null;
let pingTimer = null;
let reconnectAttempt = 0;
let closingSocket = false;
let audioCtx = null;
let booted = false;

const THEME_MEDIA = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function meUser() {
  return state.me?.user || null;
}

// ---- Appearance ------------------------------------------------------------
function resolvedTheme(theme) {
  if (theme === 'system') {
    return THEME_MEDIA && THEME_MEDIA.matches ? 'dark' : 'light';
  }
  return theme === 'light' ? 'light' : 'dark';
}

function applyAppearance() {
  const settings = state.settings || {};
  const theme = resolvedTheme(settings.theme || 'dark');
  document.documentElement.dataset.theme = theme;
  const accent = /^#[0-9a-fA-F]{6}$/.test(settings.accent || '') ? settings.accent : '#e5484d';
  document.documentElement.style.setProperty('--accent', accent);
  const size = Number(settings.font_size || 16);
  document.documentElement.style.setProperty('--fs', `${Math.min(22, Math.max(12, size))}px`);
  document.documentElement.dataset.motion = settings.reduced_motion ? 'reduced' : 'full';
  applyZoomLock(settings.pinch_zoom !== false);
  if (settings.language) setLang(settings.language);
  const lang = getLang();
  if (state.appliedLang && state.appliedLang !== lang && shellBound) renderSidebar();
  state.appliedLang = lang;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0c0b0d' : '#f4eff1');
  updateRailLabels();
}

// Pinch-to-zoom makes a phone layout feel like a desktop page, so it is
// blocked by default. It can be re-enabled in Settings -> Оформление.
function applyZoomLock(locked) {
  document.documentElement.classList.toggle('no-zoom', locked);
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  const base = 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';
  meta.setAttribute('content', locked ? `${base}, maximum-scale=1, user-scalable=no` : base);
}

function bindZoomGuard() {
  const locked = () => (state.settings || {}).pinch_zoom !== false;
  const stop = (event) => { if (locked()) event.preventDefault(); };
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((name) => {
    document.addEventListener(name, stop, { passive: false });
  });
  document.addEventListener('touchmove', (event) => {
    if (event.touches.length > 1 && locked()) event.preventDefault();
  }, { passive: false });
}

function updateRailLabels() {
  const map = {
    chats: t('Чаты'),
    contacts: t('Контакты'),
    settings: t('Настройки'),
    profile: t('Профиль'),
    calls: t('Звонки'),
    archive: t('Архив'),
    hidden: t('Скрытые чаты'),
    theme: t('Сменить тему'),
  };
  qsa('[data-nav]').forEach((node) => {
    const key = node.dataset.nav;
    if (!map[key]) return;
    node.setAttribute('aria-label', map[key]);
    const tip = node.querySelector('.rail-tip');
    if (tip) tip.textContent = map[key];
    const label = node.querySelector('.rail-label');
    if (label) label.textContent = map[key];
    if (node.dataset.nav === 'settings') node.title = map[key];
  });
  const theme = qs('[data-theme-toggle]');
  if (theme) {
    theme.setAttribute('aria-label', map.theme);
    const tip = theme.querySelector('.rail-tip');
    if (tip) tip.textContent = map.theme;
    theme.title = map.theme;
  }
}

// ---- Notifications ---------------------------------------------------------
function ensureAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audioCtx = new Ctx(); } catch { return null; }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

function playChime() {
  if (state.settings?.sounds === false) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  const now = ctx.currentTime;
  [880, 1174].forEach((freq, index) => {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + index * 0.075;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.028, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.20);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    } catch { /* sound is optional */ }
  });
}

function pushNotification(message) {
  const chat = getChat(message.chat_id) || state.currentChat;
  if (!chat || chat.muted) return;
  if (message.kind === 'system') return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!state.settings?.desktop_notifications) return;
  const hide = state.settings?.hide_notification_content || Boolean(chat.hidden);
  const preview = state.settings?.message_preview !== false;
  const sender = message.sender?.name || chat.title || 'TELEIBO';
  const body = hide
    ? t('Новое сообщение')
    : preview
      ? (message.text || t('Вложение'))
      : t('Новое сообщение');
  try {
    const note = new Notification(sender, {
      body,
      tag: `teleibo-chat-${chat.id}`,
      silent: true,
      icon: '/assets/icon-192.png',
      badge: '/assets/icon-192.png',
    });
    note.onclick = () => {
      window.focus();
      navigate(`/chat/${chat.id}`);
      note.close();
    };
  } catch { /* notifications are optional */ }
}

function updateDocumentTitle() {
  const unread = totalUnread();
  document.title = unread ? `(${unread}) TELEIBO` : 'TELEIBO';
}

// ---- Shell -----------------------------------------------------------------
function railButton(nav, iconName, label, badgeKey = '', extraClass = '') {
  return `
    <button type="button" class="rail-btn${extraClass ? ` ${extraClass}` : ''}" data-nav="${nav}" aria-label="${escAttr(label)}">
      <span class="rail-ic">${icon(iconName)}</span>
      <span class="rail-label">${esc(label)}</span>
      <span class="rail-tip">${esc(label)}</span>
      ${badgeKey ? `<span class="badge-dot" data-badge="${badgeKey}" hidden></span>` : ''}
    </button>
  `;
}

function renderShell() {
  const app = qs('#app');
  if (!app) return;
  app.innerHTML = `
    <div class="app-shell">
      <nav class="rail" aria-label="${escAttr(t('Навигация'))}">
        <button type="button" class="rail-logo" data-nav="chats" aria-label="TELEIBO">${logo()}</button>
        <div class="rail-nav">
          ${railButton('chats', 'message-square', t('Чаты'), 'unread')}
          ${railButton('contacts', 'users', t('Контакты'))}
          ${railButton('settings', 'settings', t('Настройки'))}
          ${railButton('profile', 'user', t('Профиль'))}
        </div>
        <span class="rail-spacer"></span>
        <span class="rail-sep"></span>
        <button type="button" class="rail-btn rail-theme" data-theme-toggle aria-label="${escAttr(t('Сменить тему'))}">
          ${icon('moon')}
          <span class="rail-label">${esc(t('Тема'))}</span>
          <span class="rail-tip">${esc(t('Сменить тему'))}</span>
        </button>
      </nav>
      <aside class="sidebar" id="sidebar"></aside>
      <main class="main-area" id="main-area"></main>
    </div>
  `;
  const rail = qs('.rail');
  if (rail) {
    rail.addEventListener('click', onRailClick);
  }
  updateRailAvatar();
  renderWelcome();
}

function onRailClick(event) {
  const nav = event.target.closest('[data-nav]');
  if (nav) {
    navigate(`/${nav.dataset.nav}`);
    return;
  }
  if (event.target.closest('[data-theme-toggle]')) {
    toggleTheme();
  }
}

function updateRailAvatar() {
  const node = qs('#rail-avatar');
  const user = meUser();
  if (!node || !user) return;
  node.innerHTML = avatar({ ...user, kind: 'user' }, { size: 'sm' });
}

function updateBadges() {
  const unread = totalUnread();
  const counts = state.counts || {};
  const map = {
    unread: unread || '',
    archive: counts.archive || '',
    hidden: counts.hidden || '',
  };
  Object.entries(map).forEach(([key, value]) => {
    qsa(`[data-badge="${key}"]`).forEach((node) => {
      if (value) {
        node.textContent = String(value);
        node.hidden = false;
      } else {
        node.textContent = '';
        node.hidden = true;
      }
    });
  });
  const chatBtn = qs('.rail-btn[data-nav="chats"]');
  if (chatBtn) chatBtn.classList.toggle('has-unread', unread > 0);
  updateDocumentTitle();
}

function updateNav() {
  qsa('.rail-btn[data-nav]').forEach((node) => {
    node.classList.toggle('active', node.dataset.nav === state.view);
  });
  const avatarBtn = qs('#rail-me');
  if (avatarBtn) avatarBtn.classList.toggle('active', state.view === 'settings');
}

function renderWelcome() {
  const main = qs('#main-area');
  if (!main) return;
  const user = meUser();
  main.innerHTML = `
    <div class="welcome-screen">
      <div class="welcome">
        <div class="w-plane">${logo()}</div>
        <div class="eyebrow">TELEIBO</div>
        <h2>${esc(user ? t('С возвращением, {name}').replace('{name}', user.name || '') : t('Добро пожаловать'))}</h2>
        <p>${esc(t('Выберите чат слева или найдите человека по username. Сообщения доставляются в реальном времени.'))}</p>
        <div class="w-chips">
          <span class="pill">${icon('zap', 'sm')}${esc(t('Реальное время'))}</span>
          <span class="pill">${icon('users', 'sm')}${esc(t('Группы и каналы'))}</span>
          <span class="pill">${icon('phone', 'sm')}${esc(t('Звонки'))}</span>
          <span class="pill">${icon('sparkles', 'sm')}${esc(t('AI'))}</span>
        </div>
      </div>
    </div>
  `;
}

// ---- Routing ---------------------------------------------------------------
function parseRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  if (!raw) return { name: 'chats' };
  const parts = raw.split('/').filter(Boolean);
  return { name: parts[0] || 'chats', id: parts[1] || null };
}

function navigate(path) {
  const target = `#${path.startsWith('/') ? path : `/${path}`}`;
  if (location.hash === target) {
    applyRoute().catch(() => {});
  } else {
    location.hash = target;
  }
}

async function applyRoute() {
  if (!state.me) return;
  const route = parseRoute();
  const views = {
    chats: 'chats', calls: 'calls', archive: 'archive', hidden: 'hidden',
    settings: 'settings', contacts: 'contacts', profile: 'profile',
  };
  closeAllLayers();

  if (route.name === 'chat' && route.id) {
    state.view = 'chats';
    updateNav();
    if (state.currentChatId !== Number(route.id)) {
      await openChat(route.id);
    }
    return;
  }

  const view = views[route.name] || 'chats';
  state.view = view;
  updateNav();

  if (view === 'chats') {
    closeChat(true);
    renderWelcome();
    return;
  }

  closeChat(true);

  if (view === 'contacts') {
    await renderContactsView();
  } else if (view === 'profile') {
    await renderProfileView();
  } else if (view === 'calls') {
    await renderCallsView();
  } else if (view === 'archive') {
    await renderArchiveView();
  } else if (view === 'hidden') {
    await renderHiddenView();
  } else if (view === 'settings') {
    await renderSettingsView();
  }
}

// ---- Realtime --------------------------------------------------------------
function wsSend(payload) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function stopSocket() {
  closingSocket = true;
  clearTimeout(socketTimer);
  socketTimer = null;
  clearInterval(pingTimer);
  pingTimer = null;
  if (socket) {
    try { socket.close(); } catch { /* already closed */ }
    socket = null;
  }
  state.ws = null;
  state.wsReady = false;
  closingSocket = false;
}

function scheduleReconnect() {
  if (!state.me || socketTimer) return;
  const delay = Math.min(30000, 800 * Math.pow(1.7, reconnectAttempt));
  reconnectAttempt += 1;
  socketTimer = setTimeout(() => {
    socketTimer = null;
    connectSocket();
  }, delay);
}

function connectSocket() {
  if (!state.token) return;
  stopSocket();
  closingSocket = false;
  try {
    socket = new WebSocket(socketUrl());
  } catch {
    scheduleReconnect();
    return;
  }
  state.ws = socket;
  const current = socket;

  current.onopen = () => {
    if (current !== socket) return;
    reconnectAttempt = 0;
    state.wsReady = true;
    setNetworkHint('');
    refreshStoryStrip();
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      wsSend({ type: 'ping', t: Date.now() });
    }, 25000);
    if (state.hiddenUnlocked && state.hiddenPin) {
      wsSend({ type: 'hidden:unlock', pin: state.hiddenPin });
    }
  };

  current.onmessage = (event) => {
    let payload = null;
    try { payload = JSON.parse(event.data); } catch { return; }
    if (!payload || !payload.type) return;
    dispatchEvent(payload);
  };

  current.onerror = () => { /* close handler reconnects */ };

  current.onclose = (event) => {
    if (current !== socket) return;
    state.wsReady = false;
    state.ws = null;
    clearInterval(pingTimer);
    pingTimer = null;
    socket = null;
    if (event.code === 4401) {
      handleAuthExpired(true);
      return;
    }
    if (!closingSocket && state.me) scheduleReconnect();
  };
}

function dispatchEvent(payload) {
  switch (payload.type) {
    case 'ready':
      break;
    case 'pong':
      break;
    case 'presence:list':
      state.online = new Set((payload.user_ids || []).map(Number));
      break;
    case 'presence':
      onPresence(payload);
      break;
    case 'typing':
      onTyping(payload);
      break;
    case 'message:new':
      handleIncoming(payload);
      break;
    case 'message:update':
      onMessageUpdate(payload);
      if (payload.message) noteMessage(payload.message);
      break;
    case 'message:delete':
      onMessageDelete(payload);
      emit('chats:refresh');
      break;
    case 'message:reaction':
      onMessageReaction(payload);
      break;
    case 'message:views':
      onMessageViews(payload);
      break;
    case 'read':
      onRead(payload);
      break;
    case 'delivered':
      onDelivered(payload);
      break;
    case 'chat:update':
      if (payload.chat) applyChatUpdate(payload.chat);
      updateBadges();
      break;
    case 'chat:changed':
      refreshChats().catch(() => {});
      if (state.currentChatId === Number(payload.chat_id)) {
        refreshCurrentChat().catch(() => {});
      }
      break;
    case 'chat:activity':
      refreshChats().catch(() => {});
      break;
    case 'chat:deleted':
      removeChat(payload.chat_id);
      refreshChats().catch(() => {});
      if (state.currentChatId === Number(payload.chat_id)) navigate('/chats');
      break;
    case 'chat:removed':
      refreshChats().catch(() => {});
      if (state.currentChatId === Number(payload.chat_id)) navigate('/chats');
      break;
    case 'hidden:unlocked':
      state.hiddenUnlocked = true;
      state.hiddenChatIds = new Set((payload.chat_ids || []).map(Number));
      updateBadges();
      if (state.view === 'hidden') renderHiddenView().catch(() => {});
      break;
    case 'hidden:locked':
      state.hiddenUnlocked = false;
      state.hiddenChatIds.clear();
      updateBadges();
      if (state.view === 'hidden') renderHiddenView().catch(() => {});
      break;
    case 'hidden:error':
      if (payload.error === 'wrong_pin') toast(t('Неверный PIN'), '', 'error', 1800);
      break;
    case 'call:incoming':
    case 'call:ringing':
    case 'call:accepted':
    case 'call:ended':
    case 'call:offer':
    case 'call:answer':
    case 'call:ice':
    case 'call:reject':
      handleCallEvent(payload);
      break;
    case 'error':
      if (payload.error === 'rate_limited') toast(t('Слишком много запросов'), '', 'error', 2000);
      break;
    default:
      break;
  }
}

function handleIncoming(payload) {
  const message = payload.message;
  if (!message) return;
  const mine = message.sender?.id === (meUser()?.id || 0);
  onMessageNew(payload);
  noteMessage(message);
  updateBadges();
  if (mine) return;
  const chat = getChat(message.chat_id) || state.currentChat;
  if (!chat || chat.muted || message.kind === 'system') return;
  const visible = !document.hidden && state.currentChatId === message.chat_id;
  if (!visible) playChime();
  if (document.hidden) pushNotification(message);
}

// ---- Auth lifecycle --------------------------------------------------------
async function startApp(me) {
  state.me = me;
  state.settings = me.settings || {};
  state.privacy = me.privacy || {};
  state.hasPin = Boolean(me.has_pin);
  state.sessionId = me.session_id || null;
  state.ready = true;
  storeJSON('cache.me', me);

  applyAppearance();
  if (!shellBound) {
    renderShell();
    shellBound = true;
    initChats();
    initChat();
    initCalls();
    bindShellEvents();
  } else {
    renderSidebar();
    renderWelcome();
  }
  updateRailAvatar();
  renderSidebar();
  updateBadges();
  await refreshChats({ timeout: 5000 });
  renderChatList();
  updateBadges();
  loadStickers().catch(() => {});
  if (!(typeof navigator !== 'undefined' && navigator.onLine === false)) {
    connectSocket();
  }
  refreshStoryStrip();

  if (!location.hash || location.hash === '#') {
    history.replaceState(null, '', '#/chats');
  }
  await applyRoute();
  hideBoot();
}

function hideBoot() {
  const boot = qs('#boot');
  if (!boot) return;
  boot.classList.add('done');
  setTimeout(() => boot.remove(), 560);
}

function resetShell() {
  shellBound = false;
  stopSocket();
}

async function handleLogout() {
  const accountId = meUser()?.id;
  try { await api.logout(); } catch { /* session may already be gone */ }
  teardown();
  forgetAccount(accountId);
  renderAuth('login');
  toast(t('Вы вышли из аккаунта'), '', 'ok', 1800);
}

function openAccountSwitcher() {
  if (!state.token) {
    renderAuth('login');
    return;
  }
  if (state.me) rememberAccount(state.me, state.token);
  const currentToken = state.token;
  stopSocket();
  closeActiveCall();
  closeAllLayers();
  closeChat(true);
  lockHiddenChats(true);
  document.body.classList.remove('chat-open');
  document.title = 'TELEIBO';
  resetShell();
  clearAuth();
  saveToken(currentToken);
  const app = qs('#app');
  if (app) app.innerHTML = '';
  renderAuth('login', { switching: true });
  hideBoot();
}

function handleAuthExpired(reconnect = false) {
  const accountId = meUser()?.id;
  teardown();
  forgetAccount(accountId);
  renderAuth('login');
  if (reconnect) toast(t('Сеанс завершён. Войдите снова.'), '', 'error', 3200);
}

function teardown() {
  stopSocket();
  closeActiveCall();
  closeAllLayers();
  closeChat(true);
  lockHiddenChats(true);
  clearAuth();
  document.body.classList.remove('chat-open');
  document.title = 'TELEIBO';
  resetShell();
  const app = qs('#app');
  if (app) app.innerHTML = '';
}

// ---- Shell events ----------------------------------------------------------
function toggleTheme() {
  const current = resolvedTheme(state.settings?.theme || 'dark');
  const next = current === 'dark' ? 'light' : 'dark';
  state.settings = { ...state.settings, theme: next };
  applyAppearance();
  saveSettings({ theme: next }).then((ok) => {
    if (!ok) {
      state.settings = { ...state.settings, theme: current };
      applyAppearance();
    }
  });
  const button = qs('[data-theme-toggle]');
  if (button) button.innerHTML = `${icon(next === 'dark' ? 'moon' : 'sun')}<span class="rail-tip">${esc(t('Сменить тему'))}</span>`;
}

function bindShellEvents() {
  if (routeBound) return;
  routeBound = true;

  window.addEventListener('hashchange', () => { applyRoute().catch(() => {}); });

  on('view:chats', () => navigate('/chats'));
  on('view:contacts', () => navigate('/contacts'));
  on('view:profile', () => navigate('/profile'));
  on('view:calls', () => navigate('/calls'));
  on('view:archive', () => navigate('/archive'));
  on('view:hidden', () => navigate('/hidden'));
  on('view:settings', () => navigate('/settings'));
  on('chat:open', (chatId) => navigate(`/chat/${chatId}`));
  on('chat:close', () => navigate('/chats'));

  on('chats:refresh', () => { updateBadges(); });
  on('counts:changed', () => { updateBadges(); });
  on('settings:apply', () => {
    applyAppearance();
    updateRailAvatar();
    if (state.currentChatId) {
      const conv = qs('#conversation');
      if (conv) {
        [...conv.classList].filter((name) => name.startsWith('wp-')).forEach((name) => conv.classList.remove(name));
        conv.classList.add(`wp-${state.settings?.wallpaper || 'aurora'}`);
      }
    }
  });

  on('me:update', (payload) => {
    if (payload && payload.user) {
      state.me = payload;
      state.settings = payload.settings || state.settings;
      state.privacy = payload.privacy || state.privacy;
      state.hasPin = Boolean(payload.has_pin);
      rememberAccount(payload, state.token);
      storeJSON('cache.me', payload);
      applyAppearance();
      updateRailAvatar();
      renderSidebar();
    } else {
      updateRailAvatar();
    }
  });

  on('theme:toggle', toggleTheme);
  on('auth:logout', () => { handleLogout().catch(() => {}); });
  on('auth:expired', () => handleAuthExpired());
  on('auth:switch', openAccountSwitcher);
  on('auth:success', (me) => { startApp(me).catch((error) => toastError(error)); });
  on('stickers:manage', () => openStickerManager());
  on('hidden:locked', () => {
    if (state.hiddenUnlocked) {
      lockHiddenChats(true);
    }
    updateBadges();
    if (state.view === 'hidden') renderHiddenView().catch(() => {});
  });
  on('hidden:unlocked', () => {
    updateBadges();
    if (state.view === 'hidden') renderHiddenView().catch(() => {});
  });
  on('rate:limited', () => toast(t('Слишком много запросов'), '', 'error', 2200));

  if (THEME_MEDIA) {
    const onChange = () => {
      if ((state.settings?.theme || 'dark') === 'system') applyAppearance();
    };
    if (THEME_MEDIA.addEventListener) THEME_MEDIA.addEventListener('change', onChange);
    else if (THEME_MEDIA.addListener) THEME_MEDIA.addListener(onChange);
  }

  // Mobile: escape closes an open conversation.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!qs('.modal') && !qs('.drawer') && state.currentChatId && isMobile()) {
      navigate('/chats');
    }
  });
}

// ---- Viewport --------------------------------------------------------------
// The app has to feel frozen on a phone: only the message list scrolls. The
// height comes from the layout viewport (stable while the browser toolbar
// animates) and is shortened only when the keyboard is really open, so the
// composer stays right above it.
function bindViewportHeight() {
  const root = document.documentElement;
  let frame = 0;

  const apply = () => {
    frame = 0;
    const viewport = window.visualViewport;
    const layout = window.innerHeight || root.clientHeight;
    const keyboard = viewport ? Math.max(0, layout - viewport.height) : 0;
    const open = keyboard > 120;

    if (open && viewport) {
      root.style.setProperty('--app-vh', `${Math.round(viewport.height)}px`);
      root.style.setProperty('--kb-offset', `${Math.round(viewport.offsetTop || 0)}px`);
      document.body.classList.add('kb-open');
    } else {
      root.style.setProperty('--app-vh', '100%');
      root.style.setProperty('--kb-offset', '0px');
      document.body.classList.remove('kb-open');
    }
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };

  apply();
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('orientationchange', schedule, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', schedule, { passive: true });
    window.visualViewport.addEventListener('scroll', schedule, { passive: true });
  }

  // iOS may pan the document itself to reveal a focused field. Pull it back so
  // the shell stays fixed to the top of the screen.
  document.addEventListener('focusin', () => {
    if (!window.matchMedia('(max-width: 860px)').matches) return;
    requestAnimationFrame(() => {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      schedule();
    });
  });
}

// ---- Network ---------------------------------------------------------------
function bindNetworkState() {
  window.addEventListener('offline', () => {
    setNetworkHint('offline');
    refreshStoryStrip();
    toast(t('Нет подключения'), t('TELEIBO продолжит работать с сохранёнными чатами.'), 'error', 3200);
  });
  window.addEventListener('online', () => {
    setNetworkHint('connecting');
    refreshStoryStrip();
    if (state.me) {
      refreshChats().catch(() => {});
      connectSocket();
    }
    setTimeout(() => {
      setNetworkHint('');
      refreshStoryStrip();
    }, 1600);
  });
}

// ---- Boot ------------------------------------------------------------------
async function boot() {
  if (booted) return;
  booted = true;
  loadToken();
  const bootToken = state.token;
  applyAppearance();
  bindZoomGuard();
  bindViewportHeight();
  bindShellEvents();
  bindNetworkState();
  if (!state.token) {
    renderAuth('login');
    hideBoot();
    return;
  }
  const cachedMe = readJSON('cache.me', null);
  if (typeof navigator !== 'undefined' && navigator.onLine === false && cachedMe?.user) {
    try {
      setNetworkHint('offline');
      await startApp(cachedMe);
    } catch {
      renderAuth('login');
    }
    hideBoot();
    return;
  }
  try {
    const me = await api.me();
    saveToken(state.token);
    rememberAccount(me, state.token);
    storeJSON('cache.me', me);
    await startApp(me);
  } catch (error) {
    if (error && error.status === 401) {
      forgetAccountByToken(bootToken);
      renderAuth('login');
    } else if (cachedMe?.user) {
      // The server can be asleep or the network can drop. Never lose the
      // account: launch the cached shell and let the user keep reading.
      await startApp(cachedMe);
      setNetworkHint('offline');
      refreshStoryStrip();
      toast(
        t('Нет связи с сервером'),
        t('Открыты сохранённые чаты. Сообщения отправятся позже.'),
        'error',
        4200,
      );
    } else {
      renderAuth('login');
      toast(
        error && error.code === 'network' ? t('Сервер недоступен') : t('Не удалось войти'),
        error && error.code === 'network' ? t('Проверьте подключение и попробуйте снова.') : '',
        'error',
        4200,
      );
    }
    hideBoot();
  }
}

// ---- Offline shell ---------------------------------------------------------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

registerServiceWorker();

boot().catch((error) => {
  hideBoot();
  const app = qs('#app');
  if (app) {
    app.innerHTML = `<div class="fatal-error"><h2>TELEIBO</h2><p>${esc(error?.message || String(error))}</p><button class="btn primary" onclick="location.reload()">${esc(t('Перезагрузить'))}</button></div>`;
  }
});
