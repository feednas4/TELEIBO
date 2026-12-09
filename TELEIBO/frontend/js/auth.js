// TELEIBO — authentication: login, registration and recovery.
import { api } from './api.js';
import {
  emit, state, saveToken, savedAccounts, rememberAccount, forgetAccount, activeSavedAccount,
} from './state.js';
import { icon, logo } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, el, qs, avatar, debounce, toast, toastError, openModal, copyText, setBusy,
} from './ui.js';

let mode = 'login';
let switching = false;
let avatarFile = null;
let avatarPreview = null;
let usernameTimer = null;
let usernameState = null;

function authTheme() {
  try { return localStorage.getItem('teleibo.authTheme') || 'dark'; } catch { return 'dark'; }
}

function applyAuthTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('teleibo.authTheme', theme); } catch { /* ignore */ }
  const button = qs('#auth-theme-btn');
  if (button) button.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon');
}

function brandSide() {
  return `
    <section class="auth-brand">
      <div class="auth-logo">
        <span class="logo-mark">${logo()}</span>
        <span>TELEIBO</span>
      </div>
      <div class="auth-copy">
        <div class="eyebrow">${esc(t('Новый стандарт общения'))}</div>
        <h1>${esc(t('Лёгкий. Быстрый.'))}<br><em>${esc(t('Ваш TELEIBO.'))}</em></h1>
        <p>${esc(t('Сообщения, группы, каналы, звонки и встроенный AI — в одном продуманном пространстве. Без телефона и лишнего шума.'))}</p>
        <div class="auth-features">
          <span class="auth-feature">${icon('zap')}${esc(t('Мгновенная доставка'))}</span>
          <span class="auth-feature">${icon('shield-check')}${esc(t('Защищённые аккаунты'))}</span>
          <span class="auth-feature">${icon('sparkles')}${esc(t('Встроенный AI'))}</span>
          <span class="auth-feature">${icon('phone')}${esc(t('Аудио и видео'))}</span>
        </div>
      </div>
      <div class="auth-foot">
        <span>${esc(t('TELEIBO 2.0'))}</span>
        <span class="dot"></span>
        <span>${esc(t('Сделано для людей'))}</span>
        <span class="dot"></span>
        <span>${esc(t('Без рекламы'))}</span>
      </div>
      <div class="auth-orbit a"></div>
      <div class="auth-orbit b"></div>
      <div class="auth-visual">${logo()}</div>
    </section>
  `;
}

function themeButton() {
  return `<button type="button" class="icon-btn bg" id="auth-theme-btn" aria-label="${escAttr(t('Сменить тему'))}">${icon(authTheme() === 'dark' ? 'sun' : 'moon')}</button>`;
}

function savedAccountsBlock() {
  const accounts = savedAccounts();
  if (!accounts.length) return '';
  const active = activeSavedAccount();
  return `
    <div class="auth-accounts">
      <div class="auth-accounts-head">
        <span>${esc(t('Сохранённые аккаунты'))}</span>
        <span class="auth-accounts-count">${accounts.length}</span>
      </div>
      ${accounts.map((account) => {
        const isActive = Boolean(active && Number(active.id) === Number(account.id));
        return `
          <button type="button" class="auth-account ${isActive ? 'active' : ''}" data-switch-account="${account.id}">
            ${avatar({ ...account, kind: 'user' }, { size: 'sm' })}
            <span class="auth-account-main">
              <span class="auth-account-name">${esc(account.name || account.username)}</span>
              <span class="auth-account-sub">@${esc(account.username)}</span>
            </span>
            ${isActive ? `<span class="auth-account-active">${icon('check', 'sm')}</span>` : icon('chevron-right', 'sm muted-2')}
          </button>
        `;
      }).join('')}
      <button type="button" class="auth-account auth-account-add" data-mode="register">
        <span class="auth-account-plus">${icon('plus')}</span>
        <span class="auth-account-main">
          <span class="auth-account-name">${esc(t('Добавить аккаунт'))}</span>
          <span class="auth-account-sub">${esc(t('Создать новый или войти в другой'))}</span>
        </span>
        ${icon('chevron-right', 'sm muted-2')}
      </button>
    </div>
  `;
}

