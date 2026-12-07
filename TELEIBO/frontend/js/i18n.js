// TELEIBO — tiny i18n layer. Russian source strings are the keys; missing
// translations gracefully fall back to Russian.
import { EN } from './i18n-en.js';
import { UZ } from './i18n-uz.js';

const DICTS = { ru: null, en: EN, uz: UZ };
const LOCALES = { ru: 'ru-RU', en: 'en-US', uz: 'uz-UZ' };
let current = 'ru';

export function getLang() {
  return current;
}

export function setLang(lang) {
  current = DICTS[lang] ? lang : 'ru';
  document.documentElement.lang = current;
  return current;
}

export function locale() {
  return LOCALES[current] || 'ru-RU';
}

export function t(text, vars) {
  if (text == null) return '';
  const dict = DICTS[current];
  let out = (dict && dict[text]) || text;
  if (vars) {
    for (const [key, value] of Object.entries(vars)) {
      out = out.split(`{${key}}`).join(String(value));
    }
  }
  return out;
}

export function errorText(code, fallback) {
  if (!code) return fallback || t('Что-то пошло не так');
  const key = `err.${code}`;
  const dict = DICTS[current];
  if (dict && dict[key]) return dict[key];
  const ru = {
    invalid_credentials: 'Неверный логин или пароль',
    invalid_name: 'Недопустимое имя',
    invalid_username: 'Недопустимое имя пользователя',
    username_reserved: 'Это имя пользователя зарезервировано',
    username_taken: 'Имя пользователя уже занято',
    weak_password: 'Пароль должен содержать минимум 8 символов',
    recovery_failed: 'Не удалось восстановить доступ. Проверьте код.',
    wrong_password: 'Неверный пароль',
    wrong_pin: 'Неверный PIN',
    pin_not_set: 'PIN не задан',
    pin_required: 'Сначала установите PIN для скрытых чатов',
    hidden_locked: 'Скрытые чаты заблокированы',
    rate_limited: 'Слишком много попыток. Попробуйте позже.',
    user_not_found: 'Пользователь не найден',
    chat_not_found: 'Чат не найден',
    message_not_found: 'Сообщение не найдено',
    not_authenticated: 'Требуется вход',
    session_revoked: 'Сеанс завершён. Войдите снова.',
    invalid_token: 'Сеанс недействителен. Войдите снова.',
    session_expired: 'Сеанс истёк. Войдите снова.',
    account_unavailable: 'Аккаунт недоступен',
    file_too_large: 'Файл слишком большой',
    file_type_not_allowed: 'Этот тип файла не разрешён',
    unsupported_image: 'Неподдерживаемый формат изображения',
    invalid_image: 'Повреждённое изображение',
    empty_file: 'Пустой файл',
    invalid_attachment: 'Недопустимое вложение',
    empty_message: 'Пустое сообщение',
    message_too_long: 'Сообщение слишком длинное',
    attachment_required: 'Требуется вложение',
    cannot_send: 'У вас нет права отправлять сообщения здесь',
    not_a_member: 'Вы не участник этого чата',
    forbidden: 'Недостаточно прав',
    blocked: 'Действие недоступно: пользователь заблокирован',
    user_not_accepting_messages: 'Пользователь не принимает сообщения',
    already_in_call: 'В этом чате уже идёт звонок',
    calls_direct_only: 'Звонки доступны только в личных чатах',
    call_finished: 'Звонок уже завершён',
    call_not_found: 'Звонок не найден',
    cannot_block_self: 'Нельзя заблокировать себя',
    invalid_theme: 'Недопустимая тема',
    invalid_accent: 'Недопустимый цвет',
    invalid_font_size: 'Недопустимый размер шрифта',
    invalid_wallpaper: 'Недопустимые обои',
    invalid_language: 'Недопустимый язык',
    invalid_auto_lock: 'Недопустимое время автоблокировки',
    invalid_pin: 'PIN должен состоять из 4–8 цифр',
    cannot_edit_chat: 'Этот чат нельзя изменить',
    cannot_delete_chat: 'Этот чат нельзя удалить',
    owner_only: 'Действие доступно только владельцу',
    owner_must_delete_chat: 'Владелец должен удалить чат',
    cannot_remove_owner: 'Нельзя удалить владельца',
    public_chat_needs_username: 'Публичному чату нужна ссылка',
    chat_username_taken: 'Эта ссылка уже занята',
    nothing_to_summarize: 'В чате пока нечего суммировать',
    not_supported: 'Действие не поддерживается',
    sticker_must_be_image: 'Стикер должен быть изображением',
    pack_not_found: 'Набор не найден',
    not_pack_owner: 'Это не ваш набор',
    cannot_delete_default: 'Стандартный набор нельзя удалить',
    cannot_uninstall_default: 'Стандартный набор нельзя убрать',
    wrong_pin: 'Неверный PIN',
    network: 'Ошибка сети. Проверьте соединение.',
  };
  return ru[code] || fallback || t('Что-то пошло не так');
}

export function hasTranslation(text) {
  const dict = DICTS[current];
  return Boolean(dict && dict[text]);
}
