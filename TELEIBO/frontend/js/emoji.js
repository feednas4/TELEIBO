// TELEIBO — emoji and sticker pickers.
import { api } from './api.js';
import { state, storeJSON, readJSON, emit } from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { esc, escAttr, el, toast, toastError } from './ui.js';

const EMOJI = window.TELEIBO_EMOJI || { categories: [] };
const RECENT_KEY = 'emoji.recents';
const FAV_KEY = 'emoji.favorites';
const MAX_RECENT = 36;

let emojiPopover = null;
let stickerPopover = null;
let outsideHandler = null;

function closePopover(node) {
  if (node) node.remove();
  if (!emojiPopover && !stickerPopover) {
    document.removeEventListener('pointerdown', outsideHandler, true);
    outsideHandler = null;
  }
}

export function closeEmojiPicker() {
  closePopover(emojiPopover);
  emojiPopover = null;
}

export function closeStickerPicker() {
  closePopover(stickerPopover);
  stickerPopover = null;
}

export function closePickers() {
  closeEmojiPicker();
  closeStickerPicker();
}

function watchOutside() {
  if (outsideHandler) return;
  outsideHandler = (event) => {
    if (event.target.closest('.emoji-popover, .sticker-popover, [data-emoji-btn], [data-sticker-btn]')) return;
    closePickers();
  };
  setTimeout(() => document.addEventListener('pointerdown', outsideHandler, true), 0);
}

function recentEmojis() {
  return readJSON(RECENT_KEY, []);
}

function favoriteEmojis() {
  return readJSON(FAV_KEY, []);
}

function rememberEmoji(emoji) {
  const list = recentEmojis().filter((item) => item !== emoji);
  list.unshift(emoji);
  storeJSON(RECENT_KEY, list.slice(0, MAX_RECENT));
  state.emojiRecents = list.slice(0, MAX_RECENT);
}

function toggleEmojiFavorite(emoji) {
  const list = favoriteEmojis();
  const index = list.indexOf(emoji);
  if (index >= 0) list.splice(index, 1);
  else list.unshift(emoji);
  storeJSON(FAV_KEY, list.slice(0, 120));
  state.emojiFavorites = list.slice(0, 120);
  return index < 0;
}

function emojiItem(emoji, name, search) {
  return `<button type="button" class="emoji-cell" data-emoji="${escAttr(emoji)}" data-name="${escAttr(name || '')}" data-search="${escAttr(search || '')}" title="${escAttr(name || emoji)}">${esc(emoji)}</button>`;
}

function buildEmojiBody(mode, query) {
  const all = [];
  for (const cat of EMOJI.categories || []) {
    for (const item of cat.items || []) all.push({ emoji: item[0], name: item[1], search: item[2], cat: cat.id });
  }
  const needle = (query || '').trim().toLowerCase();
  if (needle) {
    const found = all.filter((item) => (
      item.emoji === needle
      || (item.name || '').toLowerCase().includes(needle)
      || (item.search || '').toLowerCase().includes(needle)
    ));
    if (!found.length) return `<div class="emoji-empty">${esc(t('Ничего не найдено'))}</div>`;
    return `
      <div class="emoji-cat-label">${esc(t('Результаты'))}</div>
      <div class="emoji-grid">${found.map((item) => emojiItem(item.emoji, item.name, item.search)).join('')}</div>
    `;
  }
  if (mode === 'recent') {
    const list = recentEmojis();
    if (!list.length) return `<div class="emoji-empty">${esc(t('Здесь появятся недавние эмодзи'))}</div>`;
    return `
      <div class="emoji-cat-label">${esc(t('Недавние'))}</div>
      <div class="emoji-grid">${list.map((emoji) => emojiItem(emoji, '', emoji)).join('')}</div>
    `;
  }
  if (mode === 'favorite') {
    const list = favoriteEmojis();
    if (!list.length) return `<div class="emoji-empty">${esc(t('Нажмите ☆ у эмодзи, чтобы добавить в избранное'))}</div>`;
    return `
      <div class="emoji-cat-label">${esc(t('Избранные'))}</div>
      <div class="emoji-grid">${list.map((emoji) => emojiItem(emoji, '', emoji)).join('')}</div>
    `;
  }
  const cat = (EMOJI.categories || []).find((item) => item.id === mode) || (EMOJI.categories || [])[0];
  if (!cat) return `<div class="emoji-empty">${esc(t('Эмодзи недоступны'))}</div>`;
  return `
    <div class="emoji-cat-label">${esc(cat.ru || cat.name)}</div>
    <div class="emoji-grid">${(cat.items || []).map((item) => emojiItem(item[0], item[1], item[2])).join('')}</div>
  `;
}

