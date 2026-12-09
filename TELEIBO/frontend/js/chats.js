// TELEIBO — sidebar, chat list, global search, archive and new chat flows.
import { api } from './api.js';
import {
  state, emit, on, getChat, upsertChat, removeChat, readJSON, storeJSON,
} from './state.js';
import { icon, logo } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, qs, qsa, el, chatAvatar, avatar, formatChatTime, previewText,
  toast, toastError, openModal, confirmDialog, contextMenu, setBusy, emptyState,
  highlight, debounce, isMobile,
} from './ui.js';
import { ensurePin } from './panels.js';
import { storyStripHtml, bindStoryStrip } from './stories.js';
import { displayName, isDeveloper, openPremiumPanel } from './premium.js';

let bound = false;
let searchTab = 'chats';
let searchResults = { users: [], messages: [], channels: [] };
let searchBusy = false;
let searchSeq = 0;
let searchActive = false;

const RECENT_KEY = 'recentSearches';
const SEARCH_APPS = [
  { id: 'premium', title: 'Premium и ключи', sub: 'Оформление, статус и возможности', icon: 'crown', action: 'premium' },
  { id: 'contacts', title: 'Контакты', sub: 'Найти людей и начать чат', icon: 'users', action: 'contacts' },
  { id: 'settings', title: 'Настройки', sub: 'Профиль, приватность и данные', icon: 'settings', action: 'settings' },
  { id: 'new', title: 'Новая группа или канал', sub: 'Создать чат', icon: 'plus-circle', action: 'new' },
  { id: 'saved', title: 'Избранное', sub: 'Ваши заметки и файлы', icon: 'bookmark', action: 'saved' },
];

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'direct', label: 'Личные' },
  { id: 'group', label: 'Группы' },
  { id: 'channel', label: 'Каналы' },
  { id: 'unread', label: 'Непрочитанные' },
];

export function initChats() {
  if (bound) return;
  bound = true;
  const sidebar = qs('#sidebar');
  if (sidebar) {
    sidebar.addEventListener('click', onSidebarClick);
    sidebar.addEventListener('contextmenu', onSidebarContext);
    sidebar.addEventListener('input', onSidebarInput);
    sidebar.addEventListener('focusin', (event) => {
      if (event.target.id !== 'global-search') return;
      if (searchActive) return;
      searchActive = true;
      if (!state.search) renderChatList();
    });
    sidebar.addEventListener('focusout', (event) => {
      if (event.target.id !== 'global-search') return;
      setTimeout(() => {
        if (document.activeElement?.id === 'global-search') return;
        searchActive = false;
        if (!state.search) renderChatList();
      }, 140);
    });
  }
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      focusSearch();
    }
  });
  on('chats:refresh', () => { refreshChats().catch(() => {}); });
}

export function focusSearch() {
  const input = qs('#global-search');
  if (input) {
    input.focus();
    input.select();
  } else if (isMobile()) {
    emit('view:chats');
  }
}

export function renderSidebar() {
  const sidebar = qs('#sidebar');
  if (!sidebar) return;
  const unread = state.chats.reduce((sum, chat) => sum + (chat.unread || 0), 0);
  sidebar.innerHTML = `
    ${storyStripHtml()}
    <div class="sidebar-head">
      <div class="sidebar-title-row">
        <h1 class="sidebar-title">${esc(t('Сообщения'))}${unread ? `<span class="count">${unread}</span>` : ''}</h1>
        <div class="sidebar-actions">
          <button type="button" class="icon-btn" data-action="new-chat" title="${escAttr(t('Новый чат'))}" aria-label="${escAttr(t('Новый чат'))}">${icon('plus')}</button>
          <button type="button" class="icon-btn" data-action="sidebar-menu" title="${escAttr(t('Ещё'))}" aria-label="${escAttr(t('Ещё'))}">${icon('more')}</button>
        </div>
      </div>
      <div class="search-box">
        ${icon('search')}
        <input id="global-search" type="search" placeholder="${escAttr(t('Поиск чатов, людей и сообщений'))}"
          value="${escAttr(state.search || '')}" autocomplete="off" spellcheck="false">
        <span class="kbd">Ctrl K</span>
      </div>
      <div class="chips">
        ${FILTERS.map((filter) => `
          <button type="button" class="chip ${state.filter === filter.id ? 'active' : ''}" data-filter="${filter.id}">
            ${esc(t(filter.label))}
            ${filter.id === 'unread' && unread ? `<span class="count">${unread}</span>` : ''}
          </button>
        `).join('')}
      </div>
    </div>
    <div class="chat-scroll" id="chat-scroll"></div>
  `;
  bindStoryStrip();
  renderChatList();
}

function filteredChats() {
  let chats = [...state.chats];
  if (state.filter === 'direct') chats = chats.filter((chat) => chat.kind === 'direct');
  else if (state.filter === 'group') chats = chats.filter((chat) => chat.kind === 'group');
  else if (state.filter === 'channel') chats = chats.filter((chat) => chat.kind === 'channel');
  else if (state.filter === 'unread') chats = chats.filter((chat) => (chat.unread || 0) > 0);
  const query = (state.search || '').trim().toLowerCase();
  if (query) {
    chats = chats.filter((chat) => (
      (chat.title || '').toLowerCase().includes(query)
      || (chat.username || '').toLowerCase().includes(query)
      || (chat.peer?.name || '').toLowerCase().includes(query)
      || (chat.peer?.username || '').toLowerCase().includes(query)
      || (chat.description || '').toLowerCase().includes(query)
    ));
  }
  return chats;
}

