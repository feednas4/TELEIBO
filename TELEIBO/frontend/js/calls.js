// TELEIBO — WebRTC audio/video calls, signalling and call history.
import { api } from './api.js';
import { state, emit, getChat } from './state.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import {
  esc, escAttr, qs, avatar, formatTime, formatDate, formatDuration,
  toast, toastError, emptyState,
} from './ui.js';

let active = null;
let audioCtx = null;
let bound = false;

function meId() {
  return state.me?.user?.id || 0;
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function ensureAudio() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audioCtx = new Ctx(); } catch { return null; }
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

function tone(freq, offset, duration, gain = 0.035, type = 'sine') {
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    const start = ctx.currentTime + offset;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.exponentialRampToValueAtTime(gain, start + 0.03);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(amp).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  } catch { /* audio is best-effort */ }
}

function startRingtone(incoming = false) {
  if (!active) return;
  stopRingtone();
  const pattern = () => {
    if (!active) return;
    if (incoming) {
      tone(880, 0, 0.18);
      tone(660, 0.24, 0.18);
      tone(880, 0.48, 0.18);
    } else {
      tone(440, 0, 0.22, 0.025);
      tone(440, 0.4, 0.22, 0.025);
    }
  };
  pattern();
  active.ringTimer = setInterval(pattern, incoming ? 1900 : 2600);
}

function stopRingtone() {
  if (active && active.ringTimer) {
    clearInterval(active.ringTimer);
    active.ringTimer = null;
  }
}

function peerOf(call) {
  return call?.peer || call?.from || {};
}

function peerName(call) {
  const peer = peerOf(call);
  return peer.name || peer.username || t('Пользователь');
}

function statusText() {
  if (!active) return '';
  if (active.status === 'ringing') {
    return active.direction === 'incoming' ? t('Входящий звонок') : t('Ожидание ответа');
  }
  if (active.status === 'connecting') return t('Соединение...');
  if (active.status === 'active') {
    if (!active.startedAt) return t('Разговор...');
    const seconds = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000));
    return formatDuration(seconds);
  }
  return t('Завершён');
}

function updateStatus() {
  const node = qs('#call-status');
  if (node) node.textContent = statusText();
}

function startTimer() {
  if (!active) return;
  clearInterval(active.timer);
  active.startedAt = active.startedAt || Date.now();
  active.timer = setInterval(updateStatus, 1000);
  updateStatus();
}

function stopTimer() {
  if (active && active.timer) {
    clearInterval(active.timer);
    active.timer = null;
  }
}

function attachMedia() {
  if (!active) return;
  const local = qs('#call-local');
  if (local && active.localStream) {
    if (local.srcObject !== active.localStream) local.srcObject = active.localStream;
    local.play().catch(() => {});
  }
  const remote = qs('#call-remote');
  if (remote && active.remoteStream) {
    if (remote.srcObject !== active.remoteStream) remote.srcObject = active.remoteStream;
    remote.muted = false;
    remote.volume = active.speaker === false ? 0.35 : 1;
    remote.play().catch(() => {});
  }
}

function controlButton(action, iconName, label, extra = '') {
  return `<button type="button" class="call-ctrl ${extra}" data-call-action="${action}" title="${escAttr(label)}" aria-label="${escAttr(label)}">${icon(iconName)}</button>`;
}

