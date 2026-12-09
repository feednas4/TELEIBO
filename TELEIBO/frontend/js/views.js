// TELEIBO — Contacts and my profile screens.
import { api } from './api.js';
import { state, emit, upsertChat, getChat } from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, qs, avatar, debounce, toast, toastError, emptyState,
} from './ui.js';
import { openNewChat } from './chats.js';
import { editProfileModal } from './panels.js';
import { openStoryCamera, openStoryViewer, myStoryList } from './stories.js';
import { displayName, isDeveloper, isPremium, ownedKeyIds, openPremiumPanel, premiumChip, KEY_PRODUCTS } from './premium.js';

function me() {
  return state.me?.user || {};
}

function contactChats() {
  return state.chats
    .filter((chat) => chat.kind === 'direct' && chat.peer)
    .sort((a, b) => String(a.peer.name || '').localeCompare(String(b.peer.name || ''), 'ru'));
}

function contactRow(user) {
  const online = user.online || state.online.has(Number(user.id));
  return `
    <button type="button" class="contact-row" data-contact-user="${user.id}">
      ${avatar({ ...user, kind: 'user' }, { online })}
      <span class="contact-main">
        <span class="contact-name">${displayName(user)}</span>
        <span class="contact-sub">@${esc(user.username || '')}${user.bio ? ` · ${esc(user.bio)}` : ''}</span>
      </span>
      <span class="contact-action">${icon('message-circle', 'sm')}</span>
    </button>
  `;
}

export async function renderContactsView() {
  const main = qs('#main-area');
  if (!main) return;
  const chats = contactChats();
  main.innerHTML = `
    <div class="view-screen contacts-view">
      <div class="view-head">
        <button class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Контакты'))}</h1>
          <div class="sub">${esc(t('Люди, с которыми вы общаетесь'))}</div>
        </div>
        <button type="button" class="btn primary sm" data-contacts-new>${icon('user-plus', 'sm')}<span>${esc(t('Добавить'))}</span></button>
      </div>
      <div class="view-body">
        <div class="view-inner contacts-inner">
          <div class="search-box">
            ${icon('search')}
            <input id="contacts-search" type="search" placeholder="${escAttr(t('Поиск людей по имени или @username'))}" autocomplete="off" spellcheck="false">
          </div>
          <div class="contacts-hint">${icon('info', 'sm')}<span>${esc(t('Начните вводить имя или @username, чтобы найти человека.'))}</span></div>
          <div id="contacts-results">
            ${chats.length ? `
              <div class="contacts-group-title">${esc(t('Мои контакты'))}<span>${chats.length}</span></div>
              ${chats.map((chat) => contactRow(chat.peer)).join('')}
            ` : emptyState('users', t('Контактов пока нет'), t('Найдите человека по username или начните новый чат.'))}
          </div>
          <button type="button" class="contacts-invite" data-contacts-new>${icon('user-plus')}<span>${esc(t('Новый контакт'))}</span></button>
        </div>
      </div>
    </div>
  `;

  main.querySelectorAll('[data-view-back]').forEach((button) => button.addEventListener('click', () => emit('view:chats')));
  main.querySelectorAll('[data-contacts-new]').forEach((button) => button.addEventListener('click', () => openNewChat()));
  const input = main.querySelector('#contacts-search');
  const results = main.querySelector('#contacts-results');
  const initial = results.innerHTML;
  const search = debounce(async () => {
    const query = input.value.trim().replace(/^@+/, '');
    if (query.length < 2) {
      results.innerHTML = initial;
      bindRows();
      return;
    }
    results.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
    try {
      const data = await api.get(`/users/search?q=${encodeURIComponent(query)}`);
      const users = data.users || [];
      results.innerHTML = users.length
        ? `<div class="contacts-group-title">${esc(t('Найденные люди'))}<span>${users.length}</span></div>${users.map(contactRow).join('')}`
        : emptyState('search', t('Никого не нашли'), t('Проверьте username или имя.'));
      bindRows();
    } catch (error) {
      results.innerHTML = emptyState('alert', t('Не удалось выполнить поиск'), error.message || '');
    }
  }, 300);
  input.addEventListener('input', search);

  function bindRows() {
    results.querySelectorAll('[data-contact-user]').forEach((node) => {
      node.addEventListener('click', async () => {
        const userId = Number(node.dataset.contactUser);
        const existing = state.chats.find((chat) => chat.kind === 'direct' && Number(chat.peer?.id) === userId);
        if (existing) { emit('chat:open', existing.id); return; }
        try {
          const chat = await api.post('/chats/direct', { user_id: userId });
          upsertChat(chat.chat);
          emit('chat:open', chat.chat.id);
        } catch (error) { toastError(error); }
      });
    });
  }
  bindRows();
}