export function renderChatList() {
  const scroll = qs('#chat-scroll');
  if (!scroll) return;
  if (state.search) {
    renderSearchPanel(scroll);
    return;
  }
  if (searchActive) {
    renderRecentSearches(scroll);
    return;
  }
  const chats = filteredChats();
  const archived = state.counts?.archive || 0;
  const hidden = state.counts?.hidden || 0;
  const parts = [];
  if (archived && state.filter === 'all') {
    parts.push(`
      <button type="button" class="archive-banner" data-action="archive">
        <span class="b-icon">${icon('archive')}</span>
        <span class="b-main">
          <span class="b-title">${esc(t('Архив'))}</span>
          <span class="b-sub">${esc(t('Сохранённые чаты'))}</span>
        </span>
        <span class="b-count">${archived}</span>
      </button>
    `);
  }
  if (hidden && state.hiddenUnlocked && state.filter === 'all') {
    parts.push(`
      <button type="button" class="archive-banner" data-action="hidden">
        <span class="b-icon">${icon('lock')}</span>
        <span class="b-main">
          <span class="b-title">${esc(t('Скрытые чаты'))}</span>
          <span class="b-sub">${esc(t('PIN-защищённые'))}</span>
        </span>
        <span class="b-count">${hidden}</span>
      </button>
    `);
  }
  if (!chats.length) {
    parts.push(`
      <div class="chat-list-empty">
        <span class="empty-icon">${icon(state.filter === 'unread' ? 'check-double' : 'message-circle', 'lg')}</span>
        <h3>${esc(state.filter === 'unread' ? t('Всё прочитано') : t('Пока нет чатов'))}</h3>
        <p>${esc(state.filter === 'unread' ? t('Новые сообщения появятся здесь.') : t('Найдите человека по имени пользователя или создайте группу и канал.'))}</p>
        ${state.filter === 'all' ? `<button type="button" class="btn primary sm" data-action="new-chat">${icon('plus')}<span>${esc(t('Новый чат'))}</span></button>` : ''}
      </div>
    `);
  } else {
    parts.push(`<div class="chat-list">${chats.map(renderChatItem).join('')}</div>`);
  }
  scroll.innerHTML = parts.join('');
}

function renderChatItem(chat) {
  const active = state.currentChatId === chat.id;
  const unread = chat.unread || 0;
  const last = chat.last_message;
  const query = (state.search || '').trim();
  let preview = '';
  if (last) {
    const sender = chat.last_sender_name && chat.kind !== 'direct'
      ? `<span class="sender">${esc(chat.last_sender_name)}:</span> `
      : '';
    const iconName = last.kind === 'sticker' ? 'sticker' : last.kind === 'photo' ? 'image'
      : last.kind === 'video' ? 'video' : last.kind === 'voice' ? 'mic'
        : last.kind === 'file' ? 'file' : last.kind === 'call' ? 'phone' : '';
    preview = `${sender}${iconName ? `<span class="preview-icon">${icon(iconName, 'sm')}</span>` : ''}${esc(previewText(last))}`;
  } else {
    preview = `<span class="muted-2">${esc(chat.kind === 'saved' ? t('Ваши заметки и файлы') : chat.kind === 'ai' ? t('Спросите что угодно') : t('Нет сообщений'))}</span>`;
  }
  const flags = `
    ${chat.pinned ? `<span class="chat-flags" title="${escAttr(t('Закреплён'))}">${icon('pin', 'sm')}</span>` : ''}
    ${chat.muted ? `<span class="chat-flags" title="${escAttr(t('Без звука'))}">${icon('bell-off', 'sm')}</span>` : ''}
  `;
  return `
    <div class="chat-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}" data-chat="${chat.id}" role="button" tabindex="0">
      <div class="chat-item-avatar">${chatAvatar(chat, { online: chat.online })}</div>
      <div class="chat-item-main">
        <div class="chat-item-top">
          <span class="chat-item-name">${chat.kind === 'channel' ? icon('megaphone', 'sm') : ''}${esc(chat.title || t('Без названия'))}${chat.kind === 'direct' && isDeveloper(chat.peer) ? `<span class="dev-dot" title="${escAttr(t('Разработчик'))}">${icon('badge-check', 'sm')}</span>` : ''}</span>
          <span class="chat-item-time">${flags}${esc(formatChatTime(chat.last_message_at))}</span>
        </div>
        <div class="chat-item-bottom">
          <span class="chat-item-preview">${preview}</span>
          ${unread ? `<span class="unread-badge ${chat.muted ? 'muted' : ''}">${unread > 99 ? '99+' : unread}</span>` : ''}
        </div>
      </div>
      <div class="quick-actions">
        <button type="button" class="icon-btn" data-quick="pin" data-id="${chat.id}" title="${escAttr(chat.pinned ? t('Открепить') : t('Закрепить'))}">${icon('pin', 'sm')}</button>
        <button type="button" class="icon-btn" data-quick="read" data-id="${chat.id}" title="${escAttr(t('Прочитано'))}">${icon('check-double', 'sm')}</button>
        <button type="button" class="icon-btn" data-quick="archive" data-id="${chat.id}" title="${escAttr(t('В архив'))}">${icon('archive', 'sm')}</button>
      </div>
    </div>
  `;
}

function searchMode() {
  return state.search.trim().startsWith('@') ? 'people' : 'global';
}

function searchQuery() {
  return state.search.trim().replace(/^@+/, '');
}

function renderSearchPanel(scroll) {
  const query = searchQuery();
  const mode = searchMode();
  const chats = filteredChats();
  const people = searchResults.users || [];
  const channels = searchResults.channels || [];
  const posts = searchResults.messages || [];
  const apps = searchApps(query);

  if (searchTab === 'people') searchTab = 'chats';
  if (mode === 'people') {
    scroll.innerHTML = `
      <div class="search-panel telegram-search">
        <div class="search-mode-note">${icon('at-sign', 'sm')}<span>${esc(t('Поиск людей по @username'))}</span></div>
        <div class="search-tabs">
          <button type="button" class="chip active" data-search-tab="people">${esc(t('Люди'))}${people.length ? ` <span class="count">${people.length}</span>` : ''}</button>
        </div>
        ${renderUserResults(query)}
      </div>
    `;
    return;
  }

  scroll.innerHTML = `
    <div class="search-panel telegram-search">
      <div class="search-mode-note">${icon('search', 'sm')}<span>${esc(t('Без @ ищем каналы, чаты, приложения и посты'))}</span></div>
      <div class="search-tabs">
        <button type="button" class="chip ${searchTab === 'chats' ? 'active' : ''}" data-search-tab="chats">${esc(t('Чаты'))}${chats.length ? ` <span class="count">${chats.length}</span>` : ''}</button>
        <button type="button" class="chip ${searchTab === 'channels' ? 'active' : ''}" data-search-tab="channels">${esc(t('Каналы'))}${channels.length ? ` <span class="count">${channels.length}</span>` : ''}</button>
        <button type="button" class="chip ${searchTab === 'apps' ? 'active' : ''}" data-search-tab="apps">${esc(t('Приложения'))}${apps.length ? ` <span class="count">${apps.length}</span>` : ''}</button>
        <button type="button" class="chip ${searchTab === 'posts' ? 'active' : ''}" data-search-tab="posts">${esc(t('Посты'))}${posts.length ? ` <span class="count">${posts.length}</span>` : ''}</button>
      </div>
      ${searchTab === 'chats' ? renderChatResults(chats, query) : ''}
      ${searchTab === 'channels' ? renderChannelResults(query) : ''}
      ${searchTab === 'apps' ? renderAppsResults(query) : ''}
      ${searchTab === 'posts' ? renderMessageResults(query) : ''}
    </div>
  `;
}