function renderOverlay() {
  if (!active) {
    const old = qs('#call-overlay');
    if (old) old.remove();
    return;
  }
  let overlay = qs('#call-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'call-overlay';
    document.body.appendChild(overlay);
  }
  const call = active.call || {};
  const peer = peerOf(call);
  const incoming = active.direction === 'incoming' && active.status === 'ringing';
  const video = active.kind === 'video';
  const classes = [
    'call-overlay',
    video ? 'video-call' : 'audio-call',
    incoming ? 'incoming' : '',
    active.remoteStream ? 'has-remote' : '',
  ].filter(Boolean).join(' ');
  overlay.className = classes;

  let controls = '';
  if (incoming) {
    controls = `
      ${controlButton('reject', 'phone-off', t('Отклонить'), 'end')}
      ${controlButton('accept', 'phone', t('Принять'), 'accept')}
    `;
  } else {
    controls = `
      ${controlButton('mute', active.muted ? 'mic-off' : 'mic', active.muted ? t('Включить микрофон') : t('Выключить микрофон'), active.muted ? 'active' : '')}
      ${video ? controlButton('camera', active.cameraOn ? 'video' : 'video-off', active.cameraOn ? t('Выключить камеру') : t('Включить камеру'), active.cameraOn ? '' : 'active') : ''}
      ${controlButton('speaker', active.speaker === false ? 'volume-x' : 'volume', t('Динамик'), active.speaker === false ? 'active' : '')}
      ${controlButton('end', 'phone-off', t('Завершить'), 'end')}
    `;
  }

  overlay.innerHTML = `
    <div class="call-bg" aria-hidden="true"></div>
    <div class="call-top">
      <div class="call-avatar">${avatar({ ...peer, kind: 'user' }, { size: 'md' })}</div>
      <div class="call-peer-main">
        <div class="call-name">${esc(peerName(call))}</div>
        <div class="call-status" id="call-status">${esc(statusText())}</div>
      </div>
      <div class="call-badge" title="${escAttr(video ? t('Видеозвонок') : t('Аудиозвонок'))}">
        ${icon(video ? 'video' : 'phone', 'sm')}
        <span>${esc(video ? t('Видеозвонок') : t('Аудиозвонок'))}</span>
      </div>
    </div>
    <div class="call-stage">
      <video class="call-remote" id="call-remote" autoplay playsinline></video>
      <div class="call-remote-placeholder">
        ${avatar({ ...peer, kind: 'user' }, { size: 'xxl' })}
        <div class="call-placeholder-name">${esc(peerName(call))}</div>
        <div class="call-placeholder-hint">${esc(incoming ? t('Входящий звонок') : statusText())}</div>
      </div>
      <video class="call-local" id="call-local" autoplay playsinline muted></video>
    </div>
    <div class="call-controls">${controls}</div>
  `;
  overlay.onclick = (event) => {
    const button = event.target.closest('[data-call-action]');
    if (!button) return;
    handleControl(button.dataset.callAction);
  };
  attachMedia();
}

function handleControl(action) {
  if (!active) return;
  if (action === 'accept') {
    acceptIncoming();
  } else if (action === 'reject') {
    rejectIncoming();
  } else if (action === 'end') {
    endCall();
  } else if (action === 'mute') {
    active.muted = !active.muted;
    if (active.localStream) {
      active.localStream.getAudioTracks().forEach((track) => { track.enabled = !active.muted; });
    }
    renderOverlay();
    toast(active.muted ? t('Микрофон выключен') : t('Включить микрофон'), '', 'info', 1400);
  } else if (action === 'camera') {
    active.cameraOn = !active.cameraOn;
    if (active.localStream) {
      active.localStream.getVideoTracks().forEach((track) => { track.enabled = active.cameraOn; });
    }
    renderOverlay();
    if (!active.cameraOn) toast(t('Камера выключена'), '', 'info', 1400);
  } else if (action === 'speaker') {
    active.speaker = active.speaker === false ? true : false;
    const remote = qs('#call-remote');
    if (remote) remote.volume = active.speaker ? 1 : 0.35;
    renderOverlay();
  }
}

