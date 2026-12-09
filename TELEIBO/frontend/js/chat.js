// TELEIBO — conversation view, messages, composer and threads.
import { api } from './api.js';
import {
  state, emit, on, getChat, upsertChat, chatMessages, setChatMessages,
  mergeMessage, removeMessage, isOnline, setTyping, typingNames, storeJSON, readJSON,
} from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, el, qs, qsa, avatar, formatTime, dayLabel, formatDuration,
  formatSize, formatLastSeen, richText, previewText, statusTicks, fileIconFor,
  toast, toastError, openModal, openDrawer, confirmDialog, contextMenu, closeContextMenu,
  lightbox, copyText, emptyState, setBusy, hashString, debounce,
} from './ui.js';
import { openEmojiPicker, openStickerPicker, closePickers } from './emoji.js';
import { openChatInfo, openProfile, openForward, openAiPanel } from './panels.js';
import { developerChip, openKeyPicker, sendKeyToChat } from './premium.js';
import { startCall } from './calls.js';

let typingTimer = null;
let typingActive = false;
let viewObserver = null;
let viewedMessages = new Set();
let pinnedCache = [];
let voiceAudio = null;
let voiceMessageId = null;
let recording = null;
let recordTimer = null;
let threadState = null;
let newPillCount = 0;
let bound = false;
let pressTimer = null;
let pressOrigin = null;
let suppressClickUntil = 0;
let sheetKeyHandler = null;

const QUICK_REACTIONS = ['👍', '❤️', '🔥', '😂', '😮', '😢', '🙏', '👏'];

function uid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function meId() {
  return state.me?.user?.id || 0;
}