function recentSearches() {
  const list = readJSON(RECENT_KEY, []);
  return Array.isArray(list) ? list.filter(Boolean).slice(0, 8) : [];
}

function rememberSearch(query) {
  const value = String(query || '').trim();
  if (value.length < 1) return;
  const next = [value, ...recentSearches().filter((item) => item.toLowerCase() !== value.toLowerCase())].slice(0, 8);
  storeJSON(RECENT_KEY, next);
}

function renderRecentSearches(scroll) {
  const recent = recentSearches();
  const chats = filteredChats().slice(0, 5);
  scroll.innerHTML = `
    <div class="search-panel recent-search">
      ${recent.length ? `
        <div class="recent-head">
          <span>${esc(t('Недавние'))}</span>
          <button type="button" data-search-clear-recent>${esc(t('Очистить'))}</button>
        </div>
        <div class="recent-list">
          ${recent.map((query) => `
            <button type="button" class="recent-row" data-recent="${escAttr(query)}">
              ${icon(query.startsWith('@') ? 'at-sign' : 'history', 'sm')}
              <span>${esc(query)}</span>
              ${icon('arrow-up-right', 'sm muted-2')}
            </button>
          `).join('')}
        </div>
      ` : ''}
      <div class="recent-head"><span>${esc(t('Быстрый доступ'))}</span></div>
      <div class="recent-list">
        ${chats.map((chat) => `
          <button type="button" class="recent-row" data-chat="${chat.id}">
            ${chatAvatar(chat, { online: chat.online })}
            <span class="recent-main">
              <span class="recent-name">${esc(chat.title || t('Без названия'))}</span>
              <span class="recent-sub">${esc(chat.kind === 'channel' ? t('Канал') : chat.kind === 'group' ? t('Группа') : t('Личный чат'))}</span>
            </span>
          </button>
        `).join('')}
      </div>
      <div class="search-tip">
        ${icon('info', 'sm')}
        <span>${esc(t('Начните с @, чтобы искать людей. Без @ ищем каналы и посты.'))}</span>
      </div>
    </div>
  `;
}

function renderChatResults(chats, query) {
  if (!chats.length) return searchHint(t('Чаты не найдены'), t('Попробуйте другое имя или создайте новый чат.'));
  return chats.map((chat) => `
    <div class="search-result" data-chat="${chat.id}" role="button" tabindex="0">
      ${chatAvatar(chat, { online: chat.online })}
      <div class="search-result-main">
        <div class="search-result-title">${highlight(chat.title || t('Без названия'), query)}</div>
        <div class="search-result-sub">${esc(chat.kind === 'channel' ? t('Канал') : chat.kind === 'group' ? `${chat.members_count} ${t('участников')}` : chat.peer ? `@${chat.peer.username}` : t('Личный чат'))}</div>
      </div>
      ${icon('chevron-right', 'sm muted-2')}
    </div>
  `).join('');
}

function renderChannelResults(query) {
  if (query.length < 2) return searchHint(t('Введите минимум 2 символа'), t('Поиск публичных каналов и групп без @.'));
  if (searchBusy) return `<div class="search-hint"><span class="spinner"></span></div>`;
  const channels = searchResults.channels || [];
  if (!channels.length) return searchHint(t('Каналы не найдены'), t('Попробуйте другое название или username без @.'));
  return channels.map((chat) => `
    <div class="search-result channel-result" data-channel="${chat.id}" data-channel-username="${escAttr(chat.username || '')}" role="button" tabindex="0">
      ${chatAvatar({ ...chat, title: chat.title }, {})}
      <div class="search-result-main">
        <div class="search-result-title">${highlight(chat.title || t('Без названия'), query)} ${chat.kind === 'channel' ? icon('megaphone', 'sm muted-2') : ''}</div>
        <div class="search-result-sub">@${esc(chat.username || '')} · ${Number(chat.members_count || 0)} ${esc(t(chat.kind === 'channel' ? 'подписчиков' : 'участников'))}</div>
      </div>
      <span class="channel-join ${chat.joined ? 'joined' : ''}">${chat.joined ? icon('check', 'sm') : icon('plus', 'sm')}</span>
    </div>
  `).join('');
}

function searchApps(query) {
  const value = query.toLowerCase();
  const fromChats = state.chats
    .filter((chat) => chat.kind === 'ai' || chat.kind === 'saved')
    .filter((chat) => String(chat.title || '').toLowerCase().includes(value))
    .map((chat) => ({ id: `chat-${chat.id}`, title: chat.title, sub: chat.kind === 'ai' ? t('Встроенный помощник') : t('Заметки и файлы'), icon: chat.kind === 'ai' ? 'sparkles' : 'bookmark', action: 'chat', chatId: chat.id }));
  const apps = SEARCH_APPS.filter((app) => (
    !value
    || String(app.title).toLowerCase().includes(value)
    || String(app.sub).toLowerCase().includes(value)
  ));
  return [...fromChats, ...apps];
}

function renderAppsResults(query) {
  const apps = searchApps(query);
  if (!apps.length) return searchHint(t('Приложения не найдены'), t('Попробуйте «Premium», «Контакты» или «Настройки».'));
  return `<div class="app-result-list">${apps.map((app) => `
    <button type="button" class="app-result" data-search-app="${escAttr(app.action)}" ${app.chatId ? `data-app-chat="${app.chatId}"` : ''}>
      <span class="app-ic">${icon(app.icon)}</span>
      <span class="app-main">
        <span class="app-title">${esc(app.title)}</span>
        <span class="app-sub">${esc(app.sub)}</span>
      </span>
      ${icon('chevron-right', 'sm muted-2')}
    </button>
  `).join('')}</div>`;
}

