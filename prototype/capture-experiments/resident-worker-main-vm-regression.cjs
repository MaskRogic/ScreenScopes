'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const mainPath = path.resolve(__dirname, '..', 'main.cjs');
const mainSource = fs.readFileSync(mainPath, 'utf8');

function loadMain() {
  const timers = new Map();
  let nextTimer = 1;
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      disableHardwareAcceleration() {},
      setPath() {},
      requestSingleInstanceLock: () => false,
      quit() {},
      on() {},
    },
    BrowserWindow: class {},
    ipcMain: { on() {}, handle() {} },
    screen: {},
    desktopCapturer: {},
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${mainSource}
module.exports.__residentTest = {
  callNative,
  consumeNative,
  consumeDxgi,
  protocolFailure,
  get transports() { return transports; },
  getPending: () => pending,
  getTimer: id => __timers.get(id),
  runTimer: id => {
    const timer = __timers.get(id);
    if (!timer) throw new Error('virtual timer not found');
    __timers.delete(id);
    timer.callback();
  },
  setNative(value) { native = value; },
  setDxgi(value) { dxgiNative = value; },
};`;
  const context = {
    Buffer,
    console,
    clearInterval,
    clearTimeout(id) { timers.delete(id); },
    performance,
    process: { ...process, argv: ['node', mainPath, '--backend=dxgi'] },
    require: localRequire,
    setInterval,
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
    __dirname: path.dirname(mainPath),
    __filename: mainPath,
    __timers: timers,
    module: moduleObject,
    exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  return { api: moduleObject.exports.__residentTest, timers };
}

function fakeProcess({ writeError = null } = {}) {
  return {
    killed: 0,
    stdin: {
      writable: true,
      writes: [],
      write(value, callback) {
        this.writes.push(value);
        if (callback) callback(writeError);
        return true;
      },
    },
    kill() { this.killed++; },
  };
}

function installProcesses(api, options = {}) {
  const native = fakeProcess(options.native);
  const dxgi = fakeProcess(options.dxgi);
  api.setNative(native);
  api.setDxgi(dxgi);
  return { native, dxgi };
}

function pendingEntry(api, owner) {
  const match = [...api.getPending()].find(([, entry]) => entry.owner === owner);
  assert.ok(match, `expected a pending ${owner} request`);
  return { id: match[0], entry: match[1] };
}

function monitorResponse(request) {
  return Buffer.from(`${JSON.stringify({ id: request.id, monitors: [] })}\n`);
}

async function testOwnerIsolation() {
  const { api } = loadMain();
  const { native, dxgi } = installProcesses(api);

  const capture = api.callNative('capture', { width: 1, height: 1 });
  const request = JSON.parse(dxgi.stdin.writes[0]);
  api.consumeNative(Buffer.from(JSON.stringify({ id: request.id, kind: 'binary', byteLength: 4, fresh: true }) + '\n'));
  assert.equal(native.killed, 1, 'wrong-owner response must kill only native');
  assert.equal(dxgi.killed, 0, 'wrong-owner response must not kill DXGI');
  assert.equal(api.transports.native.closed, true);
  assert.equal(api.transports.dxgi.closed, false);
  api.consumeDxgi(Buffer.concat([
    Buffer.from(JSON.stringify({ id: request.id, kind: 'binary', byteLength: 4, fresh: true }) + '\n'),
    Buffer.from([1, 2, 3, 4]),
  ]));
  const result = await capture;
  assert.deepEqual([...result.bytes], [1, 2, 3, 4]);
}

async function testDxgiTimeoutUsesCallNativeTimer() {
  const { api } = loadMain();
  const { native, dxgi } = installProcesses(api);

  const capture = api.callNative('capture', { width: 1, height: 1 });
  const nativePending = api.callNative('monitors');
  const dxgiPending = pendingEntry(api, 'dxgi');
  const timer = api.getTimer(dxgiPending.entry.timeout);
  assert.equal(timer.delay, 30000, 'callNative must create a 30000ms timeout');

  api.transports.dxgi.buffer = Buffer.from('stale-header');
  api.transports.dxgi.binary = { header: { id: dxgiPending.id }, remaining: 2, chunks: [Buffer.from([1])] };
  api.runTimer(dxgiPending.entry.timeout);

  await assert.rejects(capture, /捕获协议错误\(dxgi\): 请求超时 op=capture id=/);
  assert.equal(dxgi.killed, 1, 'DXGI timeout must kill the owning process');
  assert.equal(api.transports.dxgi.closed, true);
  assert.equal(api.transports.dxgi.buffer.length, 0, 'DXGI timeout must clear buffered bytes');
  assert.equal(api.transports.dxgi.binary, null, 'DXGI timeout must clear a partial binary frame');
  assert.equal([...api.getPending()].some(([, entry]) => entry.owner === 'dxgi'), false, 'DXGI pending must be rejected and cleared');
  assert.equal(api.getTimer(dxgiPending.entry.timeout), undefined, 'DXGI timeout handle must be cleared');
  assert.equal(native.killed, 0, 'DXGI timeout must not kill native');
  assert.equal(api.transports.native.closed, false, 'native transport must remain usable');

  const nativeRequest = JSON.parse(native.stdin.writes[0]);
  api.consumeNative(monitorResponse(nativeRequest));
  const nativeResult = await nativePending;
  assert.deepEqual(nativeResult.monitors, [], 'native pending request must still complete');
  assert.equal(api.transports.native.closed, false);
}

async function testDxgiPartialBinaryThenWorkerExit() {
  const { api } = loadMain();
  const { native, dxgi } = installProcesses(api);

  let delivered = false;
  const capture = api.callNative('capture', { width: 1, height: 1 });
  const outcome = capture.then(
    () => { delivered = true; return { status: 'fulfilled' }; },
    error => ({ status: 'rejected', error }),
  );
  const request = JSON.parse(dxgi.stdin.writes[0]);
  api.consumeDxgi(Buffer.concat([
    Buffer.from(JSON.stringify({ id: request.id, kind: 'binary', byteLength: 4, fresh: true }) + '\n'),
    Buffer.from([1, 2]),
  ]));
  assert.equal(api.transports.dxgi.binary.remaining, 2, 'partial payload must remain pending');
  assert.equal(pendingEntry(api, 'dxgi').id, request.id);
  api.transports.dxgi.buffer = Buffer.from('stale-tail');

  api.protocolFailure('dxgi', 'worker exited');
  const result = await outcome;
  assert.equal(result.status, 'rejected', 'worker exit must reject the DXGI pending request');
  assert.match(result.error.message, /捕获协议错误\(dxgi\): worker exited/);
  assert.equal(delivered, false, 'partial frame must never be delivered successfully');
  assert.equal(dxgi.killed, 1, 'worker exit must kill the owning DXGI process');
  assert.equal(api.transports.dxgi.closed, true);
  assert.equal(api.transports.dxgi.buffer.length, 0, 'worker exit must clear buffered bytes');
  assert.equal(api.transports.dxgi.binary, null, 'worker exit must clear partial binary state');
  assert.equal([...api.getPending()].some(([, entry]) => entry.owner === 'dxgi'), false, 'worker exit must clear DXGI pending state');
  assert.equal(native.killed, 0);
  assert.equal(api.transports.native.closed, false);
}

async function testDxgiStdinWriteCallbackFailure() {
  const { api } = loadMain();
  const { native, dxgi } = installProcesses(api, { dxgi: { writeError: new Error('pipe closed') } });

  api.transports.dxgi.buffer = Buffer.from('stale-header');
  api.transports.dxgi.binary = { header: { id: 1 }, remaining: 1, chunks: [] };
  const capture = api.callNative('capture', { width: 1, height: 1 });
  const result = await capture.then(
    () => ({ status: 'fulfilled' }),
    error => ({ status: 'rejected', error }),
  );
  assert.equal(result.status, 'rejected', 'stdin callback error must reject the DXGI request');
  assert.match(result.error.message, /捕获协议错误\(dxgi\): 捕获进程输入失败: pipe closed/);
  assert.equal(dxgi.killed, 1, 'stdin callback error must kill only the DXGI process');
  assert.equal(api.transports.dxgi.closed, true);
  assert.equal(api.transports.dxgi.buffer.length, 0, 'stdin callback error must clear buffered bytes');
  assert.equal(api.transports.dxgi.binary, null, 'stdin callback error must clear binary state');
  assert.equal([...api.getPending()].some(([, entry]) => entry.owner === 'dxgi'), false, 'stdin callback error must clear DXGI pending state');
  assert.equal(native.killed, 0);
  assert.equal(api.transports.native.closed, false);

  const nativePending = api.callNative('monitors');
  const nativeRequest = JSON.parse(native.stdin.writes[0]);
  api.consumeNative(monitorResponse(nativeRequest));
  const nativeResult = await nativePending;
  assert.deepEqual(nativeResult.monitors, [], 'native requests must remain independent after DXGI write failure');
}

async function main() {
  await testOwnerIsolation();
  await testDxgiTimeoutUsesCallNativeTimer();
  await testDxgiPartialBinaryThenWorkerExit();
  await testDxgiStdinWriteCallbackFailure();
  console.log(JSON.stringify({
    status: 'ok',
    test: 'resident-worker-main-vm',
    scenarios: ['owner-isolation', 'dxgi-timeout', 'dxgi-partial-worker-exit', 'dxgi-stdin-write-error'],
    pixelsPersisted: false,
  }));
}

const watchdog = setTimeout(() => {
  console.error(new Error('resident-worker-main-vm watchdog timed out'));
  process.exit(1);
}, 5000);
main().then(
  () => clearTimeout(watchdog),
  error => { clearTimeout(watchdog); console.error(error); process.exitCode = 1; },
);