function current() {
  return state.currentChatId ? (state.currentChat || getChat(state.currentChatId)) : null;
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

export function initChat() {
  if (bound) return;
  bound = true;
  on('chat:reload', (chatId) => {
    if (state.currentChatId === Number(chatId)) refreshCurrentChat().catch(() => {});
  });
  on('chat:meta', (chat) => {
    if (!state.currentChatId || chat.id !== state.currentChatId) return;
    state.currentChat = { ...(state.currentChat || {}), ...chat };
    renderHeader();
    renderSubtitle();
  });
  on('composer:insert', (text) => insertComposerText(text));
  on('composer:send-text', (text) => {
    insertComposerText(text);
    sendCurrent().catch(() => {});
  });
  window.addEventListener('focus', () => { maybeMarkRead(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) maybeMarkRead();
  });
}

// ---- Opening and loading ---------------------------------------------------
export async function openChat(chatId) {
  const id = Number(chatId);
  let chat = getChat(id);
  if (!chat && state.currentChat?.id === id) chat = state.currentChat;
  if (!chat) {
    try {
      const details = await api.get(`/chats/${id}`);
      chat = details.chat;
      upsertChat(chat);
    } catch (error) {
      toastError(error, t('Не удалось открыть чат'));
      return;
    }
  }
  if (chat.hidden && !state.hiddenUnlocked) {
    emit('view:hidden');
    return;
  }
  state.currentChatId = id;
  state.currentChat = chat;
  state.replyTo = null;
  state.editing = null;
  state.upload = null;
  state.pendingAttachment = null;
  state.recording = null;
  newPillCount = 0;
  document.body.classList.add('chat-open');
  const main = qs('#main-area');
  if (!main) return;
  main.innerHTML = `
    <div class="conversation wp-${escAttr(state.settings?.wallpaper || 'aurora')}" id="conversation">
      <header class="chat-header" id="chat-header"></header>
      <div id="pinned-slot"></div>
      <div class="messages-scroll" id="messages-scroll">
        <div class="messages" id="messages"></div>
      </div>
      <div class="composer-wrap" id="composer-wrap">
        <div class="composer-stack" id="composer-stack"></div>
      </div>
    </div>
  `;
  bindConversation();
  renderHeader();
  renderSubtitle();
  renderComposer();
  await loadChatDetails(id);
  await loadMessages(id);
  await loadPinned(id);
  maybeMarkRead(true);
  const pending = state.pendingJump;
  if (pending && pending.chatId === id) {
    state.pendingJump = null;
    setTimeout(() => jumpToMessage(pending.messageId), 120);
  }
}

export function closeChat(silent = false) {
  state.currentChatId = null;
  state.currentChat = null;
  state.replyTo = null;
  state.editing = null;
  state.thread = null;
  threadState = null;
  cancelLongPress();
  closeMessageSheet();
  document.body.classList.remove('chat-open');
  closePickers();
  if (viewObserver) { viewObserver.disconnect(); viewObserver = null; }
  if (!silent) emit('view:chats');
}

async function loadChatDetails(chatId) {
  try {
    const result = await api.get(`/chats/${chatId}`);
    if (state.currentChatId !== chatId) return;
    state.currentChat = { ...(state.currentChat || {}), ...result.chat };
    upsertChat(result.chat);
    renderHeader();
    renderSubtitle();
  } catch (error) {
    if (error.status !== 401) toastError(error);
  }
}

async function loadMessages(chatId, { before = null, quiet = false } = {}) {
  try {
    const query = before ? `?before=${before}&limit=40` : '?limit=50';
    const result = await api.get(`/chats/${chatId}/messages${query}`);
    if (state.currentChatId !== chatId) return;
    if (before) {
      const existing = chatMessages(chatId);
      const ids = new Set(existing.map((msg) => msg.id));
      const merged = [...result.messages.filter((msg) => !ids.has(msg.id)), ...existing];
      setChatMessages(chatId, merged);
    } else {
      setChatMessages(chatId, result.messages || []);
    }
    state.hasMore.set(chatId, Boolean(result.has_more));
    renderMessages({ keepScroll: Boolean(before), scrollBottom: !before && !quiet });
    if (!before) maybeMarkRead(true);
  } catch (error) {
    if (error.status === 403 && error.code === 'hidden_locked') {
      emit('view:hidden');
      return;
    }
    if (error.status !== 401) toastError(error, t('Не удалось загрузить сообщения'));
  }
}

export async function refreshCurrentChat() {
  const id = state.currentChatId;
  if (!id) return;
  await loadChatDetails(id);
  await loadMessages(id, { quiet: true });
  await loadPinned(id);
  renderMessages({ scrollBottom: false });
}

// ---- Header ---------------------------------------------------------------
function renderHeader() {
  const header = qs('#chat-header');
  const chat = current();
  if (!header || !chat) return;
  const isDirect = chat.kind === 'direct';
  const peer = chat.peer || {};
  header.innerHTML = `
    <button type="button" class="icon-btn back-btn" data-head="back" aria-label="${escAttr(t('Назад'))}">${icon('arrow-left')}</button>
    <div class="chat-header-main" data-head="info">
      ${avatar(
        isDirect
          ? { ...peer, kind: 'user' }
          : { ...chat, name: chat.title, kind: chat.kind },
        { online: isDirect ? (peer.online || isOnline(peer.id)) : false },
      )}
      <div class="chat-head-text">
        <div class="chat-title"><span class="truncate">${esc(chat.title || t('Без названия'))}</span>${isDirect ? developerChip(peer) : ''}</div>
        <div class="chat-subtitle" id="chat-subtitle"></div>
      </div>
    </div>
    <div class="chat-actions">
      <button type="button" class="icon-btn desktop-only" data-head="search" title="${escAttr(t('Поиск в чате'))}">${icon('search')}</button>
      ${isDirect ? `<button type="button" class="icon-btn call-btn" data-head="call-audio" title="${escAttr(t('Аудиозвонок'))}">${icon('phone')}</button>` : ''}
      ${isDirect ? `<button type="button" class="icon-btn call-btn desktop-only" data-head="call-video" title="${escAttr(t('Видеозвонок'))}">${icon('video')}</button>` : ''}
      <span class="divider-v"></span>
      <button type="button" class="icon-btn" data-head="info" title="${escAttr(t('Информация'))}">${icon('info')}</button>
      <button type="button" class="icon-btn" data-head="more" title="${escAttr(t('Ещё'))}">${icon('more')}</button>
    </div>
  `;
  renderSubtitle();
}

function renderSubtitle() {
  const node = qs('#chat-subtitle');
  const chat = current();
  if (!node || !chat) return;
  const names = typingNames(chat.id);
  let text = '';
  let cls = '';
  if (names.length) {
    const label = names.length === 1
      ? `${names[0]} ${t('печатает')}`
      : `${names.slice(0, 2).join(', ')} ${t('печатают')}`;
    node.innerHTML = `<span>${esc(label)}</span><span class="typing-dots"><span></span><span></span><span></span></span>`;
    return;
  }
  if (chat.kind === 'direct') {
    const peer = chat.peer || {};
    if (peer.online || isOnline(peer.id)) { text = t('в сети'); cls = 'online'; }
    else text = formatLastSeen(peer.last_seen);
  } else if (chat.kind === 'group') {
    text = `${chat.members_count || 0} ${t('участников')}`;
  } else if (chat.kind === 'channel') {
    text = `${chat.members_count || 0} ${t('подписчиков')}`;
  } else if (chat.kind === 'saved') {
    text = t('Только вы');
  } else if (chat.kind === 'ai') {
    text = t('Встроенный помощник');
  }
  node.className = `chat-subtitle ${cls}`;
  node.textContent = text;
}

function bindHeader() {
  const header = qs('#chat-header');
  if (!header) return;
  header.addEventListener('click', (event) => {
    const action = event.target.closest('[data-head]');
    if (!action) return;
    const chat = current();
    if (!chat) return;
    const kind = action.dataset.head;
    if (kind === 'back') {
      closeChat();
    } else if (kind === 'info') {
      openChatInfo(chat.id);
    } else if (kind === 'search') {
      openChatSearch();
    } else if (kind === 'call-audio') {
      startCall(chat.id, 'audio');
    } else if (kind === 'call-video') {
      startCall(chat.id, 'video');
    } else if (kind === 'ai') {
      openAiPanel(chat.id);
    } else if (kind === 'more') {
      const rect = action.getBoundingClientRect();
      openHeaderMenu(chat, rect.left, rect.bottom + 6);
    }
  });
}

function openHeaderMenu(chat, x, y) {
  contextMenu([
    { label: t('Поиск в чате'), icon: 'search', onClick: openChatSearch },
    { label: t('Отправить ключ'), icon: 'key', onClick: () => openKeyPicker(sendKeyToChat) },
    { sep: true },
    { label: chat.muted ? t('Включить звук') : t('Без звука'), icon: chat.muted ? 'bell' : 'bell-off', onClick: toggleMute },
    { label: t('Закреплённые сообщения'), icon: 'pin', onClick: openPinnedList },
    { sep: true },
    { label: t('В архив'), icon: 'archive', onClick: () => chatAction('archive') },
    { label: t('Скрыть чат'), icon: 'lock', onClick: () => chatAction('hide') },
    { label: t('Очистить историю'), icon: 'trash', onClick: () => chatAction('clear') },
    { label: chat.kind === 'group' || chat.kind === 'channel' ? t('Покинуть чат') : t('Удалить чат'), icon: 'trash', danger: true, onClick: () => chatAction('delete') },
  ], x, y);
}

async function toggleMute() {
  const chat = current();
  if (!chat) return;
  try {
    const result = await api.post(`/chats/${chat.id}/mute`, { muted: !chat.muted, minutes: 0 });
    chat.muted = result.muted;
    const summary = getChat(chat.id);
    if (summary) summary.muted = result.muted;
    toast(result.muted ? t('Уведомления отключены') : t('Уведомления включены'), '', 'ok', 1600);
    emit('chats:refresh');
  } catch (error) {
    toastError(error);
  }
}

async function chatAction(action) {
  const chat = current();
  if (!chat) return;
  if (action === 'archive') {
    await api.post(`/chats/${chat.id}/archive`, { archived: true });
    toast(t('Чат перемещён в архив'), '', 'ok', 1600);
    emit('chats:refresh');
    closeChat();
  } else if (action === 'hide') {
    const { ensurePin } = await import('./panels.js');
    const ok = await ensurePin();
    if (!ok) return;
    await api.post(`/chats/${chat.id}/hidden`, { hidden: true });
    toast(t('Чат скрыт'), '', 'ok', 1800);
    emit('chats:refresh');
    closeChat();
  } else if (action === 'clear') {
    const ok = await confirmDialog({
      title: t('Очистить историю?'),
      text: t('Сообщения исчезнут только у вас.'),
      confirmText: t('Очистить'), danger: true, icon: 'trash',
    });
    if (!ok) return;
    await api.post(`/chats/${chat.id}/clear`);
    setChatMessages(chat.id, []);
    renderMessages();
    toast(t('История очищена'), '', 'ok', 1600);
  } else if (action === 'delete') {
    const group = chat.kind === 'group' || chat.kind === 'channel';
    const ok = await confirmDialog({
      title: group ? t('Покинуть чат?') : t('Удалить чат?'),
      text: group && chat.role === 'owner'
        ? t('Вы владелец. Чат будет удалён для всех участников.')
        : group ? t('Вы больше не будете получать сообщения.') : t('Чат исчезнет из списка.'),
      confirmText: group ? t('Покинуть') : t('Удалить'),
      danger: true,
      icon: 'trash',
    });
    if (!ok) return;
    try {
      await api.delete(`/chats/${chat.id}`);
      emit('chats:refresh');
      closeChat();
      toast(group ? t('Вы покинули чат') : t('Чат удалён'), '', 'ok', 1600);
    } catch (error) {
      toastError(error);
    }
  }
}

// ---- Pinned ---------------------------------------------------------------
async function loadPinned(chatId) {
  try {
    const result = await api.get(`/chats/${chatId}/pinned`);
    pinnedCache = result.messages || [];
    renderPinned();
  } catch {
    pinnedCache = [];
    renderPinned();
  }
}

function renderPinned() {
  const slot = qs('#pinned-slot');
  if (!slot) return;
  if (!pinnedCache.length) { slot.innerHTML = ''; return; }
  const msg = pinnedCache[0];
  const text = previewText(msg) || t('Вложение');
  slot.innerHTML = `
    <div class="pinned-bar" data-pinned-open>
      <span class="p-line"></span>
      ${icon('pin', 'p-icon')}
      <div class="p-main">
        <div class="p-label">${esc(t('Закреплённое сообщение'))}${pinnedCache.length > 1 ? ` · ${pinnedCache.length}` : ''}</div>
        <div class="p-text">${esc(text)}</div>
      </div>
      <button type="button" class="icon-btn" data-pinned-close title="${escAttr(t('Скрыть'))}">${icon('x')}</button>
    </div>
  `;
  const bar = slot.querySelector('[data-pinned-open]');
  bar.addEventListener('click', (event) => {
    if (event.target.closest('[data-pinned-close]')) {
      slot.innerHTML = '';
      return;
    }
    openPinnedList();
  });
}

function openPinnedList() {
  if (!pinnedCache.length) {
    toast(t('Нет закреплённых сообщений'), '', 'info', 1600);
    return;
  }
  const modal = openModal({
    title: t('Закреплённые сообщения'),
    icon: 'pin',
    body: `<div class="user-list">${pinnedCache.map((msg) => `
      <div class="search-result" data-pin-jump="${msg.id}">
        ${avatar({ ...(msg.sender || {}), kind: 'user' }, { size: 'sm' })}
        <div class="search-result-main">
          <div class="search-result-title">${esc(msg.sender?.name || t('Сообщение'))}</div>
          <div class="search-result-sub">${esc(previewText(msg) || t('Вложение'))}</div>
        </div>
        ${icon('chevron-right', 'sm muted-2')}
      </div>
    `).join('')}</div>`,
  });
  modal.body.querySelectorAll('[data-pin-jump]').forEach((node) => {
    node.addEventListener('click', () => {
      modal.close();
      jumpToMessage(Number(node.dataset.pinJump));
    });
  });
}

// ---- Messages rendering ---------------------------------------------------
function renderMessages(options = {}) {
  const { keepScroll = false, scrollBottom = false } = options;
  const chat = current();
  const wrap = qs('#messages');
  const scroll = qs('#messages-scroll');
  if (!chat || !wrap) return;
  const list = chatMessages(chat.id);
  const oldHeight = scroll ? scroll.scrollHeight : 0;
  const oldTop = scroll ? scroll.scrollTop : 0;
  if (!list.length) {
    wrap.innerHTML = `
      <div class="messages-end"></div>
      ${emptyState(
        chat.kind === 'channel' ? 'megaphone' : chat.kind === 'ai' ? 'sparkles' : 'message-circle',
        chat.kind === 'channel' ? t('Постов пока нет') : t('Начните разговор'),
        chat.kind === 'channel' ? t('Администраторы ещё не опубликовали ни одного поста.') : t('Отправьте первое сообщение — оно появится у всех участников в реальном времени.'),
      )}
    `;
    return;
  }
  const lastRead = Number(chat.last_read_id || 0);
  let html = `<div class="load-more">${state.hasMore.get(chat.id) ? `<button type="button" data-load-more>${esc(t('Загрузить раньше'))}</button>` : ''}</div>`;
  let prev = null;
  let lastDay = null;
  let unreadShown = false;
  let firstUnread = null;
  if (lastRead) {
    firstUnread = list.find((msg) => msg.id > lastRead && msg.sender?.id !== meId() && msg.kind !== 'system');
  }
  for (const msg of list) {
    const date = new Date(msg.created_at);
    const day = date.toDateString();
    if (day !== lastDay) {
      html += `<div class="date-divider"><span>${esc(dayLabel(msg.created_at))}</span></div>`;
      lastDay = day;
      prev = null;
    }
    if (!unreadShown && firstUnread && msg.id === firstUnread.id) {
      html += `<div class="unread-divider">${esc(t('Непрочитанные'))}</div>`;
      unreadShown = true;
    }
    if (msg.kind === 'system') {
      html += renderSystem(msg);
      prev = null;
      continue;
    }
    const out = msg.sender?.id === meId();
    const sameSender = prev && prev.sender?.id === msg.sender?.id;
    const closeTime = prev && Math.abs(date - new Date(prev.created_at)) < 5 * 60 * 1000;
    const grouped = Boolean(sameSender && closeTime && prev.kind !== 'system');
    const first = !grouped;
    const showAvatar = !out && (chat.kind === 'group' || chat.kind === 'channel');
    const canPin = Boolean(state.currentChat?.can_pin);
    html += renderMessageRow(msg, chat, { out, grouped, first, showAvatar, canPin });
    prev = msg;
  }
  html += `<div class="messages-end"></div>`;
  if (newPillCount > 0) {
    html += `<button type="button" class="new-messages-pill" data-new-pill>${esc(t('Новые сообщения'))} · ${newPillCount}</button>`;
  }
  wrap.innerHTML = html;
  if (keepScroll && scroll) {
    scroll.scrollTop = oldTop + (scroll.scrollHeight - oldHeight);
  } else if (scrollBottom && scroll) {
    scroll.scrollTop = scroll.scrollHeight;
  }
  bindMessages();
  bindVoicePlayers();
  observeViews();
  if (newPillCount > 0) {
    const pill = wrap.querySelector('[data-new-pill]');
    if (pill) pill.addEventListener('click', () => {
      newPillCount = 0;
      renderMessages({ scrollBottom: true });
    });
  }
}

function renderSystem(msg) {
  const meta = msg.meta || {};
  const events = {
    chat_created: t('Чат создан'),
    member_joined: t('Участник присоединился к чату'),
    members_added: `${t('Добавлено участников')}: ${meta.count || 1}`,
    member_left: t('Участник покинул чат'),
    member_removed: t('Участник удалён из чата'),
    role_changed: t('Назначен новый администратор'),
    role_revoked: t('Права администратора сняты'),
  };
  return `<div class="system-msg"><span>${esc(events[meta.event] || t('Системное сообщение'))}</span></div>`;
}

function renderMessageRow(msg, chat, flags) {
  const { out, grouped, first, showAvatar, canPin } = flags;
  const sender = msg.sender || {};
  const classes = ['msg-row', out ? 'out' : 'in', grouped ? 'grouped' : '', first ? 'first' : ''].filter(Boolean).join(' ');
  const avatarHtml = showAvatar
    ? `<div class="msg-avatar">${avatar({ ...sender, kind: 'user' }, { size: 'xs', online: sender.online })}</div>`
    : '';
  const author = !out && first && (chat.kind === 'group' || chat.kind === 'channel')
    ? `<div class="msg-author">${esc(sender.name || '')}</div>` : '';
  const sticker = msg.kind === 'sticker';
  const content = bubbleContent(msg, chat, out);
  const reactions = renderReactions(msg);
  const tools = renderTools(msg, canPin);
  const comments = chat.kind === 'channel' && !msg.reply_to && !msg.deleted
    ? `<button type="button" class="comment-btn" data-tool="comments">${icon('message-circle', 'sm')}${esc(t('Комментарии'))}</button>` : '';
  return `
    <div class="${classes}" data-mid="${msg.id}" id="msg-${msg.id}">
      ${avatarHtml}
      <div class="msg-content">
        ${author}
        ${sticker ? content : `<div class="bubble ${msg.attachment && msg.kind !== 'file' ? 'media' : ''}">${content}</div>`}
        ${reactions}
        ${comments}
        ${tools}
      </div>
    </div>
  `;
}

function renderTools(msg, canPin) {
  const parts = [
    `<button type="button" data-tool="reply" title="${escAttr(t('Ответить'))}">${icon('reply')}</button>`,
    `<button type="button" data-tool="react" title="${escAttr(t('Реакция'))}">${icon('smile')}</button>`,
    `<button type="button" data-tool="forward" title="${escAttr(t('Переслать'))}">${icon('forward')}</button>`,
  ];
  if (msg.can_edit) parts.push(`<button type="button" data-tool="edit" title="${escAttr(t('Изменить'))}">${icon('edit')}</button>`);
  if (canPin) parts.push(`<button type="button" data-tool="pin" title="${escAttr(msg.pinned ? t('Открепить') : t('Закрепить'))}">${icon('pin')}</button>`);
  if (msg.can_delete) parts.push(`<button type="button" data-tool="delete" title="${escAttr(t('Удалить'))}">${icon('trash')}</button>`);
  return `<div class="msg-tools">${parts.join('')}</div>`;
}

function renderReactions(msg) {
  if (!msg.reactions || !msg.reactions.length) return '';
  return `<div class="reactions">${msg.reactions.map((reaction) => `
    <button type="button" class="reaction-chip ${reaction.me ? 'me' : ''}" data-react="${escAttr(reaction.emoji)}" title="${escAttr(t('Реакция'))}">
      <span class="r-emoji">${esc(reaction.emoji)}</span><span>${reaction.count}</span>
    </button>
  `).join('')}</div>`;
}

function metaHtml(msg, chat, out) {
  const parts = [`<span>${esc(formatTime(msg.created_at))}</span>`];
  if (msg.edited_at) parts.push(`<span class="edited">${esc(t('изм.'))}</span>`);
  if (chat.kind === 'channel' && msg.views != null && !msg.deleted) {
    parts.push(`<span class="msg-views">${icon('eye')}${msg.views}</span>`);
  }
  if (out && msg.status && !msg.deleted) parts.push(statusTicks(msg.status));
  return `<span class="msg-meta">${parts.join('')}</span>`;
}

function replyHtml(reply) {
  if (!reply) return '';
  const text = reply.kind && reply.kind !== 'text'
    ? previewText({ kind: reply.kind, text: reply.text, attachment: null })
    : reply.text || '';
  return `<div class="reply-quote" data-jump="${reply.id}">
    <span class="rq-name">${esc(reply.sender_name || '')}</span>
    <span class="rq-text">${esc(text)}</span>
  </div>`;
}

function forwardedHtml(msg) {
  if (!msg.forwarded_from) return '';
  return `<div class="forwarded-label">${icon('forward', 'sm')}${esc(t('Переслано от'))} ${esc(msg.forwarded_from.name || '')}</div>`;
}

function bubbleContent(msg, chat, out) {
  const meta = metaHtml(msg, chat, out);
  if (msg.deleted) {
    return `<div class="bubble-text"><i class="muted">${esc(t('Сообщение удалено'))}</i></div>${meta}`;
  }
  const att = msg.attachment || {};
  const reply = replyHtml(msg.reply_to);
  const forwarded = forwardedHtml(msg);
  if (msg.kind === 'sticker') {
    return `<div class="sticker-wrap"><div class="sticker-msg"><img src="${escAttr(att.url || '')}" alt="${escAttr(att.emoji || t('Стикер'))}" loading="lazy"></div>${meta}</div>`;
  }
  if (msg.kind === 'photo' || msg.kind === 'gif') {
    return `
      ${reply}${forwarded}
      <div class="att-photo" data-lightbox="${escAttr(att.url || '')}" data-kind="image">
        <img src="${escAttr(att.url || '')}" alt="${escAttr(msg.text || t('Фото'))}" loading="lazy">
      </div>
      ${msg.text ? `<div class="bubble-caption bubble-text">${richText(msg.text)}</div>` : ''}
      ${meta}
    `;
  }
  if (msg.kind === 'video') {
    return `
      ${reply}${forwarded}
      <div class="att-video"><video src="${escAttr(att.url || '')}" controls preload="metadata" playsinline></video></div>
      ${msg.text ? `<div class="bubble-caption bubble-text">${richText(msg.text)}</div>` : ''}
      ${meta}
    `;
  }
  if (msg.kind === 'voice') {
    return `${reply}${forwarded}${voiceHtml(msg, att)}${msg.text ? `<div class="bubble-caption bubble-text">${richText(msg.text)}</div>` : ''}${meta}`;
  }
  if (msg.kind === 'file') {
    return `${reply}${forwarded}${fileHtml(att)}${msg.text ? `<div class="bubble-caption bubble-text">${richText(msg.text)}</div>` : ''}${meta}`;
  }
  if (msg.kind === 'call') {
    return `${callHtml(msg)}${meta}`;
  }
  return `${reply}${forwarded}<div class="bubble-text">${richText(msg.text || '')}</div>${meta}`;
}

function fileHtml(att) {
  const iconName = fileIconFor(att.mime, att.name);
  return `
    <div class="att-file">
      <span class="file-icon">${icon(iconName)}</span>
      <span class="file-main">
        <span class="file-name">${esc(att.name || t('Файл'))}</span>
        <span class="file-size">${esc(formatSize(att.size || 0))}</span>
      </span>
      <a class="file-dl" href="${escAttr(att.url || '')}" download target="_blank" rel="noopener" title="${escAttr(t('Скачать'))}">${icon('download')}</a>
    </div>
  `;
}

function voiceHtml(msg, att) {
  const duration = Number(att.duration || 0);
  const bars = Array.isArray(att.wave) && att.wave.length
    ? att.wave.slice(0, 32)
    : Array.from({ length: 28 }, (_, index) => 24 + (hashString(`${msg.id}-${index}`) % 68));
  return `
    <div class="voice-msg" data-audio="${escAttr(att.url || '')}" data-msg="${msg.id}" data-duration="${duration}">
      <button type="button" class="voice-play" aria-label="${escAttr(t('Воспроизвести'))}">${icon('play')}</button>
      <div class="voice-body">
        <div class="voice-wave">${bars.map((height) => `<span style="--h:${Math.max(10, Math.min(100, Number(height) || 30))}"></span>`).join('')}</div>
        <div class="voice-time"><span>0:00</span><span>${esc(formatDuration(duration))}</span></div>
      </div>
    </div>
  `;
}

function callHtml(msg) {
  const meta = msg.meta || {};
  const missed = meta.status === 'missed' || meta.status === 'rejected';
  const kind = meta.call_kind === 'video' ? t('Видеозвонок') : t('Аудиозвонок');
  const duration = Number(meta.duration || 0);
  return `
    <div class="call-msg ${missed ? 'missed' : ''}">
      <span class="call-ic">${icon(missed ? 'phone-missed' : 'phone')}</span>
      <span class="call-main">
        <span class="call-title">${esc(missed ? t('Пропущенный звонок') : kind)}</span>
        <span class="call-sub">${esc(duration ? formatDuration(duration) : t('Без ответа'))}</span>
      </span>
    </div>
  `;
}

function messageForRow(row) {
  if (!row) return null;
  return chatMessages(state.currentChatId).find((item) => item.id === Number(row.dataset.mid)) || null;
}

function cancelLongPress() {
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
  pressOrigin = null;
}

function onMessagePointerDown(event) {
  if (event.pointerType === 'mouse') return;
  if (event.button != null && event.button !== 0) return;
  if (event.target.closest('button, a, input, textarea, select, audio, video, .voice-play, .file-dl')) return;
  const row = event.target.closest('.msg-row');
  const msg = messageForRow(row);
  if (!msg) return;
  cancelLongPress();
  pressOrigin = { x: event.clientX, y: event.clientY };
  pressTimer = setTimeout(() => {
    pressTimer = null;
    pressOrigin = null;
    suppressClickUntil = Date.now() + 900;
    try { navigator.vibrate?.(12); } catch { /* vibration is optional */ }
    openMessageSheet(msg);
  }, 430);
}

function onMessagePointerMove(event) {
  if (!pressTimer || !pressOrigin) return;
  const dx = event.clientX - pressOrigin.x;
  const dy = event.clientY - pressOrigin.y;
  if (Math.hypot(dx, dy) > 10) cancelLongPress();
}

function bindMessages() {
  const wrap = qs('#messages');
  if (!wrap) return;
  wrap.addEventListener('click', onMessageClick);
  wrap.addEventListener('pointerdown', onMessagePointerDown);
  wrap.addEventListener('pointermove', onMessagePointerMove);
  wrap.addEventListener('pointerup', cancelLongPress);
  wrap.addEventListener('pointercancel', cancelLongPress);
  wrap.addEventListener('pointerleave', cancelLongPress);
  wrap.addEventListener('dblclick', (event) => {
    const row = event.target.closest('.msg-row');
    const msg = messageForRow(row);
    if (msg) setReply(msg);
  });
  wrap.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.msg-row');
    const msg = messageForRow(row);
    if (!msg) return;
    event.preventDefault();
    if (window.matchMedia('(hover: none), (max-width: 860px)').matches) openMessageSheet(msg);
    else openMessageMenu(msg, event.clientX, event.clientY);
  });
  const loadMore = wrap.querySelector('[data-load-more]');
  if (loadMore) {
    loadMore.addEventListener('click', async () => {
      const list = chatMessages(state.currentChatId);
      if (!list.length) return;
      loadMore.disabled = true;
      await loadMessages(state.currentChatId, { before: list[0].id });
    });
  }
}

