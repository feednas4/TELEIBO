// TELEIBO — DOM helpers, formatting, avatars, overlays and feedback.
import { icon } from './icons.js';
import { t, locale } from './i18n.js';

const AVATAR_PALETTE = [
  ['#5b3b4a', '#2a1a22'], ['#3d4d68', '#1c2433'], ['#3e5a50', '#1b2a25'],
  ['#5f4a32', '#2b2115'], ['#553c63', '#241a2b'], ['#3c5560', '#1a262c'],
  ['#62404b', '#2c1a20'], ['#455a3d', '#1f291b'], ['#4a4a63', '#20202c'],
  ['#5c463c', '#291f1a'],
];

export function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escAttr = esc;

export function el(html) {
  const template = document.createElement('template');
  template.innerHTML = String(html).trim();
  return template.content.firstElementChild;
}

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function debounce(fn, wait = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function throttle(fn, wait = 180) {
  let last = 0;
  let timer = null;
  return (...args) => {
    const now = Date.now();
    const remaining = wait - (now - last);
    if (remaining <= 0) {
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn(...args);
      }, remaining);
    }
  };
}

export function hashString(value) {
  let hash = 0;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function colorPair(seed) {
  return AVATAR_PALETTE[hashString(seed) % AVATAR_PALETTE.length];
}

export function initials(name) {
  const words = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

function kindIcon(kind) {
  if (kind === 'saved') return 'bookmark';
  if (kind === 'ai') return 'sparkles';
  if (kind === 'channel') return 'megaphone';
  if (kind === 'group') return null;
  return null;
}

export function avatar(entity, options = {}) {
  const data = entity || {};
  const name = data.title || data.name || data.username || '?';
  const kind = data.kind || (data.ai ? 'ai' : 'user');
  const size = options.size || '';
  const online = options.online !== undefined ? options.online : Boolean(data.online);
  const [a, b] = colorPair(name || data.id || 'teleibo');
  const cls = ['avatar', size, kind === 'saved' || kind === 'ai' || kind === 'channel' ? `kind-${kind}` : '', online ? 'online' : ''].filter(Boolean).join(' ');
  const title = options.title === false ? '' : ` title="${escAttr(name)}"`;
  const iconName = kindIcon(kind);
  let inner;
  if (data.avatar_url) {
    inner = `<img src="${escAttr(data.avatar_url)}" alt="${escAttr(name)}" loading="lazy">`;
  } else if (iconName) {
    inner = `<span class="initials" style="--av-a:${a};--av-b:${b}">${icon(iconName, 'avatar-icon')}</span>`;
  } else {
    inner = `<span class="initials" style="--av-a:${a};--av-b:${b}">${esc(initials(name))}</span>`;
  }
  return `<span class="${cls}"${title}>${inner}</span>`;
}

export function chatAvatar(chat, options = {}) {
  if (!chat) return avatar({ name: '?' }, options);
  if (chat.kind === 'direct' && chat.peer) {
    return avatar({ ...chat.peer, kind: 'user' }, { ...options, online: options.online ?? chat.online });
  }
  return avatar({ ...chat, name: chat.title, kind: chat.kind }, options);
}

export function userAvatar(user, options = {}) {
  return avatar({ ...(user || {}), kind: 'user' }, options);
}

// ---- Dates ---------------------------------------------------------------
function dateValue(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatTime(value) {
  const date = dateValue(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' }).format(date);
}

export function formatDate(value, withYear = false) {
  const date = dateValue(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(locale(), {
    day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
  }).format(date);
}

export function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function dayLabel(value) {
  const date = dateValue(value);
  if (!date) return '';
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, now)) return t('Сегодня');
  if (isSameDay(date, yesterday)) return t('Вчера');
  return formatDate(date, date.getFullYear() !== now.getFullYear());
}

export function formatChatTime(value) {
  const date = dateValue(value);
  if (!date) return '';
  const now = new Date();
  if (isSameDay(date, now)) return formatTime(date);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return t('Вчера');
  const diff = (now - date) / 86400000;
  if (diff < 7) {
    return new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(date);
  }
  return new Intl.DateTimeFormat(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' }).format(date);
}

export function timeAgo(value) {
  const date = dateValue(value);
  if (!date) return '';
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return t('Только что');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${t('мин')}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${t('ч')}`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} ${t('д')}`;
  return formatDate(date);
}

export function formatLastSeen(value) {
  const date = dateValue(value);
  if (!date) return t('Был(а) недавно');
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return t('Был(а) только что');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${t('Был(а)')} ${minutes} ${t('мин назад')}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${t('Был(а)')} ${hours} ${t('ч назад')}`;
  if (hours < 48) return `${t('Был(а) вчера в')} ${formatTime(date)}`;
  return `${t('Был(а)')} ${formatDate(date)}`;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
}

// ---- Text ----------------------------------------------------------------
export function richText(text) {
  let output = esc(text || '');
  const blocks = [];
  output = output.replace(/```([\s\S]*?)```/g, (_, code) => {
    blocks.push(`<pre><code>${code.replace(/^\n+|\n+$/g, '')}</code></pre>`);
    return `\u0000B${blocks.length - 1}\u0000`;
  });
  output = output.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  output = output.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  output = output.replace(/__([^_\n]+)__/g, '<b>$1</b>');
  output = output.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?]|$)/g, '$1<i>$2</i>');
  output = output.replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  output = output.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    const trailing = (url.match(/[).,!?;:]+$/) || [''])[0];
    const clean = trailing ? url.slice(0, -trailing.length) : url;
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>${trailing}`;
  });
  output = output.replace(/(^|[\s>])@([a-zA-Z0-9_]{3,24})/g, '$1<a href="#" data-mention="$2">@$2</a>');
  output = output.replace(/\n/g, '<br>');
  output = output.replace(/\u0000B(\d+)\u0000/g, (_, index) => blocks[Number(index)] || '');
  return output;
}

export function highlight(text, query) {
  const safe = esc(text || '');
  if (!query) return safe;
  const needle = String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!needle) return safe;
  try {
    return safe.replace(new RegExp(`(${needle})`, 'ig'), '<mark>$1</mark>');
  } catch {
    return safe;
  }
}

export function previewText(message) {
  if (!message) return '';
  if (message.deleted) return t('Сообщение удалено');
  const kind = message.kind;
  if (kind === 'sticker') return `${message.attachment?.emoji || '🙂'} ${t('Стикер')}`;
  if (kind === 'photo') return `${t('Фото')}${message.text ? ` · ${message.text}` : ''}`;
  if (kind === 'video') return `${t('Видео')}${message.text ? ` · ${message.text}` : ''}`;
  if (kind === 'gif') return `GIF${message.text ? ` · ${message.text}` : ''}`;
  if (kind === 'voice') return t('Голосовое сообщение');
  if (kind === 'file') return message.attachment?.name || t('Файл');
  if (kind === 'call') {
    const meta = message.meta || {};
    return meta.status === 'missed' ? t('Пропущенный звонок') : t('Звонок');
  }
  return message.text || '';
}

// ---- Feedback ------------------------------------------------------------
const toastRoot = () => document.getElementById('toasts') || document.body;

export function toast(title, text = '', kind = 'info', timeout = 4200) {
  const node = el(`
    <div class="toast ${kind}">
      <span class="t-ic">${icon(kind === 'error' ? 'alert' : kind === 'ok' ? 'check' : 'info')}</span>
      <div class="t-main">
        <div class="t-title">${esc(title)}</div>
        ${text ? `<div class="t-text">${esc(text)}</div>` : ''}
      </div>
    </div>
  `);
  toastRoot().appendChild(node);
  const remove = () => {
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 260);
  };
  const timer = setTimeout(remove, timeout);
  node.addEventListener('click', () => { clearTimeout(timer); remove(); });
  return node;
}

