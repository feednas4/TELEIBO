// TELEIBO — stories, the camera screen and the top status strip.
import { state, readJSON, storeJSON, emit } from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { esc, escAttr, avatar, openModal, toast, toastError } from './ui.js';

let networkHint = '';

function stories() {
  const list = readJSON('stories', []);
  return Array.isArray(list) ? list : [];
}

function saveStories(list) {
  storeJSON('stories', list.slice(-60));
}

function myStories() {
  const id = state.me?.user?.id;
  if (!id) return [];
  return stories().filter((item) => Number(item.user_id) === Number(id));
}

export function myStoryList() {
  return myStories();
}

export function networkStatus() {
  if (networkHint === 'connecting') return { key: 'connecting', label: t('Соединение'), tone: 'wait' };
  if (networkHint === 'offline') return { key: 'offline', label: t('Ожидание сети'), tone: 'off' };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { key: 'offline', label: t('Ожидание сети'), tone: 'off' };
  }
  return { key: 'online', label: 'Teleibo', tone: 'on' };
}

export function setNetworkHint(value) {
  networkHint = value || '';
  refreshStoryStrip();
}

function timeAgo(value) {
  const diff = Math.max(0, Date.now() - Number(value || Date.now()));
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return t('только что');
  if (minutes < 60) return `${minutes} ${t('мин назад')}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${t('ч назад')}`;
  return `${Math.round(hours / 24)} ${t('дн назад')}`;
}

function storyAvatar(user) {
  return avatar({ ...user, kind: 'user' }, { size: 'md' });
}

export function storyStripHtml() {
  const user = state.me?.user;
  const mine = myStories();
  const status = networkStatus();
  const latest = mine[mine.length - 1];
  return `
    <div class="story-strip" id="story-strip">
      <div class="story-status ${status.tone}" data-story-status role="status">
        <span class="ss-signal"><span></span><span></span><span></span></span>
        <span class="ss-copy">
          <span class="ss-name">${esc(status.label)}</span>
          <span class="ss-sub">${status.key === 'online' ? esc(t('Истории и чаты')) : esc(t('Работаем без сети'))}</span>
        </span>
      </div>
      <div class="story-rail">
        <button type="button" class="story-item story-mine ${mine.length ? 'has-story' : ''}" data-story-mine>
          <span class="story-ring">
            ${storyAvatar(user || { name: 'TELEIBO' })}
            <span class="story-add">${icon(mine.length ? 'eye' : 'plus', 'sm')}</span>
          </span>
          <span class="story-label">${esc(mine.length ? t('Моя история') : t('Добавить'))}</span>
        </button>
        ${mine.slice(-4).reverse().map((item, index) => `
          <button type="button" class="story-item" data-story-view="${escAttr(item.id)}">
            <span class="story-ring seen">
              ${item.media ? `<img class="story-thumb" src="${escAttr(item.media)}" alt="">` : storyAvatar(user || { name: 'TELEIBO' })}
            </span>
            <span class="story-label">${esc(timeAgo(item.created_at))}</span>
          </button>
        `).join('')}
        <button type="button" class="story-item story-official" data-story-official>
          <span class="story-ring official">${storyAvatar({ name: 'TELEIBO', username: 'teleibo' })}<span class="story-add">${icon('badge-check', 'sm')}</span></span>
          <span class="story-label">Teleibo</span>
        </button>
      </div>
      ${latest ? `<span class="story-latest" title="${escAttr(t('Последняя история'))}">${icon('history', 'sm')}</span>` : ''}
    </div>
  `;
}

export function refreshStoryStrip() {
  const node = document.querySelector('#story-strip');
  if (!node) return;
  const holder = document.createElement('div');
  holder.innerHTML = storyStripHtml();
  node.replaceWith(holder.firstElementChild);
  bindStoryStrip();
}

export function bindStoryStrip() {
  const strip = document.querySelector('#story-strip');
  if (!strip || strip.dataset.bound === '1') return;
  strip.dataset.bound = '1';
  strip.addEventListener('click', (event) => {
    const mine = event.target.closest('[data-story-mine]');
    if (mine) {
      const list = myStories();
      if (list.length) openStoryViewer(list[list.length - 1].id, 'mine');
      else openStoryCamera();
      return;
    }
    const view = event.target.closest('[data-story-view]');
    if (view) {
      openStoryViewer(view.dataset.storyView, 'mine');
      return;
    }
    if (event.target.closest('[data-story-official]')) {
      openStoryViewer('official', 'official');
      return;
    }
    if (event.target.closest('[data-story-status]')) {
      const status = networkStatus();
      toast(status.label, status.key === 'online' ? t('Соединение стабильно') : t('Проверьте интернет'), status.key === 'online' ? 'ok' : 'error', 2200);
    }
  });
}

