// TELEIBO — settings, profiles, chat info, forwarding, AI, stickers and hidden chats.
import { api } from './api.js';
import {
  state, emit, on, getChat, upsertChat, removeChat, chatMessages,
} from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, el, qs, qsa, avatar, userAvatar, chatAvatar, formatDate,
  formatTime, formatLastSeen, formatSize, formatDuration, toast, toastError,
  openModal, openDrawer, confirmDialog, promptDialog, contextMenu, lightbox,
  copyText, emptyState, setBusy, isMobile,
} from './ui.js';
import { startCall } from './calls.js';
import { loadStickers, invalidateStickers } from './emoji.js';
import {
  displayName, developerChip, premiumChip, isDeveloper, isPremium, openPremiumPanel, ownedKeyIds, KEY_PRODUCTS,
} from './premium.js';
import { openStoryCamera } from './stories.js';

let hiddenTimer = null;
let hiddenActivityBound = false;

function me() {
  return state.me?.user || {};
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function applyHiddenSession(token, chatIds, pin) {
  state.hiddenToken = token || null;
  state.hiddenChatIds = new Set((chatIds || []).map(Number));
  state.hiddenUnlocked = true;
  if (pin) state.hiddenPin = pin;
  if (pin) sendWs({ type: 'hidden:unlock', pin });
  resetHiddenTimer();
  emit('hidden:unlocked', { chat_ids: [...state.hiddenChatIds] });
}

export function lockHiddenChats(silent = false) {
  const wasUnlocked = state.hiddenUnlocked;
  state.hiddenToken = null;
  state.hiddenPin = null;
  state.hiddenChatIds.clear();
  state.hiddenUnlocked = false;
  sendWs({ type: 'hidden:lock' });
  clearTimeout(hiddenTimer);
  hiddenTimer = null;
  emit('hidden:locked');
  if (!silent && wasUnlocked) toast(t('Скрытые чаты заблокированы'), '', 'ok', 1800);
}

function resetHiddenTimer() {
  clearTimeout(hiddenTimer);
  hiddenTimer = null;
  if (!state.hiddenUnlocked) return;
  const minutes = Number(state.settings?.hidden_auto_lock || 0);
  if (!minutes) return;
  hiddenTimer = setTimeout(() => lockHiddenChats(), minutes * 60 * 1000);
}

function bindHiddenActivity() {
  if (hiddenActivityBound) return;
  hiddenActivityBound = true;
  const touch = () => { if (state.hiddenUnlocked) resetHiddenTimer(); };
  document.addEventListener('pointerdown', touch, { passive: true });
  document.addEventListener('keydown', touch);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) touch();
  });
}

bindHiddenActivity();

// ---- PIN flows ------------------------------------------------------------
function pinDigits(value) {
  return /^\d{4,8}$/.test(String(value || ''));
}

async function verifyPin(pin) {
  const result = await api.post('/users/me/pin/verify', { pin });
  applyHiddenSession(result.hidden_token, result.chat_ids, pin);
  return result;
}

function setupPinModal() {
  return new Promise((resolve) => {
    let settled = false;
    const modal = openModal({
      title: t('PIN для скрытых чатов'),
      subtitle: t('PIN защищает раздел со скрытыми чатами'),
      icon: 'lock',
      body: `
        <div class="form-stack">
          <div class="inline-note info">${icon('shield-check')}<span>${esc(t('PIN — это локальная защита. Скрытые чаты хранятся на сервере, поэтому это не сквозное шифрование.'))}</span></div>
          <div class="field">
            <label>${esc(t('Новый PIN (4–8 цифр)'))}</label>
            <input class="input" data-pin type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" placeholder="••••">
          </div>
          <div class="field">
            <label>${esc(t('Повторите PIN'))}</label>
            <input class="input" data-pin2 type="password" inputmode="numeric" maxlength="8" autocomplete="new-password" placeholder="••••">
          </div>
          <div class="field">
            <label>${esc(t('Пароль аккаунта'))}</label>
            <input class="input" data-password type="password" autocomplete="current-password" placeholder="${escAttr(t('Нужен для подтверждения'))}">
          </div>
          <div class="error-text" data-error></div>
        </div>
      `,
      footer: `
        <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
        <button class="btn primary" data-submit>${esc(t('Установить PIN'))}</button>
      `,
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
    const errorNode = modal.body.querySelector('[data-error]');
    const submit = modal.footer.querySelector('[data-submit]');
    const finish = async () => {
      const pin = modal.body.querySelector('[data-pin]').value.trim();
      const pin2 = modal.body.querySelector('[data-pin2]').value.trim();
      const password = modal.body.querySelector('[data-password]').value;
      errorNode.textContent = '';
      if (!pinDigits(pin)) { errorNode.textContent = t('PIN должен состоять из 4–8 цифр'); return; }
      if (pin !== pin2) { errorNode.textContent = t('PIN-коды не совпадают'); return; }
      if (!password) { errorNode.textContent = t('Введите пароль'); return; }
      setBusy(submit, true);
      try {
        await api.post('/users/me/pin', { pin, password });
        state.hasPin = true;
        await verifyPin(pin);
        settled = true;
        modal.close();
        toast(t('PIN установлен'), t('Скрытые чаты теперь доступны по PIN.'), 'ok', 3200);
        resolve(true);
      } catch (error) {
        errorNode.textContent = error.code === 'wrong_password' ? t('Неверный пароль') : t('Не удалось установить PIN');
      } finally {
        setBusy(submit, false);
      }
    };
    submit.addEventListener('click', finish);
    modal.body.querySelectorAll('input').forEach((input) => {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); finish(); }
      });
    });
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => {
      settled = true; resolve(false); modal.close();
    });
    setTimeout(() => modal.body.querySelector('[data-pin]')?.focus(), 40);
  });
}

function unlockPinModal() {
  return new Promise((resolve) => {
    let settled = false;
    const modal = openModal({
      title: t('Скрытые чаты'),
      subtitle: t('Введите PIN, чтобы открыть раздел'),
      icon: 'lock',
      body: `
        <div class="form-stack">
          <div class="field">
            <label>${esc(t('PIN'))}</label>
            <input class="input pin-code" data-pin type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="••••" style="text-align:center;letter-spacing:.3em;font-size:1.25em">
          </div>
          <div class="error-text" data-error></div>
        </div>
      `,
      footer: `
        <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
        <button class="btn primary" data-submit>${esc(t('Открыть'))}</button>
      `,
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
    const errorNode = modal.body.querySelector('[data-error]');
    const submit = modal.footer.querySelector('[data-submit]');
    const finish = async () => {
      const pin = modal.body.querySelector('[data-pin]').value.trim();
      errorNode.textContent = '';
      if (!pinDigits(pin)) { errorNode.textContent = t('PIN должен состоять из 4–8 цифр'); return; }
      setBusy(submit, true);
      try {
        await verifyPin(pin);
        settled = true;
        modal.close();
        resolve(true);
      } catch (error) {
        errorNode.textContent = error.code === 'wrong_pin' ? t('Неверный PIN') : t('Не удалось проверить PIN');
      } finally {
        setBusy(submit, false);
      }
    };
    submit.addEventListener('click', finish);
    modal.body.querySelector('[data-pin]').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); finish(); }
    });
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => {
      settled = true; resolve(false); modal.close();
    });
    setTimeout(() => modal.body.querySelector('[data-pin]')?.focus(), 40);
  });
}

export async function ensurePin() {
  if (!state.hasPin) {
    const created = await setupPinModal();
    if (!created) return false;
  }
  if (state.hiddenUnlocked && state.hiddenToken) {
    resetHiddenTimer();
    return true;
  }
  return unlockPinModal();
}

// ---- Profiles -------------------------------------------------------------
export function openProfile(userId) {
  const id = Number(userId);
  if (!id) return;
  const isSelf = id === me().id;
  const modal = openModal({
    title: isSelf ? t('Мой профиль') : t('Профиль'),
    wide: false,
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
  });
  let profile = null;

  async function load() {
    try {
      const result = await api.get(`/users/${id}`);
      profile = result.user;
      render();
    } catch (error) {
      modal.body.innerHTML = emptyState('alert', t('Не удалось открыть профиль'), error.message || '');
    }
  }

  function render() {
    const user = profile;
    const online = user.online || state.online.has(user.id);
    const status = user.is_deleted
      ? t('Аккаунт удалён')
      : online
        ? t('В сети')
        : formatLastSeen(user.last_seen);
    const actions = [];
    if (!isSelf) {
      actions.push(`<button class="profile-action" data-pa="message">${icon('message-circle')}<span>${esc(t('Написать'))}</span></button>`);
      actions.push(`<button class="profile-action" data-pa="call">${icon('phone')}<span>${esc(t('Позвонить'))}</span></button>`);
      actions.push(`<button class="profile-action" data-pa="copy">${icon('copy')}<span>${esc(t('Копировать'))}</span></button>`);
    } else {
      actions.push(`<button class="profile-action" data-pa="edit">${icon('edit')}<span>${esc(t('Изменить'))}</span></button>`);
      actions.push(`<button class="profile-action" data-pa="copy">${icon('copy')}<span>${esc(t('Мой ID'))}</span></button>`);
      actions.push(`<button class="profile-action" data-pa="settings">${icon('settings')}<span>${esc(t('Настройки'))}</span></button>`);
    }
    modal.body.innerHTML = `
      <div class="profile-sheet">
        <div class="profile-hero">
          ${avatar({ ...user, kind: 'user', name: user.name }, { online })}
          <div class="ph-main">
            <div class="ph-name">${displayName(user)}</div>
            <div class="ph-username">@${esc(user.username || '')} · ${esc(status)}</div>
            <div class="ph-id">${esc(user.public_id || '')}</div>
            ${(premiumChip(user) || developerChip(user)) ? `<div class="ph-chips">${premiumChip(user)}${developerChip(user)}</div>` : ''}
          </div>
        </div>
        ${user.bio ? `<div class="profile-bio">${esc(user.bio)}</div>` : ''}
        <div class="profile-actions">${actions.join('')}</div>
        <div class="profile-meta">
          <div class="meta-row">${icon('at-sign')}<span class="mr-label">${esc(t('Имя пользователя'))}</span><span class="mr-value">@${esc(user.username || '')}</span></div>
          <div class="meta-row">${icon('hash')}<span class="mr-label">${esc(t('TELEIBO ID'))}</span><span class="mr-value">${esc(user.public_id || '')}</span></div>
          <div class="meta-row">${icon('users')}<span class="mr-label">${esc(t('Общие чаты'))}</span><span class="mr-value">${Number(user.common_chats || 0)}</span></div>
          ${user.last_seen ? `<div class="meta-row">${icon('clock')}<span class="mr-label">${esc(t('Был(а)'))}</span><span class="mr-value">${esc(formatLastSeen(user.last_seen))}</span></div>` : ''}
        </div>
        ${!isSelf ? `
          <div class="divider"></div>
          <button class="btn ${user.is_blocked ? 'ghost' : 'danger'} block" data-pa="${user.is_blocked ? 'unblock' : 'block'}">
            ${icon('ban')}<span>${esc(user.is_blocked ? t('Разблокировать') : t('Заблокировать'))}</span>
          </button>
        ` : ''}
      </div>
    `;
    modal.body.querySelectorAll('[data-pa]').forEach((button) => {
      button.addEventListener('click', () => handleProfileAction(button.dataset.pa));
    });
  }

  async function openDirect() {
    if (profile.chat_id) return profile.chat_id;
    const result = await api.post('/chats/direct', { user_id: profile.id });
    upsertChat(result.chat);
    return result.chat.id;
  }

  async function handleProfileAction(action) {
    try {
      if (action === 'message') {
        const chatId = await openDirect();
        modal.close();
        emit('chat:open', chatId);
      } else if (action === 'call') {
        const chatId = await openDirect();
        modal.close();
        startCall(chatId, 'audio');
      } else if (action === 'copy') {
        await copyText(isSelf ? (profile.public_id || '') : `@${profile.username || ''}`);
        toast(t('Скопировано'), '', 'ok', 1500);
      } else if (action === 'edit') {
        modal.close();
        editProfileModal();
      } else if (action === 'settings') {
        modal.close();
        emit('view:settings');
      } else if (action === 'block') {
        const ok = await confirmDialog({
          title: t('Заблокировать пользователя?'),
          text: t('Вы больше не сможете обмениваться сообщениями.'),
          confirmText: t('Заблокировать'), danger: true, icon: 'ban',
        });
        if (!ok) return;
        await api.post(`/users/${profile.id}/block`);
        profile.is_blocked = true;
        render();
        toast(t('Пользователь заблокирован'), '', 'ok', 1800);
      } else if (action === 'unblock') {
        await api.delete(`/users/${profile.id}/block`);
        profile.is_blocked = false;
        render();
        toast(t('Пользователь разблокирован'), '', 'ok', 1800);
      }
    } catch (error) {
      toastError(error);
    }
  }

  load();
}

