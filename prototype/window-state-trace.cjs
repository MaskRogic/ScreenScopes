'use strict';

const path = require('node:path');

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const SAMPLE_INTERVAL_MS = 1000;
const HEARTBEAT_INTERVAL_MS = 30000;
const WINDOW_EVENTS = ['focus', 'blur', 'show', 'hide', 'minimize', 'restore', 'always-on-top-changed'];

function createWindowStateTrace({
  filePath,
  queryNative,
  fs = require('node:fs'),
  setInterval = global.setInterval,
  clearInterval = global.clearInterval,
  now = () => new Date(),
  maxBytes = DEFAULT_MAX_BYTES,
} = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) throw new TypeError('filePath is required');
  if (typeof queryNative !== 'function') throw new TypeError('queryNative is required');
  const byteBudget = Math.max(0, Math.min(DEFAULT_MAX_BYTES, Number(maxBytes) || 0));
  const attached = new Map();
  let disposed = false;
  let bytesWritten = 0;
  let writingDisabled = byteBudget === 0;
  let timer = null;

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    bytesWritten = Math.max(0, fs.statSync(filePath).size || 0);
  } catch (error) {
    if (error.code !== 'ENOENT') writingDisabled = true;
  }
  if (bytesWritten >= byteBudget) writingDisabled = true;

  function stopSampling() {
    if (timer === null) return;
    try { clearInterval(timer); } catch {}
    timer = null;
  }

  function clockMs() {
    const value = now();
    const result = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(result) ? result : Date.now();
  }

  function timestamp() {
    return new Date(clockMs()).toISOString();
  }

  function stateSignature(state) {
    const { electronSampledAt, nativeRequestedAt, nativeCompletedAt, ...stable } = state;
    return JSON.stringify(stable);
  }

  function write(record) {
    if (writingDisabled || disposed) return;
    try {
      const line = `${JSON.stringify({ timestamp: timestamp(), ...record })}\n`;
      const lineBytes = Buffer.byteLength(line, 'utf8');
      if (bytesWritten + lineBytes > byteBudget) {
        writingDisabled = true;
        stopSampling();
        return;
      }
      fs.appendFileSync(filePath, line, 'utf8');
      bytesWritten += lineBytes;
      if (bytesWritten >= byteBudget) {
        writingDisabled = true;
        stopSampling();
      }
    } catch {
      writingDisabled = true;
      stopSampling();
    }
  }

  function readElectronState(window) {
    const result = {};
    for (const [key, method] of [
      ['enabled', 'isEnabled'], ['visible', 'isVisible'], ['focused', 'isFocused'],
      ['minimized', 'isMinimized'], ['alwaysOnTop', 'isAlwaysOnTop'], ['focusable', 'isFocusable'],
    ]) {
      try { result[key] = typeof window[method] === 'function' ? Boolean(window[method]()) : null; }
      catch { result[key] = null; }
    }
    return result;
  }

  function readHandle(window) {
    try {
      const handle = window.getNativeWindowHandle();
      if (!handle || typeof handle.readBigUInt64LE !== 'function') return { value: null, error: 'native handle unavailable' };
      const value = handle.readBigUInt64LE().toString();
      return value === '0' ? { value: null, error: 'native handle is zero' } : { value, error: null };
    } catch (error) {
      return { value: null, error: error?.message || 'native handle query failed' };
    }
  }

  function readDesiredTopmost(entry) {
    try {
      return typeof entry.getDesiredTopmost === 'function' ? Boolean(entry.getDesiredTopmost()) : null;
    } catch {
      return null;
    }
  }

  function makeSnapshot(entry) {
    const { window } = entry;
    const handle = readHandle(window);
    return {
      windowId: entry.id,
      desiredTopmost: readDesiredTopmost(entry),
      electron: { handle: handle.value, ...readElectronState(window) },
      handleError: handle.error,
    };
  }

  function requestSample(entry) {
    if (disposed || entry.closed || writingDisabled) return;
    try {
      if (entry.window.isDestroyed()) return;
    } catch {
      return;
    }
    if (entry.inFlight) {
      entry.sampleQueued = true;
      return;
    }
    entry.inFlight = true;
    const snapshot = makeSnapshot(entry);
    snapshot.electronSampledAt = timestamp();
    snapshot.nativeRequestedAt = snapshot.electron.handle ? timestamp() : null;
    const query = snapshot.electron.handle
      ? Promise.resolve().then(() => queryNative(snapshot.electron.handle))
      : Promise.resolve(null);
    query.then(native => {
      if (entry.closed || disposed) return;
      snapshot.nativeCompletedAt = snapshot.nativeRequestedAt ? timestamp() : null;
      const nativeState = native && typeof native === 'object'
        ? native
        : { status: 'unknown', error: snapshot.handleError || 'native state unavailable' };
      entry.lastNative = nativeState;
      entry.lastNativeSampledAt = snapshot.nativeCompletedAt;
      const state = { ...snapshot, native: nativeState };
      const signature = stateSignature(state);
      const currentTime = clockMs();
      const changed = signature !== entry.lastState;
      const heartbeatDue = currentTime - entry.lastHeartbeat >= HEARTBEAT_INTERVAL_MS;
      if (changed || heartbeatDue || entry.firstSample) {
        write({ type: 'state', trigger: entry.firstSample ? 'attach' : 'sample', ...state });
        entry.lastState = signature;
        entry.lastHeartbeat = currentTime;
        entry.firstSample = false;
      }
    }, error => {
      if (entry.closed || disposed) return;
      snapshot.nativeCompletedAt = snapshot.nativeRequestedAt ? timestamp() : null;
      const nativeState = { status: 'error', error: error?.message || 'native query failed' };
      entry.lastNative = nativeState;
      entry.lastNativeSampledAt = snapshot.nativeCompletedAt;
      const state = { ...snapshot, native: nativeState };
      const signature = stateSignature(state);
      const currentTime = clockMs();
      if (signature !== entry.lastState || currentTime - entry.lastHeartbeat >= HEARTBEAT_INTERVAL_MS || entry.firstSample) {
        write({ type: 'state', trigger: entry.firstSample ? 'attach' : 'sample', ...state });
        entry.lastState = signature;
        entry.lastHeartbeat = currentTime;
        entry.firstSample = false;
      }
    }).catch(() => {}).finally(() => {
      entry.inFlight = false;
      if (entry.sampleQueued && !entry.closed && !disposed && !writingDisabled) {
        entry.sampleQueued = false;
        requestSample(entry);
      }
    });
  }

  function removeWindow(entry) {
    if (entry.closed) return;
    entry.closed = true;
    for (const [event, handler] of entry.handlers) {
      try {
        if (typeof entry.window.removeListener === 'function') entry.window.removeListener(event, handler);
        else if (typeof entry.window.off === 'function') entry.window.off(event, handler);
      } catch {}
    }
    attached.delete(entry.id);
  }

  try {
    timer = setInterval(() => {
      if (writingDisabled || disposed) return stopSampling();
      for (const entry of attached.values()) requestSample(entry);
    }, SAMPLE_INTERVAL_MS);
  } catch {
    writingDisabled = true;
  }

  return {
    attach(id, window, getDesiredTopmost) {
      if (disposed || typeof id !== 'string' || id.length === 0 || !window || typeof window.on !== 'function') return;
      if (attached.has(id)) removeWindow(attached.get(id));
      const entry = {
        id, window, getDesiredTopmost, handlers: new Map(), inFlight: false, sampleQueued: false,
        firstSample: true, lastNative: { status: 'unknown', error: 'not sampled' }, lastNativeSampledAt: null, lastState: null,
        lastHeartbeat: clockMs(), closed: false,
      };
      for (const event of WINDOW_EVENTS) {
        const handler = () => {
          if (entry.closed || disposed) return;
          write({
            type: 'event', event, electronSampledAt: timestamp(), ...makeSnapshot(entry),
            previousNative: entry.lastNative, previousNativeSampledAt: entry.lastNativeSampledAt,
          });
          requestSample(entry);
        };
        entry.handlers.set(event, handler);
        try { window.on(event, handler); } catch { removeWindow(entry); return; }
      }
      const closedHandler = () => removeWindow(entry);
      entry.handlers.set('closed', closedHandler);
      try { window.on('closed', closedHandler); } catch { removeWindow(entry); return; }
      attached.set(id, entry);
      requestSample(entry);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopSampling();
      for (const entry of [...attached.values()]) removeWindow(entry);
    },
  };
}

module.exports = { createWindowStateTrace };