// ---- Camera ---------------------------------------------------------------
function fileToStory(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('empty')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('read'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('image'));
      image.onload = () => {
        const max = 1080;
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      image.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function openStoryCamera() {
  const user = state.me?.user || {};
  let media = '';
  let stream = null;
  let facing = 'user';

  const modal = openModal({
    title: '',
    className: 'story-camera-modal',
    onClose: () => cleanup(),
    body: `
      <div class="camera-screen">
        <div class="camera-top">
          <button type="button" class="camera-close" data-camera-close aria-label="${escAttr(t('Закрыть'))}">${icon('x')}</button>
          <div class="camera-title">${esc(t('Новая история'))}</div>
          <button type="button" class="camera-flip" data-camera-flip aria-label="${escAttr(t('Сменить камеру'))}">${icon('switch-camera')}</button>
        </div>
        <div class="camera-stage">
          <video class="camera-video" data-camera-video autoplay playsinline muted></video>
          <img class="camera-shot" data-camera-shot alt="">
          <div class="camera-empty" data-camera-empty>
            <span class="camera-orb">${icon('camera', 'xl')}</span>
            <strong>${esc(t('Камера недоступна'))}</strong>
            <span>${esc(t('Выберите фото из галереи или разрешите доступ к камере.'))}</span>
          </div>
          <div class="camera-caption-wrap" data-caption-wrap hidden>
            <input class="camera-caption" data-camera-caption maxlength="140" placeholder="${escAttr(t('Добавить подпись…'))}">
          </div>
          <div class="camera-tools">
            <button type="button" class="camera-tool" data-camera-gallery>${icon('image')}<span>${esc(t('Галерея'))}</span></button>
            <button type="button" class="camera-shutter" data-camera-shutter aria-label="${escAttr(t('Снять'))}"><span></span></button>
            <button type="button" class="camera-tool" data-camera-send hidden>${icon('send')}<span>${esc(t('Опубликовать'))}</span></button>
          </div>
          <div class="camera-hint" data-camera-hint>${esc(t('Сфотографируйте момент или выберите фото из галереи'))}</div>
        </div>
        <input type="file" accept="image/*" data-camera-file hidden>
      </div>
    `,
  });

  const body = modal.body;
  const video = body.querySelector('[data-camera-video]');
  const shot = body.querySelector('[data-camera-shot]');
  const empty = body.querySelector('[data-camera-empty]');
  const captionWrap = body.querySelector('[data-caption-wrap]');
  const caption = body.querySelector('[data-camera-caption]');
  const shutter = body.querySelector('[data-camera-shutter]');
  const send = body.querySelector('[data-camera-send]');
  const hint = body.querySelector('[data-camera-hint]');
  const fileInput = body.querySelector('[data-camera-file]');

  async function startCamera(direction = facing) {
    facing = direction;
    try {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: facing, width: { ideal: 1440 }, height: { ideal: 1920 } },
      });
      video.srcObject = stream;
      video.hidden = false;
      empty.hidden = true;
      hint.textContent = t('Нажмите на кнопку, чтобы сфотографировать');
    } catch {
      video.hidden = true;
      empty.hidden = false;
      hint.textContent = t('Камера недоступна — выберите фото из галереи');
    }
  }

  function resetShot() {
    media = '';
    shot.hidden = true;
    shot.removeAttribute('src');
    video.hidden = false;
    captionWrap.hidden = true;
    send.hidden = true;
    shutter.hidden = false;
    hint.hidden = false;
    if (stream) video.srcObject = stream;
  }

  function showShot(data) {
    media = data;
    shot.src = data;
    shot.hidden = false;
    video.hidden = true;
    captionWrap.hidden = false;
    send.hidden = false;
    shutter.hidden = true;
    hint.hidden = true;
    setTimeout(() => caption.focus(), 60);
  }

  async function capture() {
    if (!video.videoWidth || video.hidden) {
      fileInput.click();
      return;
    }
    const max = 1440;
    const scale = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (facing === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    showShot(canvas.toDataURL('image/jpeg', 0.82));
  }

  function publish() {
    if (!media) return;
    const list = stories();
    list.push({
      id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      user_id: user.id || 0,
      name: user.name || 'TELEIBO',
      username: user.username || '',
      avatar_url: user.avatar_url || null,
      media,
      caption: caption.value.trim(),
      created_at: Date.now(),
    });
    saveStories(list);
    cleanup();
    modal.close();
    emit('stories:changed');
    refreshStoryStrip();
    toast(t('История опубликована'), '', 'ok', 1800);
  }

  function cleanup() {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    if (video.srcObject) video.srcObject = null;
  }

  body.querySelector('[data-camera-close]').addEventListener('click', () => {
    cleanup();
    modal.close();
  });
  body.querySelector('[data-camera-flip]').addEventListener('click', () => {
    resetShot();
    startCamera(facing === 'user' ? 'environment' : 'user');
  });
  body.querySelector('[data-camera-gallery]').addEventListener('click', () => fileInput.click());
  shutter.addEventListener('click', capture);
  shot.addEventListener('click', resetShot);
  send.addEventListener('click', publish);
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const data = await fileToStory(file);
      showShot(data);
    } catch (error) {
      toastError(error, t('Не удалось открыть фото'));
    } finally {
      fileInput.value = '';
    }
  });
  modal.overlay?.addEventListener('remove', cleanup, { once: true });
  startCamera();
  return modal;
}