export async function renderProfileView() {
  const main = qs('#main-area');
  if (!main) return;
  const user = me();
  const stories = myStoryList();
  const keys = ownedKeyIds(user);
  const premium = isPremium(user);
  const developer = isDeveloper(user);
  const directCount = state.chats.filter((chat) => chat.kind === 'direct').length;
  const groupCount = state.chats.filter((chat) => chat.kind === 'group' || chat.kind === 'channel').length;

  main.innerHTML = `
    <div class="view-screen profile-view">
      <div class="view-head">
        <button class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Профиль'))}</h1>
          <div class="sub">${esc(t('Ваш профиль, истории и Premium'))}</div>
        </div>
        <button type="button" class="icon-btn" data-profile-edit title="${escAttr(t('Изменить профиль'))}">${icon('edit')}</button>
      </div>
      <div class="view-body">
        <div class="view-inner profile-inner">
          <section class="profile-banner ${developer ? 'developer' : ''}">
            <div class="pb-cover"></div>
            <div class="pb-body">
              <button type="button" class="pb-avatar" data-profile-story>
                <span class="story-ring ${stories.length ? 'has-story' : ''}">${avatar({ ...user, kind: 'user' }, { size: 'xxl' })}<span class="story-add">${icon(stories.length ? 'eye' : 'plus', 'sm')}</span></span>
              </button>
              <div class="pb-main">
                <div class="pb-name">${displayName(user, { premium: false, developer: false })}</div>
                <div class="pb-username">@${esc(user.username || '')} · ${esc(user.public_id || '')}</div>
                <div class="pb-chips">
                  ${premium ? premiumChip(user) : `<span class="pill">${icon('key', 'sm')}${esc(t('Ключи Premium'))}</span>`}
                  ${developer ? `<span class="pill dev">${icon('badge-check', 'sm')}${esc(t('Разработчик'))}</span>` : ''}
                  <span class="pill">${icon('camera', 'sm')}${stories.length} ${esc(t('историй'))}</span>
                </div>
              </div>
              <div class="pb-actions">
                <button type="button" class="btn primary sm" data-profile-edit>${icon('edit', 'sm')}<span>${esc(t('Изменить'))}</span></button>
                <button type="button" class="icon-btn" data-profile-story title="${escAttr(stories.length ? t('Смотреть историю') : t('Добавить историю'))}">${icon('camera')}</button>
              </div>
            </div>
          </section>

          <div class="profile-stats">
            <div class="profile-stat"><strong>${directCount}</strong><span>${esc(t('личных чатов'))}</span></div>
            <div class="profile-stat"><strong>${groupCount}</strong><span>${esc(t('групп и каналов'))}</span></div>
            <div class="profile-stat"><strong>${keys.length}${developer ? '' : `/${KEY_PRODUCTS.length}`}</strong><span>${esc(t('ключей'))}</span></div>
          </div>

          <section class="settings-group">
            <h3>${esc(t('Быстрые действия'))}</h3>
            <div class="settings-card">
              <button class="settings-row" data-premium-open>
                <span class="sr-ic">${icon('crown')}</span>
                <span class="sr-main"><span class="sr-label">${esc(t('Premium и ключи'))}</span><span class="sr-sub">${esc(developer ? t('Все ключи открыты навсегда') : t('Оформление, статус и возможности'))}</span></span>
                <span class="sr-value">${esc(developer ? t('Разработчик') : premium ? t('Активен') : t('Купить'))}</span>
                ${icon('chevron-right', 'sm muted-2')}
              </button>
              <button class="settings-row" data-profile-story>
                <span class="sr-ic">${icon('camera')}</span>
                <span class="sr-main"><span class="sr-label">${esc(stories.length ? t('Мои истории') : t('Добавить историю'))}</span><span class="sr-sub">${esc(t('Фото исчезает из ленты, но остаётся в профиле'))}</span></span>
                <span class="sr-value">${stories.length || ''}</span>
                ${icon('chevron-right', 'sm muted-2')}
              </button>
              <button class="settings-row" data-profile-settings>
                <span class="sr-ic">${icon('settings')}</span>
                <span class="sr-main"><span class="sr-label">${esc(t('Настройки'))}</span><span class="sr-sub">${esc(t('Приватность, уведомления и оформление'))}</span></span>
                ${icon('chevron-right', 'sm muted-2')}
              </button>
              <button class="settings-row" data-profile-switch>
                <span class="sr-ic">${icon('refresh')}</span>
                <span class="sr-main"><span class="sr-label">${esc(t('Сменить аккаунт'))}</span><span class="sr-sub">${esc(t('Сохранённые аккаунты и вход в другой'))}</span></span>
                ${icon('chevron-right', 'sm muted-2')}
              </button>
            </div>
          </section>

          ${stories.length ? `
            <section class="settings-group">
              <h3>${esc(t('Мои истории'))} <span class="group-count">${stories.length}</span></h3>
              <div class="story-grid">
                ${stories.slice().reverse().map((story) => `
                  <button type="button" class="story-tile" data-profile-story-view="${escAttr(story.id)}">
                    <img src="${escAttr(story.media)}" alt="">
                    <span class="story-tile-time">${new Date(story.created_at).toLocaleDateString()}</span>
                  </button>
                `).join('')}
              </div>
            </section>
          ` : ''}

          <div class="profile-foot note">
            ${icon('info', 'sm')}
            <span>${esc(t('Этот профиль хранится на вашем аккаунте TELEIBO. Смена оформления не меняет имя и username.'))}</span>
          </div>
        </div>
      </div>
    </div>
  `;

  main.querySelectorAll('[data-view-back]').forEach((button) => button.addEventListener('click', () => emit('view:chats')));
  main.querySelectorAll('[data-profile-edit]').forEach((button) => button.addEventListener('click', () => editProfileModal()));
  main.querySelectorAll('[data-premium-open]').forEach((button) => button.addEventListener('click', () => openPremiumPanel()));
  main.querySelectorAll('[data-profile-settings]').forEach((button) => button.addEventListener('click', () => emit('view:settings')));
  main.querySelectorAll('[data-profile-switch]').forEach((button) => button.addEventListener('click', () => emit('auth:switch')));
  main.querySelectorAll('[data-profile-story]').forEach((button) => button.addEventListener('click', () => {
    const mine = myStoryList();
    if (mine.length) openStoryViewer(mine[mine.length - 1].id, 'mine');
    else openStoryCamera();
  }));
  main.querySelectorAll('[data-profile-story-view]').forEach((button) => button.addEventListener('click', () => openStoryViewer(button.dataset.profileStoryView, 'mine')));
}