function onMessageClick(event) {
  if (Date.now() < suppressClickUntil) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const jump = event.target.closest('[data-jump]');
  if (jump) {
    jumpToMessage(Number(jump.dataset.jump));
    return;
  }
  const light = event.target.closest('[data-lightbox]');
  if (light) {
    lightbox(light.dataset.lightbox, light.dataset.kind || 'image');
    return;
  }
  const reaction = event.target.closest('[data-react]');
  if (reaction) {
    toggleReaction(Number(event.target.closest('.msg-row')?.dataset.mid), reaction.dataset.react);
    return;
  }
  const tool = event.target.closest('[data-tool]');
  if (tool) {
    const row = tool.closest('.msg-row');
    if (!row) return;
    const msg = chatMessages(state.currentChatId).find((item) => item.id === Number(row.dataset.mid));
    if (!msg) return;
    handleTool(msg, tool.dataset.tool, tool, event);
    return;
  }
  const avatarNode = event.target.closest('.msg-avatar .avatar');
  if (avatarNode) {
    const row = avatarNode.closest('.msg-row');
    const msg = chatMessages(state.currentChatId).find((item) => item.id === Number(row?.dataset.mid));
    if (msg?.sender?.id) openProfile(msg.sender.id);
  }
}

function handleTool(msg, tool, button, event) {
  if (tool === 'reply') setReply(msg);
  else if (tool === 'react') showReactionPicker(msg, event.clientX, event.clientY);
  else if (tool === 'edit') startEdit(msg);
  else if (tool === 'forward') openForward(msg.id);
  else if (tool === 'pin') togglePin(msg);
  else if (tool === 'delete') deleteMessagePrompt(msg);
  else if (tool === 'comments') openThread(msg);
  else if (tool === 'copy') copyText(msg.text || '').then((ok) => toast(ok ? t('Скопировано') : t('Не удалось скопировать'), '', ok ? 'ok' : 'error', 1400));
}