export function toastError(error, fallbackTitle) {
  const code = error && error.code ? error.code : 'unknown';
  const message = error && error.message && !error.message.startsWith('http_')
    ? error.message
    : t('Что-то пошло не так');
  import('./i18n.js').then(({ errorText }) => {
    toast(fallbackTitle || t('Ошибка'), errorText(code, message), 'error', 5200);
  }).catch(() => {
    toast(fallbackTitle || t('Ошибка'), message, 'error', 5200);
  });
}

// ---- Layers --------------------------------------------------------------
const layerRoot = () => document.getElementById('layer');
const layerStack = [];

function refreshLayer() {
  const root = layerRoot();
  if (!root) return;
  root.classList.toggle('show', root.childElementCount > 0);
}

export function openModal(options = {}) {
  const {
    title = '', subtitle = '', icon: headIcon = '', body = '', footer = '',
    wide = false, tall = false, className = '', onClose = null, dismissible = true,
  } = options;
  const overlay = el(`
    <div class="overlay">
      <div class="modal ${wide ? 'wide' : ''} ${tall ? 'tall' : ''} ${className}">
        ${title || subtitle || headIcon ? `
          <div class="modal-head">
            ${headIcon ? `<span class="modal-icon">${icon(headIcon)}</span>` : ''}
            <div class="grow">
              <h2>${esc(title)}</h2>
              ${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ''}
            </div>
            <button class="modal-close" data-close aria-label="${escAttr(t('Закрыть'))}">${icon('x')}</button>
          </div>` : ''}
        <div class="modal-body"></div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>
  `);
  const bodyNode = overlay.querySelector('.modal-body');
  if (body instanceof Node) bodyNode.appendChild(body);
  else bodyNode.innerHTML = body;
  const entry = { overlay, onClose, dismissible };
  const close = () => {
    if (!overlay.isConnected) return;
    overlay.remove();
    const index = layerStack.indexOf(entry);
    if (index >= 0) layerStack.splice(index, 1);
    refreshLayer();
    if (onClose) onClose();
  };
  overlay.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) close();
    else if (dismissible && event.target === overlay) close();
  });
  layerRoot().appendChild(overlay);
  layerStack.push(entry);
  refreshLayer();
  setTimeout(() => {
    const focusable = overlay.querySelector('input, textarea, select, button.primary, button');
    if (focusable) focusable.focus({ preventScroll: true });
  }, 30);
  return { overlay, root: overlay, body: bodyNode, footer: overlay.querySelector('.modal-foot'), close };
}