export function openEmojiPicker(anchor, onPick) {
  closeStickerPicker();
  closeEmojiPicker();
  const wrap = anchor.closest('.composer-wrap') || document.getElementById('composer-wrap') || document.body;
  const tabs = [
    { id: 'recent', icon: '🕘', label: t('Недавние') },
    { id: 'favorite', icon: '⭐', label: t('Избранные') },
    ...(EMOJI.categories || []).map((cat) => ({ id: cat.id, icon: cat.icon || '🙂', label: cat.ru || cat.name })),
  ];
  let active = recentEmojis().length ? 'recent' : (EMOJI.categories?.[0]?.id || 'recent');
  let query = '';
  let preview = null;

  const pop = el(`
    <div class="emoji-popover" role="dialog" aria-label="${escAttr(t('Эмодзи'))}">
      <div class="emoji-search">
        ${icon('search')}
        <input type="search" data-emoji-search placeholder="${escAttr(t('Поиск эмодзи'))}" autocomplete="off">
      </div>
      <div class="emoji-tabs">
        ${tabs.map((tab) => `
          <button type="button" class="emoji-tab ${tab.id === active ? 'active' : ''}" data-tab="${escAttr(tab.id)}" title="${escAttr(tab.label)}">${esc(tab.icon)}</button>
        `).join('')}
      </div>
      <div class="emoji-scroll" data-emoji-scroll></div>
      <div class="emoji-foot">
        <span class="emoji-preview">
          <span class="ep-emoji" data-ep-emoji>🙂</span>
          <span class="ep-name" data-ep-name>${esc(t('Выберите эмодзи'))}</span>
        </span>
        <span class="spacer"></span>
        <button type="button" class="icon-btn sm" data-emoji-fav title="${escAttr(t('В избранное'))}">${icon('star')}</button>
        <span class="tiny">${EMOJI.categories?.length ? `${EMOJI.categories.reduce((sum, cat) => sum + (cat.items?.length || 0), 0)}` : ''}</span>
      </div>
    </div>
  `);

  const scroll = pop.querySelector('[data-emoji-scroll]');
  const searchInput = pop.querySelector('[data-emoji-search]');
  const previewEmoji = pop.querySelector('[data-ep-emoji]');
  const previewName = pop.querySelector('[data-ep-name]');
  const favButton = pop.querySelector('[data-emoji-fav]');

  function paint() {
    scroll.innerHTML = buildEmojiBody(active, query);
    if (query) {
      pop.querySelectorAll('.emoji-tab').forEach((tab) => tab.classList.remove('active'));
    } else {
      pop.querySelectorAll('.emoji-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === active));
    }
    favButton.style.opacity = preview ? '1' : '.4';
  }

  function setPreview(emoji, name) {
    preview = emoji;
    previewEmoji.textContent = emoji || '🙂';
    previewName.textContent = name || emoji || t('Выберите эмодзи');
    const fav = favoriteEmojis().includes(emoji);
    favButton.innerHTML = icon(fav ? 'star-fill' : 'star');
    favButton.classList.toggle('accent', fav);
  }

  pop.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (tab) {
      active = tab.dataset.tab;
      query = '';
      searchInput.value = '';
      paint();
      return;
    }
    const cell = event.target.closest('[data-emoji]');
    if (cell) {
      const emoji = cell.dataset.emoji;
      rememberEmoji(emoji);
      setPreview(emoji, cell.dataset.name);
      if (onPick) onPick(emoji);
      return;
    }
    if (event.target.closest('[data-emoji-fav]') && preview) {
      const added = toggleEmojiFavorite(preview);
      toast(added ? t('Добавлено в избранное') : t('Убрано из избранного'), '', 'ok', 1600);
      setPreview(preview, previewName.textContent);
      if (active === 'favorite') paint();
    }
  });

  pop.addEventListener('pointerover', (event) => {
    const cell = event.target.closest('[data-emoji]');
    if (cell) setPreview(cell.dataset.emoji, cell.dataset.name);
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    paint();
  });

  pop.addEventListener('contextmenu', (event) => {
    const cell = event.target.closest('[data-emoji]');
    if (!cell) return;
    event.preventDefault();
    const added = toggleEmojiFavorite(cell.dataset.emoji);
    toast(added ? t('Добавлено в избранное') : t('Убрано из избранного'), '', 'ok', 1400);
    paint();
  });

  wrap.appendChild(pop);
  emojiPopover = pop;
  paint();
  watchOutside();
  setTimeout(() => searchInput.focus({ preventScroll: true }), 40);
  return pop;
}

// ---- Stickers -------------------------------------------------------------
let stickerCache = null;

export async function loadStickers(force = false) {
  if (stickerCache && !force) return stickerCache;
  try {
    stickerCache = await api.get('/stickers');
    state.stickers = stickerCache;
    return stickerCache;
  } catch (error) {
    toastError(error, t('Не удалось загрузить стикеры'));
    return { packs: [], recent: [], favorites: [] };
  }
}

export function invalidateStickers() {
  stickerCache = null;
  state.stickers = null;
}