function strengthOf(password) {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[A-ZА-ЯЁ]/.test(password) && /[a-zа-яё]/.test(password)) score += 1;
  if (/\d/.test(password) && /[^\w\s]/.test(password)) score += 1;
  return Math.min(4, score);
}

function loginForm() {
  return `
    <div class="auth-tabs">
      <button type="button" class="auth-tab active" data-mode="login">${esc(t('Вход'))}</button>
      <button type="button" class="auth-tab" data-mode="phone">${esc(t('По номеру'))}</button>
      <button type="button" class="auth-tab" data-mode="register">${esc(t('Регистрация'))}</button>
    </div>
    <h1 class="auth-title">${esc(t('С возвращением'))}</h1>
    <p class="auth-sub">${esc(t('Войдите по имени пользователя или номеру телефона.'))}</p>
    <form class="auth-form" id="login-form" novalidate>
      <div class="field">
        <label for="login-username">${esc(t('Имя пользователя'))}</label>
        <div class="input-wrap">
          ${icon('at-sign')}
          <input class="input" id="login-username" name="username" autocomplete="username"
            placeholder="username" autocapitalize="none" spellcheck="false" required>
        </div>
      </div>
      <div class="field">
        <label for="login-password">${esc(t('Пароль'))}</label>
        <div class="input-wrap">
          ${icon('lock')}
          <input class="input has-suffix" id="login-password" name="password" type="password"
            autocomplete="current-password" placeholder="••••••••" required>
          <span class="suffix">
            <button type="button" class="icon-btn sm" data-reveal="login-password" aria-label="${escAttr(t('Показать пароль'))}">${icon('eye')}</button>
          </span>
        </div>
      </div>
      <div class="error-text" id="login-error"></div>
      <button type="submit" class="btn primary block">${esc(t('Войти'))}</button>
    </form>
    <div class="auth-alt">
      ${esc(t('Забыли пароль?'))} <button type="button" data-mode="recover">${esc(t('Восстановить доступ'))}</button>
    </div>
  `;
}

function phoneForm() {
  return `
    <div class="auth-tabs">
      <button type="button" class="auth-tab" data-mode="login">${esc(t('Вход'))}</button>
      <button type="button" class="auth-tab active" data-mode="phone">${esc(t('По номеру'))}</button>
      <button type="button" class="auth-tab" data-mode="register">${esc(t('Регистрация'))}</button>
    </div>
    <h1 class="auth-title">${esc(t('Вход по номеру'))}</h1>
    <p class="auth-sub">${esc(t('Введите номер, привязанный к аккаунту, и пароль.'))}</p>
    <form class="auth-form" id="phone-form" novalidate>
      <div class="field">
        <label for="login-phone">${esc(t('Номер телефона'))}</label>
        <div class="input-wrap">
          ${icon('phone')}
          <input class="input" id="login-phone" name="phone" type="tel" autocomplete="tel"
            placeholder="+998 90 123 45 67" required>
        </div>
      </div>
      <div class="field">
        <label for="phone-password">${esc(t('Пароль'))}</label>
        <div class="input-wrap">
          ${icon('lock')}
          <input class="input has-suffix" id="phone-password" name="password" type="password"
            autocomplete="current-password" placeholder="••••••••" required>
          <span class="suffix">
            <button type="button" class="icon-btn sm" data-reveal="phone-password" aria-label="${escAttr(t('Показать пароль'))}">${icon('eye')}</button>
          </span>
        </div>
      </div>
      <div class="error-text" id="phone-error"></div>
      <button type="submit" class="btn primary block">${esc(t('Войти'))}</button>
    </form>
    <div class="auth-alt">
      ${esc(t('Нет номера?'))} <button type="button" data-mode="login">${esc(t('Войти по username'))}</button>
    </div>
  `;
}