function renderUserResults(query) {
  if (query.length < 2) return searchHint(t('Введите @username'), t('Например: @ibo_uz или @developer.'));
  if (searchBusy) return `<div class="search-hint"><span class="spinner"></span></div>`;
  if (!searchResults.users.length) return searchHint(t('Люди не найдены'), t('Проверьте @username или пригласите друга.'));
  return searchResults.users.map((user) => `
    <div class="user-result" data-user="${user.id}" role="button" tabindex="0">
      ${avatar({ ...user, kind: 'user' }, { online: user.online })}
      <div class="ur-main">
        <div class="ur-name">${displayName(user, { premium: true })}</div>
        <div class="ur-sub">@${highlight(user.username, query)}${user.public_id ? ` · ${esc(user.public_id)}` : ''}</div>
      </div>
      <button type="button" class="icon-btn sm" data-user-open="${user.id}" title="${escAttr(t('Написать'))}">${icon('message-circle')}</button>
    </div>
  `).join('');
}

function renderMessageResults(query) {
  if (query.length < 2) return searchHint(t('Введите минимум 2 символа'), t('Поиск по тексту всех сообщений.'));
  if (searchBusy) return `<div class="search-hint"><span class="spinner"></span></div>`;
  if (!searchResults.messages.length) return searchHint(t('Сообщения не найдены'), t('Попробуйте другую фразу.'));
  return searchResults.messages.map((result) => {
    const chat = result.chat;
    const name = chat.kind === 'direct' ? (chat.peer?.name || t('Личный чат')) : chat.title;
    return `
      <div class="search-result" data-message-jump="${result.message.id}" data-chat="${chat.id}" role="button" tabindex="0">
        ${avatar({ name, kind: chat.kind, avatar_url: chat.avatar_url })}
        <div class="search-result-main">
          <div class="search-result-title">${esc(name)} <span class="tiny muted-2">${esc(formatChatTime(result.message.created_at))}</span></div>
          <div class="search-result-sub">${highlight(previewText(result.message), query)}</div>
        </div>
        ${icon('arrow-up-right', 'sm muted-2')}
      </div>
    `;
  }).join('');
}

function searchHint(title, text) {
  return `
    <div class="search-hint">
      ${icon('search', 'lg')}
      <div class="strong">${esc(title)}</div>
      <div>${esc(text)}</div>
    </div>
  `;
}

const runSearch = debounce(async () => {
  const query = searchQuery();
  const mode = searchMode();
  if (query.length < 2) {
    searchResults = { users: [], messages: [], channels: [] };
    renderChatList();
    return;
  }
  const seq = ++searchSeq;
  searchBusy = true;
  renderChatList();
  try {
    if (mode === 'people') {
      const users = await api.get(`/users/search?q=${encodeURIComponent(query)}`).catch(() => ({ users: [] }));
      if (seq !== searchSeq) return;
      searchResults = { users: users.users || [], messages: [], channels: [] };
    } else {
      const [channels, messages] = await Promise.all([
        api.get(`/chats/discover?q=${encodeURIComponent(query)}`).catch(() => ({ chats: [] })),
        api.get(`/messages/search?q=${encodeURIComponent(query)}`).catch(() => ({ results: [] })),
      ]);
      if (seq !== searchSeq) return;
      searchResults = {
        users: [],
        channels: channels.chats || [],
        messages: messages.results || [],
      };
    }
  } finally {
    if (seq === searchSeq) {
      searchBusy = false;
      renderChatList();
    }
  }
}, 300);

function onSidebarInput(event) {
  if (event.target.id !== 'global-search') return;
  state.search = event.target.value;
  const mode = searchMode();
  if (!state.search) {
    searchResults = { users: [], messages: [], channels: [] };
    searchTab = 'chats';
    renderChatList();
    return;
  }
  if (mode === 'people') searchTab = 'people';
  else if (searchTab === 'people') searchTab = 'chats';
  renderChatList();
  runSearch();
}

function onSidebarClick(event) {
  const filter = event.target.closest('[data-filter]');
  if (filter) {
    state.filter = filter.dataset.filter;
    qsa('[data-filter]').forEach((node) => node.classList.toggle('active', node === filter));
    renderChatList();
    return;
  }
  const searchTabButton = event.target.closest('[data-search-tab]');
  if (searchTabButton) {
    searchTab = searchTabButton.dataset.searchTab;
    renderChatList();
    return;
  }
  const clearRecent = event.target.closest('[data-search-clear-recent]');
  if (clearRecent) {
    storeJSON(RECENT_KEY, []);
    renderChatList();
    return;
  }
  const recent = event.target.closest('[data-recent]');
  if (recent) {
    state.search = recent.dataset.recent;
    const input = qs('#global-search');
    if (input) input.value = state.search;
    searchActive = false;
    renderChatList();
    runSearch();
    return;
  }
  const channel = event.target.closest('[data-channel]');
  if (channel) {
    rememberSearch(state.search);
    openSearchChannel(channel).catch((error) => toastError(error));
    return;
  }
  const app = event.target.closest('[data-search-app]');
  if (app) {
    rememberSearch(state.search);
    const action = app.dataset.searchApp;
    if (action === 'premium') openPremiumPanel();
    else if (action === 'contacts') emit('view:contacts');
    else if (action === 'settings') emit('view:settings');
    else if (action === 'new') openNewChat();
    else if (action === 'saved') {
      const saved = state.chats.find((chat) => chat.kind === 'saved');
      if (saved) emit('chat:open', saved.id);
    } else if (action === 'chat' && app.dataset.appChat) {
      emit('chat:open', Number(app.dataset.appChat));
    }
    return;
  }
  const action = event.target.closest('[data-action]');
  if (action) {
    handleAction(action.dataset.action);
    return;
  }
  const quick = event.target.closest('[data-quick]');
  if (quick) {
    event.stopPropagation();
    const chat = getChat(quick.dataset.id);
    if (!chat) return;
    if (quick.dataset.quick === 'pin') togglePin(chat);
    else if (quick.dataset.quick === 'read') markRead(chat);
    else if (quick.dataset.quick === 'archive') archiveChat(chat, true);
    return;
  }
  const messageJump = event.target.closest('[data-message-jump]');
  if (messageJump) {
    rememberSearch(state.search);
    state.pendingJump = { chatId: Number(messageJump.dataset.chat), messageId: Number(messageJump.dataset.messageJump) };
    emit('chat:open', Number(messageJump.dataset.chat));
    return;
  }
  const userNode = event.target.closest('[data-user]');
  if (userNode) {
    rememberSearch(state.search);
    openDirect(Number(userNode.dataset.user));
    return;
  }
  const chatNode = event.target.closest('[data-chat]');
  if (chatNode) {
    rememberSearch(state.search);
    emit('chat:open', Number(chatNode.dataset.chat));
  }
}