function stickerCell(sticker, fav = false) {
  const src = sticker.url || '';
  return `
    <button type="button" class="sticker-cell" data-sticker="${sticker.id}" title="${escAttr(sticker.emoji || '')}">
      <img src="${escAttr(src)}" alt="${escAttr(sticker.emoji || t('Стикер'))}" loading="lazy">
      <span class="fav ${fav || sticker.favorite ? 'on' : ''}" data-fav="${sticker.id}" title="${escAttr(t('В избранное'))}">${icon(sticker.favorite ? 'star-fill' : 'star')}</span>
    </button>
  `;
}

export async function openStickerPicker(anchor, onPick) {
  closeEmojiPicker();
  closeStickerPicker();
  const wrap = anchor.closest('.composer-wrap') || document.getElementById('composer-wrap') || document.body;
  const pop = el(`
    <div class="sticker-popover" role="dialog" aria-label="${escAttr(t('Стикеры'))}">
      <div class="sticker-head">
        <div class="sticker-tabs"></div>
        <button type="button" class="icon-btn sm" data-sticker-manage title="${escAttr(t('Наборы стикеров'))}">${icon('settings')}</button>
      </div>
      <div class="sticker-scroll"><div class="sticker-empty">${esc(t('Загрузка…'))}</div></div>
      <div class="sticker-foot">
        <button type="button" class="btn ghost sm" data-sticker-create>${icon('plus')}<span>${esc(t('Создать набор'))}</span></button>
        <span class="spacer"></span>
        <button type="button" class="btn ghost sm" data-sticker-add>${icon('upload')}<span>${esc(t('Добавить стикер'))}</span></button>
      </div>
    </div>
  `);
  wrap.appendChild(pop);
  stickerPopover = pop;
  watchOutside();

  const tabsNode = pop.querySelector('.sticker-tabs');
  const scroll = pop.querySelector('.sticker-scroll');
  let data = { packs: [], recent: [], favorites: [] };
  let active = 'recent';

  function paintTabs() {
    const tabs = [
      { id: 'recent', label: t('Недавние') },
      { id: 'favorite', label: t('Избранные') },
      ...(data.packs || []).map((pack) => ({ id: `pack:${pack.id}`, label: pack.name })),
    ];
    tabsNode.innerHTML = tabs.map((tab) => `
      <button type="button" class="sticker-tab ${tab.id === active ? 'active' : ''}" data-stab="${escAttr(tab.id)}">${esc(tab.label)}</button>
    `).join('');
  }

  function packStickers() {
    if (active === 'recent') return data.recent || [];
    if (active === 'favorite') return data.favorites || [];
    const id = Number(active.split(':')[1]);
    const pack = (data.packs || []).find((item) => item.id === id);
    return pack ? pack.stickers || [] : [];
  }

  function paint() {
    paintTabs();
    const items = packStickers();
    if (!items.length) {
      scroll.innerHTML = `<div class="sticker-empty">${esc(active === 'favorite' ? t('Добавьте стикеры в избранное звёздочкой') : t('Стикеров пока нет'))}</div>`;
      return;
    }
    scroll.innerHTML = `<div class="sticker-grid">${items.map((sticker) => stickerCell(sticker)).join('')}</div>`;
  }

  pop.addEventListener('click', async (event) => {
    const tab = event.target.closest('[data-stab]');
    if (tab) {
      active = tab.dataset.stab;
      paint();
      return;
    }
    if (event.target.closest('[data-sticker-manage]')) {
      closeStickerPicker();
      emit('stickers:manage');
      return;
    }
    if (event.target.closest('[data-sticker-create]')) {
      closeStickerPicker();
      emit('stickers:manage', { create: true });
      return;
    }
    if (event.target.closest('[data-sticker-add]')) {
      closeStickerPicker();
      emit('stickers:manage', { add: true });
      return;
    }
    const fav = event.target.closest('[data-fav]');
    if (fav) {
      event.stopPropagation();
      try {
        const result = await api.post(`/stickers/${fav.dataset.fav}/favorite`);
        invalidateStickers();
        data = await loadStickers(true);
        paint();
        toast(result.favorite ? t('Добавлено в избранное') : t('Убрано из избранного'), '', 'ok', 1400);
      } catch (error) {
        toastError(error);
      }
      return;
    }
    const cell = event.target.closest('[data-sticker]');
    if (cell) {
      const id = Number(cell.dataset.sticker);
      const all = [
        ...(data.recent || []), ...(data.favorites || []),
        ...(data.packs || []).flatMap((pack) => pack.stickers || []),
      ];
      const sticker = all.find((item) => item.id === id);
      if (sticker && onPick) {
        onPick(sticker);
        closeStickerPicker();
      }
    }
  });

  paint();
  data = await loadStickers();
  if (active === 'recent' && !(data.recent || []).length) {
    const firstPack = (data.packs || []).find((pack) => (pack.stickers || []).length);
    if (firstPack) active = `pack:${firstPack.id}`;
  }
  paint();
  return pop;
}