function registerForm() {
  return `
    <div class="auth-tabs">
      <button type="button" class="auth-tab" data-mode="login">${esc(t('Вход'))}</button>
      <button type="button" class="auth-tab" data-mode="phone">${esc(t('По номеру'))}</button>
      <button type="button" class="auth-tab active" data-mode="register">${esc(t('Регистрация'))}</button>
    </div>
    <h1 class="auth-title">${esc(t('Создать аккаунт'))}</h1>
    <p class="auth-sub">${esc(t('Придумайте имя и уникальное имя пользователя. Пароль — единственный ключ к аккаунту.'))}</p>
    <form class="auth-form" id="register-form" novalidate>
      <div class="avatar-upload">
        <span class="avatar avatar-click" id="avatar-preview" data-avatar-pick>
          <span class="initials" style="--av-a:#5b3b4a;--av-b:#2a1a22">${icon('camera', 'avatar-icon')}</span>
        </span>
        <div class="upload-copy">
          <button type="button" data-avatar-pick>${esc(t('Добавить фото'))}</button>
          <span>${esc(t('Необязательно · до 8 МБ'))}</span>
        </div>
        <input type="file" accept="image/*" id="avatar-input" hidden>
      </div>
      <div class="field">
        <label for="reg-name">${esc(t('Имя'))}</label>
        <input class="input" id="reg-name" name="name" autocomplete="name" placeholder="${escAttr(t('Как вас зовут?'))}" maxlength="64" required>
      </div>
      <div class="field">
        <label for="reg-username">${esc(t('Имя пользователя'))}</label>
        <div class="input-wrap">
          ${icon('at-sign')}
          <input class="input has-suffix" id="reg-username" name="username" autocomplete="username"
            placeholder="username" autocapitalize="none" spellcheck="false" maxlength="24" required>
          <span class="suffix" id="username-mark"></span>
        </div>
        <div class="hint" id="username-hint">${esc(t('Латиница, цифры и _ · от 3 до 24 символов'))}</div>
      </div>
      <div class="field">
        <label for="reg-phone">${esc(t('Номер телефона'))} <span class="muted small">${esc(t('необязательно'))}</span></label>
        <div class="input-wrap">
          ${icon('phone')}
          <input class="input" id="reg-phone" name="phone" type="tel" autocomplete="tel"
            placeholder="+998 90 123 45 67">
        </div>
        <div class="hint">${esc(t('Позволит входить по номеру и паролю.'))}</div>
      </div>
      <div class="field">
        <label for="reg-password">${esc(t('Пароль'))}</label>
        <div class="input-wrap">
          ${icon('key')}
          <input class="input has-suffix" id="reg-password" name="password" type="password"
            autocomplete="new-password" placeholder="${escAttr(t('Минимум 8 символов'))}" required>
          <span class="suffix">
            <button type="button" class="icon-btn sm" data-reveal="reg-password" aria-label="${escAttr(t('Показать пароль'))}">${icon('eye')}</button>
          </span>
        </div>
        <div class="strength" id="password-strength"><span></span><span></span><span></span><span></span></div>
      </div>
      <div class="error-text" id="register-error"></div>
      <button type="submit" class="btn primary block">${esc(t('Создать аккаунт'))}</button>
    </form>
    <div class="auth-alt">
      ${esc(t('Уже есть аккаунт?'))} <button type="button" data-mode="login">${esc(t('Войти'))}</button>
    </div>
  `;
}

function recoverForm() {
  return `
    <button type="button" class="icon-btn sm" data-mode="login" style="margin-bottom:10px">${icon('arrow-left')}</button>
    <h1 class="auth-title">${esc(t('Восстановление'))}</h1>
    <p class="auth-sub">${esc(t('Введите имя пользователя, код восстановления и новый пароль. Код был показан при регистрации.'))}</p>
    <form class="auth-form" id="recover-form" novalidate>
      <div class="field">
        <label for="rec-username">${esc(t('Имя пользователя'))}</label>
        <div class="input-wrap">
          ${icon('at-sign')}
          <input class="input" id="rec-username" name="username" autocomplete="username"
            placeholder="username" autocapitalize="none" spellcheck="false" required>
        </div>
      </div>
      <div class="field">
        <label for="rec-code">${esc(t('Код восстановления'))}</label>
        <div class="input-wrap">
          ${icon('key')}
          <input class="input" id="rec-code" name="recovery_code" placeholder="XXXX-XXXX-XXXX"
            autocapitalize="characters" spellcheck="false" required>
        </div>
      </div>
      <div class="field">
        <label for="rec-password">${esc(t('Новый пароль'))}</label>
        <div class="input-wrap">
          ${icon('lock')}
          <input class="input has-suffix" id="rec-password" name="new_password" type="password"
            autocomplete="new-password" placeholder="${escAttr(t('Минимум 8 символов'))}" required>
          <span class="suffix">
            <button type="button" class="icon-btn sm" data-reveal="rec-password" aria-label="${escAttr(t('Показать пароль'))}">${icon('eye')}</button>
          </span>
        </div>
        <div class="strength" id="recover-strength"><span></span><span></span><span></span><span></span></div>
      </div>
      <div class="error-text" id="recover-error"></div>
      <button type="submit" class="btn primary block">${esc(t('Восстановить доступ'))}</button>
    </form>
    <div class="auth-alt">
      ${esc(t('Вспомнили пароль?'))} <button type="button" data-mode="login">${esc(t('Войти'))}</button>
    </div>
  `;
}

