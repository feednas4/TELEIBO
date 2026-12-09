// TELEIBO — HTTP client, uploads and error normalisation.
import { state, emit, clearAuth } from './state.js';

const BASE = '/api';

export class ApiError extends Error {
  constructor(status, code, data) {
    super(code || `http_${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || `http_${status}`;
    this.data = data;
  }
}

function authHeaders(extra = {}, withHidden = true) {
  const headers = { ...extra };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (withHidden && state.hiddenToken) headers['X-Hidden-Token'] = state.hiddenToken;
  return headers;
}

function detailOf(data, status) {
  if (!data) return `http_${status}`;
  if (typeof data === 'string') return data;
  if (typeof data.detail === 'string') return data.detail;
  if (Array.isArray(data.detail) && data.detail[0]) {
    const item = data.detail[0];
    return item.msg || item.type || `http_${status}`;
  }
  if (typeof data.error === 'string') return data.error;
  return `http_${status}`;
}

async function parseResponse(response) {
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    try { return await response.json(); } catch { return null; }
  }
  try { return await response.text(); } catch { return null; }
}

export async function request(path, options = {}) {
  const {
    method = 'GET',
    body,
    form,
    headers = {},
    auth = true,
    hidden = true,
    signal,
    silent401 = false,
    raw = false,
    timeout = 0,
  } = options;
  const finalHeaders = auth ? authHeaders(headers, hidden) : { ...headers };
  let payload = body;
  if (form) {
    payload = form;
  } else if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  let timer = null;
  let controller = null;
  let useSignal = signal;
  if (timeout > 0 && !signal) {
    controller = new AbortController();
    useSignal = controller.signal;
    timer = setTimeout(() => controller.abort(), timeout);
  }
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: finalHeaders,
      body: payload,
      signal: useSignal,
      credentials: 'same-origin',
    });
  } catch (error) {
    if (error && error.name === 'AbortError' && !controller) throw error;
    throw new ApiError(0, 'network', null);
  } finally {
    if (timer) clearTimeout(timer);
  }
  const data = await parseResponse(response);
  if (!response.ok) {
    const code = detailOf(data, response.status);
    if (response.status === 401 && auth && !silent401) {
      clearAuth();
      emit('auth:expired');
    }
    if (response.status === 403 && code === 'hidden_locked') emit('hidden:locked');
    if (response.status === 429) emit('rate:limited');
    throw new ApiError(response.status, code, data);
  }
  return raw ? { data, response } : data;
}

export const api = {
  get: (path, options) => request(path, { ...options, method: 'GET' }),
  post: (path, body, options) => request(path, { ...options, method: 'POST', body }),
  patch: (path, body, options) => request(path, { ...options, method: 'PATCH', body }),
  delete: (path, body, options) => request(path, { ...options, method: 'DELETE', body }),
  request,
};

// ---- Auth -----------------------------------------------------------------
api.register = (fields, avatarFile, onProgress) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && value !== '') form.append(key, value);
  }
  if (avatarFile) form.append('avatar', avatarFile);
  return xhrUpload('/auth/register', form, onProgress, false);
};

api.login = (username, password) => request('/auth/login', {
  method: 'POST', body: { username, password, device_name: 'TELEIBO Web' }, auth: false,
});

api.loginPhone = (phone, password) => request('/auth/login', {
  method: 'POST', body: { phone, password, device_name: 'TELEIBO Web' }, auth: false,
});

api.me = (options) => request('/auth/me', { timeout: 5000, ...options });
api.logout = () => request('/auth/logout', { method: 'POST' });
api.checkUsername = (value) => request(`/auth/username?value=${encodeURIComponent(value)}`, { auth: false });

// ---- Uploads --------------------------------------------------------------
function xhrUpload(path, form, onProgress, withAuth = true, method = 'POST') {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${BASE}${path}`);
    if (withAuth && state.token) xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
    if (withAuth && state.hiddenToken) xhr.setRequestHeader('X-Hidden-Token', state.hiddenToken);
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { data = xhr.responseText; }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        const code = detailOf(data, xhr.status);
        if (xhr.status === 401) {
          clearAuth();
          emit('auth:expired');
        }
        reject(new ApiError(xhr.status, code, data));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', null));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', null));
    xhr.send(form);
  });
}

api.upload = (file, kind = 'file', onProgress) => {
  const form = new FormData();
  form.append('file', file);
  return xhrUpload(`/uploads?kind=${encodeURIComponent(kind)}`, form, onProgress);
};

api.uploadAvatar = (file, onProgress) => {
  const form = new FormData();
  form.append('file', file);
  return xhrUpload('/users/me/avatar', form, onProgress);
};

api.uploadChatAvatar = (chatId, file, onProgress) => {
  const form = new FormData();
  form.append('file', file);
  return xhrUpload(`/chats/${chatId}/avatar`, form, onProgress);
};

api.addSticker = (packId, file, emoji, onProgress) => {
  const form = new FormData();
  form.append('file', file);
  form.append('emoji', emoji || '🙂');
  return xhrUpload(`/stickers/packs/${packId}/stickers`, form, onProgress);
};

// ---- WebSocket ------------------------------------------------------------
export function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws?token=${encodeURIComponent(state.token || '')}`;
}