function openMessageMenu(msg, x, y) {
  contextMenu([
    { label: t('Ответить'), icon: 'reply', onClick: () => setReply(msg) },
    { label: t('Реакция'), icon: 'smile', onClick: () => showReactionPicker(msg, x, y) },
    msg.text ? { label: t('Копировать текст'), icon: 'copy', onClick: () => copyText(msg.text).then((ok) => toast(ok ? t('Скопировано') : t('Не удалось скопировать'), '', ok ? 'ok' : 'error', 1400)) } : null,
    { label: t('Переслать'), icon: 'forward', onClick: () => openForward(msg.id) },
    msg.can_edit ? { label: t('Изменить'), icon: 'edit', onClick: () => startEdit(msg) } : null,
    state.currentChat?.can_pin ? { label: msg.pinned ? t('Открепить') : t('Закрепить'), icon: 'pin', onClick: () => togglePin(msg) } : null,
    { sep: true },
    { label: t('Удалить у меня'), icon: 'trash', onClick: () => deleteMessage(msg, 'me') },
    msg.can_delete ? { label: t('Удалить у всех'), icon: 'trash', danger: true, onClick: () => deleteMessage(msg, 'all') } : null,
  ], x, y);
}

function closeMessageSheet() {
  const sheet = qs('.msg-sheet');
  const backdrop = qs('.msg-sheet-backdrop');
  if (sheet) sheet.remove();
  if (backdrop) backdrop.remove();
  if (sheetKeyHandler) {
    document.removeEventListener('keydown', sheetKeyHandler);
    sheetKeyHandler = null;
  }
}

function openMessageSheet(msg) {
  if (!msg) return;
  closeMessageSheet();
  closeContextMenu();
  closePickers();
  const chat = state.currentChat || {};
  const actions = [
    { act: 'reply', label: t('Ответить'), icon: 'reply', run: () => setReply(msg) },
    msg.text ? {
      act: 'copy',
      label: t('Копировать текст'),
      icon: 'copy',
      run: () => copyText(msg.text).then((ok) => toast(
        ok ? t('Скопировано') : t('Не удалось скопировать'), '', ok ? 'ok' : 'error', 1400,
      )),
    } : null,
    { act: 'forward', label: t('Переслать'), icon: 'forward', run: () => openForward(msg.id) },
    msg.can_edit ? { act: 'edit', label: t('Изменить'), icon: 'edit', run: () => startEdit(msg) } : null,
    chat.can_pin ? {
      act: 'pin',
      label: msg.pinned ? t('Открепить') : t('Закрепить'),
      icon: 'pin',
      run: () => togglePin(msg),
    } : null,
    { sep: true },
    { act: 'delete-me', label: t('Удалить у меня'), icon: 'trash', run: () => deleteMessage(msg, 'me') },
    msg.can_delete ? {
      act: 'delete-all', label: t('Удалить у всех'), icon: 'trash', danger: true, run: () => deleteMessage(msg, 'all'),
    } : null,
  ].filter(Boolean);

  const actionsHtml = actions.map((action) => (action.sep
    ? '<div class="ctx-sep"></div>'
    : `<button type="button" data-sheet-act="${escAttr(action.act)}" class="${action.danger ? 'danger' : ''}">${icon(action.icon)}<span>${esc(action.label)}</span></button>`
  )).join('');

  const backdrop = el('<div class="msg-sheet-backdrop"></div>');
  const sheet = el(`
    <div class="msg-sheet" role="dialog" aria-modal="true" aria-label="${escAttr(t('Сообщение'))}">
      <div class="msg-sheet-grip"></div>
      <div class="msg-sheet-reactions">
        ${QUICK_REACTIONS.map((emoji) => `<button type="button" data-sheet-react="${escAttr(emoji)}">${esc(emoji)}</button>`).join('')}
      </div>
      <div class="msg-sheet-actions">${actionsHtml}</div>
      <button type="button" class="msg-sheet-cancel" data-sheet-close>${esc(t('Отмена'))}</button>
    </div>
  `);

  sheet.addEventListener('click', (event) => {
    if (event.target.closest('[data-sheet-close]')) {
      closeMessageSheet();
      return;
    }
    const reaction = event.target.closest('[data-sheet-react]');
    if (reaction) {
      const emoji = reaction.dataset.sheetReact;
      closeMessageSheet();
      toggleReaction(msg.id, emoji);
      return;
    }
    const actionNode = event.target.closest('[data-sheet-act]');
    if (!actionNode) return;
    const action = actions.find((item) => !item.sep && item.act === actionNode.dataset.sheetAct);
    closeMessageSheet();
    if (action) action.run();
  });
  backdrop.addEventListener('click', closeMessageSheet);
  sheetKeyHandler = (event) => { if (event.key === 'Escape') closeMessageSheet(); };
  document.addEventListener('keydown', sheetKeyHandler);
  document.body.appendChild(backdrop);
  document.body.appendChild(sheet);
}