function showRecoveryCode(code, title, onClose = null) {
  const modal = openModal({
    title: title || t('Сохраните код восстановления'),
    icon: 'shield-check',
    onClose,
    body: `
      <div class="form-stack">
        <p class="muted small" style="margin:0;line-height:1.55">${esc(t('Это единственный способ восстановить доступ, если вы забудете пароль. Мы не сможем восстановить его без кода. Храните код в надёжном месте.'))}</p>
        <div class="recovery-box">
          <div class="tiny muted">${esc(t('Код восстановления'))}</div>
          <div class="code">${esc(code)}</div>
          <button type="button" class="btn ghost sm" data-copy-code>${icon('copy')}<span>${esc(t('Скопировать'))}</span></button>
        </div>
      </div>
    `,
    footer: `<button type="button" class="btn primary block" data-close>${esc(t('Я сохранил код'))}</button>`,
    dismissible: false,
  });
  modal.body.querySelector('[data-copy-code]').addEventListener('click', async () => {
    const ok = await copyText(code);
    toast(ok ? t('Код скопирован') : t('Не удалось скопировать'), '', ok ? 'ok' : 'error', 1800);
  });
  return modal;
}

function bindForm() {
  qsaModeButtons();

  document.querySelectorAll('[data-switch-account]').forEach((button) => {
    button.addEventListener('click', () => switchToAccount(button));
  });
  const back = qs('[data-auth-back]');
  if (back) {
    back.addEventListener('click', () => {
      history.replaceState(null, '', '#/chats');
      location.reload();
    });
  }

  const revealButtons = document.querySelectorAll('[data-reveal]');
  for (const button of revealButtons) {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.reveal);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.innerHTML = icon(show ? 'eye-off' : 'eye');
    });
  }

  const avatarInput = qs('#avatar-input');
  if (avatarInput) {
    document.querySelectorAll('[data-avatar-pick]').forEach((node) => {
      node.addEventListener('click', () => avatarInput.click());
    });
    avatarInput.addEventListener('change', () => {
      const file = avatarInput.files && avatarInput.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        toast(t('Выберите изображение'), '', 'error');
        return;
      }
      avatarFile = file;
      if (avatarPreview) URL.revokeObjectURL(avatarPreview);
      avatarPreview = URL.createObjectURL(file);
      const preview = qs('#avatar-preview');
      if (preview) preview.innerHTML = `<img src="${escAttr(avatarPreview)}" alt="">`;
    });
  }

  const password = qs('#reg-password');
  if (password) {
    password.addEventListener('input', () => {
      const meter = qs('#password-strength');
      if (meter) meter.className = `strength s${strengthOf(password.value)}`;
    });
  }
  const recoverPassword = qs('#rec-password');
  if (recoverPassword) {
    recoverPassword.addEventListener('input', () => {
      const meter = qs('#recover-strength');
      if (meter) meter.className = `strength s${strengthOf(recoverPassword.value)}`;
    });
  }

  const username = qs('#reg-username');
  if (username) {
    username.addEventListener('input', () => {
      username.value = username.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
      checkUsername(username.value);
    });
  }

  const login = qs('#login-form');
  if (login) login.addEventListener('submit', submitLogin);
  const phone = qs('#phone-form');
  if (phone) phone.addEventListener('submit', submitPhone);
  const register = qs('#register-form');
  if (register) register.addEventListener('submit', submitRegister);
  const recover = qs('#recover-form');
  if (recover) recover.addEventListener('submit', submitRecover);
}

