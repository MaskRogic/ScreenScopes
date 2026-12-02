'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { isDxgiRecoveryError } = require('./resident-worker-contract.cjs');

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
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => null },
    desktopCapturer: {},
  };
  const moduleObject = { exports: {} };
  const localRequire = id => {
    if (id === 'electron') return electron;
    if (id.startsWith('.')) return require(path.resolve(path.dirname(mainPath), id));
    return require(id);
  };
  const source = `${mainSource}
module.exports.__residentRecoveryTest = {
  callNative,
  consumeDxgi,
  beginDxgiInit,
  handleDxgiRecovery,
  handleDisplayTopologyChange,
  handlePowerSuspend,
  handlePowerResume,
  get generation() { return generation; },
  get state() { return state; },
  get dxgiState() { return { initializedRect: dxgiInitializedRect, recoveryRequired: dxgiRecoveryRequired, screenRecoveryRequired, systemSuspended }; },
  setDxgiProcess(value) { dxgiNative = value; },
  setDxgiState({ rect, running = true, recoveryRequired = false, initializedRect = rect }) {
    state.source = 'screen';
    state.rect = rect;
    state.running = running;
    dxgiInitializedRect = initializedRect ? { ...initializedRect } : null;
    dxgiRecoveryRequired = recoveryRequired;
    screenRecoveryRequired = false;
    systemSuspended = false;
  },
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
    module: moduleObject,
    exports: moduleObject.exports,
  };
  vm.runInNewContext(source, context, { filename: mainPath });
  return moduleObject.exports.__residentRecoveryTest;
}

function fakeProcess() {
  return {
    stdin: {
      writable: true,
      writes: [],
      write(value, callback) {
        this.writes.push(value);
        if (callback) callback();
        return true;
      },
    },
    kill() {},
  };
}

function recoveryResponse(request, rect) {
  return Buffer.from(`${JSON.stringify({
    id: request.id,
    status: 'ready',
    backend: 'dxgi',
    dpiAwareness: 'per-monitor-v2',
    dpiScope: 'thread',
    coordinateSpace: 'physical-desktop-pixels',
    requestedRegion: {
      left: rect.x,
      top: rect.y,
      right: rect.x + rect.width,
      bottom: rect.y + rect.height,
      width: rect.width,
      height: rect.height,
    },
    outputs: 1,
    physicalOutputs: [{ deviceName: '\\\\.\\DISPLAY1' }],
    physicalSizeVerified: true,
  })}\n`);
}

async function testAccessLostInvalidatesSessionAndRequiresReselection() {
  const api = loadMain();
  const process = fakeProcess();
  const rect = { x: -10, y: 20, width: 1, height: 1 };
  api.setDxgiProcess(process);
  api.setDxgiState({ rect });

  const capture = api.callNative('capture', { width: 1, height: 1 });
  const request = JSON.parse(process.stdin.writes[0]);
  api.consumeDxgi(Buffer.from(`${JSON.stringify({
    id: request.id,
    error: 'DXGI output state lost; re-enumeration required',
    code: 'DXGI_ACCESS_LOST',
    recoverable: true,
    action: 'reinitialize',
  })}\n`));
  const error = await capture.then(() => null, value => value);
  assert.equal(error.code, 'DXGI_ACCESS_LOST');
  assert.equal(isDxgiRecoveryError(error), true);
  assert.equal(api.handleDxgiRecovery(error, api.generation), true);
  assert.equal(api.dxgiState.initializedRect, null, 'access lost must invalidate the cached init');
  assert.equal(api.dxgiState.recoveryRequired, true, 'access lost must require an explicit reselection');
  assert.equal(api.state.running, false, 'access lost must pause sampling');
  assert.match(api.state.message, /重新框选/);

  api.setDxgiState({ rect, running: true, recoveryRequired: false, initializedRect: null });
  const init = api.beginDxgiInit(rect, api.generation);
  const initRequest = JSON.parse(process.stdin.writes.at(-1));
  assert.equal(initRequest.op, 'init', 'reselection must issue a fresh init even for the same rectangle');
  api.consumeDxgi(recoveryResponse(initRequest, rect));
  await init;
  assert.equal(JSON.stringify(api.dxgiState.initializedRect), JSON.stringify(rect));
}

function testDisplayChangeInvalidatesSession() {
  const api = loadMain();
  const rect = { x: 0, y: 0, width: 2, height: 2 };
  api.setDxgiState({ rect });
  const before = api.generation;
  api.handleDisplayTopologyChange();
  assert.equal(api.dxgiState.initializedRect, null, 'display change must invalidate cached init');
  assert.equal(api.dxgiState.recoveryRequired, true, 'display change must require reselection');
  assert.equal(api.state.running, false);
  assert.equal(api.generation, before + 1);
  assert.match(api.state.message, /显示器配置发生变化/);
}

function testDisplayChangeDoesNotAffectStaticSources() {
  for (const source of ['bars', 'image']) {
    const api = loadMain();
    const beforeGeneration = api.generation;
    const beforeMessage = api.state.message;
    api.state.source = source;
    api.state.running = true;
    api.handleDisplayTopologyChange();
    assert.equal(api.state.running, true, `${source} source must keep running`);
    assert.equal(api.state.message, beforeMessage, `${source} source message must remain unchanged`);
    assert.equal(api.generation, beforeGeneration, `${source} source generation must not change`);
    assert.equal(api.dxgiState.recoveryRequired, false, `${source} source must not set DXGI recovery state`);
  }
}

function testSuspendResumeRequiresScreenReselection() {
  const api = loadMain();
  const rect = { x: -20, y: 10, width: 4, height: 4 };
  api.setDxgiState({ rect });
  const beforeSuspend = api.generation;
  api.handlePowerSuspend();
  assert.equal(api.state.running, false);
  assert.equal(api.dxgiState.initializedRect, null, 'suspend must clear DXGI init state');
  assert.equal(api.dxgiState.recoveryRequired, true);
  assert.equal(api.dxgiState.screenRecoveryRequired, true);
  assert.equal(api.dxgiState.systemSuspended, true);
  assert.equal(api.generation, beforeSuspend + 1);
  assert.match(api.state.message, /系统挂起/);

  api.handlePowerResume();
  assert.equal(api.state.running, false, 'resume must not auto-resume screen sampling');
  assert.equal(api.dxgiState.screenRecoveryRequired, true, 'resume must still require reselection');
  assert.equal(api.dxgiState.systemSuspended, false);
  assert.equal(api.generation, beforeSuspend + 2);
  assert.match(api.state.message, /系统已恢复/);

  for (const source of ['bars', 'image']) {
    const staticApi = loadMain();
    const message = staticApi.state.message;
    const generation = staticApi.generation;
    staticApi.state.source = source;
    staticApi.state.running = true;
    staticApi.handlePowerSuspend();
    staticApi.handlePowerResume();
    assert.equal(staticApi.state.running, true, `${source} source must ignore suspend/resume`);
    assert.equal(staticApi.state.message, message, `${source} source message must remain unchanged`);
    assert.equal(staticApi.generation, generation, `${source} source generation must not change`);
    assert.equal(staticApi.dxgiState.screenRecoveryRequired, false);
    assert.equal(staticApi.dxgiState.systemSuspended, false);
  }
}

async function testDisplayChangeInvalidatesPendingInit() {
  const api = loadMain();
  const process = fakeProcess();
  const rect = { x: 0, y: 0, width: 2, height: 2 };
  api.setDxgiProcess(process);
  api.setDxgiState({ rect, running: true, recoveryRequired: false, initializedRect: null });

  const first = api.beginDxgiInit(rect, api.generation);
  const firstRequest = JSON.parse(process.stdin.writes[0]);
  api.handleDisplayTopologyChange();
  api.setDxgiState({ rect, running: true, recoveryRequired: false, initializedRect: null });
  const second = api.beginDxgiInit(rect, api.generation);
  const secondRequest = JSON.parse(process.stdin.writes[1]);
  assert.equal(secondRequest.op, 'init', 'topology change must not reuse an old pending init');

  api.consumeDxgi(recoveryResponse(firstRequest, rect));
  api.consumeDxgi(recoveryResponse(secondRequest, rect));
  await Promise.all([first, second]);
  assert.equal(JSON.stringify(api.dxgiState.initializedRect), JSON.stringify(rect));
}

function testRecoveryCodeClassification() {
  for (const code of ['DXGI_ACCESS_LOST', 'DXGI_DEVICE_REMOVED', 'DXGI_DEVICE_RESET', 'DXGI_DEVICE_HUNG']) {
    assert.equal(isDxgiRecoveryError({ code }), true, code);
  }
  assert.equal(isDxgiRecoveryError({ code: 'PROTOCOL_ERROR' }), false);
  assert.equal(isDxgiRecoveryError(new Error('unclassified')), false);
}

async function main() {
  testRecoveryCodeClassification();
  await testAccessLostInvalidatesSessionAndRequiresReselection();
  testDisplayChangeInvalidatesSession();
  testDisplayChangeDoesNotAffectStaticSources();
  testSuspendResumeRequiresScreenReselection();
  await testDisplayChangeInvalidatesPendingInit();
  console.log(JSON.stringify({
    status: 'ok',
    test: 'resident-recovery-state',
    scenarios: ['access-lost', 'same-rectangle-reinit', 'display-topology-change', 'display-change-pending-init', 'static-source-display-change', 'suspend-resume-reselection', 'device-error-classification'],
    windowsCreated: false,
    osInputUsed: false,
    pixelsPersisted: false,
  }));
}

const watchdog = setTimeout(() => {
  console.error(new Error('resident-recovery-state watchdog timed out'));
  process.exit(1);
}, 5000);
main().then(
  () => clearTimeout(watchdog),
  error => { clearTimeout(watchdog); console.error(error); process.exitCode = 1; },
);
