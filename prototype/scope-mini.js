'use strict';

const labelKeys = { histogram: 'chart.histogram', vectorscope: 'chart.vector', waveform: 'chart.waveform' };
const id = new URLSearchParams(location.search).get('id');
const i18n = window.ScopesI18n;
const label = i18n?.t(labelKeys[id]);
if (!label || !window.scopes || typeof window.scopes.command !== 'function') {
  document.getElementById('mini-bar').hidden = true;
  throw new Error('Scope mini configuration is invalid');
}
document.documentElement.lang = i18n.locale;
document.getElementById('mini-bar').setAttribute('aria-label', label);
document.title = `${label} · Scope`;
const restore = document.getElementById('restore');
const title = i18n.t('action.restoreScope');
function updateMiniStatus(next = {}) {
  const status = document.getElementById('mini-status');
  const isError = Boolean(next.productError || next.productLifecycle === 'error');
  const isStandby = !isError && next.autoPausedReason === 'no-visible-chart-consumers';
  const isStaticReference = !isError && !isStandby && next.comparisonMode === 'B' && next.source === 'screen';
  const isManualPause = !isError && !isStandby && !isStaticReference && next.running === false;
  const state = isError ? 'error' : isStaticReference ? 'static' : isManualPause ? 'paused' : 'ready';
  const keys = { error: 'status.errorMini', static: 'message.referenceStatic', paused: 'status.manualPausedMini', ready: 'status.miniReady' };
  const hints = { error: 'status.errorRestoreHint', static: 'message.referenceStatic', paused: 'status.pausedRestoreHint', ready: 'status.readyRestoreHint' };
  const symbols = { error: '!', static: 'B', paused: 'Ⅱ', ready: '' };
  const message = isError && next.productError ? `${i18n.t('status.errorMini')}: ${String(next.productError)}` : i18n.t(keys[state]);
  const accessibleName = isStandby
    ? `${title} · ${label} · ${i18n.t('scope.miniGesture')}`
    : `${title} · ${label} · ${message} · ${i18n.t(hints[state])} · ${i18n.t('scope.miniGesture')}`;
  status.dataset.state = state;
  status.textContent = symbols[state];
  status.title = message;
  status.setAttribute('aria-label', message);
  status.hidden = state === 'ready';
  restore.title = accessibleName;
  restore.setAttribute('aria-label', accessibleName);
}
updateMiniStatus();
const icons = {
  histogram: '<path d="M2 17h16M4 15V9h3v6m2 0V4h3v11m2 0v-4h3v4"/>',
  vectorscope: '<circle cx="10" cy="10" r="7"/><path d="M10 3v14M3 10h14M5 15 15 5"/><circle cx="14" cy="6" r="1.5"/>',
  waveform: '<path d="M2 10h3l2-6 3 12 3-9 2 6h3"/>',
};
document.getElementById('scope-icon').innerHTML = icons[id];
restore.addEventListener('click', event => {
  if (event.detail === 0) void window.scopes.command('scope-restore', { id, focus: true }).catch(showCommandError);
});
restore.addEventListener('dblclick', event => {
  event.preventDefault();
  if (Date.now() < drag.suppressClickUntil) return;
  void window.scopes.command('scope-restore', { id }).catch(showCommandError);
});
const drag = { pointerId: null, startX: 0, startY: 0, originX: 0, originY: 0, moved: false, suppressClickUntil: 0, pendingPosition: null, moveTimer: null };
window.addEventListener('focus', () => restore.focus({ preventScroll: true }));
function sendPosition() {
  if (!drag.pendingPosition) return;
  const position = drag.pendingPosition;
  drag.pendingPosition = null;
  drag.moveTimer = null;
  void window.scopes.command('scope-mini-move', position).catch(showCommandError);
}
restore.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  drag.pointerId = event.pointerId;
  drag.startX = event.screenX;
  drag.startY = event.screenY;
  drag.originX = window.screenX;
  drag.originY = window.screenY;
  drag.moved = false;
  restore.setPointerCapture(event.pointerId);
});
restore.addEventListener('pointermove', event => {
  if (event.pointerId !== drag.pointerId) return;
  const dx = event.screenX - drag.startX, dy = event.screenY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  drag.moved = true;
  drag.pendingPosition = { x: Math.round(drag.originX + dx), y: Math.round(drag.originY + dy) };
  if (drag.moveTimer === null) drag.moveTimer = setTimeout(sendPosition, 32);
});
restore.addEventListener('pointerup', event => {
  if (event.pointerId === drag.pointerId) {
    drag.pointerId = null;
    if (drag.moved) {
      clearTimeout(drag.moveTimer);
      sendPosition();
      drag.suppressClickUntil = Date.now() + 450;
    }
  }
});
restore.addEventListener('pointercancel', event => {
  if (event.pointerId !== drag.pointerId) return;
  drag.pointerId = null;
  clearTimeout(drag.moveTimer);
  drag.moveTimer = null;
  drag.pendingPosition = null;
  drag.moved = false;
});
restore.addEventListener('contextmenu', event => {
  event.preventDefault();
  void window.scopes.command('scope-mini-menu', { id, locale: i18n.locale }).catch(showCommandError);
});
restore.addEventListener('keydown', event => {
  if (event.shiftKey && event.key === 'F10') {
    event.preventDefault();
    void window.scopes.command('scope-mini-menu', { id, locale: i18n.locale }).catch(showCommandError);
  }
});
window.scopes.onState(next => {
  updateMiniStatus(next);
});
function showCommandError() {
  const status = document.getElementById('mini-status');
  const message = i18n.t('scope.commandFailed');
  status.textContent = '!';
  status.dataset.state = 'error';
  status.title = message;
  status.setAttribute('aria-label', message);
  restore.title = `${title} · ${label} · ${message} · ${i18n.t('scope.miniGesture')}`;
  restore.setAttribute('aria-label', restore.title);
  status.hidden = false;
}
