'use strict';

const WORKER_STATES = Object.freeze({
  STARTING: 'starting',
  READY: 'ready',
  RUNNING: 'running',
  RECOVERY_REQUIRED: 'recovery-required',
  ERROR: 'error',
  EXITED: 'exited',
  STOPPED: 'stopped',
});

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }

function createWorkerLifecycle(owner) {
  if (typeof owner !== 'string' || !owner) throw new Error('worker owner 无效');
  return { schemaVersion: 1, owner, status: WORKER_STATES.STARTING, lastEvent: 'create', error: null, requestCount: 0, failureCount: 0 };
}

function transitionWorker(previous, event) {
  if (!previous || previous.schemaVersion !== 1 || typeof previous.owner !== 'string') throw new Error('worker 状态无效');
  if (!event || typeof event.type !== 'string') throw new Error('worker 事件无效');
  const next = clone(previous);
  next.lastEvent = event.type;
  if (event.type === 'request') next.requestCount += 1;
  if (event.type === 'error' || event.type === 'protocol-error') {
    next.status = WORKER_STATES.ERROR;
    next.error = String(event.error || event.message || 'worker error');
    next.failureCount += 1;
  } else if (event.type === 'recovery') {
    next.status = WORKER_STATES.RECOVERY_REQUIRED;
    next.error = String(event.reason || 'recovery required');
  } else if (event.type === 'exit') {
    next.status = WORKER_STATES.EXITED;
    next.error = event.code ? `exit code ${event.code}` : null;
  } else if (event.type === 'stop') {
    next.status = WORKER_STATES.STOPPED;
  } else if (event.type === 'ready') {
    next.status = WORKER_STATES.READY;
    next.error = null;
  } else if (event.type === 'request' || event.type === 'response') {
    next.status = WORKER_STATES.RUNNING;
    if (event.type === 'response') next.error = null;
  } else if (event.type === 'start') {
    next.status = WORKER_STATES.STARTING;
    next.error = null;
  } else {
    throw new Error(`未知 worker 事件: ${event.type}`);
  }
  return next;
}

function createDiagnosticSnapshot(workers, context = {}) {
  const entries = Object.values(workers || {}).map(item => ({
    schemaVersion: 1,
    owner: item.owner,
    status: item.status,
    lastEvent: item.lastEvent,
    error: item.error || null,
    requestCount: item.requestCount,
    failureCount: item.failureCount,
  }));
  return {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    backend: typeof context.backend === 'string' ? context.backend : null,
    generation: Number.isSafeInteger(context.generation) ? context.generation : null,
    source: typeof context.source === 'string' ? context.source : null,
    workers: entries,
    pixelsPersisted: false,
    originalReferencePixelsPersisted: false,
  };
}

module.exports = { WORKER_STATES, createDiagnosticSnapshot, createWorkerLifecycle, transitionWorker };
