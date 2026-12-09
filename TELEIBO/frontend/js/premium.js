// TELEIBO — Premium keys: catalogue, developer perks and the key picker.
import { state, emit, readJSON, storeJSON } from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { esc, escAttr, openModal, toast } from './ui.js';

// Accounts that always carry the «Разработчик» badge, permanent Premium and
// every key unlocked. The legacy username is kept so the owner never loses the
// badge after switching accounts.
export const DEVELOPER_USERNAMES = new Set([
  'ibo_uz', 'ibrohim_rahimjonov', 'developer', 'ibrohim',
]);

export const INSTAGRAM = 'https://ig.me/m/ibo_uz';

// 27 key items cropped from the two supplied product sheets. The artwork is
// local, prices are set explicitly from 20 000 to 500 000 сум.
export const KEY_PRODUCTS = [
  { id: 'toad', name: 'Царь-жаба', price: 20000, tone: '#6b7280', icon: 'key', image: '/assets/keys/key_01.png', note: 'Золотая удача' },
  { id: 'ingot', name: 'Слиток', price: 24000, tone: '#b45309', icon: 'key', image: '/assets/keys/key_02.png', note: 'Чистое золото' },
  { id: 'perfume', name: 'Парфюм', price: 28000, tone: '#a16207', icon: 'key', image: '/assets/keys/key_03.png', note: 'Золотой аромат' },
  { id: 'bear', name: 'Мишка', price: 32000, tone: '#1f2937', icon: 'key', image: '/assets/keys/key_04.png', note: 'Королевский мишка' },
  { id: 'tophat', name: 'Цилиндр', price: 36000, tone: '#ca8a04', icon: 'key', image: '/assets/keys/key_05.png', note: 'Золотой цилиндр' },
  { id: 'fortune', name: 'Фортуна', price: 42000, tone: '#d97706', icon: 'key', image: '/assets/keys/key_06.png', note: 'Колесо удачи' },
  { id: 'case', name: 'Кейс', price: 48000, tone: '#111827', icon: 'key', image: '/assets/keys/key_07.png', note: 'Чёрный кейс' },
  { id: 'handbag', name: 'Сумка', price: 55000, tone: '#e5e7eb', icon: 'key', image: '/assets/keys/key_08.png', note: 'Белая сумка' },
  { id: 'dog', name: 'Пёс', price: 62000, tone: '#f3f4f6', icon: 'key', image: '/assets/keys/key_09.png', note: 'Верный друг' },
  { id: 'watch', name: 'Часы', price: 70000, tone: '#475569', icon: 'key', image: '/assets/keys/key_10.png', note: 'Серебряные часы' },
  { id: 'hat', name: 'Шляпа', price: 78000, tone: '#d1d5db', icon: 'key', image: '/assets/keys/key_11.png', note: 'Белая шляпа' },
  { id: 'calendar', name: 'Календарь', price: 86000, tone: '#b45309', icon: 'key', image: '/assets/keys/key_12.png', note: 'Золотой календарь' },
  { id: 'elixir', name: 'Эликсир', price: 95000, tone: '#65a30d', icon: 'key', image: '/assets/keys/key_13.png', note: 'Синий эликсир' },
  { id: 'cap', name: 'Кепка', price: 105000, tone: '#7c3aed', icon: 'key', image: '/assets/keys/key_14.png', note: 'Фиолетовая кепка' },
  { id: 'star', name: 'Звезда', price: 115000, tone: '#0891b2', icon: 'key', image: '/assets/keys/key_15.png', note: 'Золотая звезда' },
  { id: 'rabbit', name: 'Кролик', price: 125000, tone: '#f472b6', icon: 'key', image: '/assets/keys/key_16.png', note: 'Розовый кролик' },
  { id: 'cocktail', name: 'Коктейль', price: 138000, tone: '#8b5cf6', icon: 'key', image: '/assets/keys/key_17.png', note: 'Летний коктейль' },
  { id: 'berries', name: 'Ягоды', price: 150000, tone: '#be123c', icon: 'key', image: '/assets/keys/key_18.png', note: 'Лесные ягоды' },
  { id: 'hearts', name: 'Сердца', price: 165000, tone: '#db2777', icon: 'key', image: '/assets/keys/key_19.png', note: 'Корзина сердец' },
  { id: 'rose', name: 'Роза', price: 180000, tone: '#9f1239', icon: 'key', image: '/assets/keys/key_20.png', note: 'Роза в колбе' },
  { id: 'album', name: 'Альбом', price: 200000, tone: '#2563eb', icon: 'key', image: '/assets/keys/key_21.png', note: 'Синий альбом' },
  { id: 'oscar', name: 'Оскар', price: 220000, tone: '#78350f', icon: 'crown', image: '/assets/keys/key_22.png', note: 'Золотой Оскар' },
  { id: 'apples', name: 'Яблоки', price: 245000, tone: '#15803d', icon: 'key', image: '/assets/keys/key_23.png', note: 'Красные яблоки' },
  { id: 'chest', name: 'Сундук', price: 270000, tone: '#b91c1c', icon: 'crown', image: '/assets/keys/key_24.png', note: 'Красный сундук' },
  { id: 'croissant', name: 'Круассан', price: 310000, tone: '#c2410c', icon: 'crown', image: '/assets/keys/key_25.png', note: 'Золотой круассан' },
  { id: 'ring', name: 'Кольцо', price: 380000, tone: '#1d4ed8', icon: 'crown', image: '/assets/keys/key_26.png', note: 'Бриллиантовое кольцо' },
  { id: 'lips', name: 'Уста', price: 500000, tone: '#047857', icon: 'crown', image: '/assets/keys/key_27.png', note: 'Изумрудные уста' },
];