async function openSearchChannel(node) {
  const id = Number(node.dataset.channel);
  const username = node.dataset.channelUsername || '';
  const local = state.chats.find((chat) => chat.id === id || (username && chat.username === username));
  if (local) {
    emit('chat:open', local.id);
    return;
  }
  if (!username) {
    toastError({ message: t('Канал недоступен') });
    return;
  }
  try {
    const result = await api.post('/chats/join', { username });
    upsertChat(result.chat);
    emit('chat:open', result.chat.id);
  } catch (error) {
    if (error.code === 'chat_not_found') {
      toast(t('Канал не найден'), '', 'error', 1800);
      return;
    }
    throw error;
  }
}

function onSidebarContext(event) {
  const item = event.target.closest('.chat-item');
  if (!item) return;
  const chat = getChat(item.dataset.chat);
  if (!chat) return;
  event.preventDefault();
  openChatMenu(chat, event.clientX, event.clientY);
}

export function openChatMenu(chat, x, y) {
  contextMenu([
    { label: t('Открыть'), icon: 'message-circle', onClick: () => emit('chat:open', chat.id) },
    { label: chat.pinned ? t('Открепить') : t('Закрепить'), icon: 'pin', onClick: () => togglePin(chat) },
    { label: chat.muted ? t('Включить звук') : t('Без звука'), icon: chat.muted ? 'bell' : 'bell-off', onClick: () => toggleMute(chat) },
    { label: t('Отметить прочитанным'), icon: 'check-double', onClick: () => markRead(chat) },
    { sep: true },
    { label: t('В архив'), icon: 'archive', onClick: () => archiveChat(chat, true) },
    { label: t('Скрыть чат'), icon: 'lock', onClick: () => hideChat(chat) },
    { sep: true },
    { label: t('Очистить историю'), icon: 'trash', onClick: () => clearChat(chat) },
    { label: t('Удалить чат'), icon: 'trash', danger: true, onClick: () => deleteChat(chat) },
  ], x, y);
}

function handleAction(action) {
  if (action === 'new-chat') openNewChat();
  else if (action === 'archive') emit('view:archive');
  else if (action === 'hidden') emit('view:hidden');
  else if (action === 'settings') emit('view:settings');
  else if (action === 'sidebar-menu') {
    const button = qs('[data-action="sidebar-menu"]');
    const rect = button ? button.getBoundingClientRect() : { left: 200, bottom: 80 };
    contextMenu([
      { label: t('Новый чат'), icon: 'plus', onClick: openNewChat },
      { label: t('Архив'), icon: 'archive', onClick: () => emit('view:archive') },
      { label: t('Скрытые чаты'), icon: 'lock', onClick: () => emit('view:hidden') },
      { label: t('Звонки'), icon: 'phone', onClick: () => emit('view:calls') },
      { sep: true },
      { label: t('Настройки'), icon: 'settings', onClick: () => emit('view:settings') },
      { label: t('Сменить тему'), icon: 'palette', onClick: () => emit('theme:toggle') },
    ], rect.left, rect.bottom + 6);
  }
}

export async function refreshChats(options = {}) {
  try {
    const result = await api.get('/chats?scope=main', options);
    state.chats = result.chats || [];
    state.counts = result.counts || state.counts;
    storeJSON('cache.chats', { chats: state.chats, counts: state.counts, at: Date.now() });
    renderChatList();
    emit('counts:changed', state.counts);
    return state.chats;
  } catch (error) {
    if (error.status === 401) return [];
    const cached = readJSON('cache.chats', null);
    if (cached && Array.isArray(cached.chats)) {
      state.chats = cached.chats;
      state.counts = cached.counts || state.counts;
      renderChatList();
      emit('counts:changed', state.counts);
      return state.chats;
    }
    if (navigator.onLine !== false && error?.code !== 'network' && error?.name !== 'AbortError') toastError(error, t('Не удалось загрузить чаты'));
    return [];
  }
}

export function applyChatUpdate(chat) {
  if (!chat) return;
  if (chat.hidden || chat.archived) {
    state.chats = state.chats.filter((item) => item.id !== chat.id);
  } else {
    upsertChat(chat);
  }
  if (state.currentChatId === chat.id) {
    state.currentChat = { ...(state.currentChat || {}), ...chat };
    emit('chat:meta', chat);
  }
  renderChatList();
  emit('counts:changed', state.counts);
}

export function noteMessage(message) {
  if (!message) return;
  const chat = getChat(message.chat_id);
  if (!chat) {
    refreshChats().catch(() => {});
    return;
  }
  const mine = message.sender && message.sender.id === state.me?.user?.id;
  chat.last_message = message;
  chat.last_message_at = message.created_at;
  chat.last_sender_name = message.sender?.name || null;
  if (!mine && state.currentChatId !== message.chat_id) chat.unread = (chat.unread || 0) + 1;
  if (state.currentChatId === message.chat_id) chat.unread = 0;
  renderChatList();
  emit('counts:changed', state.counts);
}

async function openDirect(userId) {
  try {
    const result = await api.post('/chats/direct', { user_id: userId });
    upsertChat(result.chat);
    renderChatList();
    emit('chat:open', result.chat.id);
  } catch (error) {
    toastError(error, t('Не удалось открыть чат'));
  }
}

async function togglePin(chat) {
  try {
    const result = await api.post(`/chats/${chat.id}/pin`, { pinned: !chat.pinned });
    chat.pinned = result.pinned;
    renderChatList();
    toast(result.pinned ? t('Чат закреплён') : t('Чат откреплён'), '', 'ok', 1600);
  } catch (error) {
    toastError(error);
  }
}

async function toggleMute(chat) {
  try {
    const result = await api.post(`/chats/${chat.id}/mute`, { muted: !chat.muted, minutes: 0 });
    chat.muted = result.muted;
    renderChatList();
    toast(result.muted ? t('Уведомления отключены') : t('Уведомления включены'), '', 'ok', 1600);
  } catch (error) {
    toastError(error);
  }
}

async function markRead(chat) {
  const lastId = chat.last_message?.id;
  if (!lastId) return;
  try {
    await api.post(`/chats/${chat.id}/read`, { message_id: lastId });
    chat.unread = 0;
    renderChatList();
    emit('counts:changed', state.counts);
  } catch (error) {
    toastError(error);
  }
}

