// TELEIBO — application state and a tiny typed event bus.
const TOKEN_KEY = 'teleibo.token';

export const bus = new EventTarget();

export function emit(type, detail = null) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}

export function on(type, handler) {
  const wrapped = (event) => handler(event.detail);
  bus.addEventListener(type, wrapped);
  return () => bus.removeEventListener(type, wrapped);
}

export const state = {
  token: null,
  me: null,
  settings: {},
  privacy: {},
  hasPin: false,
  sessionId: null,
  chats: [],
  counts: { main: 0, archive: 0, hidden: 0 },
  currentChatId: null,
  currentChat: null,
  messages: new Map(),
  hasMore: new Map(),
  thread: null,
  hiddenToken: null,
  hiddenChatIds: new Set(),
  hiddenUnlocked: false,
  online: new Set(),
  typing: new Map(),
  ws: null,
  wsReady: false,
  wsReconnect: 0,
  view: 'chats',
  filter: 'all',
  search: '',
  stickers: null,
  aiStatus: null,
  calls: [],
  activeCall: null,
  replyTo: null,
  editing: null,
  uploads: [],
  lastReadSent: new Map(),
  unreadDivider: new Map(),
  emojiRecents: [],
  emojiFavorites: [],
  soundOn: true,
  ready: false,
};

export function loadToken() {
  try {
    state.token = localStorage.getItem(TOKEN_KEY) || null;
  } catch {
    state.token = null;
  }
  return state.token;
}

export function saveToken(token) {
  state.token = token;
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage may be unavailable */ }
}

// ---- Saved accounts -------------------------------------------------------
// TELEIBO keeps a small local list of accounts the user has already signed in
// to. Each entry keeps its own token so switching back does not require the
// password again. The list lives only in this browser.
const ACCOUNTS_KEY = 'accounts';
const MAX_SAVED_ACCOUNTS = 10;

function userFromMe(me) {
  return me?.user || me || null;
}

export function savedAccounts() {
  const list = readJSON(ACCOUNTS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item && item.id && item.token && item.username);
}

export function rememberAccount(me, token) {
  const user = userFromMe(me);
  if (!user || !user.id || !token) return null;
  const record = {
    id: Number(user.id),
    name: user.name || '',
    username: user.username || '',
    public_id: user.public_id || '',
    avatar_url: user.avatar_url || null,
    token,
    saved_at: Date.now(),
  };
  const others = savedAccounts().filter((item) => Number(item.id) !== record.id);
  const next = [record, ...others].slice(0, MAX_SAVED_ACCOUNTS);
  storeJSON(ACCOUNTS_KEY, next);
  return record;
}

export function forgetAccount(id) {
  if (!id) return;
  const next = savedAccounts().filter((item) => Number(item.id) !== Number(id));
  storeJSON(ACCOUNTS_KEY, next);
}

export function forgetAccountByToken(token) {
  if (!token) return;
  const next = savedAccounts().filter((item) => item.token !== token);
  storeJSON(ACCOUNTS_KEY, next);
}

export function activeSavedAccount() {
  if (!state.token) return null;
  return savedAccounts().find((item) => item.token === state.token) || null;
}

export function clearAuth() {
  saveToken(null);
  state.me = null;
  state.settings = {};
  state.privacy = {};
  state.hasPin = false;
  state.sessionId = null;
  state.chats = [];
  state.counts = { main: 0, archive: 0, hidden: 0 };
  state.currentChatId = null;
  state.currentChat = null;
  state.messages.clear();
  state.hasMore.clear();
  state.thread = null;
  state.hiddenToken = null;
  state.hiddenChatIds.clear();
  state.hiddenUnlocked = false;
  state.online.clear();
  state.typing.clear();
  state.stickers = null;
  state.activeCall = null;
  state.ready = false;
}

export function getChat(chatId) {
  return state.chats.find((chat) => chat.id === Number(chatId)) || null;
}

export function upsertChat(chat) {
  if (!chat) return null;
  const index = state.chats.findIndex((item) => item.id === chat.id);
  if (index >= 0) {
    state.chats[index] = { ...state.chats[index], ...chat };
    return state.chats[index];
  }
  state.chats.push(chat);
  return chat;
}

export function removeChat(chatId) {
  state.chats = state.chats.filter((chat) => chat.id !== Number(chatId));
  state.messages.delete(Number(chatId));
  state.hasMore.delete(Number(chatId));
}

export function chatMessages(chatId) {
  return state.messages.get(Number(chatId)) || [];
}

export function setChatMessages(chatId, messages) {
  state.messages.set(Number(chatId), messages);
}

export function mergeMessage(chatId, message) {
  const id = Number(chatId);
  const list = state.messages.get(id) || [];
  const index = list.findIndex((item) => (
    item.id === message.id || (message.client_id && item.client_id === message.client_id)
  ));
  if (index >= 0) {
    list[index] = { ...list[index], ...message };
    state.messages.set(id, list);
    return list[index];
  }
  list.push(message);
  list.sort((a, b) => (a.id || 0) - (b.id || 0));
  state.messages.set(id, list);
  return message;
}

export function removeMessage(chatId, messageId) {
  const id = Number(chatId);
  const list = state.messages.get(id);
  if (!list) return;
  state.messages.set(id, list.filter((item) => item.id !== Number(messageId)));
}

export function isOnline(userId) {
  return state.online.has(Number(userId));
}

export function setTyping(chatId, userId, name, active) {
  const id = Number(chatId);
  const map = state.typing.get(id) || new Map();
  if (active) map.set(Number(userId), { name, at: Date.now() });
  else map.delete(Number(userId));
  if (map.size) state.typing.set(id, map);
  else state.typing.delete(id);
}

export function typingNames(chatId) {
  const map = state.typing.get(Number(chatId));
  if (!map) return [];
  const now = Date.now();
  for (const [userId, value] of map) {
    if (now - value.at > 7000) map.delete(userId);
  }
  return [...map.values()].map((item) => item.name);
}

export function totalUnread() {
  return state.chats.reduce((sum, chat) => sum + (chat.unread || 0), 0);
}

export function storeJSON(key, value) {
  try { localStorage.setItem(`teleibo.${key}`, JSON.stringify(value)); } catch { /* ignore */ }
}

export function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(`teleibo.${key}`);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