function showReactionPicker(msg, x, y) {
  closeContextMenu();
  const old = qs('.reaction-picker');
  if (old) old.remove();
  const picker = el(`<div class="reaction-picker">${QUICK_REACTIONS.map((emoji) => `<button type="button" data-quick-react="${escAttr(emoji)}">${esc(emoji)}</button>`).join('')}</div>`);
  document.body.appendChild(picker);
  const rect = picker.getBoundingClientRect();
  picker.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  picker.style.top = `${Math.max(8, Math.min(y - rect.height - 8, window.innerHeight - rect.height - 8))}px`;
  picker.querySelectorAll('[data-quick-react]').forEach((button) => {
    button.addEventListener('click', () => {
      picker.remove();
      toggleReaction(msg.id, button.dataset.quickReact);
    });
  });
  setTimeout(() => {
    const close = (event) => {
      if (!picker.contains(event.target)) {
        picker.remove();
        document.removeEventListener('pointerdown', close, true);
      }
    };
    document.addEventListener('pointerdown', close, true);
  }, 0);
}

async function toggleReaction(messageId, emoji) {
  if (!messageId) return;
  try {
    await api.post(`/messages/${messageId}/reactions`, { emoji });
  } catch (error) {
    toastError(error);
  }
}

function setReply(msg) {
  state.editing = null;
  state.replyTo = msg;
  renderReplySlot();
  const input = qs('#composer-input');
  if (input) input.focus();
}

function startEdit(msg) {
  state.replyTo = null;
  state.editing = msg;
  renderReplySlot();
  const input = qs('#composer-input');
  if (input) {
    input.value = msg.text || '';
    autoGrow(input);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  updateSendButton();
}

async function togglePin(msg) {
  try {
    const result = await api.post(`/messages/${msg.id}/pin`, { pinned: !msg.pinned });
    msg.pinned = result.pinned;
    toast(result.pinned ? t('Сообщение закреплено') : t('Сообщение откреплено'), '', 'ok', 1600);
    await loadPinned(state.currentChatId);
    renderMessages({ keepScroll: true });
  } catch (error) {
    toastError(error);
  }
}

async function deleteMessagePrompt(msg) {
  const ok = await confirmDialog({
    title: t('Удалить сообщение?'),
    text: msg.can_delete ? t('Сообщение будет удалено у всех участников.') : t('Сообщение будет скрыто у вас.'),
    confirmText: t('Удалить'), danger: true, icon: 'trash',
  });
  if (!ok) return;
  deleteMessage(msg, msg.can_delete ? 'all' : 'me');
}

async function deleteMessage(msg, scope) {
  try {
    await api.delete(`/messages/${msg.id}?scope=${scope}`);
    if (scope === 'all') {
      removeMessage(state.currentChatId, msg.id);
    } else {
      removeMessage(state.currentChatId, msg.id);
    }
    renderMessages({ keepScroll: true });
    toast(t('Сообщение удалено'), '', 'ok', 1600);
    emit('chats:refresh');
  } catch (error) {
    toastError(error);
  }
}

function jumpToMessage(messageId) {
  const scroll = qs('#messages-scroll');
  let row = qs(`#msg-${messageId}`);
  if (!row) {
    const list = chatMessages(state.currentChatId);
    if (!list.some((msg) => msg.id === messageId)) {
      api.get(`/chats/${state.currentChatId}/messages?before=${messageId + 25}&limit=50`).then((result) => {
        const existing = chatMessages(state.currentChatId);
        const ids = new Set(existing.map((msg) => msg.id));
        const merged = [...result.messages.filter((msg) => !ids.has(msg.id)), ...existing];
        setChatMessages(state.currentChatId, merged);
        renderMessages({ scrollBottom: false });
        setTimeout(() => jumpToMessage(messageId), 80);
      }).catch(() => {});
      return;
    }
  }
  if (!row) return;
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.add('msg-highlight');
  setTimeout(() => row.classList.remove('msg-highlight'), 1800);
}

function observeViews() {
  if (viewObserver) { viewObserver.disconnect(); viewObserver = null; }
  const chat = current();
  if (!chat || chat.kind !== 'channel' || !('IntersectionObserver' in window)) return;
  viewObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const id = Number(entry.target.dataset.mid);
      if (!id || viewedMessages.has(id)) continue;
      const msg = chatMessages(chat.id).find((item) => item.id === id);
      if (!msg || msg.sender?.id === meId()) continue;
      viewedMessages.add(id);
      api.post(`/messages/${id}/view`).then((result) => {
        msg.views = result.views;
        const node = qs(`#msg-${id} .msg-views`);
        if (node) node.innerHTML = `${icon('eye')}${result.views}`;
      }).catch(() => {});
    }
  }, { threshold: 0.6 });
  qsa('#messages .msg-row[data-mid]').forEach((row) => viewObserver.observe(row));
}

// ---- Voice playback -------------------------------------------------------
function bindVoicePlayers() {
  qsa('#messages .voice-msg').forEach((node) => {
    const button = node.querySelector('.voice-play');
    if (!button) return;
    button.addEventListener('click', () => playVoice(node));
  });
}

function playVoice(node) {
  const url = node.dataset.audio;
  const id = Number(node.dataset.msg);
  if (!url) return;
  const iconNode = node.querySelector('.voice-play');
  if (voiceAudio && voiceMessageId === id) {
    if (!voiceAudio.paused) {
      voiceAudio.pause();
      iconNode.innerHTML = icon('play');
    } else {
      voiceAudio.play();
      iconNode.innerHTML = icon('pause');
    }
    return;
  }
  if (voiceAudio) {
    voiceAudio.pause();
    const old = qs(`.voice-msg[data-msg="${voiceMessageId}"] .voice-play`);
    if (old) old.innerHTML = icon('play');
  }
  voiceAudio = new Audio(url);
  voiceMessageId = id;
  iconNode.innerHTML = icon('pause');
  const bars = [...node.querySelectorAll('.voice-wave span')];
  const timeLabel = node.querySelector('.voice-time span');
  voiceAudio.addEventListener('timeupdate', () => {
    const ratio = voiceAudio.duration ? voiceAudio.currentTime / voiceAudio.duration : 0;
    bars.forEach((bar, index) => bar.classList.toggle('played', index / bars.length <= ratio));
    if (timeLabel) timeLabel.textContent = formatDuration(voiceAudio.currentTime);
  });
  voiceAudio.addEventListener('ended', () => {
    iconNode.innerHTML = icon('play');
    bars.forEach((bar) => bar.classList.remove('played'));
    if (timeLabel) timeLabel.textContent = '0:00';
  });
  voiceAudio.play().catch(() => {
    iconNode.innerHTML = icon('play');
    toast(t('Не удалось воспроизвести аудио'), '', 'error');
  });
}

// ---- Composer -------------------------------------------------------------
function renderComposer() {
  const stack = qs('#composer-stack');
  const chat = current();
  if (!stack || !chat) return;
  if (!chat.can_send) {
    stack.innerHTML = `
      <div class="inline-note info">
        ${icon('megaphone')}
        <span>${esc(t('Только администраторы могут публиковать в этом канале.'))}</span>
      </div>
    `;
    return;
  }
  const existing = qs('#composer-input');
  const draft = existing ? existing.value : '';
  stack.innerHTML = `
    <div id="reply-slot"></div>
    <div id="upload-slot"></div>
    <div id="record-slot"></div>
    <div class="composer-tools-row">
      <div class="composer">
        <button type="button" class="icon-btn" data-attach title="${escAttr(t('Прикрепить'))}" aria-label="${escAttr(t('Прикрепить'))}">${icon('paperclip')}</button>
        <textarea class="composer-input" id="composer-input" rows="1" placeholder="${escAttr(t('Написать сообщение…'))}" maxlength="8000"></textarea>
        <div class="composer-actions">
          <button type="button" class="icon-btn key-send-btn" data-key title="${escAttr(t('Отправить ключ'))}">${icon('key')}</button>
          <button type="button" class="icon-btn" data-emoji-btn title="${escAttr(t('Эмодзи'))}">${icon('smile')}</button>
          <button type="button" class="icon-btn" data-sticker-btn title="${escAttr(t('Стикеры'))}">${icon('sticker')}</button>
        </div>
      </div>
      <button type="button" class="send-btn mic" id="send-btn" title="${escAttr(t('Записать голосовое'))}">${icon('mic')}</button>
    </div>
    <div class="composer-hint">${esc(t('Enter — отправить · Shift+Enter — новая строка'))}</div>
  `;
  const input = qs('#composer-input');
  input.value = draft;
  autoGrow(input);
  bindComposer();
  renderReplySlot();
  renderUploadSlot();
  renderRecordSlot();
  updateSendButton();
}