export function openDrawer(options = {}) {
  const { title = '', body = '', footer = '', wide = false, onClose = null } = options;
  const backdrop = el('<div class="drawer-backdrop"></div>');
  const drawer = el(`
    <aside class="drawer ${wide ? 'wide' : ''}">
      <div class="drawer-head">
        <h2>${esc(title)}</h2>
        <button class="icon-btn sm" data-close aria-label="${escAttr(t('Закрыть'))}">${icon('x')}</button>
      </div>
      <div class="drawer-body"></div>
      ${footer ? `<div class="drawer-foot">${footer}</div>` : ''}
    </aside>
  `);
  const bodyNode = drawer.querySelector('.drawer-body');
  if (body instanceof Node) bodyNode.appendChild(body);
  else bodyNode.innerHTML = body;
  const entry = { overlay: backdrop, drawer, onClose };
  const close = () => {
    if (!drawer.isConnected) return;
    backdrop.remove();
    drawer.remove();
    const index = layerStack.indexOf(entry);
    if (index >= 0) layerStack.splice(index, 1);
    refreshLayer();
    if (onClose) onClose();
  };
  drawer.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) close();
  });
  backdrop.addEventListener('click', close);
  layerRoot().appendChild(backdrop);
  layerRoot().appendChild(drawer);
  layerStack.push(entry);
  refreshLayer();
  requestAnimationFrame(() => drawer.classList.add('open'));
  return { drawer, root: drawer, body: bodyNode, footer: drawer.querySelector('.drawer-foot'), close };
}