function qsaModeButtons() {
  document.querySelectorAll('[data-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.mode;
      if (next === 'recover') renderRecover();
      else renderForm(next);
    });
  });
}

const checkUsername = debounce(async (value) => {
  const mark = qs('#username-mark');
  const hint = qs('#username-hint');
  if (!mark) return;
  if (value.length < 3) {
    mark.innerHTML = '';
    if (hint) hint.textContent = t('Латиница, цифры и _ · от 3 до 24 символов');
    usernameState = null;
    return;
  }
  try {
    const result = await api.checkUsername(value);
    usernameState = result;
    if (result.available) {
      mark.innerHTML = icon('check', 'valid-mark sm');
      if (hint) hint.textContent = t('Имя свободно');
    } else {
      mark.innerHTML = icon('x', 'invalid-mark sm');
      if (hint) hint.textContent = result.reason === 'taken' ? t('Это имя уже занято') : t('Недопустимое имя пользователя');
    }
  } catch {
    usernameState = null;
  }
}, 340);

async function switchToAccount(button) {
  const id = Number(button.dataset.switchAccount);
  const account = savedAccounts().find((item) => Number(item.id) === id);
  if (!account) {
    mount();
    return;
  }
  if (account.token === state.token) {
    history.replaceState(null, '', '#/chats');
    location.reload();
    return;
  }
  const previous = state.token;
  setBusy(button, true);
  saveToken(account.token);
  try {
    const me = await api.me({ silent401: true });
    rememberAccount(me, account.token);
    history.replaceState(null, '', '#/chats');
    location.reload();
  } catch (error) {
    saveToken(previous);
    if (error && error.status === 401) {
      forgetAccount(account.id);
      toast(t('Сеанс этого аккаунта истёк. Войдите снова.'), '', 'error', 3200);
      mount();
    } else {
      toastError(error, t('Не удалось переключить аккаунт'));
      setBusy(button, false);
    }
  }
}

async function submitLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const errorNode = qs('#login-error');
  const username = form.username.value.trim();
  const password = form.password.value;
  errorNode.textContent = '';
  if (!username || !password) {
    errorNode.textContent = t('Введите имя пользователя и пароль');
    return;
  }
  setBusy(button, true);
  try {
    const result = await api.login(username, password);
    saveToken(result.token);
    rememberAccount(result.me, result.token);
    if (switching) {
      history.replaceState(null, '', '#/chats');
      location.reload();
      return;
    }
    emit('auth:success', result.me);
  } catch (error) {
    errorNode.textContent = error.code === 'invalid_credentials' ? t('Неверный логин или пароль') : errorTextSafe(error);
    toastError(error, t('Не удалось войти'));
  } finally {
    setBusy(button, false);
  }
}

async function submitPhone(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const errorNode = qs('#phone-error');
  const phone = form.phone.value.trim();
  const password = form.password.value;
  errorNode.textContent = '';
  if (!phone || phone.replace(/\D/g, '').length < 7) {
    errorNode.textContent = t('Введите номер телефона');
    return;
  }
  if (!password) {
    errorNode.textContent = t('Введите пароль');
    return;
  }
  setBusy(button, true);
  try {
    const result = await api.loginPhone(phone, password);
    saveToken(result.token);
    rememberAccount(result.me, result.token);
    if (switching) {
      history.replaceState(null, '', '#/chats');
      location.reload();
      return;
    }
    emit('auth:success', result.me);
  } catch (error) {
    errorNode.textContent = error.code === 'invalid_credentials'
      ? t('Неверный номер или пароль')
      : error.code === 'invalid_phone'
        ? t('Неверный формат номера')
        : errorTextSafe(error);
    toastError(error, t('Не удалось войти'));
  } finally {
    setBusy(button, false);
  }
}

function errorTextSafe(error) {
  if (!error) return t('Что-то пошло не так');
  if (error.code === 'network') return t('Ошибка сети. Проверьте соединение.');
  return error.message && !error.message.startsWith('http_') ? error.message : t('Что-то пошло не так');
}