function bindComposer() {
  const input = qs('#composer-input');
  const send = qs('#send-btn');
  if (!input || !send) return;
  input.addEventListener('input', () => {
    autoGrow(input);
    updateSendButton();
    signalTyping();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && (state.settings?.send_on_enter !== false)) {
      event.preventDefault();
      sendCurrent().catch(() => {});
    }
  });
  input.addEventListener('paste', (event) => {
    const items = event.clipboardData?.items || [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          uploadAndAttach(file);
          return;
        }
      }
    }
  });
  send.addEventListener('click', () => sendCurrent().catch(() => {}));
  const attach = qs('[data-attach]');
  if (attach) attach.addEventListener('click', () => openAttachMenu(attach));
  const emoji = qs('[data-emoji-btn]');
  if (emoji) emoji.addEventListener('click', () => openEmojiPicker(emoji, (value) => insertAtCursor(value)));
  const sticker = qs('[data-sticker-btn]');
  if (sticker) sticker.addEventListener('click', () => openStickerPicker(sticker, (item) => sendSticker(item)));
  const key = qs('[data-key]');
  if (key) key.addEventListener('click', () => openKeyPicker(sendKeyToChat));
}

function autoGrow(input) {
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(168, input.scrollHeight)}px`;
}

function updateSendButton() {
  const button = qs('#send-btn');
  const input = qs('#composer-input');
  if (!button) return;
  const has = Boolean(input?.value.trim() || state.pendingAttachment || state.upload);
  button.classList.toggle('mic', !has);
  button.innerHTML = icon(has ? 'send' : 'mic');
  button.title = has ? t('Отправить') : t('Записать голосовое');
}

function renderReplySlot() {
  const slot = qs('#reply-slot');
  if (!slot) return;
  if (state.editing) {
    slot.innerHTML = `
      <div class="edit-bar">
        <span class="r-line"></span>
        <div class="r-main">
          <div class="r-title">${esc(t('Редактирование'))}</div>
          <div class="r-text">${esc(state.editing.text || previewText(state.editing))}</div>
        </div>
        <button type="button" class="icon-btn" data-cancel-reply>${icon('x')}</button>
      </div>
    `;
  } else if (state.replyTo) {
    slot.innerHTML = `
      <div class="reply-bar">
        <span class="r-line"></span>
        <div class="r-main">
          <div class="r-title">${esc(t('Ответ'))} ${esc(state.replyTo.sender?.name || '')}</div>
          <div class="r-text">${esc(previewText(state.replyTo) || t('Вложение'))}</div>
        </div>
        <button type="button" class="icon-btn" data-cancel-reply>${icon('x')}</button>
      </div>
    `;
  } else {
    slot.innerHTML = '';
  }
  const cancel = slot.querySelector('[data-cancel-reply]');
  if (cancel) {
    cancel.addEventListener('click', () => {
      if (state.editing) {
        state.editing = null;
        const input = qs('#composer-input');
        if (input) { input.value = ''; autoGrow(input); }
      }
      state.replyTo = null;
      renderReplySlot();
      updateSendButton();
    });
  }
}

function renderUploadSlot() {
  const slot = qs('#upload-slot');
  if (!slot) return;
  if (state.upload) {
    const upload = state.upload;
    slot.innerHTML = `
      <div class="upload-strip">
        <div class="upload-card">
          <span class="up-preview">${upload.preview ? `<img src="${escAttr(upload.preview)}" alt="" class="up-preview">` : icon('file')}</span>
          <div class="up-main">
            <div class="up-name">${esc(upload.name)}</div>
            <div class="up-bar"><span style="width:${upload.progress || 0}%"></span></div>
          </div>
          <button type="button" class="up-cancel" data-cancel-upload>${icon('x')}</button>
        </div>
      </div>
    `;
  } else if (state.pendingAttachment) {
    const pending = state.pendingAttachment;
    const att = pending.attachment;
    const preview = pending.preview
      ? `<img src="${escAttr(pending.preview)}" alt="" class="up-preview">`
      : `<span class="up-preview">${icon(fileIconFor(att.mime, att.name))}</span>`;
    slot.innerHTML = `
      <div class="upload-strip">
        <div class="upload-card">
          ${preview}
          <div class="up-main">
            <div class="up-name">${esc(att.name || t('Вложение'))}</div>
            <div class="tiny muted">${esc(formatSize(att.size || 0))} · ${esc(t('Готово к отправке'))}</div>
          </div>
          <button type="button" class="up-cancel" data-cancel-upload>${icon('x')}</button>
        </div>
      </div>
    `;
  } else {
    slot.innerHTML = '';
  }
  const cancel = slot.querySelector('[data-cancel-upload]');
  if (cancel) {
    cancel.addEventListener('click', () => {
      if (state.upload?.xhr) state.upload.xhr.abort();
      state.upload = null;
      state.pendingAttachment = null;
      renderUploadSlot();
      updateSendButton();
    });
  }
}

function insertAtCursor(value) {
  const input = qs('#composer-input');
  if (!input) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = `${input.value.slice(0, start)}${value}${input.value.slice(end)}`;
  const position = start + value.length;
  input.setSelectionRange(position, position);
  input.focus();
  autoGrow(input);
  updateSendButton();
}

export function insertComposerText(text) {
  insertAtCursor(text);
}

function signalTyping() {
  if (!state.currentChatId) return;
  if (!typingActive) {
    typingActive = true;
    sendWs({ type: 'typing', chat_id: state.currentChatId, state: true });
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingActive = false;
    sendWs({ type: 'typing', chat_id: state.currentChatId, state: false });
  }, 2400);
}

function stopTyping() {
  clearTimeout(typingTimer);
  if (typingActive && state.currentChatId) {
    typingActive = false;
    sendWs({ type: 'typing', chat_id: state.currentChatId, state: false });
  }
}

async function sendCurrent() {
  const input = qs('#composer-input');
  const text = (input?.value || '').trim();
  if (state.editing) {
    if (!text) return;
    return saveEdit(text);
  }
  if (state.pendingAttachment) {
    const pending = state.pendingAttachment;
    return sendMessage({ text, kind: pending.kind, attachment: pending.attachment });
  }
  if (text) return sendMessage({ text, kind: 'text' });
  startRecording();
}

async function sendMessage({ text, kind = 'text', attachment = null }) {
  const chat = current();
  if (!chat) return;
  if (!text && !attachment) return;
  const body = {
    text,
    kind,
    reply_to_id: state.replyTo?.id || null,
    client_id: uid(),
  };
  if (attachment) {
    body.attachment = {
      url: attachment.url,
      name: attachment.name,
      size: attachment.size,
      mime: attachment.mime,
      width: attachment.width,
      height: attachment.height,
      duration: attachment.duration,
      wave: attachment.wave,
      thumb: attachment.thumb,
    };
  }
  try {
    const result = await api.post(`/chats/${chat.id}/messages`, body);
    mergeMessage(chat.id, result.message);
    if (result.ai_message) mergeMessage(chat.id, result.ai_message);
    state.replyTo = null;
    state.pendingAttachment = null;
    state.upload = null;
    const input = qs('#composer-input');
    if (input) { input.value = ''; autoGrow(input); }
    renderReplySlot();
    renderUploadSlot();
    updateSendButton();
    newPillCount = 0;
    renderMessages({ scrollBottom: true });
    maybeMarkRead(true);
    stopTyping();
    emit('message:sent', result.message);
    emit('chats:refresh');
  } catch (error) {
    toastError(error, t('Не удалось отправить сообщение'));
  }
}

async function saveEdit(text) {
  const msg = state.editing;
  if (!msg) return;
  try {
    const result = await api.patch(`/messages/${msg.id}`, { text });
    mergeMessage(msg.chat_id, result.message);
    state.editing = null;
    const input = qs('#composer-input');
    if (input) { input.value = ''; autoGrow(input); }
    renderReplySlot();
    updateSendButton();
    renderMessages({ keepScroll: true });
    toast(t('Сообщение изменено'), '', 'ok', 1600);
  } catch (error) {
    toastError(error);
  }
}

async function sendSticker(sticker) {
  const chat = current();
  if (!chat) return;
  try {
    const result = await api.post(`/chats/${chat.id}/messages`, {
      kind: 'sticker', sticker_id: sticker.id, reply_to_id: state.replyTo?.id || null, client_id: uid(),
    });
    mergeMessage(chat.id, result.message);
    state.replyTo = null;
    renderReplySlot();
    renderMessages({ scrollBottom: true });
    emit('message:sent', result.message);
    emit('chats:refresh');
  } catch (error) {
    toastError(error);
  }
}

// ---- Attachments and recording -------------------------------------------
function openAttachMenu(anchor) {
  const wrap = qs('#composer-wrap');
  if (!wrap) return;
  const old = qs('.attach-menu');
  if (old) old.remove();
  const menu = el(`
    <div class="attach-menu">
      <button type="button" data-attach-kind="photo"><span class="am-ic">${icon('image')}</span><span><span>${esc(t('Фото'))}</span><span class="am-sub">${esc(t('JPG, PNG, WEBP, GIF'))}</span></span></button>
      <button type="button" data-attach-kind="video"><span class="am-ic">${icon('video')}</span><span><span>${esc(t('Видео'))}</span><span class="am-sub">${esc(t('MP4, WEBM, MOV'))}</span></span></button>
      <button type="button" data-attach-kind="file"><span class="am-ic">${icon('file')}</span><span><span>${esc(t('Файл'))}</span><span class="am-sub">${esc(t('Документы и архивы'))}</span></span></button>
      <button type="button" data-attach-kind="voice"><span class="am-ic">${icon('mic')}</span><span><span>${esc(t('Голосовое'))}</span><span class="am-sub">${esc(t('Записать сообщение'))}</span></span></button>
    </div>
  `);
  wrap.appendChild(menu);
  const input = document.createElement('input');
  input.type = 'file';
  input.hidden = true;
  wrap.appendChild(input);
  const close = (event) => {
    if (menu.contains(event.target) || anchor.contains(event.target)) return;
    menu.remove();
    input.remove();
    document.removeEventListener('pointerdown', close, true);
  };
  setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
  menu.querySelectorAll('[data-attach-kind]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.attachKind;
      menu.remove();
      if (kind === 'voice') {
        input.remove();
        startRecording();
        return;
      }
      input.accept = kind === 'photo' ? 'image/*' : kind === 'video' ? 'video/*' : '';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (file) uploadAndAttach(file);
        input.remove();
      };
      input.click();
    });
  });
}

async function uploadAndAttach(file) {
  if (!file) return;
  const kind = file.type.startsWith('image/') ? 'photo' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'voice' : 'file';
  const upload = {
    name: file.name,
    progress: 0,
    preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
  };
  state.upload = upload;
  renderUploadSlot();
  try {
    const result = await api.upload(file, kind, (progress) => {
      upload.progress = progress;
      renderUploadSlot();
    });
    const meta = result.file;
    let messageKind = 'file';
    if (meta.kind === 'gif') messageKind = 'gif';
    else if (meta.kind === 'photo') messageKind = 'photo';
    else if (meta.kind === 'video') messageKind = 'video';
    else if (meta.kind === 'voice' || meta.kind === 'audio') messageKind = 'voice';
    else if (meta.kind === 'sticker') messageKind = 'sticker';
    state.pendingAttachment = {
      kind: messageKind,
      attachment: {
        url: meta.url,
        name: meta.name,
        size: meta.size,
        mime: meta.mime,
        width: meta.width,
        height: meta.height,
        duration: meta.duration,
      },
      preview: upload.preview,
    };
    state.upload = null;
    renderUploadSlot();
    updateSendButton();
    const input = qs('#composer-input');
    if (input) input.focus();
  } catch (error) {
    state.upload = null;
    renderUploadSlot();
    updateSendButton();
    toastError(error, t('Не удалось загрузить файл'));
  }
}

function renderRecordSlot() {
  const slot = qs('#record-slot');
  if (!slot) return;
  if (!recording) { slot.innerHTML = ''; return; }
  slot.innerHTML = `
    <div class="record-bar">
      <span class="record-dot"></span>
      <span class="record-time" data-record-time>0:00</span>
      <div class="record-wave">${Array.from({ length: 28 }, (_, index) => `<span style="--h:${30 + ((index * 13) % 55)}"></span>`).join('')}</div>
      <div class="record-actions">
        <button type="button" class="icon-btn" data-record-cancel title="${escAttr(t('Отмена'))}">${icon('trash')}</button>
        <button type="button" class="icon-btn accent" data-record-send title="${escAttr(t('Отправить'))}">${icon('send')}</button>
      </div>
    </div>
  `;
  slot.querySelector('[data-record-cancel]').addEventListener('click', () => stopRecording(false));
  slot.querySelector('[data-record-send]').addEventListener('click', () => stopRecording(true));
}

async function startRecording() {
  if (recording) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    toast(t('Запись голоса не поддерживается браузером'), '', 'error');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
      .find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      const seconds = recording ? (Date.now() - recording.startedAt) / 1000 : 0;
      const data = recording;
      recording = null;
      clearInterval(recordTimer);
      renderRecordSlot();
      if (data?.send && chunks.length) {
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
        uploadVoice(file, seconds);
      }
    };
    recording = { recorder, chunks, startedAt: Date.now(), send: true, stream };
    recorder.start(250);
    renderRecordSlot();
    recordTimer = setInterval(() => {
      const label = qs('[data-record-time]');
      if (label && recording) label.textContent = formatDuration((Date.now() - recording.startedAt) / 1000);
      const bars = qsa('.record-wave span');
      bars.forEach((bar) => {
        bar.style.setProperty('--h', `${20 + Math.round(Math.random() * 70)}`);
      });
    }, 120);
  } catch {
    toast(t('Разрешите доступ к микрофону'), '', 'error');
  }
}

function stopRecording(send) {
  if (!recording) return;
  recording.send = send;
  try { recording.recorder.stop(); } catch { /* ignore */ }
}

async function uploadVoice(file, seconds) {
  const upload = { name: t('Голосовое сообщение'), progress: 0, preview: null };
  state.upload = upload;
  renderUploadSlot();
  try {
    const result = await api.upload(file, 'voice', (progress) => {
      upload.progress = progress;
      renderUploadSlot();
    });
    state.upload = null;
    const meta = result.file;
    await sendMessage({
      text: '',
      kind: 'voice',
      attachment: {
        url: meta.url, name: meta.name, size: meta.size, mime: meta.mime,
        duration: Math.max(1, Math.round(seconds)),
      },
    });
  } catch (error) {
    state.upload = null;
    renderUploadSlot();
    toastError(error, t('Не удалось отправить голосовое'));
  }
}

// ---- Conversation bindings ------------------------------------------------
function bindConversation() {
  bindHeader();
  const scroll = qs('#messages-scroll');
  if (scroll) {
    scroll.addEventListener('scroll', () => {
      const list = chatMessages(state.currentChatId);
      if (scroll.scrollTop < 90 && state.hasMore.get(state.currentChatId) && list.length) {
        loadMessages(state.currentChatId, { before: list[0].id });
      }
      if (isNearBottom()) {
        newPillCount = 0;
        const pill = qs('[data-new-pill]');
        if (pill) pill.remove();
        maybeMarkRead();
      }
    });
  }
  const conversation = qs('#conversation');
  if (!conversation) return;
  let dragDepth = 0;
  conversation.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    dragDepth += 1;
    showDropOverlay(conversation);
  });
  conversation.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) hideDropOverlay();
  });
  conversation.addEventListener('dragover', (event) => event.preventDefault());
  conversation.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    hideDropOverlay();
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadAndAttach(file);
  });
}

function showDropOverlay(parent) {
  if (qs('.drop-overlay', parent)) return;
  parent.appendChild(el(`
    <div class="drop-overlay">
      <div class="drop-card">${icon('upload')}<b>${esc(t('Отпустите файл'))}</b><span>${esc(t('Фото, видео или документ'))}</span></div>
    </div>
  `));
}

function hideDropOverlay() {
  qsa('.drop-overlay').forEach((node) => node.remove());
}

function isNearBottom() {
  const scroll = qs('#messages-scroll');
  if (!scroll) return true;
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 130;
}

function maybeMarkRead(force = false) {
  const chat = current();
  if (!chat || document.hidden) return;
  if (!force && !isNearBottom()) return;
  const list = chatMessages(chat.id);
  const lastIncoming = [...list].reverse().find((msg) => msg.sender?.id !== meId() && msg.kind !== 'system');
  if (!lastIncoming) return;
  if (lastIncoming.id <= Number(chat.last_read_id || 0)) return;
  if (state.lastReadSent.get(chat.id) === lastIncoming.id) return;
  state.lastReadSent.set(chat.id, lastIncoming.id);
  api.post(`/chats/${chat.id}/read`, { message_id: lastIncoming.id }).then(() => {
    chat.last_read_id = lastIncoming.id;
    chat.unread = 0;
    const summary = getChat(chat.id);
    if (summary) { summary.last_read_id = lastIncoming.id; summary.unread = 0; }
    emit('counts:changed');
  }).catch(() => {});
}

// ---- Chat search ----------------------------------------------------------
function openChatSearch() {
  const chat = current();
  if (!chat) return;
  const modal = openModal({
    title: t('Поиск в чате'),
    icon: 'search',
    body: `
      <div class="form-stack">
        <div class="search-box">${icon('search')}<input id="chat-search-input" type="search" placeholder="${escAttr(t('Введите текст'))}" autocomplete="off"></div>
        <div id="chat-search-results"><div class="search-hint">${esc(t('Введите минимум 2 символа'))}</div></div>
      </div>
    `,
  });
  const input = modal.body.querySelector('#chat-search-input');
  const results = modal.body.querySelector('#chat-search-results');
  const search = debounce(async () => {
    const query = input.value.trim();
    if (query.length < 2) {
      results.innerHTML = `<div class="search-hint">${esc(t('Введите минимум 2 символа'))}</div>`;
      return;
    }
    results.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
    try {
      const data = await api.get(`/messages/search?chat_id=${chat.id}&q=${encodeURIComponent(query)}`);
      if (!data.results.length) {
        results.innerHTML = `<div class="search-hint">${esc(t('Ничего не найдено'))}</div>`;
        return;
      }
      results.innerHTML = `<div class="user-list">${data.results.map((item) => `
        <div class="search-result" data-result="${item.message.id}">
          ${avatar({ ...(item.message.sender || {}), kind: 'user' }, { size: 'sm' })}
          <div class="search-result-main">
            <div class="search-result-title">${esc(item.message.sender?.name || '')} <span class="tiny muted-2">${esc(formatTime(item.message.created_at))}</span></div>
            <div class="search-result-sub">${esc(previewText(item.message))}</div>
          </div>
          ${icon('chevron-right', 'sm muted-2')}
        </div>
      `).join('')}</div>`;
      results.querySelectorAll('[data-result]').forEach((node) => {
        node.addEventListener('click', () => {
          modal.close();
          jumpToMessage(Number(node.dataset.result));
        });
      });
    } catch (error) {
      results.innerHTML = `<div class="search-hint">${esc(error.message || '')}</div>`;
    }
  }, 300);
  input.addEventListener('input', search);
  setTimeout(() => input.focus(), 50);
}

// ---- Threads / comments ---------------------------------------------------
async function openThread(post) {
  const chat = current();
  if (!chat) return;
  const postMessage = post || chatMessages(chat.id).find((msg) => msg.id === post?.id);
  threadState = { postId: post.id, drawer: null };
  const drawer = openDrawer({
    title: t('Комментарии'),
    wide: true,
    body: `
      <div class="thread-view" id="thread-view">
        <div class="thread-post">${postMessage ? `<div class="bubble">${bubbleContent(postMessage, chat, postMessage.sender?.id === meId())}</div>` : ''}</div>
        <div class="thread-list" id="thread-list"><div class="search-hint"><span class="spinner"></span></div></div>
        <div class="thread-composer">
          <textarea class="input" id="thread-input" rows="1" maxlength="8000" placeholder="${escAttr(t('Написать комментарий…'))}"></textarea>
          <button type="button" class="send-btn" id="thread-send">${icon('send')}</button>
        </div>
      </div>
    `,
  });
  threadState.drawer = drawer;
  const list = drawer.body.querySelector('#thread-list');
  const input = drawer.body.querySelector('#thread-input');
  const send = drawer.body.querySelector('#thread-send');
  async function load() {
    try {
      const data = await api.get(`/chats/${chat.id}/messages?thread=${post.id}&limit=100`);
      list.innerHTML = data.messages.length
        ? data.messages.map((msg) => renderThreadComment(msg, chat)).join('')
        : `<div class="search-hint">${esc(t('Комментариев пока нет. Будьте первым!'))}</div>`;
      bindThreadComments(list);
    } catch (error) {
      list.innerHTML = `<div class="search-hint">${esc(error.message || '')}</div>`;
    }
  }
  async function submit() {
    const text = input.value.trim();
    if (!text) return;
    try {
      const result = await api.post(`/chats/${chat.id}/messages`, {
        text, kind: 'text', reply_to_id: post.id, client_id: uid(),
      });
      input.value = '';
      await load();
      const scroller = drawer.body;
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      toast(t('Комментарий добавлен'), '', 'ok', 1600);
    } catch (error) {
      toastError(error);
    }
  }
  send.addEventListener('click', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
  });
  drawer.body.querySelector('.drawer-head [data-close]')?.addEventListener('click', () => { threadState = null; });
  await load();
}

function renderThreadComment(msg, chat) {
  const out = msg.sender?.id === meId();
  return `
    <div class="thread-comment ${out ? 'out' : ''}">
      ${avatar({ ...(msg.sender || {}), kind: 'user' }, { size: 'sm' })}
      <div class="thread-comment-main">
        <div class="thread-comment-head"><span class="strong">${esc(msg.sender?.name || '')}</span><span class="tiny muted-2">${esc(formatTime(msg.created_at))}</span></div>
        <div class="thread-comment-text">${richText(msg.text || previewText(msg))}</div>
        ${msg.attachment && msg.kind === 'photo' ? `<img class="thread-image" src="${escAttr(msg.attachment.url)}" alt="">` : ''}
      </div>
    </div>
  `;
}

function bindThreadComments(list) {
  list.querySelectorAll('.thread-image').forEach((image) => {
    image.addEventListener('click', () => lightbox(image.src));
  });
}

// ---- WebSocket handlers ---------------------------------------------------
export function onMessageNew(payload) {
  const msg = payload.message;
  if (!msg) return;
  const chatId = msg.chat_id;
  if (state.messages.has(chatId)) mergeMessage(chatId, msg);
  if (state.currentChatId === chatId) {
    const mine = msg.sender?.id === meId();
    const near = isNearBottom() || mine;
    if (!near) newPillCount += 1;
    renderMessages({ scrollBottom: near });
    if (near) maybeMarkRead();
    if (threadState && msg.reply_to_id === threadState.postId && threadState.drawer) {
      const list = threadState.drawer.body.querySelector('#thread-list');
      if (list) {
        const chat = current();
        const empty = list.querySelector('.search-hint');
        if (empty) list.innerHTML = '';
        list.insertAdjacentHTML('beforeend', renderThreadComment(msg, chat));
      }
    }
  }
}

export function onMessageUpdate(payload) {
  const msg = payload.message;
  if (!msg) return;
  if (state.messages.has(msg.chat_id)) mergeMessage(msg.chat_id, msg);
  if (state.currentChatId === msg.chat_id) renderMessages({ keepScroll: true });
}

export function onMessageDelete(payload) {
  if (!payload.chat_id) return;
  if (state.messages.has(payload.chat_id)) removeMessage(payload.chat_id, payload.message_id);
  if (state.currentChatId === payload.chat_id) {
    renderMessages({ keepScroll: true });
    loadPinned(payload.chat_id);
  }
}

export function onMessageReaction(payload) {
  if (!payload.chat_id) return;
  const list = chatMessages(payload.chat_id);
  const msg = list.find((item) => item.id === payload.message_id);
  if (!msg) return;
  msg.reactions = payload.reactions || [];
  if (state.currentChatId === payload.chat_id) renderMessages({ keepScroll: true });
}

export function onMessageViews(payload) {
  if (!payload.chat_id) return;
  const msg = chatMessages(payload.chat_id).find((item) => item.id === payload.message_id);
  if (!msg) return;
  msg.views = payload.views;
  if (state.currentChatId === payload.chat_id) {
    const node = qs(`#msg-${payload.message_id} .msg-views`);
    if (node) node.innerHTML = `${icon('eye')}${payload.views}`;
  }
}