// ---- Viewer ---------------------------------------------------------------
export function openStoryViewer(storyId, scope = 'mine') {
  if (storyId === 'official') {
    const modal = openModal({
      title: '',
      className: 'story-viewer-modal',
      body: `
        <div class="story-viewer official">
          <div class="story-progress"><span style="width:100%"></span></div>
          <div class="story-viewer-head">
            ${avatar({ name: 'TELEIBO', username: 'teleibo', kind: 'user' })}
            <div class="sv-main"><strong>Teleibo</strong><span>${esc(t('Официальные истории'))}</span></div>
            <button type="button" class="camera-close" data-story-close>${icon('x')}</button>
          </div>
          <div class="story-official-art">
            <div class="soa-plane">${icon('plane', 'xl')}</div>
            <h2>TELEIBO</h2>
            <p>${esc(t('Новый стандарт общения. Без рекламы. Без лишнего шума.'))}</p>
            <div class="story-official-chips">
              <span class="pill">${icon('key', 'sm')}${esc(t('Ключи Premium'))}</span>
              <span class="pill">${icon('camera', 'sm')}${esc(t('Истории'))}</span>
              <span class="pill">${icon('shield-check', 'sm')}${esc(t('Приватность'))}</span>
            </div>
          </div>
        </div>
      `,
    });
    modal.body.querySelector('[data-story-close]')?.addEventListener('click', () => modal.close());
    return modal;
  }

  const list = scope === 'mine' ? myStories() : stories();
  const index = list.findIndex((item) => item.id === storyId);
  if (index < 0) return null;
  let at = index;
  const modal = openModal({
    title: '',
    className: 'story-viewer-modal',
    body: `<div class="story-viewer" id="story-viewer"></div>`,
  });
  const host = modal.body.querySelector('#story-viewer');

  function render() {
    const story = list[at];
    if (!story) { modal.close(); return; }
    host.innerHTML = `
      <div class="story-progress">
        ${list.map((_, i) => `<span class="${i <= at ? 'done' : ''}"></span>`).join('')}
      </div>
      <div class="story-viewer-head">
        ${avatar({ name: story.name, username: story.username, avatar_url: story.avatar_url, kind: 'user' })}
        <div class="sv-main"><strong>${esc(story.name)}</strong><span>${esc(timeAgo(story.created_at))}</span></div>
        <button type="button" class="camera-close" data-story-close>${icon('x')}</button>
      </div>
      <div class="story-image-wrap">
        <img class="story-image" src="${escAttr(story.media)}" alt="">
        ${story.caption ? `<div class="story-caption">${esc(story.caption)}</div>` : ''}
      </div>
      <div class="story-viewer-tools">
        <button type="button" class="icon-btn bg" data-story-prev ${at === 0 ? 'disabled' : ''}>${icon('arrow-left')}</button>
        <span class="story-count">${at + 1} / ${list.length}</span>
        <button type="button" class="icon-btn bg" data-story-next ${at === list.length - 1 ? 'disabled' : ''}>${icon('arrow-right')}</button>
      </div>
    `;
    host.querySelector('[data-story-close]')?.addEventListener('click', () => modal.close());
    host.querySelector('[data-story-prev]')?.addEventListener('click', () => { if (at > 0) { at -= 1; render(); } });
    host.querySelector('[data-story-next]')?.addEventListener('click', () => { if (at < list.length - 1) { at += 1; render(); } });
  }
  render();
  return modal;
}