async function acquireMedia(kind) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('media_unsupported');
  }
  const videoConstraints = {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    facingMode: 'user',
  };
  if (kind === 'video') {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: videoConstraints });
    } catch (error) {
      // Fall back to audio-only when the camera is missing or blocked.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      toast(t('Камера недоступна'), '', 'info', 2600);
      return stream;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

function createPeer() {
  if (!active) return null;
  const iceServers = active.ice?.iceServers?.length
    ? active.ice.iceServers
    : [{ urls: 'stun:stun.l.google.com:19302' }];
  const pc = new RTCPeerConnection({ iceServers });
  active.pc = pc;
  if (active.localStream) {
    active.localStream.getTracks().forEach((track) => pc.addTrack(track, active.localStream));
  }
  pc.onicecandidate = (event) => {
    if (!active || !event.candidate) return;
    sendWs({
      type: 'call:ice',
      call_id: active.id,
      to: peerOf(active.call).id,
      payload: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate,
    });
  };
  pc.ontrack = (event) => {
    if (!active) return;
    const [stream] = event.streams;
    if (stream) active.remoteStream = stream;
    else {
      if (!active.remoteStream) active.remoteStream = new MediaStream();
      active.remoteStream.addTrack(event.track);
    }
    const overlay = qs('#call-overlay');
    if (overlay) overlay.classList.add('has-remote');
    attachMedia();
  };
  pc.onconnectionstatechange = () => {
    if (!active || !active.pc) return;
    const connection = active.pc.connectionState;
    if (connection === 'connected') {
      if (active.status !== 'active') {
        active.status = 'active';
        startTimer();
        renderOverlay();
      }
    } else if (connection === 'failed') {
      toast(t('Соединение потеряно'), '', 'error', 2600);
      endCall();
    }
  };
  return pc;
}

async function prepareOffer() {
  if (!active || !active.pc) return;
  try {
    const offer = await active.pc.createOffer();
    await active.pc.setLocalDescription(offer);
    active.localOffer = active.pc.localDescription;
  } catch (error) {
    toastError(error, t('Не удалось начать звонок'));
    endCall();
  }
}

function sendStoredOffer() {
  if (!active || !active.localOffer) return;
  sendWs({
    type: 'call:offer',
    call_id: active.id,
    to: peerOf(active.call).id,
    payload: {
      type: active.localOffer.type,
      sdp: active.localOffer.sdp,
    },
  });
}

async function flushIce() {
  if (!active || !active.pc) return;
  const queue = active.iceQueue || [];
  active.iceQueue = [];
  for (const candidate of queue) {
    try { await active.pc.addIceCandidate(candidate); } catch { /* stale candidate */ }
  }
}

async function applyOffer(payload) {
  if (!active || !payload) return;
  if (!active.pc) { active.pendingOffer = payload; return; }
  try {
    if (active.pc.remoteDescription) return;
    await active.pc.setRemoteDescription(new RTCSessionDescription(payload));
    await flushIce();
    const answer = await active.pc.createAnswer();
    await active.pc.setLocalDescription(answer);
    sendWs({
      type: 'call:answer',
      call_id: active.id,
      to: peerOf(active.call).id,
      payload: {
        type: active.pc.localDescription.type,
        sdp: active.pc.localDescription.sdp,
      },
    });
  } catch (error) {
    toastError(error, t('Не удалось подключиться к звонку'));
    endCall();
  }
}

async function addIce(payload) {
  if (!active || !active.pc || !payload) return;
  try {
    if (!active.pc.remoteDescription) {
      active.iceQueue = active.iceQueue || [];
      active.iceQueue.push(payload);
      return;
    }
    await active.pc.addIceCandidate(payload);
  } catch { /* candidates can arrive late */ }
}

export async function startCall(chatId, kind = 'audio') {
  if (active) {
    toast(t('Вы уже в звонке'), '', 'error', 1800);
    return;
  }
  const id = Number(chatId);
  const chat = getChat(id) || (state.currentChat?.id === id ? state.currentChat : null);
  const peer = chat?.peer;
  if (!peer || chat?.kind !== 'direct') {
    toast(t('Пользователь недоступен'), '', 'error', 1800);
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast(t('Звонки не поддерживаются этим браузером'), '', 'error', 2600);
    return;
  }
  let stream;
  try {
    stream = await acquireMedia(kind);
  } catch (error) {
    toast(t('Микрофон недоступен'), '', 'error', 2600);
    return;
  }
  try {
    const result = await api.post('/calls/start', { chat_id: id, kind });
    active = {
      id: result.call.id,
      call: result.call,
      chatId: id,
      kind: result.call.kind || kind,
      direction: 'outgoing',
      status: 'ringing',
      ice: result.ice || { iceServers: [] },
      localStream: stream,
      remoteStream: null,
      pc: null,
      iceQueue: [],
      localOffer: null,
      pendingOffer: null,
      muted: false,
      cameraOn: (result.call.kind || kind) === 'video',
      speaker: true,
      startedAt: null,
      timer: null,
      ringTimer: null,
      ringTimeout: null,
    };
    state.activeCall = result.call;
    createPeer();
    renderOverlay();
    startRingtone(false);
    await prepareOffer();
    active.ringTimeout = setTimeout(() => {
      if (active && active.status === 'ringing') endCall(true);
    }, 65000);
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    toastError(error, t('Не удалось позвонить'));
  }
}

async function acceptIncoming() {
  if (!active || active.direction !== 'incoming') return;
  const id = active.id;
  try {
    const result = await api.post(`/calls/${id}/accept`);
    active.call = result.call || active.call;
    active.ice = result.ice || active.ice;
    active.status = 'active';
    active.startedAt = Date.now();
    stopRingtone();
    active.localStream = await acquireMedia(active.kind);
    createPeer();
    renderOverlay();
    startTimer();
    if (active.pendingOffer) {
      const offer = active.pendingOffer;
      active.pendingOffer = null;
      await applyOffer(offer);
    }
  } catch (error) {
    toastError(error, t('Не удалось принять звонок'));
    if (active) api.post(`/calls/${id}/end`).catch(() => {});
    finishLocal();
  }
}

function rejectIncoming() {
  if (!active) return;
  const id = active.id;
  api.post(`/calls/${id}/reject`).catch(() => {});
  finishLocal();
}

export function endCall(silent = false) {
  if (!active) return;
  const id = active.id;
  if (!silent) api.post(`/calls/${id}/end`).catch(() => {});
  finishLocal();
}

function finishLocal() {
  stopRingtone();
  stopTimer();
  if (active) {
    clearTimeout(active.ringTimeout);
    if (active.pc) {
      active.pc.onicecandidate = null;
      active.pc.ontrack = null;
      active.pc.onconnectionstatechange = null;
      try { active.pc.close(); } catch { /* ignore */ }
    }
    if (active.localStream) {
      active.localStream.getTracks().forEach((track) => track.stop());
    }
  }
  active = null;
  state.activeCall = null;
  const overlay = qs('#call-overlay');
  if (overlay) overlay.remove();
  document.body.classList.remove('call-open');
  if (state.view === 'calls' && qs('#calls-view')) renderCallsView().catch(() => {});
}

export function closeActiveCall() {
  finishLocal();
}

export function handleCallEvent(event) {
  if (!event || !event.type) return;
  const call = event.call;
  if (event.type === 'call:incoming') {
    if (active) {
      api.post(`/calls/${event.call?.id}/reject`).catch(() => {});
      return;
    }
    if (!event.call) return;
    active = {
      id: event.call.id,
      call: event.call,
      chatId: event.call.chat_id,
      kind: event.call.kind || 'audio',
      direction: 'incoming',
      status: 'ringing',
      ice: event.ice || { iceServers: [] },
      localStream: null,
      remoteStream: null,
      pc: null,
      iceQueue: [],
      localOffer: null,
      pendingOffer: null,
      muted: false,
      cameraOn: event.call.kind === 'video',
      speaker: true,
      startedAt: null,
      timer: null,
      ringTimer: null,
      ringTimeout: null,
    };
    state.activeCall = event.call;
    renderOverlay();
    startRingtone(true);
    const peer = event.from || event.call.peer || {};
    if (state.settings?.desktop_notifications && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const note = new Notification(
          event.call.kind === 'video'
            ? t('Видеозвонок от {name}', { name: peer.name || '' })
            : t('Аудиозвонок от {name}', { name: peer.name || '' }),
          { body: t('Входящий звонок'), tag: `teleibo-call-${event.call.id}` },
        );
        note.onclick = () => { window.focus(); };
      } catch { /* notifications are optional */ }
    }
    return;
  }

  if (event.type === 'call:ringing') {
    if (active && call && active.id === call.id) {
      active.call = { ...active.call, ...call };
      updateStatus();
    }
    return;
  }

  if (event.type === 'call:accepted') {
    if (active && call && active.id === call.id) {
      active.call = { ...active.call, ...call };
      active.status = 'active';
      active.startedAt = Date.now();
      stopRingtone();
      startTimer();
      renderOverlay();
      sendStoredOffer();
    }
    return;
  }

  if (event.type === 'call:ended') {
    if (active && call && active.id === call.id) {
      const status = call.status;
      finishLocal();
      const missed = status === 'missed' || status === 'rejected';
      toast(
        missed ? t('Пропущенный звонок') : t('Звонок завершён'),
        '',
        missed ? 'error' : 'ok',
        2600,
      );
    }
    return;
  }

  if (event.type === 'call:offer') {
    if (active && Number(event.call_id) === active.id) {
      applyOffer(event.payload);
    }
    return;
  }

  if (event.type === 'call:answer') {
    if (active && Number(event.call_id) === active.id && active.pc && event.payload) {
      active.pc.setRemoteDescription(new RTCSessionDescription(event.payload))
        .then(flushIce)
        .catch(() => toastError({ code: 'call_failed' }, t('Не удалось подключиться к звонку')));
    }
    return;
  }

  if (event.type === 'call:ice') {
    if (active && Number(event.call_id) === active.id) addIce(event.payload);
    return;
  }

  if (event.type === 'call:reject') {
    if (active && Number(event.call_id) === active.id) {
      finishLocal();
      toast(t('Звонок отклонён'), '', 'error', 2400);
    }
  }
}