async function archiveChat(chat, archived) {
  try {
    await api.post(`/chats/${chat.id}/archive`, { archived });
    chat.archived = archived;
    state.chats = state.chats.filter((item) => item.id !== chat.id);
    state.counts.archive = Math.max(0, (state.counts.archive || 0) + (archived ? 1 : -1));
    renderChatList();
    emit('counts:changed', state.counts);
    toast(archived ? t('Чат перемещён в архив') : t('Чат возвращён'), '', 'ok', 1800);
  } catch (error) {
    toastError(error);
  }
}

async function hideChat(chat) {
  const ok = await ensurePin();
  if (!ok) return;
  try {
    await api.post(`/chats/${chat.id}/hidden`, { hidden: true });
    state.chats = state.chats.filter((item) => item.id !== chat.id);
    state.counts.hidden = (state.counts.hidden || 0) + 1;
    if (state.currentChatId === chat.id) emit('chat:close');
    renderChatList();
    emit('counts:changed', state.counts);
    toast(t('Чат скрыт'), t('Он доступен в разделе «Скрытые чаты» по PIN.'), 'ok', 3200);
  } catch (error) {
    toastError(error);
  }
}

async function clearChat(chat) {
  const ok = await confirmDialog({
    title: t('Очистить историю?'),
    text: t('Сообщения исчезнут только у вас. Собеседники сохранят историю.'),
    confirmText: t('Очистить'),
    danger: true,
    icon: 'trash',
  });
  if (!ok) return;
  try {
    await api.post(`/chats/${chat.id}/clear`);
    state.messages.delete(chat.id);
    chat.last_message = null;
    chat.unread = 0;
    renderChatList();
    if (state.currentChatId === chat.id) emit('chat:reload', chat.id);
    toast(t('История очищена'), '', 'ok', 1800);
  } catch (error) {
    toastError(error);
  }
}

async function deleteChat(chat) {
  const ok = await confirmDialog({
    title: t('Удалить чат?'),
    text: chat.kind === 'direct'
      ? t('Чат исчезнет из вашего списка. При новом сообщении он появится снова.')
      : t('Чат будет удалён для всех участников. Это действие необратимо.'),
    confirmText: t('Удалить'),
    danger: true,
    icon: 'trash',
  });
  if (!ok) return;
  try {
    await api.delete(`/chats/${chat.id}`);
    removeChat(chat.id);
    if (state.currentChatId === chat.id) emit('chat:close');
    renderChatList();
    emit('counts:changed', state.counts);
    toast(t('Чат удалён'), '', 'ok', 1800);
  } catch (error) {
    toastError(error);
  }
}

// ---- Archive --------------------------------------------------------------
export async function renderArchiveView() {
  const main = qs('#main-area');
  if (!main) return;
  main.innerHTML = `
    <div class="view-screen">
      <div class="view-head">
        <button type="button" class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Архив'))}</h1>
          <div class="sub">${esc(t('Чаты, убранные из основного списка'))}</div>
        </div>
        <button type="button" class="icon-btn" data-view-back title="${escAttr(t('К чатам'))}">${icon('x')}</button>
      </div>
      <div class="view-body">
        <div class="view-inner" id="archive-body">
          <div class="search-hint"><span class="spinner"></span></div>
        </div>
      </div>
    </div>
  `;
  main.querySelectorAll('[data-view-back]').forEach((button) => {
    button.addEventListener('click', () => emit('view:chats'));
  });
  const body = main.querySelector('#archive-body');
  try {
    const result = await api.get('/chats?scope=archive');
    state.counts = result.counts || state.counts;
    const chats = result.chats || [];
    if (!chats.length) {
      body.innerHTML = emptyState('archive', t('Архив пуст'), t('Сюда можно убрать чаты, чтобы они не мешали.'));
      return;
    }
    body.innerHTML = `
      <div class="chat-list">
        ${chats.map((chat) => `
          <div class="chat-item" data-archive-chat="${chat.id}" role="button" tabindex="0">
            <div class="chat-item-avatar">${chatAvatar(chat, { online: chat.online })}</div>
            <div class="chat-item-main">
              <div class="chat-item-top"><span class="chat-item-name">${esc(chat.title)}</span><span class="chat-item-time">${esc(formatChatTime(chat.last_message_at))}</span></div>
              <div class="chat-item-bottom"><span class="chat-item-preview">${esc(chat.last_message ? previewText(chat.last_message) : t('Нет сообщений'))}</span></div>
            </div>
            <button type="button" class="icon-btn sm" data-unarchive="${chat.id}" title="${escAttr(t('Вернуть в чаты'))}">${icon('upload')}</button>
            <button type="button" class="icon-btn sm" data-archive-delete="${chat.id}" title="${escAttr(t('Удалить'))}">${icon('trash')}</button>
          </div>
        `).join('')}
      </div>
    `;
    body.querySelectorAll('[data-archive-chat]').forEach((node) => {
      node.addEventListener('click', (event) => {
        if (event.target.closest('[data-unarchive], [data-archive-delete]')) return;
        emit('chat:open', Number(node.dataset.archiveChat));
      });
    });
    body.querySelectorAll('[data-unarchive]').forEach((button) => {
      button.addEventListener('click', async () => {
        const chat = chats.find((item) => item.id === Number(button.dataset.unarchive));
        if (!chat) return;
        await api.post(`/chats/${chat.id}/archive`, { archived: false });
        upsertChat(chat);
        state.counts.archive = Math.max(0, (state.counts.archive || 0) - 1);
        emit('counts:changed', state.counts);
        toast(t('Чат возвращён'), '', 'ok', 1600);
        renderArchiveView();
      });
    });
    body.querySelectorAll('[data-archive-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        const chat = chats.find((item) => item.id === Number(button.dataset.archiveDelete));
        if (!chat) return;
        const ok = await confirmDialog({ title: t('Удалить чат?'), text: chat.title, confirmText: t('Удалить'), danger: true });
        if (!ok) return;
        try {
          await api.delete(`/chats/${chat.id}`);
          removeChat(chat.id);
          renderArchiveView();
        } catch (error) {
          toastError(error);
        }
      });
    });
  } catch (error) {
    body.innerHTML = emptyState('alert', t('Не удалось загрузить архив'), error.message || '');
  }
}

