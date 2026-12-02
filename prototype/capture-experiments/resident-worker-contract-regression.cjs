'use strict';

const assert = require('node:assert/strict');
const {
  MAX_JSON_HEADER_BYTES,
  abortTransport,
  closeTransport,
  consumeTransport,
  createTransport,
} = require('./resident-worker-contract.cjs');

function feed(transport, pending, text, delivered, failures) {
  consumeTransport(transport, Buffer.from(text), {
    pending,
    deliver: (result, owner) => delivered.push({ result, owner }),
    onProtocolFailure: message => failures.push({ owner: transport.owner, message }),
  });
}

const native = createTransport('native');
const dxgi = createTransport('dxgi');
const pending = new Map([
  [1, { owner: 'native', op: 'monitors', expectedBytes: null }],
  [2, { owner: 'dxgi', op: 'capture', expectedBytes: 4 }],
]);
const delivered = [];
const failures = [];

feed(native, pending, '{"id":2,"kind":"binary","byteLength":4}\n', delivered, failures);
assert.equal(native.closed, true, 'cross-owner response must close only its source transport');
assert.equal(dxgi.closed, false, 'cross-owner response must not close the other transport');
assert.equal(pending.has(2), true, 'cross-owner response must not consume the other owner request');
assert.equal(failures.length, 1);

const wrongKind = createTransport('dxgi');
const wrongKindPending = new Map([[3, { owner: 'dxgi', op: 'init', expectedBytes: null }]]);
feed(wrongKind, wrongKindPending, '{"id":3,"kind":"binary","byteLength":0}\n', delivered, failures);
assert.equal(wrongKind.closed, true, 'binary response for init must be rejected');

const valid = createTransport('dxgi');
const validPending = new Map([[4, { owner: 'dxgi', op: 'capture', expectedBytes: 4 }]]);
const validDelivered = [];
const validFailures = [];
feed(valid, validPending, '{"id":4,"kind":"binary","byteLength":4,"fresh":true}\n\x01', validDelivered, validFailures);
assert.equal(validDelivered.length, 0, 'partial binary payload must remain pending');
feed(valid, validPending, '\x02\x03\x04', validDelivered, validFailures);
assert.equal(validFailures.length, 0);
assert.equal(validDelivered.length, 1);
assert.deepEqual([...validDelivered[0].result.bytes], [1, 2, 3, 4]);
assert.equal(validDelivered[0].owner, 'dxgi');

const missingFresh = createTransport('dxgi');
const missingFreshPending = new Map([[7, { owner: 'dxgi', op: 'capture', expectedBytes: 0 }]]);
const missingFreshFailures = [];
feed(missingFresh, missingFreshPending, '{"id":7,"kind":"binary","byteLength":0}\n', [], missingFreshFailures);
assert.equal(missingFresh.closed, true, 'DXGI capture must include a boolean fresh flag');
assert.equal(missingFreshFailures.length, 1);

const badInit = createTransport('dxgi');
const badInitPending = new Map([[6, {
  owner: 'dxgi', op: 'init', expectedBytes: null,
  request: { x: 10, y: 20, width: 32, height: 24 },
}]]);
const badInitFailures = [];
feed(badInit, badInitPending, JSON.stringify({
  id: 6, status: 'ready', backend: 'dxgi', dpiAwareness: 'per-monitor-v2', dpiScope: 'thread',
  physicalSizeVerified: true, physicalOutputs: [{ stagingWidth: 32, stagingHeight: 24 }],
  requestedRegion: { left: 11, top: 20, right: 43, bottom: 44, width: 32, height: 24 },
}) + '\n', [], badInitFailures);
assert.equal(badInit.closed, true, 'DXGI init must reject geometry that differs from the request');
assert.equal(badInitFailures.length, 1);

const oversized = createTransport('native');
const oversizedFailures = [];
feed(oversized, new Map(), 'x'.repeat(MAX_JSON_HEADER_BYTES + 1), [], oversizedFailures);
assert.equal(oversized.closed, true, 'unterminated oversized header must be rejected');
assert.equal(oversizedFailures.length, 1);

const timeoutTransport = createTransport('dxgi');
timeoutTransport.buffer = Buffer.from('stale');
timeoutTransport.binary = { header: { id: 5 }, remaining: 3, chunks: [] };
assert.equal(closeTransport(timeoutTransport), true);
assert.equal(timeoutTransport.closed, true);
assert.equal(timeoutTransport.buffer.length, 0);
assert.equal(timeoutTransport.binary, null);
assert.equal(closeTransport(timeoutTransport), false, 'transport close must be idempotent');

const nativeTimeout = createTransport('native');
const ownerRejected = [];
let killCount = 0;
assert.equal(abortTransport(nativeTimeout, 'timeout', {
  rejectPending: (message, owner) => ownerRejected.push({ message, owner }),
  kill: () => { killCount++; },
}), true);
assert.deepEqual(ownerRejected, [{ message: 'timeout', owner: 'native' }]);
assert.equal(killCount, 1, 'owning process must be killed on timeout/protocol failure');
assert.equal(abortTransport(nativeTimeout, 'late failure', {
  rejectPending: () => { throw new Error('must not reject twice'); },
  kill: () => { throw new Error('must not kill twice'); },
}), false);

console.log(JSON.stringify({ status: 'ok', test: 'resident-worker-contract', pixelsPersisted: false }));