export function formatSum(value) {
  return `${Math.round(Number(value) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} сум`;
}

export function isDeveloper(user) {
  if (!user) return false;
  if (user.developer === true || user.is_developer === true) return true;
  return DEVELOPER_USERNAMES.has(String(user.username || '').toLowerCase());
}

export function isPremium(user) {
  return isDeveloper(user) || Boolean(user?.premium);
}

export function ownedKeyIds(user) {
  if (!user || !user.id) return [];
  if (isDeveloper(user)) return KEY_PRODUCTS.map((item) => item.id);
  const list = readJSON(`keys.${user.id}`, []);
  return Array.isArray(list) ? list : [];
}

export function ownsKey(user, productId) {
  return ownedKeyIds(user).includes(productId);
}

export function developerChip(user, label = 'Разработчик') {
  if (!isDeveloper(user)) return '';
  return `<span class="dev-chip">${icon('badge-check', 'sm')}${esc(t(label))}</span>`;
}

export function premiumChip(user) {
  if (!isPremium(user)) return '';
  return `<span class="premium-chip">${icon('key', 'sm')}${esc(t('Premium'))}</span>`;
}

export function displayName(user, options = {}) {
  const name = user?.name || user?.title || user?.username || '?';
  const chips = [
    options.premium === false ? '' : premiumChip(user),
    options.developer === false ? '' : developerChip(user, options.developerLabel || 'Разработчик'),
  ].filter(Boolean).join('');
  return `${esc(name)}${chips}`;
}

function openInstagram() {
  const link = `${INSTAGRAM}`;
  try {
    const win = window.open(link, '_blank', 'noopener,noreferrer');
    if (!win) location.href = link;
  } catch {
    location.href = link;
  }
}