export function closeTopLayer() {
  const entry = layerStack[layerStack.length - 1];
  if (!entry) return false;
  if (entry.drawer) {
    entry.drawer.remove();
    entry.overlay.remove();
    layerStack.pop();
    refreshLayer();
    if (entry.onClose) entry.onClose();
  } else if (entry.overlay) {
    entry.overlay.remove();
    layerStack.pop();
    refreshLayer();
    if (entry.onClose) entry.onClose();
  }
  return true;
}

export function closeAllLayers() {
  while (layerStack.length) closeTopLayer();
  const root = layerRoot();
  if (root) {
    root.innerHTML = '';
    root.classList.remove('show');
  }
}

export function confirmDialog(options = {}) {
  const {
    title = t('Подтвердить'), text = '', confirmText = t('Подтвердить'),
    cancelText = t('Отмена'), danger = false, icon: headIcon = '',
  } = options;
  return new Promise((resolve) => {
    let settled = false;
    const modal = openModal({
      title,
      icon: headIcon,
      body: `<p class="confirm-text">${esc(text)}</p>`,
      footer: `
        <button class="btn ghost" data-cancel>${esc(cancelText)}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-confirm>${esc(confirmText)}</button>
      `,
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => {
      settled = true; resolve(false); modal.close();
    });
    modal.footer.querySelector('[data-confirm]').addEventListener('click', () => {
      settled = true; resolve(true); modal.close();
    });
  });
}

export function promptDialog(options = {}) {
  const {
    title = '', label = '', placeholder = '', value = '', type = 'text',
    confirmText = t('Готово'), hint = '', maxLength = 0,
  } = options;
  return new Promise((resolve) => {
    let settled = false;
    const modal = openModal({
      title,
      body: `
        <div class="form-stack">
          <div class="field">
            ${label ? `<label>${esc(label)}</label>` : ''}
            <input class="input" data-prompt type="${escAttr(type)}" placeholder="${escAttr(placeholder)}"
              value="${escAttr(value)}" ${maxLength ? `maxlength="${maxLength}"` : ''} autocomplete="off">
            ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
          </div>
        </div>
      `,
      footer: `
        <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
        <button class="btn primary" data-confirm>${esc(confirmText)}</button>
      `,
      onClose: () => { if (!settled) { settled = true; resolve(null); } },
    });
    const input = modal.body.querySelector('[data-prompt]');
    const submit = () => {
      settled = true;
      resolve(input.value.trim());
      modal.close();
    };
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => {
      settled = true; resolve(null); modal.close();
    });
    modal.footer.querySelector('[data-confirm]').addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
    });
    setTimeout(() => input.focus(), 40);
  });
}

let menuNode = null;

export function contextMenu(items, x, y) {
  closeContextMenu();
  const menu = el('<div class="context-menu" role="menu"></div>');
  for (const item of items) {
    if (!item) continue;
    if (item.sep) {
      menu.appendChild(el('<div class="ctx-sep"></div>'));
      continue;
    }
    if (item.labelOnly) {
      menu.appendChild(el(`<div class="ctx-label">${esc(item.label)}</div>`));
      continue;
    }
    const button = el(`
      <button class="ctx-item ${item.danger ? 'danger' : ''}" role="menuitem">
        ${item.icon ? icon(item.icon) : ''}
        <span class="grow">${esc(item.label)}</span>
        ${item.checked ? icon('check', 'sm') : ''}
      </button>
    `);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      closeContextMenu();
      if (item.onClick) item.onClick();
    });
    menu.appendChild(button);
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = clamp(x, 8, window.innerWidth - rect.width - 8);
  const top = clamp(y, 8, window.innerHeight - rect.height - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menuNode = menu;
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, { once: true });
  }, 0);
  window.addEventListener('resize', closeContextMenu, { once: true });
  return menu;
}