// ---- Profile editor -------------------------------------------------------
export function editProfileModal() {
  const user = me();
  const modal = openModal({
    title: t('Изменить профиль'),
    icon: 'user',
    body: `
      <div class="form-stack">
        <div class="avatar-upload">
          <div data-avatar-preview>${avatar({ ...user, kind: 'user' }, { size: 'xl' })}</div>
          <div class="upload-copy">
            <button type="button" data-avatar-pick>${esc(t('Сменить фото'))}</button>
            <span>${esc(t('JPG, PNG или WEBP до 8 МБ'))}</span>
          </div>
          <input type="file" accept="image/*" data-avatar-input hidden>
        </div>
        <div class="field">
          <label>${esc(t('Имя'))}</label>
          <input class="input" data-name maxlength="64" value="${escAttr(user.name || '')}">
        </div>
        <div class="field">
          <label>${esc(t('Имя пользователя'))}</label>
          <div class="input-wrap">
            ${icon('at-sign')}
            <input class="input has-suffix" data-username maxlength="24" value="${escAttr(user.username || '')}" autocomplete="off">
            <span class="suffix" data-username-mark></span>
          </div>
          <div class="hint">${esc(t('Латиница, цифры и _. От 3 до 24 символов.'))}</div>
        </div>
        <div class="field">
          <label>${esc(t('О себе'))}</label>
          <textarea class="textarea" data-bio maxlength="280" rows="3" placeholder="${escAttr(t('Расскажите немного о себе'))}">${esc(user.bio || '')}</textarea>
        </div>
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `
      <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
      <button class="btn primary" data-save>${esc(t('Сохранить'))}</button>
    `,
  });
  const errorNode = modal.body.querySelector('[data-error]');
  const save = modal.footer.querySelector('[data-save]');
  const preview = modal.body.querySelector('[data-avatar-preview]');
  const fileInput = modal.body.querySelector('[data-avatar-input]');
  let avatarFile = null;

  modal.body.querySelector('[data-avatar-pick]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    avatarFile = file;
    const url = URL.createObjectURL(file);
    preview.innerHTML = avatar({ name: user.name, avatar_url: url, kind: 'user' }, { size: 'xl' });
  });

  save.addEventListener('click', async () => {
    const name = modal.body.querySelector('[data-name]').value.trim();
    const username = modal.body.querySelector('[data-username]').value.trim().toLowerCase();
    const bio = modal.body.querySelector('[data-bio]').value.trim();
    errorNode.textContent = '';
    if (!name) { errorNode.textContent = t('Введите имя'); return; }
    if (!/^[a-z0-9_]{3,24}$/.test(username)) { errorNode.textContent = t('Недопустимое имя пользователя'); return; }
    setBusy(save, true);
    try {
      let result = await api.patch('/users/me', { name, username, bio });
      if (avatarFile) {
        const uploaded = await api.uploadAvatar(avatarFile);
        result = uploaded.me || result;
      }
      state.me = result;
      state.settings = result.settings || state.settings;
      state.privacy = result.privacy || state.privacy;
      state.hasPin = Boolean(result.has_pin);
      emit('me:update', result);
      modal.close();
      toast(t('Профиль обновлён'), '', 'ok', 1800);
    } catch (error) {
      errorNode.textContent = error.code === 'username_taken'
        ? t('Это имя пользователя уже занято')
        : error.code === 'username_reserved'
          ? t('Это имя пользователя зарезервировано')
          : t('Не удалось сохранить профиль');
    } finally {
      setBusy(save, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

// ---- Chat info ------------------------------------------------------------
export function openChatInfo(chatId) {
  const id = Number(chatId);
  if (!id) return;
  let details = getChat(id);
  let tab = 'info';
  let mediaLoaded = false;
  let statsLoaded = false;
  const drawer = openDrawer({ title: t('Информация'), wide: true, body: `<div class="search-hint"><span class="spinner"></span></div>` });

  async function load(showSpinner = false) {
    if (showSpinner) drawer.body.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
    try {
      const result = await api.get(`/chats/${id}`);
      details = result.chat;
      upsertChat({ ...details });
      render();
    } catch (error) {
      drawer.body.innerHTML = emptyState('alert', t('Не удалось загрузить информацию'), error.message || '');
    }
  }

  function header() {
    const chat = details;
    const isDirect = chat.kind === 'direct';
    const online = isDirect ? (chat.peer?.online || state.online.has(chat.peer?.id)) : false;
    const sub = isDirect
      ? (online ? t('В сети') : formatLastSeen(chat.peer?.last_seen))
      : chat.kind === 'channel'
        ? `${chat.members_count || 0} ${t('подписчиков')}`
        : `${chat.members_count || 0} ${t('участников')}`;
    return `
      <div class="info-hero">
        <button type="button" class="avatar-btn" data-ci-avatar ${chat.can_edit_info ? '' : 'disabled'}>
          ${chatAvatar(chat, { online, size: 'xxl' })}
          ${chat.can_edit_info ? `<span class="avatar-edit">${icon('camera', 'sm')}</span>` : ''}
        </button>
        <div class="ih-name">${esc(chat.title || t('Без названия'))}</div>
        <div class="ih-sub">${esc(sub)}</div>
        ${chat.username ? `<div class="ih-id">@${esc(chat.username)}</div>` : ''}
        <input type="file" accept="image/*" data-ci-avatar-input hidden>
      </div>
    `;
  }

  function actionButtons() {
    const chat = details;
    const actions = [];
    if (chat.kind === 'direct') {
      actions.push(`<button class="info-action" data-ci-action="call">${icon('phone')}<span>${esc(t('Звонок'))}</span></button>`);
      actions.push(`<button class="info-action" data-ci-action="profile">${icon('user')}<span>${esc(t('Профиль'))}</span></button>`);
    }
    actions.push(`<button class="info-action" data-ci-action="mute">${icon(chat.muted ? 'bell' : 'bell-off')}<span>${esc(chat.muted ? t('Включить звук') : t('Без звука'))}</span></button>`);
    if (chat.kind === 'group' && chat.can_add_members) {
      actions.push(`<button class="info-action" data-ci-action="add">${icon('user-plus')}<span>${esc(t('Добавить'))}</span></button>`);
    }
    if (chat.can_edit_info) {
      actions.push(`<button class="info-action" data-ci-action="edit">${icon('edit')}<span>${esc(t('Изменить'))}</span></button>`);
    }
    return `<div class="info-actions">${actions.join('')}</div>`;
  }

  function infoTab() {
    const chat = details;
    const rows = [];
    if (chat.description) rows.push(`<div class="profile-bio">${esc(chat.description)}</div>`);
    rows.push(`
      <div class="info-section">
        <div class="info-section-title">${esc(t('Уведомления'))}</div>
        <div class="info-row">
          ${icon('bell')}
          <div class="ir-main">${esc(t('Режим уведомлений'))}</div>
          <select class="select notif-select" data-ci-notify>
            <option value="all" ${chat.notify_mode === 'all' ? 'selected' : ''}>${esc(t('Все сообщения'))}</option>
            <option value="mentions" ${chat.notify_mode === 'mentions' ? 'selected' : ''}>${esc(t('Только упоминания'))}</option>
            <option value="none" ${chat.notify_mode === 'none' ? 'selected' : ''}>${esc(t('Выключить'))}</option>
          </select>
        </div>
      </div>
    `);
    const links = [];
    if (chat.username) {
      links.push(`<div class="info-row" data-ci-action="copy-link">${icon('link')}<div class="ir-main">${esc(t('Ссылка'))}</div><span class="ir-value">@${esc(chat.username)}</span></div>`);
    }
    if (links.length) rows.push(`<div class="info-section"><div class="info-section-title">${esc(t('Ссылки'))}</div>${links.join('')}</div>`);
    rows.push(`
      <div class="info-section">
        <div class="info-section-title">${esc(t('Чат'))}</div>
        <div class="info-row" data-ci-action="archive">${icon('archive')}<div class="ir-main">${esc(chat.archived ? t('Вернуть из архива') : t('В архив'))}</div></div>
        <div class="info-row" data-ci-action="hide">${icon('lock')}<div class="ir-main">${esc(chat.hidden ? t('Убрать из скрытых') : t('Скрыть чат'))}</div></div>
        <div class="info-row" data-ci-action="clear">${icon('trash')}<div class="ir-main">${esc(t('Очистить историю'))}</div></div>
        ${chat.kind !== 'saved' && chat.kind !== 'ai' ? `<div class="info-row danger" data-ci-action="delete">${icon('trash')}<div class="ir-main">${esc(chat.kind === 'direct' ? t('Удалить чат') : t('Удалить для всех'))}</div></div>` : ''}
      </div>
    `);
    return rows.join('');
  }

  function membersTab() {
    const chat = details;
    const members = chat.members || [];
    if (!members.length) return `<div class="empty-mini">${esc(t('Нет участников'))}</div>`;
    return `
      ${chat.can_add_members ? `<button class="btn primary block" data-ci-action="add">${icon('user-plus')}<span>${esc(t('Добавить участников'))}</span></button>` : ''}
      <div class="member-list">
        ${members.map((member) => {
          const user = member.user || {};
          const self = user.id === me().id;
          const canManage = chat.can_manage && !self && member.role !== 'owner';
          return `
            <div class="member-row" data-member="${user.id}">
              ${userAvatar(user, { online: user.online || state.online.has(user.id) })}
              <div class="mr-main" data-member-profile="${user.id}">
                <div class="mr-name">${esc(user.name || t('Пользователь'))}${self ? ` <span class="tiny muted-2">${esc(t('Вы'))}</span>` : ''}</div>
                <div class="mr-sub">@${esc(user.username || '')}</div>
              </div>
              <span class="role-pill ${member.role}">${esc(member.role === 'owner' ? t('Владелец') : member.role === 'admin' ? t('Админ') : t('Участник'))}</span>
              ${canManage ? `
                <button class="icon-btn sm" data-member-role="${user.id}" data-role="${member.role === 'admin' ? 'member' : 'admin'}" title="${escAttr(member.role === 'admin' ? t('Снять админа') : t('Сделать админом'))}">${icon(member.role === 'admin' ? 'user-minus' : 'shield-check')}</button>
                <button class="icon-btn sm" data-member-remove="${user.id}" title="${escAttr(t('Удалить'))}">${icon('trash')}</button>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
      ${chat.kind !== 'direct' && chat.kind !== 'saved' && chat.kind !== 'ai' ? `
        <div class="divider"></div>
        <button class="btn danger block" data-ci-action="leave">${icon('logout')}<span>${esc(t('Покинуть чат'))}</span></button>
      ` : ''}
    `;
  }

  async function mediaTab() {
    const body = drawer.body.querySelector('#ci-media');
    if (!body) return;
    try {
      const result = await api.get(`/chats/${id}/media`);
      const items = result.items || [];
      mediaLoaded = true;
      if (!items.length) {
        body.innerHTML = emptyState('image', t('Медиа пока нет'), t('Фото, видео и файлы появятся здесь.'));
        return;
      }
      body.innerHTML = `<div class="media-grid">${items.map((item) => {
        const isImage = String(item.mime || '').startsWith('image/');
        const isVideo = String(item.mime || '').startsWith('video/');
        return `
          <button class="media-cell" data-media-url="${escAttr(item.url || '')}" data-media-kind="${isVideo ? 'video' : isImage ? 'image' : 'file'}" data-media-name="${escAttr(item.name || '')}">
            ${isImage ? `<img src="${escAttr(item.thumb || item.url)}" alt="" loading="lazy">` : isVideo ? `<video src="${escAttr(item.url)}" muted preload="metadata"></video>` : `<span class="media-file">${icon('file', 'lg')}</span>`}
            ${isVideo ? `<span class="m-kind">${icon('video')}</span>` : !isImage ? `<span class="m-kind">${icon('file')}</span>` : ''}
          </button>
        `;
      }).join('')}</div>`;
      body.querySelectorAll('[data-media-url]').forEach((cell) => {
        cell.addEventListener('click', () => {
          const url = cell.dataset.mediaUrl;
          if (!url) return;
          if (cell.dataset.mediaKind === 'file') window.open(url, '_blank', 'noopener');
          else lightbox(url, cell.dataset.mediaKind === 'video' ? 'video' : 'image', cell.dataset.mediaName || '');
        });
      });
    } catch (error) {
      body.innerHTML = emptyState('alert', t('Не удалось загрузить медиа'), error.message || '');
    }
  }

  async function statsTab() {
    const body = drawer.body.querySelector('#ci-stats');
    if (!body) return;
    try {
      const stats = await api.get(`/chats/${id}/stats`);
      statsLoaded = true;
      const max = Math.max(1, ...(stats.series || []).map((point) => point.views));
      body.innerHTML = `
        <div class="stats-cards">
          <div class="stat-card"><span>${esc(t('Подписчики'))}</span><b>${stats.subscribers || 0}</b></div>
          <div class="stat-card"><span>${esc(t('Публикации'))}</span><b>${stats.posts || 0}</b></div>
          <div class="stat-card"><span>${esc(t('Просмотры'))}</span><b>${stats.total_views || 0}</b></div>
          <div class="stat-card"><span>${esc(t('В среднем'))}</span><b>${stats.average_views || 0}</b></div>
        </div>
        <div class="stats-chart">
          ${(stats.series || []).map((point) => `
            <div class="stats-bar" title="${escAttr(`${point.date}: ${point.views}`)}">
              <span style="height:${Math.max(4, Math.round((point.views / max) * 100))}%"></span>
              <em>${esc(String(point.date || '').slice(5))}</em>
            </div>
          `).join('')}
        </div>
        <div class="info-row">${icon('message-circle')}<div class="ir-main">${esc(t('Комментарии'))}</div><span class="ir-value">${stats.comments || 0}</span></div>
      `;
    } catch (error) {
      body.innerHTML = emptyState('alert', t('Статистика недоступна'), error.message || '');
    }
  }

  function render() {
    const chat = details;
    const isChannelAdmin = chat.kind === 'channel' && chat.can_manage;
    const tabs = [
      { id: 'info', label: t('Информация'), icon: 'info' },
      ...(chat.kind === 'group' || chat.kind === 'channel' ? [{ id: 'members', label: t('Участники'), icon: 'users' }] : []),
      { id: 'media', label: t('Медиа'), icon: 'image' },
      ...(isChannelAdmin ? [{ id: 'stats', label: t('Статистика'), icon: 'eye' }] : []),
    ];
    drawer.body.innerHTML = `
      <div class="chat-info">
        ${header()}
        ${actionButtons()}
        <div class="segmented ci-tabs">
          ${tabs.map((item) => `<button class="${tab === item.id ? 'active' : ''}" data-ci-tab="${item.id}">${icon(item.icon, 'sm')}${esc(item.label)}</button>`).join('')}
        </div>
        <div class="ci-content" id="ci-content">
          ${tab === 'info' ? infoTab() : ''}
          ${tab === 'members' ? membersTab() : ''}
          ${tab === 'media' ? `<div id="ci-media"><div class="search-hint"><span class="spinner"></span></div></div>` : ''}
          ${tab === 'stats' ? `<div id="ci-stats"><div class="search-hint"><span class="spinner"></span></div></div>` : ''}
        </div>
      </div>
    `;
    bind();
    if (tab === 'media') mediaTab();
    if (tab === 'stats') statsTab();
  }

  function bind() {
    drawer.body.querySelectorAll('[data-ci-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        tab = button.dataset.ciTab;
        render();
      });
    });
    drawer.body.querySelectorAll('[data-ci-action]').forEach((node) => {
      node.addEventListener('click', () => handleAction(node.dataset.ciAction));
    });
    const notify = drawer.body.querySelector('[data-ci-notify]');
    if (notify) {
      notify.addEventListener('change', async () => {
        try {
          await api.post(`/chats/${id}/notify`, { mode: notify.value });
          details.notify_mode = notify.value;
          toast(t('Уведомления обновлены'), '', 'ok', 1500);
        } catch (error) {
          toastError(error);
        }
      });
    }
    drawer.body.querySelectorAll('[data-member-profile]').forEach((node) => {
      node.addEventListener('click', () => openProfile(Number(node.dataset.memberProfile)));
    });
    drawer.body.querySelectorAll('[data-member-role]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.patch(`/chats/${id}/members/${button.dataset.memberRole}`, { role: button.dataset.role });
          await load();
          toast(t('Роль обновлена'), '', 'ok', 1600);
        } catch (error) {
          toastError(error);
        }
      });
    });
    drawer.body.querySelectorAll('[data-member-remove]').forEach((button) => {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: t('Удалить участника?'),
          text: t('Участник потеряет доступ к чату.'),
          confirmText: t('Удалить'), danger: true, icon: 'user-minus',
        });
        if (!ok) return;
        try {
          await api.delete(`/chats/${id}/members/${button.dataset.memberRemove}`);
          await load();
          toast(t('Участник удалён'), '', 'ok', 1600);
        } catch (error) {
          toastError(error);
        }
      });
    });
    const avatarButton = drawer.body.querySelector('[data-ci-avatar]');
    const avatarInput = drawer.body.querySelector('[data-ci-avatar-input]');
    if (avatarButton && avatarInput && details.can_edit_info) {
      avatarButton.addEventListener('click', () => avatarInput.click());
      avatarInput.addEventListener('change', async () => {
        const file = avatarInput.files && avatarInput.files[0];
        if (!file) return;
        try {
          const result = await api.uploadChatAvatar(id, file);
          details.avatar_url = result.avatar_url;
          upsertChat({ ...details });
          render();
          emit('chats:refresh');
          toast(t('Фото обновлено'), '', 'ok', 1600);
        } catch (error) {
          toastError(error);
        }
      });
    }
  }

  async function handleAction(action) {
    if (!action) return;
    try {
      if (action === 'mute') {
        const muted = !details.muted;
        await api.post(`/chats/${id}/mute`, { muted, minutes: 0 });
        details.muted = muted;
        render();
        toast(muted ? t('Уведомления отключены') : t('Уведомления включены'), '', 'ok', 1500);
      } else if (action === 'add') {
        addMembersModal(id, details, load);
      } else if (action === 'edit') {
        editChatModal(details, async () => { await load(); emit('chats:refresh'); });
      } else if (action === 'profile') {
        if (details.peer) openProfile(details.peer.id);
      } else if (action === 'call') {
        drawer.close();
        startCall(id, 'audio');
      } else if (action === 'copy-link') {
        await copyText(`@${details.username || ''}`);
        toast(t('Скопировано'), '', 'ok', 1500);
      } else if (action === 'archive') {
        await api.post(`/chats/${id}/archive`, { archived: !details.archived });
        details.archived = !details.archived;
        emit('chats:refresh');
        emit('chat:meta', details);
        toast(details.archived ? t('Чат перемещён в архив') : t('Чат возвращён'), '', 'ok', 1600);
        render();
      } else if (action === 'hide') {
        if (details.hidden) {
          if (!(await ensurePin())) return;
          await api.post(`/chats/${id}/hidden`, { hidden: false });
          details.hidden = false;
          emit('chats:refresh');
          emit('chat:meta', details);
          toast(t('Чат возвращён из скрытых'), '', 'ok', 1800);
          render();
        } else {
          if (!(await ensurePin())) return;
          await api.post(`/chats/${id}/hidden`, { hidden: true });
          emit('chats:refresh');
          if (state.currentChatId === id) emit('chat:close');
          drawer.close();
          toast(t('Чат скрыт'), t('Он доступен в разделе «Скрытые чаты» по PIN.'), 'ok', 3200);
        }
      } else if (action === 'clear') {
        const ok = await confirmDialog({
          title: t('Очистить историю?'),
          text: t('Сообщения исчезнут только у вас.'),
          confirmText: t('Очистить'), danger: true, icon: 'trash',
        });
        if (!ok) return;
        await api.post(`/chats/${id}/clear`);
        state.messages.delete(id);
        emit('chat:reload', id);
        emit('chats:refresh');
        toast(t('История очищена'), '', 'ok', 1600);
      } else if (action === 'leave') {
        const ok = await confirmDialog({
          title: t('Покинуть чат?'),
          text: t('Вы потеряете доступ к сообщениям этого чата.'),
          confirmText: t('Покинуть'), danger: true, icon: 'logout',
        });
        if (!ok) return;
        await api.delete(`/chats/${id}/members/${me().id}`);
        removeChat(id);
        drawer.close();
        if (state.currentChatId === id) emit('chat:close');
        emit('chats:refresh');
        toast(t('Вы покинули чат'), '', 'ok', 1800);
      } else if (action === 'delete') {
        const ok = await confirmDialog({
          title: t('Удалить чат?'),
          text: details.kind === 'direct'
            ? t('Чат исчезнет из вашего списка. При новом сообщении он появится снова.')
            : t('Чат будет удалён для всех участников. Это действие необратимо.'),
          confirmText: t('Удалить'), danger: true, icon: 'trash',
        });
        if (!ok) return;
        await api.delete(`/chats/${id}`);
        removeChat(id);
        drawer.close();
        if (state.currentChatId === id) emit('chat:close');
        emit('chats:refresh');
        toast(t('Чат удалён'), '', 'ok', 1800);
      }
    } catch (error) {
      toastError(error);
    }
  }

  load(true);
}

function addMembersModal(chatId, details, done) {
  const modal = openModal({
    title: t('Добавить участников'),
    icon: 'user-plus',
    body: `
      <div class="form-stack">
        <div class="search-box">${icon('search')}<input data-search placeholder="${escAttr(t('Поиск по имени или username'))}" autocomplete="off"></div>
        <div id="add-members-results" class="user-list"></div>
        <div class="member-chips" id="add-members-chips"></div>
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `
      <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
      <button class="btn primary" data-add disabled>${esc(t('Добавить'))}</button>
    `,
  });
  const results = modal.body.querySelector('#add-members-results');
  const chips = modal.body.querySelector('#add-members-chips');
  const addButton = modal.footer.querySelector('[data-add]');
  const errorNode = modal.body.querySelector('[data-error]');
  const existing = new Set((details.members || []).map((member) => member.user?.id));
  const selected = new Map();
  let seq = 0;

  function renderChips() {
    chips.innerHTML = [...selected.values()].map((user) => `
      <span class="member-chip">${userAvatar(user, { size: 'xs' })}<span>${esc(user.name)}</span><button data-chip="${user.id}">${icon('x', 'sm')}</button></span>
    `).join('');
    chips.querySelectorAll('[data-chip]').forEach((button) => {
      button.addEventListener('click', () => {
        selected.delete(Number(button.dataset.chip));
        renderChips();
        updateAdd();
      });
    });
    updateAdd();
  }

  function updateAdd() {
    addButton.disabled = selected.size === 0;
    addButton.textContent = selected.size ? `${t('Добавить')} (${selected.size})` : t('Добавить');
  }

  let timer = null;
  const search = async () => {
    const query = modal.body.querySelector('[data-search]').value.trim();
    if (query.length < 2) { results.innerHTML = `<div class="search-hint">${esc(t('Введите минимум 2 символа'))}</div>`; return; }
    const current = ++seq;
    results.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
    try {
      const data = await api.get(`/users/search?q=${encodeURIComponent(query)}`);
      if (current !== seq) return;
      const users = (data.users || []).filter((user) => !existing.has(user.id));
      if (!users.length) { results.innerHTML = `<div class="search-hint">${esc(t('Никого не найдено'))}</div>`; return; }
      results.innerHTML = users.map((user) => `
        <div class="user-result" data-user="${user.id}">
          ${userAvatar(user, { online: user.online })}
          <div class="ur-main"><div class="ur-name">${esc(user.name)}</div><div class="ur-sub">@${esc(user.username)}</div></div>
          <span class="ur-action">${selected.has(user.id) ? icon('check', 'sm valid-mark') : icon('plus', 'sm')}</span>
        </div>
      `).join('');
      results.querySelectorAll('[data-user]').forEach((node) => {
        node.addEventListener('click', () => {
          const user = users.find((item) => item.id === Number(node.dataset.user));
          if (!user) return;
          if (selected.has(user.id)) selected.delete(user.id);
          else selected.set(user.id, user);
          renderChips();
          search();
        });
      });
    } catch (error) {
      results.innerHTML = `<div class="search-hint">${esc(t('Не удалось выполнить поиск'))}</div>`;
    }
  };
  modal.body.querySelector('[data-search]').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, 300);
  });
  addButton.addEventListener('click', async () => {
    errorNode.textContent = '';
    setBusy(addButton, true);
    try {
      const result = await api.post(`/chats/${chatId}/members`, { user_ids: [...selected.keys()] });
      modal.close();
      toast(`${t('Добавлено')}: ${result.added?.length || selected.size}`, '', 'ok', 1800);
      if (done) done();
    } catch (error) {
      errorNode.textContent = t('Не удалось добавить участников');
      setBusy(addButton, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

function editChatModal(chat, done) {
  const modal = openModal({
    title: t('Изменить чат'),
    icon: 'edit',
    body: `
      <div class="form-stack">
        <div class="field"><label>${esc(t('Название'))}</label><input class="input" data-title maxlength="128" value="${escAttr(chat.title || '')}"></div>
        <div class="field"><label>${esc(t('Описание'))}</label><textarea class="textarea" data-description maxlength="1000" rows="3">${esc(chat.description || '')}</textarea></div>
        <div class="field"><label>${esc(t('Ссылка (username)'))}</label><div class="input-wrap">${icon('at-sign')}<input class="input" data-username maxlength="32" value="${escAttr(chat.username || '')}" placeholder="${escAttr(t('необязательно'))}"></div></div>
        ${chat.kind === 'channel' ? `
          <label class="switch-row"><span class="switch"><input type="checkbox" data-public ${chat.is_public ? 'checked' : ''}><span class="track"></span></span><span>${esc(t('Публичный канал'))}</span></label>
          <label class="switch-row"><span class="switch"><input type="checkbox" data-comments ${chat.settings?.comments_enabled ? 'checked' : ''}><span class="track"></span></span><span>${esc(t('Комментарии к постам'))}</span></label>
        ` : ''}
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `
      <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
      <button class="btn primary" data-save>${esc(t('Сохранить'))}</button>
    `,
  });
  const errorNode = modal.body.querySelector('[data-error]');
  const save = modal.footer.querySelector('[data-save]');
  save.addEventListener('click', async () => {
    const title = modal.body.querySelector('[data-title]').value.trim();
    const description = modal.body.querySelector('[data-description]').value.trim();
    const username = modal.body.querySelector('[data-username]').value.trim().toLowerCase();
    if (!title) { errorNode.textContent = t('Введите название'); return; }
    const body = { title, description, username };
    const publicInput = modal.body.querySelector('[data-public]');
    if (publicInput) body.is_public = publicInput.checked;
    const commentsInput = modal.body.querySelector('[data-comments]');
    if (commentsInput) body.comments_enabled = commentsInput.checked;
    errorNode.textContent = '';
    setBusy(save, true);
    try {
      await api.patch(`/chats/${chat.id}`, body);
      modal.close();
      toast(t('Чат обновлён'), '', 'ok', 1600);
      if (done) done();
    } catch (error) {
      errorNode.textContent = error.code === 'chat_username_taken'
        ? t('Эта ссылка уже занята')
        : t('Не удалось сохранить');
    } finally {
      setBusy(save, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

// ---- Forwarding -----------------------------------------------------------
export function openForward(messageId) {
  const id = Number(messageId);
  if (!id) return;
  const chats = [...state.chats].filter((chat) => chat.id);
  const selected = new Set();
  const modal = openModal({
    title: t('Переслать сообщение'),
    icon: 'forward',
    wide: true,
    body: `
      <div class="form-stack">
        <div class="search-box">${icon('search')}<input data-forward-search placeholder="${escAttr(t('Поиск чата'))}" autocomplete="off"></div>
        <div id="forward-list" class="forward-list"></div>
      </div>
    `,
    footer: `
      <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
      <button class="btn primary" data-forward disabled>${esc(t('Переслать'))}</button>
    `,
  });
  const list = modal.body.querySelector('#forward-list');
  const button = modal.footer.querySelector('[data-forward]');

  function render(query = '') {
    const needle = query.trim().toLowerCase();
    const rows = chats.filter((chat) => {
      if (!needle) return true;
      return (chat.title || '').toLowerCase().includes(needle)
        || (chat.peer?.name || '').toLowerCase().includes(needle)
        || (chat.username || '').toLowerCase().includes(needle);
    });
    if (!rows.length) {
      list.innerHTML = `<div class="search-hint">${esc(t('Чаты не найдены'))}</div>`;
      return;
    }
    list.innerHTML = rows.map((chat) => {
      const kindLabel = chat.kind === 'direct'
        ? `@${chat.peer?.username || ''}`
        : chat.kind === 'channel' ? t('Канал')
          : chat.kind === 'group' ? t('Группа')
            : chat.kind === 'ai' ? 'AI'
              : chat.kind === 'saved' ? t('Избранное') : t('Чат');
      return `
      <div class="forward-row ${selected.has(chat.id) ? 'selected' : ''}" data-forward-chat="${chat.id}">
        ${chatAvatar(chat, { online: chat.online })}
        <div class="fr-main"><div class="fr-name">${esc(chat.title || t('Без названия'))}</div><div class="fr-sub">${esc(kindLabel)}</div></div>
        <span class="fr-check">${selected.has(chat.id) ? icon('check', 'sm') : ''}</span>
      </div>
    `;
    }).join('');
    list.querySelectorAll('[data-forward-chat]').forEach((node) => {
      node.addEventListener('click', () => {
        const chatId = Number(node.dataset.forwardChat);
        if (selected.has(chatId)) selected.delete(chatId);
        else selected.add(chatId);
        render(modal.body.querySelector('[data-forward-search]').value);
        updateButton();
      });
    });
  }

  function updateButton() {
    button.disabled = selected.size === 0;
    button.textContent = selected.size ? `${t('Переслать')} (${selected.size})` : t('Переслать');
  }

  modal.body.querySelector('[data-forward-search]').addEventListener('input', (event) => render(event.target.value));
  button.addEventListener('click', async () => {
    setBusy(button, true);
    try {
      const result = await api.post(`/messages/${id}/forward`, { chat_ids: [...selected] });
      modal.close();
      emit('chats:refresh');
      toast(`${t('Переслано')}: ${result.forwarded || selected.size}`, '', 'ok', 1800);
    } catch (error) {
      toastError(error);
      setBusy(button, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
  render();
}

// ---- AI -------------------------------------------------------------------
const AI_ACTIONS = [
  { id: 'ask', label: 'Спросить', icon: 'sparkles' },
  { id: 'translate', label: 'Перевести', icon: 'languages' },
  { id: 'summarize', label: 'Кратко', icon: 'list' },
  { id: 'fix', label: 'Исправить', icon: 'wand' },
  { id: 'compose', label: 'Написать', icon: 'edit' },
  { id: 'explain', label: 'Объяснить', icon: 'book' },
];

const LANGUAGES = [
  ['ru', 'Русский'], ['en', 'English'], ['uz', "O'zbekcha"],
  ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'],
  ['tr', 'Türkçe'], ['ar', 'العربية'], ['zh', '中文'],
];

export function openAiPanel(chatId) {
  const id = Number(chatId);
  let action = 'ask';
  let lastResult = '';
  const drawer = openDrawer({
    title: 'TELEIBO AI',
    wide: true,
    body: `
      <div class="ai-panel">
        <div class="ai-head">
          <span class="ai-orb">${icon('sparkles')}</span>
          <div class="grow">
            <div class="ai-title">${esc(t('Встроенный помощник'))}</div>
            <div class="ai-sub" id="ai-status-line">${esc(t('Проверяем подключение…'))}</div>
          </div>
          <span class="ai-badge">AI</span>
        </div>
        <div class="ai-actions" id="ai-actions">
          ${AI_ACTIONS.map((item) => `<button class="chip ${item.id === action ? 'active' : ''}" data-ai-action="${item.id}">${icon(item.icon, 'sm')}${esc(t(item.label))}</button>`).join('')}
        </div>
        <div class="field" id="ai-language-field" hidden>
          <label>${esc(t('Язык перевода'))}</label>
          <select class="select" id="ai-language">
            ${LANGUAGES.map(([code, name]) => `<option value="${code}">${esc(name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label id="ai-input-label">${esc(t('Текст или вопрос'))}</label>
          <textarea class="textarea" id="ai-input" rows="6" maxlength="12000" placeholder="${escAttr(t('Введите текст…'))}"></textarea>
        </div>
        <div class="ai-run-row">
          <span class="tiny muted-2">${esc(t('AI может ошибаться. Не отправляйте секреты.'))}</span>
          <button class="btn primary" id="ai-run">${icon('sparkles')}<span>${esc(t('Запустить'))}</span></button>
        </div>
        <div id="ai-result"></div>
      </div>
    `,
  });

  const statusLine = drawer.body.querySelector('#ai-status-line');
  const input = drawer.body.querySelector('#ai-input');
  const languageField = drawer.body.querySelector('#ai-language-field');
  const language = drawer.body.querySelector('#ai-language');
  const run = drawer.body.querySelector('#ai-run');
  const resultNode = drawer.body.querySelector('#ai-result');
  const inputLabel = drawer.body.querySelector('#ai-input-label');

  api.get('/ai/status').then((status) => {
    state.aiStatus = status;
    const mode = status.mode === 'offline' ? t('Локальный режим') : t('Облачный режим');
    statusLine.textContent = `${status.provider || 'AI'} · ${status.model || ''} · ${mode}`;
    if (status.notice) statusLine.title = status.notice;
  }).catch(() => {
    statusLine.textContent = t('Статус AI недоступен');
  });

  function syncAction() {
    drawer.body.querySelectorAll('[data-ai-action]').forEach((button) => {
      button.classList.toggle('active', button.dataset.aiAction === action);
    });
    languageField.hidden = action !== 'translate';
    inputLabel.textContent = action === 'summarize'
      ? t('Переписка будет проанализирована автоматически')
      : action === 'compose'
        ? t('Что нужно написать?')
        : action === 'fix'
          ? t('Текст для проверки')
          : action === 'translate'
            ? t('Текст для перевода')
            : t('Текст или вопрос');
    input.placeholder = action === 'summarize'
      ? t('Поле необязательно')
      : t('Введите текст…');
  }

  drawer.body.querySelectorAll('[data-ai-action]').forEach((button) => {
    button.addEventListener('click', () => {
      action = button.dataset.aiAction;
      syncAction();
      if (action !== 'summarize') input.focus();
    });
  });

  run.addEventListener('click', async () => {
    const text = input.value.trim();
    if (action !== 'summarize' && !text) {
      input.focus();
      toast(t('Введите текст'), '', 'error', 1600);
      return;
    }
    setBusy(run, true, t('Думаем…'));
    resultNode.innerHTML = `<div class="ai-loading"><span class="spinner"></span><span>${esc(t('AI готовит ответ…'))}</span></div>`;
    try {
      let result;
      if (action === 'summarize') {
        result = await api.post('/ai/summarize-chat', { chat_id: id, limit: 80 });
      } else {
        result = await api.post('/ai/assist', { action, text, target_language: language.value || 'ru' });
      }
      lastResult = result.text || '';
      resultNode.innerHTML = `
        <div class="ai-result">
          <div class="ai-result-head">
            <span class="ai-badge">${esc(result.mode === 'offline' ? t('Офлайн') : t('AI'))}</span>
            <span class="grow"></span>
            <button class="icon-btn sm" data-ai-copy title="${escAttr(t('Копировать'))}">${icon('copy')}</button>
            <button class="icon-btn sm" data-ai-insert title="${escAttr(t('Вставить в поле'))}">${icon('arrow-up')}</button>
            <button class="icon-btn sm accent" data-ai-send title="${escAttr(t('Отправить'))}">${icon('send')}</button>
          </div>
          <div class="ai-result-text">${esc(lastResult).replace(/\n/g, '<br>')}</div>
        </div>
      `;
      resultNode.querySelector('[data-ai-copy]').addEventListener('click', async () => {
        await copyText(lastResult);
        toast(t('Скопировано'), '', 'ok', 1400);
      });
      resultNode.querySelector('[data-ai-insert]').addEventListener('click', () => {
        emit('composer:insert', lastResult);
        toast(t('Вставлено в поле ввода'), '', 'ok', 1400);
      });
      resultNode.querySelector('[data-ai-send]').addEventListener('click', () => {
        emit('composer:send-text', lastResult);
        drawer.close();
      });
    } catch (error) {
      resultNode.innerHTML = `<div class="inline-note">${icon('alert')}<span>${esc(error.code === 'nothing_to_summarize' ? t('В чате пока нечего суммировать') : t('AI не смог ответить. Попробуйте ещё раз.'))}</span></div>`;
    } finally {
      setBusy(run, false);
    }
  });

  syncAction();
}

// ---- Sticker manager ------------------------------------------------------
export function openStickerManager(options = {}) {
  let tab = options.tab === 'discover' ? 'discover' : 'mine';
  let mine = { packs: [], recent: [], favorites: [] };
  let discover = [];
  const modal = openModal({
    title: t('Стикеры'),
    icon: 'sticker',
    wide: true,
    tall: true,
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
  });

  async function load(showSpinner = true) {
    if (showSpinner) modal.body.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
    try {
      const [own, all] = await Promise.all([
        api.get('/stickers'),
        api.get('/stickers/discover'),
      ]);
      mine = own;
      discover = all.packs || [];
      render();
      if (options.create) { options.create = false; createPack(); }
      if (options.add) { options.add = false; addSticker(); }
    } catch (error) {
      modal.body.innerHTML = emptyState('alert', t('Не удалось загрузить стикеры'), error.message || '');
    }
  }

  function packCard(pack, mode) {
    return `
      <div class="pack-card" data-pack="${pack.id}">
        <button class="pack-cover" data-pack-open="${pack.id}">
          ${pack.cover_url ? `<img src="${escAttr(pack.cover_url)}" alt="" loading="lazy">` : `<span class="pack-cover-empty">${icon('sticker', 'lg')}</span>`}
        </button>
        <div class="pack-main">
          <div class="pack-name">${esc(pack.name)} ${pack.is_default ? `<span class="badge accent">${esc(t('Стандартный'))}</span>` : ''}</div>
          <div class="pack-sub">${pack.stickers?.length || 0} ${esc(t('стикеров'))}${pack.description ? ` · ${esc(pack.description)}` : ''}</div>
        </div>
        <div class="pack-actions">
          ${mode === 'discover'
            ? (pack.installed
              ? `<button class="btn ghost sm" data-pack-uninstall="${pack.id}">${esc(t('Убрать'))}</button>`
              : `<button class="btn primary sm" data-pack-install="${pack.id}">${icon('plus', 'sm')}${esc(t('Добавить'))}</button>`)
            : `
              ${pack.is_owner ? `<button class="icon-btn sm" data-pack-add="${pack.id}" title="${escAttr(t('Добавить стикер'))}">${icon('upload')}</button>` : ''}
              ${pack.is_owner && !pack.is_default ? `<button class="icon-btn sm" data-pack-delete="${pack.id}" title="${escAttr(t('Удалить набор'))}">${icon('trash')}</button>` : ''}
              ${!pack.is_default && !pack.is_owner ? `<button class="icon-btn sm" data-pack-uninstall="${pack.id}" title="${escAttr(t('Убрать'))}">${icon('x')}</button>` : ''}
            `}
        </div>
      </div>
    `;
  }

  function render() {
    const packs = tab === 'mine' ? mine.packs : discover;
    modal.body.innerHTML = `
      <div class="sticker-manager">
        <div class="segmented">
          <button class="${tab === 'mine' ? 'active' : ''}" data-pack-tab="mine">${esc(t('Мои наборы'))} <span class="tiny">${mine.packs.length}</span></button>
          <button class="${tab === 'discover' ? 'active' : ''}" data-pack-tab="discover">${esc(t('Каталог'))}</button>
        </div>
        <div class="pack-toolbar">
          <button class="btn ghost sm" data-pack-create>${icon('plus', 'sm')}<span>${esc(t('Новый набор'))}</span></button>
          <button class="btn ghost sm" data-pack-upload>${icon('upload', 'sm')}<span>${esc(t('Загрузить стикер'))}</span></button>
        </div>
        <div class="pack-list">
          ${packs.length ? packs.map((pack) => packCard(pack, tab)).join('') : `<div class="empty-mini">${esc(t('Пока пусто'))}</div>`}
        </div>
      </div>
    `;
    bind();
  }

  function bind() {
    modal.body.querySelectorAll('[data-pack-tab]').forEach((button) => {
      button.addEventListener('click', () => { tab = button.dataset.packTab; render(); });
    });
    modal.body.querySelector('[data-pack-create]')?.addEventListener('click', createPack);
    modal.body.querySelector('[data-pack-upload]')?.addEventListener('click', () => addSticker());
    modal.body.querySelectorAll('[data-pack-open]').forEach((button) => {
      button.addEventListener('click', () => openPack(Number(button.dataset.packOpen)));
    });
    modal.body.querySelectorAll('[data-pack-install]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.post(`/stickers/packs/${button.dataset.packInstall}/install`);
          invalidateStickers();
          loadStickers(true).catch(() => {});
          await load(false);
          toast(t('Набор добавлен'), '', 'ok', 1500);
        } catch (error) { toastError(error); }
      });
    });
    modal.body.querySelectorAll('[data-pack-uninstall]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.delete(`/stickers/packs/${button.dataset.packUninstall}/install`);
          invalidateStickers();
          loadStickers(true).catch(() => {});
          await load(false);
          toast(t('Набор убран'), '', 'ok', 1500);
        } catch (error) { toastError(error); }
      });
    });
    modal.body.querySelectorAll('[data-pack-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: t('Удалить набор?'), text: t('Все стикеры набора будут удалены.'),
          confirmText: t('Удалить'), danger: true, icon: 'trash',
        });
        if (!ok) return;
        try {
          await api.delete(`/stickers/packs/${button.dataset.packDelete}`);
          invalidateStickers();
          loadStickers(true).catch(() => {});
          await load(false);
          toast(t('Набор удалён'), '', 'ok', 1500);
        } catch (error) { toastError(error); }
      });
    });
    modal.body.querySelectorAll('[data-pack-add]').forEach((button) => {
      button.addEventListener('click', () => addSticker(Number(button.dataset.packAdd)));
    });
  }

  function createPack() {
    const form = openModal({
      title: t('Новый набор стикеров'),
      icon: 'sticker',
      body: `
        <div class="form-stack">
          <div class="field"><label>${esc(t('Название'))}</label><input class="input" data-name maxlength="80" placeholder="${escAttr(t('Мой набор'))}"></div>
          <div class="field"><label>${esc(t('Описание'))}</label><input class="input" data-description maxlength="255"></div>
          <label class="switch-row"><span class="switch"><input type="checkbox" data-public checked><span class="track"></span></span><span>${esc(t('Публичный набор'))}</span></label>
          <div class="error-text" data-error></div>
        </div>
      `,
      footer: `
        <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
        <button class="btn primary" data-save>${esc(t('Создать'))}</button>
      `,
    });
    form.footer.querySelector('[data-save]').addEventListener('click', async () => {
      const name = form.body.querySelector('[data-name]').value.trim();
      const description = form.body.querySelector('[data-description]').value.trim();
      const isPublic = form.body.querySelector('[data-public]').checked;
      if (!name) { form.body.querySelector('[data-error]').textContent = t('Введите название'); return; }
      try {
        const result = await api.post('/stickers/packs', { name, description, is_public: isPublic });
        form.close();
        invalidateStickers();
        loadStickers(true).catch(() => {});
        await load(false);
        toast(t('Набор создан'), '', 'ok', 1600);
        addSticker(result.pack.id);
      } catch (error) { toastError(error); }
    });
    form.footer.querySelector('[data-cancel]').addEventListener('click', () => form.close());
  }

  function addSticker(packId = null) {
    const owned = mine.packs.filter((pack) => pack.is_owner);
    if (!owned.length) {
      toast(t('Сначала создайте набор'), '', 'error', 2200);
      createPack();
      return;
    }
    const form = openModal({
      title: t('Загрузить стикер'),
      icon: 'upload',
      body: `
        <div class="form-stack">
          <div class="field"><label>${esc(t('Набор'))}</label>
            <select class="select" data-pack>
              ${owned.map((pack) => `<option value="${pack.id}" ${Number(packId) === pack.id ? 'selected' : ''}>${esc(pack.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>${esc(t('Изображение'))}</label><input class="input" type="file" data-file accept="image/*,.webp,.png,.gif"></div>
          <div class="field"><label>${esc(t('Эмодзи'))}</label><input class="input" data-emoji maxlength="16" value="🙂"></div>
          <div class="hint">${esc(t('PNG, WEBP или GIF до 8 МБ. Прозрачный фон выглядит лучше.'))}</div>
          <div class="error-text" data-error></div>
        </div>
      `,
      footer: `
        <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
        <button class="btn primary" data-save>${esc(t('Загрузить'))}</button>
      `,
    });
    form.footer.querySelector('[data-save]').addEventListener('click', async () => {
      const file = form.body.querySelector('[data-file]').files[0];
      const emoji = form.body.querySelector('[data-emoji]').value.trim() || '🙂';
      const target = Number(form.body.querySelector('[data-pack]').value);
      const errorNode = form.body.querySelector('[data-error]');
      if (!file) { errorNode.textContent = t('Выберите файл'); return; }
      const button = form.footer.querySelector('[data-save]');
      setBusy(button, true);
      try {
        await api.addSticker(target, file, emoji);
        form.close();
        invalidateStickers();
        loadStickers(true).catch(() => {});
        await load(false);
        toast(t('Стикер добавлен'), '', 'ok', 1600);
      } catch (error) {
        errorNode.textContent = t('Не удалось загрузить стикер');
        setBusy(button, false);
      }
    });
    form.footer.querySelector('[data-cancel]').addEventListener('click', () => form.close());
  }

  function openPack(packId) {
    const pack = [...mine.packs, ...discover].find((item) => item.id === Number(packId));
    if (!pack) return;
    const view = openModal({
      title: pack.name,
      subtitle: `${pack.stickers?.length || 0} ${t('стикеров')}`,
      wide: true,
      body: `<div class="sticker-pack-grid">${(pack.stickers || []).map((sticker) => `
        <div class="sticker-pack-cell" data-sticker="${sticker.id}">
          <img src="${escAttr(sticker.url)}" alt="${escAttr(sticker.emoji || '')}" loading="lazy">
          ${pack.is_owner ? `<button class="icon-btn sm danger" data-sticker-delete="${sticker.id}" title="${escAttr(t('Удалить'))}">${icon('trash')}</button>` : ''}
        </div>
      `).join('') || `<div class="empty-mini">${esc(t('В наборе пока нет стикеров'))}</div>`}</div>`,
    });
    view.body.querySelectorAll('[data-sticker-delete]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.delete(`/stickers/${button.dataset.stickerDelete}`);
          invalidateStickers();
          loadStickers(true).catch(() => {});
          view.close();
          await load(false);
          toast(t('Стикер удалён'), '', 'ok', 1500);
        } catch (error) { toastError(error); }
      });
    });
  }

  load(true);
}

// ---- Settings -------------------------------------------------------------
export async function saveSettings(patch) {
  const previous = { ...state.settings };
  state.settings = { ...state.settings, ...patch };
  emit('settings:apply');
  try {
    const result = await api.patch('/users/me/settings', patch);
    state.settings = { ...state.settings, ...(result.settings || {}) };
    if (state.me) state.me.settings = { ...(state.me.settings || {}), ...state.settings };
    emit('settings:apply');
    return true;
  } catch (error) {
    state.settings = previous;
    emit('settings:apply');
    toastError(error);
    return false;
  }
}

export async function savePrivacy(patch) {
  const previous = { ...state.privacy };
  state.privacy = { ...state.privacy, ...patch };
  try {
    const result = await api.patch('/users/me/privacy', patch);
    state.privacy = { ...state.privacy, ...(result.privacy || {}) };
    if (state.me) state.me.privacy = { ...(state.me.privacy || {}), ...state.privacy };
    return true;
  } catch (error) {
    state.privacy = previous;
    toastError(error);
    return false;
  }
}

function settingsGroup(title, rows) {
  return `
    <section class="settings-group">
      <h3>${esc(t(title))}</h3>
      <div class="settings-card">${rows.join('')}</div>
    </section>
  `;
}

function settingsRow(opts) {
  const {
    icon: iconName, label, sub = '', value = '', action = '', danger = false,
    control = '', attrs = '', id = '',
  } = opts;
  const inner = `
    <span class="sr-ic">${icon(iconName)}</span>
    <span class="sr-main">
      <span class="sr-label">${esc(t(label))}</span>
      ${sub ? `<span class="sr-sub">${esc(t(sub))}</span>` : ''}
    </span>
    ${value ? `<span class="sr-value">${esc(value)}</span>` : ''}
    ${control}
    ${!control && action ? icon('chevron-right', 'sm muted-2') : ''}
  `;
  if (control) {
    return `<div class="settings-row" ${id ? `id="${escAttr(id)}"` : ''} ${attrs}>${inner}</div>`;
  }
  return `<button class="settings-row ${danger ? 'danger' : ''}" ${action ? `data-settings-action="${escAttr(action)}"` : ''} ${id ? `id="${escAttr(id)}"` : ''} ${attrs}>${inner}</button>`;
}

function toggleControl(name, checked) {
  return `<span class="switch"><input type="checkbox" data-setting="${escAttr(name)}" ${checked ? 'checked' : ''}><span class="track"></span></span>`;
}

function selectControl(name, options, value, kind = 'setting') {
  const attr = kind === 'privacy' ? 'data-privacy' : kind === 'wallpaper' ? 'data-wallpaper' : kind === 'language' ? 'data-language' : 'data-setting';
  return `<select class="select sr-select" ${attr}="${escAttr(name)}">${options.map(([val, label]) => `<option value="${escAttr(val)}" ${String(value || '') === String(val) ? 'selected' : ''}>${esc(t(label))}</option>`).join('')}</select>`;
}

const PRIVACY_OPTIONS = [
  ['everybody', 'Все'],
  ['contacts', 'Контакты'],
  ['nobody', 'Никто'],
];

const WALLPAPERS = [
  ['aurora', 'Аврора'], ['midnight', 'Полночь'], ['paper', 'Бумага'],
  ['crimson', 'Багровый'], ['forest', 'Лес'], ['ocean', 'Океан'], ['none', 'Без обоев'],
];

const ACCENTS = ['#e5484d', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899'];

export async function renderSettingsView() {
  const main = qs('#main-area');
  if (!main) return;
  const user = me();
  const settings = state.settings || {};
  const privacy = state.privacy || {};
  const theme = settings.theme || 'dark';

  main.innerHTML = `
    <div class="view-screen settings-view">
      <div class="view-head">
        <button class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Настройки'))}</h1>
          <div class="sub">${esc(t('Профиль, безопасность и оформление'))}</div>
        </div>
      </div>
      <div class="view-body">
        <div class="view-inner settings-inner">
          <button class="settings-profile ${isDeveloper(user) ? 'developer' : ''}" data-settings-action="profile">
            ${avatar({ ...user, kind: 'user' })}
            <span class="sp-main">
              <span class="sp-name">${displayName(user, { premium: false, developer: false })}</span>
              <span class="sp-sub">@${esc(user.username || '')} · ${esc(user.public_id || '')}</span>
              <span class="sp-chips">
                ${premiumChip(user)}
                ${developerChip(user)}
                <span class="mini-chip">${icon('camera', 'sm')}${esc(t('Истории'))}</span>
              </span>
            </span>
            ${icon('edit', 'sm muted-2')}
          </button>

          ${settingsGroup('Аккаунт', [
            settingsRow({ icon: 'user', label: 'Профиль', sub: 'Имя, username, фото и описание', action: 'profile' }),
            settingsRow({ icon: 'phone', label: 'Номер телефона', sub: state.me?.phone ? t('Номер привязан к аккаунту') : t('Добавьте номер для входа'), value: state.me?.phone || t('Не указан'), action: 'phone' }),
            settingsRow({ icon: 'refresh', label: 'Сменить аккаунт', sub: 'Сохранённые аккаунты и вход в другой', action: 'switch-account' }),
            settingsRow({ icon: 'key', label: 'Сменить пароль', sub: 'Пароль защищает вход в аккаунт', action: 'password' }),
            settingsRow({ icon: 'smartphone', label: 'Активные сеансы', sub: 'Устройства, где открыт аккаунт', action: 'sessions' }),
            settingsRow({ icon: 'shield-check', label: 'Код восстановления', sub: state.me?.has_recovery ? 'Код восстановления активен' : 'Код не задан', action: 'recovery-info' }),
            settingsRow({ icon: 'trash', label: 'Удалить аккаунт', sub: 'Безвозвратно удалить профиль и данные', action: 'delete-account', danger: true }),
          ])}

          ${settingsGroup('Premium и ключи', [
            settingsRow({ icon: 'crown', label: 'Premium', sub: isDeveloper(user) ? 'Разработчик: Premium навсегда и все ключи' : 'Оформление, статус и возможности', value: isDeveloper(user) ? t('Разработчик') : isPremium(user) ? t('Активен') : t('Купить'), action: 'premium' }),
            settingsRow({ icon: 'key', label: 'Мои ключи', sub: `${ownedKeyIds(user).length} ${t('из')} ${KEY_PRODUCTS.length}`, value: isDeveloper(user) ? t('Все') : '', action: 'premium-keys' }),
            settingsRow({ icon: 'camera', label: 'Мои истории', sub: 'Выложить фото и открыть камеру', action: 'stories' }),
          ])}

          ${settingsGroup('Приватность', [
            settingsRow({ icon: 'eye', label: 'Кто видит «был(а) в сети»', control: selectControl('last_seen', PRIVACY_OPTIONS, privacy.last_seen || 'everybody', 'privacy') }),
            settingsRow({ icon: 'dot', label: 'Кто видит, что я в сети', control: selectControl('online', PRIVACY_OPTIONS, privacy.online || 'everybody', 'privacy') }),
            settingsRow({ icon: 'message-circle', label: 'Кто может писать мне', control: selectControl('messages', PRIVACY_OPTIONS, privacy.messages || 'everybody', 'privacy') }),
            settingsRow({ icon: 'users', label: 'Кто может добавлять в группы', control: selectControl('groups', PRIVACY_OPTIONS, privacy.groups || 'everybody', 'privacy') }),
            settingsRow({ icon: 'ban', label: 'Заблокированные', sub: 'Управление заблокированными пользователями', action: 'blocked' }),
          ])}

          ${settingsGroup('Уведомления', [
            settingsRow({ icon: 'volume', label: 'Звуки', sub: 'Звук новых сообщений и звонков', control: toggleControl('sounds', settings.sounds !== false) }),
            settingsRow({ icon: 'bell', label: 'Уведомления на устройстве', sub: 'Системные уведомления браузера', control: toggleControl('desktop_notifications', Boolean(settings.desktop_notifications)) }),
            settingsRow({ icon: 'message-square', label: 'Показывать текст', sub: 'Текст сообщения в уведомлении', control: toggleControl('message_preview', settings.message_preview !== false) }),
            settingsRow({ icon: 'lock', label: 'Скрывать содержимое', sub: 'Не показывать текст в уведомлениях', control: toggleControl('hide_notification_content', Boolean(settings.hide_notification_content)) }),
          ])}

          ${settingsGroup('Оформление', [
            settingsRow({
              icon: 'palette', label: 'Тема', sub: 'Светлая, тёмная или как в системе',
              control: `<div class="segmented sr-segmented">
                ${['light', 'dark', 'system'].map((value) => `<button class="${theme === value ? 'active' : ''}" data-theme-choice="${value}">${esc(t(value === 'light' ? 'Светлая' : value === 'dark' ? 'Тёмная' : 'Системная'))}</button>`).join('')}
              </div>`,
            }),
            settingsRow({
              icon: 'droplet', label: 'Акцентный цвет', sub: 'Цвет кнопок и выделений',
              control: `<div class="accent-swatches">${ACCENTS.map((color) => `<button class="accent-swatch ${(settings.accent || '#e5484d').toLowerCase() === color ? 'active' : ''}" data-accent="${color}" style="--sw:${color}" title="${color}"></button>`).join('')}</div>`,
            }),
            settingsRow({
              icon: 'type', label: 'Размер шрифта', sub: 'Масштаб интерфейса',
              control: `<input class="range" type="range" min="12" max="22" step="1" value="${Number(settings.font_size || 16)}" data-font-size>`,
            }),
            settingsRow({
              icon: 'image', label: 'Обои чата',
              control: selectControl('wallpaper', WALLPAPERS, settings.wallpaper || 'aurora', 'wallpaper'),
            }),
            settingsRow({ icon: 'zap', label: 'Уменьшить анимации', sub: 'Для слабых устройств и чувствительности', control: toggleControl('reduced_motion', Boolean(settings.reduced_motion)) }),
            settingsRow({ icon: 'maximize', label: 'Защита от масштабирования', sub: 'Запрещает приближать страницу двумя пальцами', control: toggleControl('pinch_zoom', settings.pinch_zoom !== false) }),
            settingsRow({ icon: 'send', label: 'Отправка по Enter', sub: 'Enter отправляет, Shift+Enter — новая строка', control: toggleControl('send_on_enter', settings.send_on_enter !== false) }),
          ])}

          ${settingsGroup('Язык', [
            settingsRow({
              icon: 'languages', label: 'Язык интерфейса',
              control: `<select class="select sr-select" data-language="language">
                <option value="ru" ${(settings.language || 'ru') === 'ru' ? 'selected' : ''}>Русский</option>
                <option value="en" ${settings.language === 'en' ? 'selected' : ''}>English</option>
                <option value="uz" ${settings.language === 'uz' ? 'selected' : ''}>O'zbekcha</option>
              </select>`,
            }),
          ])}

          ${settingsGroup('Скрытые чаты', [
            settingsRow({ icon: 'lock', label: state.hasPin ? 'PIN установлен' : 'PIN не установлен', sub: state.hasPin ? 'Скрытые чаты защищены PIN-кодом' : 'Установите PIN, чтобы скрывать чаты', action: 'pin' }),
            settingsRow({
              icon: 'clock', label: 'Автоблокировка', sub: 'Через сколько минут блокировать скрытые чаты',
              control: `<select class="select sr-select" data-setting="hidden_auto_lock">
                ${[0, 1, 5, 15, 30, 60].map((minutes) => `<option value="${minutes}" ${Number(settings.hidden_auto_lock || 0) === minutes ? 'selected' : ''}>${minutes ? `${minutes} ${t('мин')}` : t('Никогда')}</option>`).join('')}
              </select>`,
            }),
            settingsRow({ icon: 'unlock', label: 'Заблокировать сейчас', sub: state.hiddenUnlocked ? 'Скрытые чаты сейчас открыты' : 'Скрытые чаты закрыты', action: 'lock-hidden' }),
            settingsRow({ icon: 'info', label: 'Как это работает', sub: 'PIN-защита не является сквозным шифрованием', action: 'hidden-info' }),
          ])}

          ${settingsGroup('Данные и память', [
            settingsRow({ icon: 'archive', label: 'Архив', sub: 'Чаты, убранные из общего списка', value: String(state.counts?.archive || ''), action: 'archive' }),
            settingsRow({ icon: 'hard-drive', label: 'Хранилище', sub: 'Загрузки и кэш', value: '', action: 'storage', id: 'storage-row' }),
            settingsRow({ icon: 'trash', label: 'Очистить кэш', sub: 'Удалить неиспользуемые загруженные файлы', action: 'storage-clean' }),
          ])}

          ${settingsGroup('О приложении', [
            settingsRow({ icon: 'info', label: 'TELEIBO', sub: 'Версия 2.0.0', value: 'Web' }),
            settingsRow({ icon: 'shield', label: 'Безопасность', sub: 'Пароли хранятся в виде хешей, сессии отзываются', action: 'security-info' }),
            settingsRow({ icon: 'logout', label: 'Выйти из аккаунта', action: 'logout', danger: true }),
          ])}
        </div>
      </div>
    </div>
  `;

  main.querySelectorAll('[data-view-back]').forEach((button) => button.addEventListener('click', () => emit('view:chats')));

  main.querySelectorAll('[data-settings-action]').forEach((node) => {
    node.addEventListener('click', () => handleSettingsAction(node.dataset.settingsAction));
  });

  main.querySelectorAll('[data-setting]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.setting;
      let value = input.type === 'checkbox' ? input.checked : input.value;
      if (key === 'hidden_auto_lock' || key === 'font_size') value = Number(value);
      if (key === 'desktop_notifications' && value && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      saveSettings({ [key]: value });
    });
  });

  main.querySelectorAll('[data-privacy]').forEach((select) => {
    select.addEventListener('change', async () => {
      await savePrivacy({ [select.dataset.privacy]: select.value });
      toast(t('Приватность обновлена'), '', 'ok', 1400);
    });
  });

  main.querySelectorAll('[data-theme-choice]').forEach((button) => {
    button.addEventListener('click', async () => {
      await saveSettings({ theme: button.dataset.themeChoice });
      renderSettingsView();
    });
  });

  main.querySelectorAll('[data-accent]').forEach((button) => {
    button.addEventListener('click', async () => {
      await saveSettings({ accent: button.dataset.accent });
      renderSettingsView();
    });
  });

  main.querySelectorAll('[data-wallpaper]').forEach((select) => {
    select.addEventListener('change', () => {
      saveSettings({ wallpaper: select.value });
      emit('chat:reload', state.currentChatId);
    });
  });

  main.querySelectorAll('[data-language]').forEach((select) => {
    select.addEventListener('change', async () => {
      await saveSettings({ language: select.value });
      renderSettingsView();
    });
  });

  const range = main.querySelector('[data-font-size]');
  if (range) {
    range.addEventListener('change', () => {
      saveSettings({ font_size: Number(range.value) });
    });
  }

  // Async summaries.
  api.get('/users/me/storage').then((storage) => {
    const row = qs('#storage-row');
    if (!row) return;
    const used = formatSize(storage.bytes || 0);
    const limit = formatSize(storage.limit_bytes || 0);
    const valueNode = row.querySelector('.sr-value');
    if (valueNode) valueNode.textContent = `${used} / ${limit}`;
    const sub = row.querySelector('.sr-sub');
    if (sub) sub.textContent = `${storage.files || 0} ${t('файлов')}`;
  }).catch(() => {});

}

async function handleSettingsAction(action) {
  if (!action) return;
  if (action === 'profile') editProfileModal();
  else if (action === 'switch-account') emit('auth:switch');
  else if (action === 'premium') openPremiumPanel();
  else if (action === 'premium-keys') openPremiumPanel({ tab: 'owned' });
  else if (action === 'stories') openStoryCamera();
  else if (action === 'phone') phoneModal();
  else if (action === 'password') changePasswordModal();
  else if (action === 'sessions') sessionsModal();
  else if (action === 'delete-account') deleteAccountModal();
  else if (action === 'blocked') blockedUsersModal();
  else if (action === 'pin') pinSettingsModal();
  else if (action === 'lock-hidden') {
    lockHiddenChats();
    toast(t('Скрытые чаты заблокированы'), '', 'ok', 1600);
    renderSettingsView();
  } else if (action === 'storage') {
    storageModal();
  } else if (action === 'archive') {
    emit('view:archive');
  } else if (action === 'storage-clean') {
    try {
      const result = await api.post('/users/me/storage/clean');
      toast(`${t('Очищено файлов')}: ${result.removed || 0}`, '', 'ok', 1800);
      renderSettingsView();
    } catch (error) { toastError(error); }
  } else if (action === 'logout') {
    emit('auth:logout');
  } else if (action === 'hidden-info') {
    openModal({
      title: t('Скрытые чаты'),
      icon: 'lock',
      body: `
        <div class="form-stack">
          <div class="inline-note info">${icon('shield-check')}<span>${esc(t('Скрытые чаты защищены PIN-кодом и не появляются в основном списке. Уведомления не показывают содержимое.'))}</span></div>
          <div class="inline-note">${icon('alert')}<span>${esc(t('Важно: это не сквозное шифрование. Сервер хранит сообщения и может получить к ним доступ. Не используйте скрытые чаты для данных, которые должны быть защищены от сервера.'))}</span></div>
        </div>
      `,
    });
  } else if (action === 'security-info') {
    openModal({
      title: t('Безопасность'),
      icon: 'shield-check',
      body: `
        <div class="form-stack">
          <div class="inline-note info">${icon('shield-check')}<span>${esc(t('Пароли хранятся только в виде хешей. Каждый вход создаёт отдельный сеанс, который можно отозвать.'))}</span></div>
          <div class="inline-note">${icon('info')}<span>${esc(t('TELEIBO не заявляет сквозное шифрование (E2EE). Скрытые чаты — это PIN-защита, а не шифрование.'))}</span></div>
        </div>
      `,
    });
  } else if (action === 'ai-info') {
    openModal({
      title: 'TELEIBO AI',
      icon: 'sparkles',
      body: `<div id="ai-info-body"><div class="search-hint"><span class="spinner"></span></div></div>`,
    }).body.querySelector('#ai-info-body');
    api.get('/ai/status').then((status) => {
      const node = qs('#ai-info-body');
      if (!node) return;
      node.innerHTML = `
        <div class="profile-meta">
          <div class="meta-row">${icon('cpu')}<span class="mr-label">${esc(t('Провайдер'))}</span><span class="mr-value">${esc(status.provider || '')}</span></div>
          <div class="meta-row">${icon('sparkles')}<span class="mr-label">${esc(t('Модель'))}</span><span class="mr-value">${esc(status.model || '')}</span></div>
          <div class="meta-row">${icon('cloud')}<span class="mr-label">${esc(t('Режим'))}</span><span class="mr-value">${esc(status.mode === 'offline' ? t('Локальный') : t('Облачный'))}</span></div>
        </div>
        ${status.notice ? `<div class="inline-note">${icon('alert')}<span>${esc(status.notice)}</span></div>` : ''}
        <div class="inline-note info">${icon('info')}<span>${esc(t('В облачном режиме текст запроса отправляется стороннему AI-провайдеру. Не отправляйте пароли и личные секреты.'))}</span></div>
      `;
    }).catch(() => {
      const node = qs('#ai-info-body');
      if (node) node.innerHTML = emptyState('alert', t('AI недоступен'));
    });
  } else if (action === 'recovery-info') {
    openModal({
      title: t('Код восстановления'),
      icon: 'key',
      body: `<p class="confirm-text">${esc(t('Код восстановления был показан при регистрации. С его помощью можно сбросить пароль. Если вы потеряли код, восстановление недоступно — это ограничение безопасности.'))}</p>`,
    });
  }
}

function phoneModal() {
  const current = state.me?.phone || '';
  const modal = openModal({
    title: t('Номер телефона'),
    icon: 'phone',
    body: `
      <div class="form-stack">
        <div class="inline-note info">${icon('phone')}<span>${esc(t('Номер нужен для входа в аккаунт по телефону. Его не видно другим пользователям.'))}</span></div>
        <div class="field">
          <label>${esc(t('Номер телефона'))}</label>
          <input class="input" type="tel" data-phone value="${escAttr(current)}" placeholder="+998 90 123 45 67" autocomplete="tel">
        </div>
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `<button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button><button class="btn primary" data-save>${esc(t('Сохранить'))}</button>`,
  });
  const errorNode = modal.body.querySelector('[data-error]');
  const save = modal.footer.querySelector('[data-save]');
  save.addEventListener('click', async () => {
    const phone = modal.body.querySelector('[data-phone]').value.trim();
    errorNode.textContent = '';
    if (!phone) { errorNode.textContent = t('Введите номер телефона'); return; }
    setBusy(save, true);
    try {
      const result = await api.patch('/users/me', { phone });
      state.me = result;
      storeMe(result);
      emit('me:update', result);
      modal.close();
      toast(t('Номер сохранён'), '', 'ok', 1800);
      renderSettingsView();
    } catch (error) {
      errorNode.textContent = error.code === 'phone_taken'
        ? t('Этот номер уже привязан к другому аккаунту')
        : error.code === 'invalid_phone'
          ? t('Неверный формат номера')
          : t('Не удалось сохранить номер');
    } finally {
      setBusy(save, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

function storeMe(payload) {
  try { localStorage.setItem('teleibo.cache.me', JSON.stringify(payload)); } catch { /* ignore */ }
}

function changePasswordModal() {
  const modal = openModal({
    title: t('Сменить пароль'),
    icon: 'key',
    body: `
      <div class="form-stack">
        <div class="field"><label>${esc(t('Текущий пароль'))}</label><input class="input" type="password" data-current autocomplete="current-password"></div>
        <div class="field"><label>${esc(t('Новый пароль'))}</label><input class="input" type="password" data-new autocomplete="new-password"></div>
        <div class="field"><label>${esc(t('Повторите новый пароль'))}</label><input class="input" type="password" data-new2 autocomplete="new-password"></div>
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `<button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button><button class="btn primary" data-save>${esc(t('Сохранить'))}</button>`,
  });
  const errorNode = modal.body.querySelector('[data-error]');
  const save = modal.footer.querySelector('[data-save]');
  save.addEventListener('click', async () => {
    const current = modal.body.querySelector('[data-current]').value;
    const next = modal.body.querySelector('[data-new]').value;
    const next2 = modal.body.querySelector('[data-new2]').value;
    errorNode.textContent = '';
    if (!current) { errorNode.textContent = t('Введите текущий пароль'); return; }
    if (next.length < 8) { errorNode.textContent = t('Пароль должен содержать минимум 8 символов'); return; }
    if (next !== next2) { errorNode.textContent = t('Пароли не совпадают'); return; }
    setBusy(save, true);
    try {
      await api.post('/auth/password', { current_password: current, new_password: next });
      modal.close();
      toast(t('Пароль изменён'), t('Другие сеансы завершены.'), 'ok', 2600);
    } catch (error) {
      errorNode.textContent = error.code === 'wrong_password' ? t('Неверный пароль') : t('Не удалось изменить пароль');
    } finally {
      setBusy(save, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

async function sessionsModal() {
  const modal = openModal({
    title: t('Активные сеансы'),
    icon: 'smartphone',
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
    footer: `<button class="btn ghost" data-cancel>${esc(t('Закрыть'))}</button><button class="btn danger" data-revoke>${esc(t('Завершить другие'))}</button>`,
  });
  async function load() {
    try {
      const result = await api.get('/auth/sessions');
      const sessions = result.sessions || [];
      modal.body.innerHTML = `<div class="session-list">${sessions.map((session) => `
        <div class="session-row">
          <span class="sr-ic">${icon('smartphone')}</span>
          <div class="grow">
            <div class="session-device">${esc(session.device || t('Устройство'))} ${session.current ? `<span class="badge ok">${esc(t('Это устройство'))}</span>` : ''}</div>
            <div class="session-sub">${esc(session.ip || '')} · ${esc(formatDate(session.last_active, true))} ${esc(formatTime(session.last_active))}</div>
          </div>
          ${session.current ? '' : `<button class="icon-btn sm" data-revoke-one="${session.id}" title="${escAttr(t('Завершить'))}">${icon('logout')}</button>`}
        </div>
      `).join('')}</div>`;
      modal.body.querySelectorAll('[data-revoke-one]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await api.delete(`/auth/sessions/${button.dataset.revokeOne}`);
            await load();
            toast(t('Сеанс завершён'), '', 'ok', 1600);
          } catch (error) { toastError(error); }
        });
      });
    } catch (error) {
      modal.body.innerHTML = emptyState('alert', t('Не удалось загрузить сеансы'), error.message || '');
    }
  }
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
  modal.footer.querySelector('[data-revoke]').addEventListener('click', async () => {
    try {
      const result = await api.post('/auth/sessions/revoke-others');
      toast(`${t('Завершено сеансов')}: ${result.revoked || 0}`, '', 'ok', 2000);
      await load();
    } catch (error) { toastError(error); }
  });
  load();
}

function deleteAccountModal() {
  const modal = openModal({
    title: t('Удалить аккаунт?'),
    icon: 'trash',
    body: `
      <div class="form-stack">
        <div class="inline-note">${icon('alert')}<span>${esc(t('Аккаунт, профиль, сообщения и файлы будут удалены. Это действие необратимо.'))}</span></div>
        <div class="field"><label>${esc(t('Введите пароль для подтверждения'))}</label><input class="input" type="password" data-password autocomplete="current-password"></div>
        <div class="error-text" data-error></div>
      </div>
    `,
    footer: `<button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button><button class="btn danger" data-delete>${esc(t('Удалить аккаунт'))}</button>`,
  });
  const errorNode = modal.body.querySelector('[data-error]');
  const button = modal.footer.querySelector('[data-delete]');
  button.addEventListener('click', async () => {
    const password = modal.body.querySelector('[data-password]').value;
    if (!password) { errorNode.textContent = t('Введите пароль'); return; }
    setBusy(button, true);
    try {
      await api.post('/auth/delete-account', { password });
      modal.close();
      emit('auth:expired');
    } catch (error) {
      errorNode.textContent = error.code === 'wrong_password' ? t('Неверный пароль') : t('Не удалось удалить аккаунт');
      setBusy(button, false);
    }
  });
  modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
}

async function blockedUsersModal() {
  const modal = openModal({
    title: t('Заблокированные'),
    icon: 'ban',
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
  });
  async function load() {
    try {
      const result = await api.get('/users/blocked');
      const users = result.users || [];
      if (!users.length) {
        modal.body.innerHTML = emptyState('ban', t('Никого нет'), t('Заблокированные пользователи появятся здесь.'));
        return;
      }
      modal.body.innerHTML = `<div class="user-list">${users.map((user) => `
        <div class="user-result">
          ${userAvatar(user)}
          <div class="ur-main"><div class="ur-name">${esc(user.name)}</div><div class="ur-sub">@${esc(user.username)}</div></div>
          <button class="btn ghost sm" data-unblock="${user.id}">${esc(t('Разблокировать'))}</button>
        </div>
      `).join('')}</div>`;
      modal.body.querySelectorAll('[data-unblock]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await api.delete(`/users/${button.dataset.unblock}/block`);
            await load();
            toast(t('Пользователь разблокирован'), '', 'ok', 1500);
          } catch (error) { toastError(error); }
        });
      });
    } catch (error) {
      modal.body.innerHTML = emptyState('alert', t('Не удалось загрузить список'), error.message || '');
    }
  }
  load();
}

function pinSettingsModal() {
  const modal = openModal({
    title: t('PIN для скрытых чатов'),
    icon: 'lock',
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
  });
  function render() {
    modal.body.innerHTML = `
      <div class="form-stack">
        <div class="inline-note info">${icon('shield-check')}<span>${esc(t('PIN защищает раздел со скрытыми чатами. Это не сквозное шифрование.'))}</span></div>
        <div class="field"><label>${esc(t('Пароль аккаунта'))}</label><input class="input" type="password" data-password autocomplete="current-password"></div>
        <div class="field"><label>${esc(t('Новый PIN (4–8 цифр)'))}</label><input class="input" type="password" inputmode="numeric" maxlength="8" data-pin autocomplete="new-password"></div>
        <div class="field"><label>${esc(t('Повторите PIN'))}</label><input class="input" type="password" inputmode="numeric" maxlength="8" data-pin2 autocomplete="new-password"></div>
        <div class="error-text" data-error></div>
      </div>
    `;
    modal.footer.innerHTML = `
      ${state.hasPin ? `<button class="btn danger left" data-remove>${esc(t('Удалить PIN'))}</button>` : ''}
      <button class="btn ghost" data-cancel>${esc(t('Отмена'))}</button>
      <button class="btn primary" data-save>${esc(t('Сохранить'))}</button>
    `;
    const errorNode = modal.body.querySelector('[data-error]');
    const save = modal.footer.querySelector('[data-save]');
    save.addEventListener('click', async () => {
      const password = modal.body.querySelector('[data-password]').value;
      const pin = modal.body.querySelector('[data-pin]').value.trim();
      const pin2 = modal.body.querySelector('[data-pin2]').value.trim();
      errorNode.textContent = '';
      if (!password) { errorNode.textContent = t('Введите пароль'); return; }
      if (!pinDigits(pin)) { errorNode.textContent = t('PIN должен состоять из 4–8 цифр'); return; }
      if (pin !== pin2) { errorNode.textContent = t('PIN-коды не совпадают'); return; }
      setBusy(save, true);
      try {
        await api.post('/users/me/pin', { pin, password });
        state.hasPin = true;
        lockHiddenChats(true);
        modal.close();
        toast(t('PIN обновлён'), '', 'ok', 1800);
        renderSettingsView();
      } catch (error) {
        errorNode.textContent = error.code === 'wrong_password' ? t('Неверный пароль') : t('Не удалось сохранить PIN');
      } finally {
        setBusy(save, false);
      }
    });
    modal.footer.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    const remove = modal.footer.querySelector('[data-remove]');
    if (remove) {
      remove.addEventListener('click', async () => {
        const password = modal.body.querySelector('[data-password]').value;
        errorNode.textContent = '';
        if (!password) { errorNode.textContent = t('Введите пароль'); return; }
        const ok = await confirmDialog({
          title: t('Удалить PIN?'),
          text: t('Все скрытые чаты вернутся в основной список.'),
          confirmText: t('Удалить PIN'), danger: true, icon: 'unlock',
        });
        if (!ok) return;
        try {
          await api.delete('/users/me/pin', { password });
          state.hasPin = false;
          lockHiddenChats(true);
          modal.close();
          toast(t('PIN удалён'), '', 'ok', 1800);
          renderSettingsView();
        } catch (error) {
          errorNode.textContent = error.code === 'wrong_password' ? t('Неверный пароль') : t('Не удалось удалить PIN');
        }
      });
    }
  }
  render();
}

const STORAGE_KINDS = {
  photo: { label: 'Фото', icon: 'image', color: '#3b82f6' },
  video: { label: 'Видео', icon: 'video', color: '#8b5cf6' },
  voice: { label: 'Голосовые', icon: 'mic', color: '#f97316' },
  audio: { label: 'Аудио', icon: 'music', color: '#eab308' },
  file: { label: 'Файлы', icon: 'file', color: '#14b8a6' },
  sticker: { label: 'Стикеры', icon: 'sticker', color: '#ec4899' },
  other: { label: 'Другое', icon: 'hard-drive', color: '#6b7280' },
};

async function storageModal() {
  const modal = openModal({
    title: t('Хранилище'),
    icon: 'hard-drive',
    wide: true,
    className: 'storage-modal',
    body: `<div class="search-hint"><span class="spinner"></span></div>`,
  });
  try {
    const storage = await api.get('/users/me/storage');
    const byKind = storage.by_kind || {};
    const total = Number(storage.bytes || 0);
    const limit = Number(storage.limit_bytes || 1);
    const entries = Object.entries(byKind)
      .map(([kind, bytes]) => {
        const meta = STORAGE_KINDS[kind] || STORAGE_KINDS.other;
        return { kind, bytes: Number(bytes || 0), ...meta };
      })
      .filter((item) => item.bytes > 0)
      .sort((a, b) => b.bytes - a.bytes);
    let angle = 0;
    const segments = entries.map((item) => {
      const share = total ? (item.bytes / total) * 360 : 0;
      const start = angle;
      angle += share;
      return `${item.color} ${start}deg ${angle}deg`;
    });
    if (!segments.length) segments.push(`${STORAGE_KINDS.other.color} 0deg 360deg`);
    const donut = `conic-gradient(from -90deg, ${segments.join(', ')})`;
    const usedPct = Math.min(100, (total / limit) * 100);
    modal.body.innerHTML = `
      <div class="storage-layout">
        <div class="storage-overview">
          <div class="storage-donut" style="--donut:${donut}">
            <div class="storage-donut-hole">
              <strong>${esc(formatSize(total))}</strong>
              <span>${esc(t('использовано'))}</span>
            </div>
          </div>
          <div class="storage-total">
            <span class="st-value">${esc(formatSize(total))}</span>
            <span class="st-sub">${esc(t('из'))} ${esc(formatSize(limit))} · ${storage.files || 0} ${esc(t('файлов'))}</span>
          </div>
          <div class="storage-bar"><span style="width:${usedPct}%"></span></div>
          <button type="button" class="btn ghost sm storage-clean" data-storage-clean>${icon('trash', 'sm')}<span>${esc(t('Очистить кэш'))}</span></button>
        </div>
        <div class="storage-breakdown">
          <div class="storage-breakdown-head">
            <span>${esc(t('По типам файлов'))}</span>
            <span>${entries.length}</span>
          </div>
          ${entries.length ? entries.map((item) => `
            <div class="storage-row">
              <span class="storage-ic" style="--cat:${item.color}">${icon(item.icon, 'sm')}</span>
              <span class="storage-name">${esc(t(item.label))}</span>
              <span class="storage-size">${esc(formatSize(item.bytes))}</span>
              <span class="storage-pct">${total ? Math.round((item.bytes / total) * 100) : 0}%</span>
            </div>
          `).join('') : `<div class="empty-mini">${esc(t('Файлов пока нет'))}</div>`}
          <div class="storage-note">${icon('info', 'sm')}<span>${esc(t('Кэш можно очистить в любой момент. Сообщения и профиль останутся на месте.'))}</span></div>
        </div>
      </div>
    `;
    const clean = modal.body.querySelector('[data-storage-clean]');
    if (clean) {
      clean.addEventListener('click', async () => {
        setBusy(clean, true);
        try {
          const result = await api.post('/users/me/storage/clean');
          toast(`${t('Очищено файлов')}: ${result.removed || 0}`, '', 'ok', 1800);
          modal.close();
          storageModal();
        } catch (error) { toastError(error); setBusy(clean, false); }
      });
    }
  } catch (error) {
    modal.body.innerHTML = emptyState('alert', t('Не удалось загрузить хранилище'), error.message || '');
  }
}

// ---- Hidden chats view ----------------------------------------------------
export async function renderHiddenView() {
  const main = qs('#main-area');
  if (!main) return;
  main.innerHTML = `
    <div class="view-screen hidden-view">
      <div class="view-head">
        <button class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Скрытые чаты'))}</h1>
          <div class="sub">${esc(t('PIN-защищённый раздел'))}</div>
        </div>
        ${state.hiddenUnlocked ? `<button class="icon-btn" data-hidden-lock title="${escAttr(t('Заблокировать'))}">${icon('lock')}</button>` : ''}
      </div>
      <div class="view-body">
        <div class="view-inner" id="hidden-body"></div>
      </div>
    </div>
  `;
  main.querySelectorAll('[data-view-back]').forEach((button) => button.addEventListener('click', () => emit('view:chats')));
  const lockButton = main.querySelector('[data-hidden-lock]');
  if (lockButton) {
    lockButton.addEventListener('click', () => {
      lockHiddenChats();
      renderHiddenView();
    });
  }
  const body = main.querySelector('#hidden-body');

  if (!state.hasPin) {
    body.innerHTML = `
      <div class="lock-screen">
        <div class="lock-card">
          <div class="lock-orb">${icon('lock', 'xl')}</div>
          <h2>${esc(t('Скрытые чаты'))}</h2>
          <p>${esc(t('Установите PIN, чтобы скрывать чаты из основного списка. PIN запрашивается при каждом открытии раздела.'))}</p>
          <button class="btn primary block" data-set-pin>${icon('key')}<span>${esc(t('Установить PIN'))}</span></button>
          <div class="hidden-note" style="margin-top:16px">${icon('info')}<span>${esc(t('PIN-защита не является сквозным шифрованием.'))}</span></div>
        </div>
      </div>
    `;
    body.querySelector('[data-set-pin]').addEventListener('click', async () => {
      const ok = await ensurePin();
      if (ok) renderHiddenView();
    });
    return;
  }

  if (!state.hiddenUnlocked) {
    body.innerHTML = `
      <div class="lock-screen">
        <div class="lock-card">
          <div class="lock-orb">${icon('lock', 'xl')}</div>
          <h2>${esc(t('Введите PIN'))}</h2>
          <p>${esc(t('Скрытые чаты защищены PIN-кодом.'))}</p>
          <div class="pin-inputs">
            <input type="password" inputmode="numeric" maxlength="8" data-hidden-pin autocomplete="off" aria-label="${escAttr(t('PIN'))}">
          </div>
          <div class="error-text" data-error></div>
          <button class="btn primary block" data-unlock>${icon('unlock')}<span>${esc(t('Открыть'))}</span></button>
          <div class="hidden-note" style="margin-top:16px">${icon('info')}<span>${esc(t('PIN-защита не является сквозным шифрованием. Сервер хранит сообщения.'))}</span></div>
        </div>
      </div>
    `;
    const input = body.querySelector('[data-hidden-pin]');
    const errorNode = body.querySelector('[data-error]');
    const unlock = body.querySelector('[data-unlock]');
    const submit = async () => {
      const pin = input.value.trim();
      errorNode.textContent = '';
      if (!pinDigits(pin)) { errorNode.textContent = t('PIN должен состоять из 4–8 цифр'); return; }
      setBusy(unlock, true);
      try {
        await verifyPin(pin);
        renderHiddenView();
      } catch (error) {
        errorNode.textContent = error.code === 'wrong_pin' ? t('Неверный PIN') : t('Не удалось проверить PIN');
        input.value = '';
        input.focus();
      } finally {
        setBusy(unlock, false);
      }
    };
    unlock.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
    });
    setTimeout(() => input.focus(), 80);
    return;
  }

  body.innerHTML = `<div class="search-hint"><span class="spinner"></span></div>`;
  try {
    const result = await api.get('/chats?scope=hidden');
    state.counts = result.counts || state.counts;
    emit('counts:changed', state.counts);
    const chats = result.chats || [];
    if (!chats.length) {
      body.innerHTML = emptyState('lock', t('Скрытых чатов нет'), t('Скрыть чат можно через меню чата или информацию о чате.'));
      return;
    }
    body.innerHTML = `
      <div class="hidden-note" style="margin-bottom:14px">${icon('shield-check')}<span>${esc(t('Раздел открыт по PIN. Чаты не отображаются в основном списке, а уведомления не показывают содержимое.'))}</span></div>
      <div class="chat-list">
        ${chats.map((chat) => `
          <div class="chat-item" data-hidden-chat="${chat.id}" role="button" tabindex="0">
            <div class="chat-item-avatar">${chatAvatar(chat, { online: chat.online })}</div>
            <div class="chat-item-main">
              <div class="chat-item-top"><span class="chat-item-name">${esc(chat.title || t('Без названия'))}</span><span class="chat-item-time">${esc(formatTime(chat.last_message_at))}</span></div>
              <div class="chat-item-bottom"><span class="chat-item-preview">${esc(chat.last_message ? (chat.last_message.text || t('Вложение')) : t('Нет сообщений'))}</span>${chat.unread ? `<span class="unread-badge">${chat.unread}</span>` : ''}</div>
            </div>
            <button class="icon-btn sm" data-unhide="${chat.id}" title="${escAttr(t('Вернуть в чаты'))}">${icon('unlock')}</button>
          </div>
        `).join('')}
      </div>
    `;
    body.querySelectorAll('[data-hidden-chat]').forEach((node) => {
      node.addEventListener('click', (event) => {
        if (event.target.closest('[data-unhide]')) return;
        emit('chat:open', Number(node.dataset.hiddenChat));
      });
    });
    body.querySelectorAll('[data-unhide]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.post(`/chats/${button.dataset.unhide}/hidden`, { hidden: false });
          emit('chats:refresh');
          toast(t('Чат возвращён из скрытых'), '', 'ok', 1600);
          renderHiddenView();
        } catch (error) { toastError(error); }
      });
    });
  } catch (error) {
    if (error.status === 403 && error.code === 'hidden_locked') {
      state.hiddenUnlocked = false;
      renderHiddenView();
      return;
    }
    body.innerHTML = emptyState('alert', t('Не удалось загрузить скрытые чаты'), error.message || '');
  }
}