function productCard(product, options = {}) {
  const user = state.me?.user;
  const owned = ownsKey(user, product.id);
  const dev = isDeveloper(user);
  return `
    <article class="key-card ${owned ? 'owned' : ''}" style="--key-tone:${escAttr(product.tone)}">
      <div class="key-art">
        ${product.image
          ? `<img src="${escAttr(product.image)}" alt="${escAttr(product.name)}" loading="eager" decoding="async">`
          : `<span class="key-glow"></span><span class="key-glyph">${icon(product.icon || 'key')}</span>`}
        <span class="key-rank">${icon('crown', 'sm')}${esc(t('Premium'))}</span>
        ${owned ? `<span class="key-owned">${icon('check', 'sm')}${esc(t(dev ? 'Все ключи' : 'Открыт'))}</span>` : ''}
      </div>
      <div class="key-info">
        <div class="key-name">${esc(product.name)}</div>
        <div class="key-note">${esc(t(product.note))}</div>
        <div class="key-foot">
          <span class="key-price">${esc(formatSum(product.price))}</span>
          <button type="button" class="key-buy" data-key-buy="${escAttr(product.id)}">
            ${icon(owned ? 'send' : 'key', 'sm')}
            <span>${esc(t(owned ? (options.pick ? 'Отправить' : 'Мой ключ') : 'Купить'))}</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

export function openKeyPicker(onPick) {
  const modal = openModal({
    title: t('Отправить ключ'),
    subtitle: t('Выберите ключ, чтобы отправить его в чат'),
    icon: 'key',
    wide: true,
    body: `
      <div class="key-picker-head">
        <span class="inline-note info">${icon('info')}<span>${esc(t('Ключи отправляются как сообщение. Купить новый ключ можно в Premium.'))}</span></span>
      </div>
      <div class="key-grid">${KEY_PRODUCTS.map((item) => productCard(item, { pick: true })).join('')}</div>
    `,
  });
  const pick = (id) => {
    const product = KEY_PRODUCTS.find((item) => item.id === id);
    if (!product) return;
    const user = state.me?.user;
    if (!ownsKey(user, id) && !isDeveloper(user)) {
      modal.close();
      openPremiumPanel({ focus: id });
      return;
    }
    modal.close();
    onPick(product);
  };
  modal.body.querySelectorAll('[data-key-buy]').forEach((button) => {
    button.addEventListener('click', () => pick(button.dataset.keyBuy));
  });
}

export function openPremiumPanel(options = {}) {
  const user = state.me?.user;
  const dev = isDeveloper(user);
  const owned = ownedKeyIds(user);
  let tab = options.tab === 'owned' ? 'owned' : 'shop';

  const modal = openModal({
    title: t('Premium'),
    subtitle: t('Ключи TELEIBO — оформление, статус и возможности'),
    icon: 'crown',
    wide: true,
    className: 'premium-modal',
    body: `<div id="premium-body"></div>`,
  });

  function render() {
    const body = modal.body.querySelector('#premium-body');
    if (!body) return;
    const shop = tab === 'shop';
    const list = shop ? KEY_PRODUCTS : KEY_PRODUCTS.filter((item) => owned.includes(item.id));
    body.innerHTML = `
      <div class="premium-hero ${dev ? 'is-dev' : ''}">
        <div class="ph-orb">${icon(dev ? 'crown' : 'key')}</div>
        <div class="ph-copy">
          <div class="ph-eyebrow">${icon('key', 'sm')}${esc(t('TELEIBO PREMIUM'))}</div>
          <h2>${esc(dev ? t('Разработчик') : t('Ключи вместо звёзд'))}</h2>
          <p>${esc(dev
            ? t('Все ключи открыты навсегда. Premium активен.')
            : t('Выберите ключ, оплатите и напишите @ibo_uz в Instagram. Ключ активируется вручную.'))}</p>
          <div class="premium-chips">
            <span class="pill">${icon('key', 'sm')}${esc(`${KEY_PRODUCTS.length} ${t('ключей')}`)}</span>
            <span class="pill">${icon('crown', 'sm')}${esc(t('Навсегда'))}</span>
            <span class="pill">${icon('shield-check', 'sm')}${esc(t('Без подписки'))}</span>
          </div>
        </div>
      </div>

      <div class="premium-tabs">
        <button type="button" class="premium-tab ${shop ? 'active' : ''}" data-premium-tab="shop">${icon('key', 'sm')}${esc(t('Ключи'))}</button>
        <button type="button" class="premium-tab ${!shop ? 'active' : ''}" data-premium-tab="owned">${icon('crown', 'sm')}${esc(t('Мои ключи'))}<span class="count">${owned.length}</span></button>
      </div>

      ${list.length ? `<div class="key-grid">${list.map((item) => productCard(item)).join('')}</div>` : `
        <div class="search-hint">
          ${icon('key', 'lg')}
          <div class="strong">${esc(t('Ключей пока нет'))}</div>
          <div>${esc(t('Выберите ключ в магазине и напишите @ibo_uz в Instagram.'))}</div>
        </div>
      `}

      <div class="premium-note">
        ${icon('info')}
        <span>${esc(t('Оплата и активация — в Instagram Direct @ibo_uz. Нажмите «Купить», чтобы открыть переписку.'))}</span>
      </div>
    `;
    body.querySelectorAll('[data-premium-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        tab = button.dataset.premiumTab;
        render();
      });
    });
    body.querySelectorAll('[data-key-buy]').forEach((button) => {
      button.addEventListener('click', () => handleBuy(button.dataset.keyBuy));
    });
  }

  function handleBuy(id) {
    const product = KEY_PRODUCTS.find((item) => item.id === id);
    if (!product) return;
    if (ownsKey(user, id)) {
      toast(t('Этот ключ уже открыт'), '', 'ok', 1600);
      return;
    }
    openInstagram();
    toast(`${t('Напишите @ibo_uz в Instagram')} · ${formatSum(product.price)}`, '', 'ok', 4200);
  }

  render();
  if (options.focus) {
    setTimeout(() => {
      const node = modal.body.querySelector(`[data-key-buy="${options.focus}"]`);
      if (node) node.closest('.key-card')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
  }
  return modal;
}

export function sendKeyToChat(product) {
  if (!product) return;
  const text = `🔑 ${t('Ключ')} «${product.name}» — ${formatSum(product.price)}\n${INSTAGRAM}`;
  emit('composer:send-text', text);
  toast(t('Ключ отправлен'), '', 'ok', 1500);
}

export function activateKey(productId) {
  const user = state.me?.user;
  if (!user?.id) return;
  const list = ownedKeyIds(user);
  if (!list.includes(productId)) storeJSON(`keys.${user.id}`, [...list, productId]);
}
