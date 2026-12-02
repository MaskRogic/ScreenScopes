'use strict';

const assert = require('node:assert/strict');
const { WORKER_STATES, createDiagnosticSnapshot, createWorkerLifecycle, transitionWorker } = require('../worker-lifecycle.cjs');

let native = createWorkerLifecycle('native');
native = transitionWorker(native, { type: 'start' });
native = transitionWorker(native, { type: 'ready' });
native = transitionWorker(native, { type: 'request' });
assert.equal(native.status, WORKER_STATES.RUNNING);
assert.equal(native.requestCount, 1);
native = transitionWorker(native, { type: 'recovery', reason: 'device lost' });
assert.equal(native.status, WORKER_STATES.RECOVERY_REQUIRED);
native = transitionWorker(native, { type: 'error', error: 'protocol damaged' });
assert.equal(native.status, WORKER_STATES.ERROR);
assert.equal(native.failureCount, 1);

const dxgi = transitionWorker(createWorkerLifecycle('dxgi'), { type: 'exit', code: 3 });
assert.equal(dxgi.status, WORKER_STATES.EXITED);
const report = createDiagnosticSnapshot({ native, dxgi }, { backend: 'dxgi', generation: 4, source: 'screen' });
assert.equal(report.schemaVersion, 1);
assert.equal(report.pixelsPersisted, false);
assert.equal(report.originalReferencePixelsPersisted, false);
assert.equal(Object.prototype.hasOwnProperty.call(report, 'bytes'), false);
assert.deepEqual(report.workers.map(item => item.owner), ['native', 'dxgi']);
console.log(JSON.stringify({ status: 'ok', workers: report.workers }));