async function submitRegister(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const errorNode = qs('#register-error');
  const name = form.name.value.trim();
  const username = form.username.value.trim().toLowerCase();
  const phone = form.phone ? form.phone.value.trim() : '';
  const password = form.password.value;
  errorNode.textContent = '';
  if (!name) { errorNode.textContent = t('Введите имя'); return; }
  if (!/^[a-z0-9_]{3,24}$/.test(username)) { errorNode.textContent = t('Недопустимое имя пользователя'); return; }
  if (password.length < 8) { errorNode.textContent = t('Пароль должен содержать минимум 8 символов'); return; }
  if (usernameState && usernameState.available === false) { errorNode.textContent = t('Это имя уже занято'); return; }
  setBusy(button, true);
  try {
    const result = await api.register({ name, username, phone, password, device_name: 'TELEIBO Web' }, avatarFile);
    saveToken(result.token);
    rememberAccount(result.me, result.token);
    if (switching) {
      showRecoveryCode(result.recovery_code, t('Добро пожаловать в TELEIBO!'), () => {
        history.replaceState(null, '', '#/chats');
        location.reload();
      });
      return;
    }
    showRecoveryCode(result.recovery_code, t('Добро пожаловать в TELEIBO!'));
    emit('auth:success', result.me);
  } catch (error) {
    errorNode.textContent = errorTextSafe(error);
    toastError(error, t('Не удалось создать аккаунт'));
  } finally {
    setBusy(button, false);
  }
}

async function submitRecover(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const errorNode = qs('#recover-error');
  const username = form.username.value.trim();
  const code = form.recovery_code.value.trim();
  const password = form.new_password.value;
  errorNode.textContent = '';
  if (!username || !code) { errorNode.textContent = t('Заполните все поля'); return; }
  if (password.length < 8) { errorNode.textContent = t('Пароль должен содержать минимум 8 символов'); return; }
  setBusy(button, true);
  try {
    const result = await api.post('/auth/recover', {
      username, recovery_code: code, new_password: password,
    }, { auth: false });
    showRecoveryCode(result.recovery_code, t('Новый код восстановления'));
    renderForm('login');
    toast(t('Доступ восстановлен. Войдите с новым паролем.'), '', 'ok', 5000);
  } catch (error) {
    errorNode.textContent = error.code === 'recovery_failed' ? t('Неверный код или имя пользователя') : errorTextSafe(error);
  } finally {
    setBusy(button, false);
  }
}

function authCard() {
  const body = mode === 'register'
    ? registerForm()
    : mode === 'recover' ? recoverForm()
      : mode === 'phone' ? phoneForm() : loginForm();
  return `
    <div class="auth-screen">
      ${brandSide()}
      <section class="auth-side">
        <div class="auth-theme">${themeButton()}</div>
        <div class="auth-card">
          <div class="auth-card-head">
            <div class="mobile-logo">${logo()}<span>TELEIBO</span></div>
            <span class="auth-badge">${icon('shield-check', 'sm')}${esc(t('Без телефона'))}</span>
          </div>
          ${switching && state.token ? `<button type="button" class="auth-back" data-auth-back>${icon('arrow-left', 'sm')}<span>${esc(t('Вернуться в аккаунт'))}</span></button>` : ''}
          ${savedAccountsBlock()}
          <div id="auth-body">${body}</div>
        </div>
      </section>
    </div>
  `;
}

function mount() {
  const app = qs('#app');
  if (!app) return;
  app.innerHTML = authCard();
  applyAuthTheme(authTheme());
  const theme = qs('#auth-theme-btn');
  if (theme) {
    theme.addEventListener('click', () => {
      applyAuthTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
  }
  bindForm();
}

function renderForm(next) {
  mode = next;
  const body = qs('#auth-body');
  if (!body) { mount(); return; }
  body.innerHTML = next === 'register'
    ? registerForm()
    : next === 'phone' ? phoneForm() : loginForm();
  bindForm();
}

function renderRecover() {
  mode = 'recover';
  const body = qs('#auth-body');
  if (!body) { mount(); return; }
  body.innerHTML = recoverForm();
  bindForm();
}

export function renderAuth(nextMode = 'login', options = {}) {
  mode = nextMode;
  switching = Boolean(options.switching);
  avatarFile = null;
  avatarPreview = null;
  mount();
}