export async function renderCallsView() {
  const main = qs('#main-area');
  if (!main) return;
  main.innerHTML = `
    <div class="view-screen calls-view" id="calls-view">
      <div class="view-head">
        <button class="icon-btn back-to-chats" data-view-back>${icon('arrow-left')}</button>
        <div class="grow">
          <h1>${esc(t('Звонки'))}</h1>
          <div class="sub">${esc(t('История звонков'))}</div>
        </div>
        <button class="icon-btn" data-calls-refresh title="${escAttr(t('Обновить'))}">${icon('refresh')}</button>
      </div>
      <div class="view-body">
        <div class="view-inner" id="calls-body">
          <div class="search-hint"><span class="spinner"></span></div>
        </div>
      </div>
    </div>
  `;
  main.querySelectorAll('[data-view-back]').forEach((button) => {
    button.addEventListener('click', () => emit('view:chats'));
  });
  const refresh = main.querySelector('[data-calls-refresh]');
  if (refresh) refresh.addEventListener('click', () => renderCallsView().catch(() => {}));

  const body = main.querySelector('#calls-body');
  try {
    const result = await api.get('/calls');
    state.calls = result.calls || [];
    if (!state.calls.length) {
      body.innerHTML = emptyState(
        'phone',
        t('Нет звонков'),
        t('Позвонить можно из личного чата — кнопка телефона находится в шапке.'),
      );
      return;
    }
    body.innerHTML = `
      <div class="calls-list">${state.calls.map((call) => {
        const peer = call.peer || {};
        const missed = call.status === 'missed' || call.status === 'rejected';
        const direction = call.outgoing ? t('Исходящий') : missed ? t('Пропущенный') : t('Входящий');
        const date = `${formatDate(call.created_at)} ${formatTime(call.created_at)}`.trim();
        const duration = Number(call.duration || 0);
        const iconName = missed ? 'phone-missed' : call.outgoing ? 'phone-outgoing' : 'phone-incoming';
        return `
          <button type="button" class="call-history-item" data-call-again="${call.chat_id}" data-call-kind="${escAttr(call.kind || 'audio')}">
            ${avatar({ ...peer, kind: 'user' }, { size: 'md' })}
            <span class="call-history-main">
              <span class="call-history-title">${esc(peer.name || t('Пользователь'))}</span>
              <span class="call-history-sub ${missed ? 'missed' : call.outgoing ? '' : 'incoming'}">
                ${icon(iconName, 'sm')}
                <span>${esc(direction)} · ${esc(date)}</span>
                ${duration ? `<span>· ${esc(formatDuration(duration))}</span>` : ''}
              </span>
            </span>
            <span class="call-history-action" title="${escAttr(t('Позвонить снова'))}">${icon(call.kind === 'video' ? 'video' : 'phone')}</span>
          </button>
        `;
      }).join('')}</div>
      <div class="hidden-note" style="margin-top:16px">${icon('info')}<span>${esc(t('Звонки работают через WebRTC. Для некоторых сетей нужен TURN-сервер.'))}</span></div>
    `;
    body.querySelectorAll('[data-call-again]').forEach((button) => {
      button.addEventListener('click', () => {
        startCall(Number(button.dataset.callAgain), button.dataset.callKind || 'audio');
      });
    });
  } catch (error) {
    body.innerHTML = emptyState('alert', t('Не удалось загрузить звонки'), error.message || '');
  }
}

export function initCalls() {
  if (bound) return;
  bound = true;
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && active && active.direction === 'incoming' && active.status === 'ringing') {
      rejectIncoming();
    }
  });
  window.addEventListener('beforeunload', () => {
    if (active) endCall(true);
  });
}