// ---- New chat -------------------------------------------------------------
export function openNewChat() {
  let tab = 'people';
  let selected = [];
  let selectedMap = new Map();

  const modal = openModal({
    title: t('Новое сообщение'),
    wide: true,
    className: 'new-chat-modal',
    body: `<div id="new-chat-body"></div>`,
  });

  function shell() {
    const tabs = [
      { id: 'people', label: t('Личное'), icon: 'user' },
      { id: 'group', label: t('Группа'), icon: 'users' },
      { id: 'channel', label: t('Канал'), icon: 'megaphone' },
      { id: 'discover', label: t('Каталог'), icon: 'compass' },
    ];
    modal.body.innerHTML = `
      <div class="new-chat-tabs">
        ${tabs.map((item) => `<button type="button" class="chip ${item.id === tab ? 'active' : ''}" data-new-tab="${item.id}">${icon(item.icon, 'sm')}${esc(item.label)}</button>`).join('')}
      </div>
      <div id="new-chat-pane"></div>
      <div class="new-chat-fab-wrap">
        <div class="new-chat-fab-menu" data-fab-menu hidden>
          <button type="button" data-fab-create="group">${icon('users', 'sm')}<span>${esc(t('Новая группа'))}</span></button>
          <button type="button" data-fab-create="channel">${icon('megaphone', 'sm')}<span>${esc(t('Новый канал'))}</span></button>
        </div>
        <button type="button" class="new-chat-fab" data-new-fab aria-label="${escAttr(t('Создать группу или канал'))}">${icon('plus')}</button>
      </div>
    `;
    modal.body.querySelectorAll('[data-new-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        tab = button.dataset.newTab;
        shell();
      });
    });
    const fab = modal.body.querySelector('[data-new-fab]');
    const menu = modal.body.querySelector('[data-fab-menu]');
    if (fab) {
      fab.addEventListener('click', () => {
        menu.hidden = !menu.hidden;
        fab.classList.toggle('open', !menu.hidden);
      });
    }
    modal.body.querySelectorAll('[data-fab-create]').forEach((button) => {
      button.addEventListener('click', () => {
        tab = button.dataset.fabCreate;
        shell();
      });
    });
    if (tab === 'people') renderPeople();
    else if (tab === 'discover') renderDiscover();
    else renderCreateForm(tab);
  }

  async function renderPeople() {
    const pane = modal.body.querySelector('#new-chat-pane');
    pane.innerHTML = `
      <div class="search-box" style="margin-bottom:12px">
        ${icon('search')}
        <input id="people-search" type="search" placeholder="${escAttr(t('Имя или @username'))}" autocomplete="off">
      </div>
      <div id="people-results">${searchHint(t('Найдите человека'), t('Введите минимум 2 символа.'))}</div>
    `;
    const input = pane.querySelector('#people-search');
    const results = pane.querySelector('#people-results');
    const doSearch = debounce(async () => {
      const query = input.value.trim();
      if (query.length < 2) {
        results.innerHTML = searchHint(t('Найдите человека'), t('Введите минимум 2 символа.'));
        return;
      }
      results.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
      try {
        const data = await api.get(`/users/search?q=${encodeURIComponent(query)}`);
        if (!data.users.length) {
          results.innerHTML = searchHint(t('Никого не нашли'), t('Проверьте username.'));
          return;
        }
        results.innerHTML = `<div class="user-list">${data.users.map((user) => `
          <div class="user-result" data-new-user="${user.id}">
            ${avatar({ ...user, kind: 'user' }, { online: user.online })}
            <div class="ur-main">
              <div class="ur-name">${esc(user.name)}</div>
              <div class="ur-sub">@${esc(user.username)} · ${esc(user.public_id)}</div>
            </div>
            <span class="ur-action">${icon('message-circle')}</span>
          </div>
        `).join('')}</div>`;
        results.querySelectorAll('[data-new-user]').forEach((node) => {
          node.addEventListener('click', async () => {
            try {
              const chat = await api.post('/chats/direct', { user_id: Number(node.dataset.newUser) });
              upsertChat(chat.chat);
              renderChatList();
              modal.close();
              emit('chat:open', chat.chat.id);
            } catch (error) {
              toastError(error);
            }
          });
        });
      } catch (error) {
        results.innerHTML = emptyState('alert', t('Ошибка поиска'), error.message || '');
      }
    }, 300);
    input.addEventListener('input', doSearch);
    input.focus();
  }

  function memberPickerHtml() {
    return `
      <div class="field">
        <label>${esc(t('Участники'))}</label>
        <div class="search-box">
          ${icon('search')}
          <input id="member-search" type="search" placeholder="${escAttr(t('Добавить по @username'))}" autocomplete="off">
        </div>
        <div class="member-chips" id="member-chips">
          ${[...selectedMap.values()].map((user) => `
            <span class="member-chip">${avatar({ ...user, kind: 'user' }, { size: 'xs' })}<span>${esc(user.name)}</span><button type="button" data-remove-member="${user.id}">${icon('x', 'sm')}</button></span>
          `).join('')}
        </div>
        <div id="member-results"></div>
      </div>
    `;
  }

  function bindMemberPicker() {
    const input = modal.body.querySelector('#member-search');
    const results = modal.body.querySelector('#member-results');
    if (!input) return;
    const doSearch = debounce(async () => {
      const query = input.value.trim();
      if (query.length < 2) { results.innerHTML = ''; return; }
      try {
        const data = await api.get(`/users/search?q=${encodeURIComponent(query)}`);
        const list = data.users.filter((user) => !selectedMap.has(user.id));
        results.innerHTML = list.length ? `<div class="user-list">${list.map((user) => `
          <div class="user-result" data-add-member="${user.id}" data-name="${escAttr(user.name)}" data-username="${escAttr(user.username)}">
            ${avatar({ ...user, kind: 'user' }, { size: 'sm' })}
            <div class="ur-main"><div class="ur-name">${esc(user.name)}</div><div class="ur-sub">@${esc(user.username)}</div></div>
            ${icon('plus')}
          </div>
        `).join('')}</div>` : `<div class="search-hint">${esc(t('Никого не нашли'))}</div>`;
        results.querySelectorAll('[data-add-member]').forEach((node) => {
          node.addEventListener('click', () => {
            const user = { id: Number(node.dataset.addMember), name: node.dataset.name, username: node.dataset.username };
            selectedMap.set(user.id, user);
            selected.push(user.id);
            input.value = '';
            results.innerHTML = '';
            const chips = modal.body.querySelector('#member-chips');
            if (chips) chips.innerHTML = [...selectedMap.values()].map((item) => `
              <span class="member-chip">${avatar({ ...item, kind: 'user' }, { size: 'xs' })}<span>${esc(item.name)}</span><button type="button" data-remove-member="${item.id}">${icon('x', 'sm')}</button></span>
            `).join('');
            bindRemoveMembers();
          });
        });
      } catch {
        results.innerHTML = '';
      }
    }, 300);
    input.addEventListener('input', doSearch);
    bindRemoveMembers();
  }

  function bindRemoveMembers() {
    modal.body.querySelectorAll('[data-remove-member]').forEach((button) => {
      button.onclick = () => {
        const id = Number(button.dataset.removeMember);
        selectedMap.delete(id);
        selected = selected.filter((value) => value !== id);
        const chips = modal.body.querySelector('#member-chips');
        if (chips) chips.innerHTML = [...selectedMap.values()].map((item) => `
          <span class="member-chip">${avatar({ ...item, kind: 'user' }, { size: 'xs' })}<span>${esc(item.name)}</span><button type="button" data-remove-member="${item.id}">${icon('x', 'sm')}</button></span>
        `).join('');
        bindRemoveMembers();
      };
    });
  }

  function renderCreateForm(kind) {
    selected = [];
    selectedMap = new Map();
    const pane = modal.body.querySelector('#new-chat-pane');
    pane.innerHTML = `
      <form class="form-stack" id="create-chat-form">
        <div class="field">
          <label>${esc(t('Название'))}</label>
          <input class="input" name="title" maxlength="128" placeholder="${escAttr(kind === 'channel' ? t('Название канала') : t('Название группы'))}" required>
        </div>
        <div class="field">
          <label>${esc(t('Описание'))}</label>
          <textarea class="textarea" name="description" maxlength="1000" rows="2" placeholder="${escAttr(t('О чём этот чат?'))}"></textarea>
        </div>
        ${memberPickerHtml()}
        <div class="info-row" style="padding-left:0;padding-right:0">
          <span class="icon">${icon('globe')}</span>
          <span class="ir-main"><span class="strong">${esc(t('Публичный'))}</span><span class="ir-sub">${esc(t('Доступен по ссылке и в каталоге'))}</span></span>
          <label class="switch"><input type="checkbox" name="is_public"><span class="track"></span></label>
        </div>
        <div class="field" data-username-field hidden>
          <label>${esc(t('Ссылка'))}</label>
          <div class="input-wrap">
            <span class="suffix" style="left:13px;right:auto;color:var(--muted)">@</span>
            <input class="input" name="username" placeholder="my_channel" autocapitalize="none" spellcheck="false">
          </div>
        </div>
        <div class="error-text" id="create-error"></div>
        <button type="submit" class="btn primary block">${esc(kind === 'channel' ? t('Создать канал') : t('Создать группу'))}</button>
      </form>
    `;
    bindMemberPicker();
    const form = pane.querySelector('#create-chat-form');
    const publicSwitch = form.querySelector('[name="is_public"]');
    const usernameField = form.querySelector('[data-username-field]');
    publicSwitch.addEventListener('change', () => {
      usernameField.hidden = !publicSwitch.checked;
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const errorNode = form.querySelector('#create-error');
      const title = form.title.value.trim();
      const username = form.username.value.trim().toLowerCase();
      if (!title) { errorNode.textContent = t('Введите название'); return; }
      if (publicSwitch.checked && !/^[a-z0-9_]{3,24}$/.test(username)) {
        errorNode.textContent = t('Для публичного чата нужна ссылка (3–24 символа)');
        return;
      }
      setBusy(button, true);
      try {
        const result = await api.post('/chats', {
          kind,
          title,
          description: form.description.value.trim(),
          username: publicSwitch.checked ? username : null,
          is_public: publicSwitch.checked,
          member_ids: selected,
        });
        upsertChat(result.chat);
        renderChatList();
        modal.close();
        emit('chat:open', result.chat.id);
        toast(kind === 'channel' ? t('Канал создан') : t('Группа создана'), '', 'ok', 2000);
      } catch (error) {
        errorNode.textContent = error.message || t('Не удалось создать чат');
      } finally {
        setBusy(button, false);
      }
    });
  }

  async function renderDiscover() {
    const pane = modal.body.querySelector('#new-chat-pane');
    pane.innerHTML = `
      <div class="search-box" style="margin-bottom:12px">
        ${icon('search')}
        <input id="discover-search" type="search" placeholder="${escAttr(t('Поиск публичных каналов и групп'))}" autocomplete="off">
      </div>
      <div id="discover-results"><div class="search-hint"><span class="spinner"></span></div></div>
    `;
    const input = pane.querySelector('#discover-search');
    const results = pane.querySelector('#discover-results');
    async function load() {
      results.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
      try {
        const data = await api.get(`/chats/discover?q=${encodeURIComponent(input.value.trim())}`);
        if (!data.chats.length) {
          results.innerHTML = searchHint(t('Публичных чатов пока нет'), t('Создайте первый канал или группу.'));
          return;
        }
        results.innerHTML = `<div class="discover-list">${data.chats.map((chat) => `
          <div class="discover-card">
            <div class="dc-top">
              ${avatar({ name: chat.title, kind: chat.kind, avatar_url: chat.avatar_url })}
              <div class="grow">
                <div class="dc-name">${esc(chat.title)}</div>
                <div class="dc-sub">@${esc(chat.username)} · ${chat.members_count} ${esc(chat.kind === 'channel' ? t('подписчиков') : t('участников'))}</div>
              </div>
            </div>
            <div class="dc-desc">${esc(chat.description || '')}</div>
            <div class="dc-foot">
              <span class="pill">${icon(chat.kind === 'channel' ? 'megaphone' : 'users', 'sm')}${esc(chat.kind === 'channel' ? t('Канал') : t('Группа'))}</span>
              <span class="spacer"></span>
              ${chat.joined ? `<span class="badge ok">${esc(t('Вы участник'))}</span>` : `<button type="button" class="btn primary sm" data-join="${chat.id}" data-username="${escAttr(chat.username)}">${esc(t('Присоединиться'))}</button>`}
            </div>
          </div>
        `).join('')}</div>`;
        results.querySelectorAll('[data-join]').forEach((button) => {
          button.addEventListener('click', async () => {
            setBusy(button, true);
            try {
              const joined = await api.post('/chats/join', { username: button.dataset.username });
              upsertChat(joined.chat);
              renderChatList();
              modal.close();
              emit('chat:open', joined.chat.id);
            } catch (error) {
              toastError(error);
              setBusy(button, false);
            }
          });
        });
      } catch (error) {
        results.innerHTML = emptyState('alert', t('Не удалось загрузить каталог'), error.message || '');
      }
    }
    input.addEventListener('input', debounce(load, 300));
    load();
  }

  shell();
}