export function onRead(payload) {
  markStatus(payload.chat_id, payload.message_id, 'read');
}

export function onDelivered(payload) {
  markStatus(payload.chat_id, payload.message_id, 'delivered');
}

function markStatus(chatId, messageId, status) {
  const list = chatMessages(chatId);
  if (!list.length) return;
  for (const msg of list) {
    if (msg.sender?.id === meId() && msg.id <= messageId) {
      if (status === 'read' || msg.status !== 'read') msg.status = status;
      if (state.currentChatId === chatId) {
        const meta = qs(`#msg-${msg.id} .msg-meta`);
        if (meta) {
          const ticks = meta.querySelector('.ticks');
          if (ticks) ticks.outerHTML = statusTicks(msg.status);
          else meta.insertAdjacentHTML('beforeend', statusTicks(msg.status));
        }
      }
    }
  }
}

export function onTyping(payload) {
  if (!payload.chat_id) return;
  setTyping(payload.chat_id, payload.user_id, payload.name, payload.state);
  if (state.currentChatId === payload.chat_id) renderSubtitle();
}

export function onPresence(payload) {
  if (payload.online) state.online.add(Number(payload.user_id));
  else state.online.delete(Number(payload.user_id));
  const chat = current();
  if (chat?.kind === 'direct' && chat.peer?.id === payload.user_id) {
    chat.peer.online = payload.online;
    chat.peer.last_seen = payload.last_seen;
    renderSubtitle();
  }
  const summary = state.chats.find((item) => item.peer?.id === payload.user_id);
  if (summary) summary.online = payload.online;
}

export function onChatMeta(chat) {
  if (!chat || state.currentChatId !== chat.id) return;
  state.currentChat = { ...(state.currentChat || {}), ...chat };
  renderHeader();
  renderSubtitle();
}