function onOutside(event) {
  if (menuNode && !menuNode.contains(event.target)) closeContextMenu();
}

export function closeContextMenu() {
  if (menuNode) {
    menuNode.remove();
    menuNode = null;
  }
}

export function lightbox(url, kind = 'image', caption = '') {
  const media = kind === 'video'
    ? `<video src="${escAttr(url)}" controls autoplay playsinline></video>`
    : `<img src="${escAttr(url)}" alt="${escAttr(caption)}">`;
  const box = el(`
    <div class="lightbox">
      <button class="lb-close" aria-label="${escAttr(t('Закрыть'))}">${icon('x')}</button>
      <a class="lb-download" href="${escAttr(url)}" download target="_blank" rel="noopener" aria-label="${escAttr(t('Скачать'))}">${icon('download')}</a>
      ${media}
      ${caption ? `<div class="lb-caption">${esc(caption)}</div>` : ''}
    </div>
  `);
  const close = () => box.remove();
  box.addEventListener('click', (event) => {
    if (event.target === box || event.target.closest('.lb-close')) close();
  });
  document.body.appendChild(box);
  const onKey = (event) => {
    if (event.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); }
  };
  document.addEventListener('keydown', onKey);
  return close;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

export function statusTicks(status) {
  if (!status) return '';
  if (status === 'read') return `<span class="ticks read" title="${escAttr(t('Прочитано'))}">${icon('check-double')}</span>`;
  if (status === 'delivered') return `<span class="ticks" title="${escAttr(t('Доставлено'))}">${icon('check-double')}</span>`;
  return `<span class="ticks" title="${escAttr(t('Отправлено'))}">${icon('check')}</span>`;
}

export function fileIconFor(mime = '', name = '') {
  const type = String(mime || '').toLowerCase();
  const ext = String(name || '').split('.').pop().toLowerCase();
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return 'image';
  if (type.startsWith('video/') || ['mp4', 'webm', 'mov'].includes(ext)) return 'video';
  if (type.startsWith('audio/') || ['mp3', 'ogg', 'wav', 'm4a', 'opus'].includes(ext)) return 'music';
  if (type.includes('pdf') || ext === 'pdf') return 'file';
  if (['zip', 'rar', '7z'].includes(ext)) return 'archive';
  return 'file';
}

export function mediaKind(file) {
  const type = file.type || '';
  const name = file.name || '';
  const ext = name.split('.').pop().toLowerCase();
  if (type === 'image/gif' || ext === 'gif') return 'gif';
  if (type.startsWith('image/')) return 'photo';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'voice';
  return 'file';
}

export function emptyState(iconName, title, text = '') {
  return `
    <div class="empty-state">
      <span class="es-ic">${icon(iconName)}</span>
      <h3>${esc(title)}</h3>
      ${text ? `<p>${esc(text)}</p>` : ''}
    </div>
  `;
}

export function setBusy(button, busy, label) {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
  } else {
    button.disabled = false;
    if (button.dataset.label) {
      button.innerHTML = button.dataset.label;
      delete button.dataset.label;
    }
  }
}

export function isMobile() {
  return window.matchMedia('(max-width: 860px)').matches;
}

export function isNarrow() {
  return window.matchMedia('(max-width: 1180px)').matches;
}

export function scrollParentToBottom(node, smooth = false) {
  if (!node) return;
  node.scrollTo({ top: node.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

export function formToObject(form) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) {
    data[key] = typeof value === 'string' ? value : value;
  }
  return data;
}

// Escape closes the top overlay; context menu closes on scroll.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (menuNode) { closeContextMenu(); return; }
  if (layerStack.length) {
    event.preventDefault();
    closeTopLayer();
  }
});
window.addEventListener('scroll', closeContextMenu, true);
window.addEventListener('blur', closeContextMenu);
