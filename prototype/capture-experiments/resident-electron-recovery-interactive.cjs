'use strict';

const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const mainPath = path.join(root, 'prototype', 'main.cjs');
const reportPath = path.resolve(root, '.cache', 'verification', 'resident-electron-recovery-interactive.json');
const scenarioArg = process.argv.find(arg => arg.startsWith('--scenario='));
const scenario = scenarioArg ? scenarioArg.slice('--scenario='.length) : 'topology';
const displayIndexArg = process.argv.find(arg => arg.startsWith('--display-index='));
const parsedDisplayIndex = displayIndexArg ? Number(displayIndexArg.slice('--display-index='.length)) : 2;
const displayIndex = Number.isInteger(parsedDisplayIndex) && parsedDisplayIndex >= 0 ? parsedDisplayIndex : 2;
const durationArg = process.argv.find(arg => arg.startsWith('--duration='));
const parsedDuration = durationArg ? Number(durationArg.slice('--duration='.length)) : 120;
const durationSec = Number.isFinite(parsedDuration) ? Math.max(30, Math.min(600, parsedDuration)) : 120;
const defaultArgs = ['--backend=dxgi', '--recovery-interactive'];

function startLauncher() {
  process.env.electron_config_cache = path.resolve(root, '.cache', 'electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.argv.slice(2);
  const forwardedArgs = args.some(arg => arg === '--backend' || arg.startsWith('--backend=')) ? args : [...defaultArgs, ...args];
  const child = spawn(require('electron'), [__filename, ...forwardedArgs], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  });
  let output = '';
  const deadline = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      else child.kill('SIGTERM');
    }
  }, (durationSec + 45) * 1000);
  child.stdout.on('data', chunk => { const text = String(chunk); output += text; process.stdout.write(text); });
  child.stderr.on('data', chunk => process.stderr.write(String(chunk)));
  child.on('error', error => { clearTimeout(deadline); console.error(error); process.exitCode = 1; });
  child.on('exit', code => {
    clearTimeout(deadline);
    const matches = [...output.matchAll(/RESIDENT_ELECTRON_RECOVERY (\{.*\})/g)];
    let report = null;
    try { report = matches.length ? JSON.parse(matches.at(-1)[1]) : null; } catch { /* stdout remains diagnostic */ }
    process.exitCode = code === 0 && report?.passed === true ? 0 : 1;
  });
}

async function runElectronRecovery() {
  const { app, ipcMain, powerMonitor, screen } = require('electron');
  const childProcess = require('node:child_process');
  const realSpawn = childProcess.spawn;
  const children = new Set();
  const dxgiRequests = [];
  const frameAcks = [];
  const displayEvents = [];
  const powerEvents = [];
  const overlayWindows = [];
  let panel = null;
  let panelReadyResolve;
  let finished = false;
  let allowQuit = false;
  let deadlineTimer = null;
  let cursorDip = { x: 0, y: 0 };
  let initial = null;
  let recovery = null;

  childProcess.spawn = function wrappedSpawn(...args) {
    const child = realSpawn(...args);
    children.add(child);
    const command = String(args[0] || '').toLowerCase();
    if (command.includes('native-dxgi-worker.exe') && child.stdin) {
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (chunk, ...rest) => {
        try {
          const request = JSON.parse(String(chunk).trim());
          dxgiRequests.push({ op: request.op, width: request.width, height: request.height });
        } catch { /* count only complete JSON requests */ }
        return write(chunk, ...rest);
      };
    }
    return child;
  };

  const panelReady = new Promise(resolve => { panelReadyResolve = resolve; });
  app.on('browser-window-created', (_event, window) => {
    if (!panel) {
      panel = window;
      window.webContents.once('did-finish-load', () => panelReadyResolve(window));
      return;
    }
    const item = { window, ready: new Promise(resolve => window.webContents.once('did-finish-load', () => resolve(window))) };
    item.visible = new Promise(resolve => {
      const check = () => {
        if (window.isDestroyed()) return;
        if (window.isVisible()) return resolve(window);
        setTimeout(check, 10);
      };
      check();
    });
    overlayWindows.push(item);
  });
  app.on('will-quit', event => { if (finished && !allowQuit) event.preventDefault(); });
  ipcMain.on('frame-done', (_event, result) => { if (result && Number.isSafeInteger(result.count)) frameAcks.push({ count: result.count, invalid: result.invalid, generation: result.generation }); });

  function recordEvent(type, payload = {}) {
    const entry = { type, at: new Date().toISOString(), ...payload };
    if (type === 'suspend' || type === 'resume') powerEvents.push(entry); else displayEvents.push(entry);
  }
  function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
  async function waitFor(predicate, label, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try { const value = await predicate(); if (value) return value; } catch { /* loading or teardown */ }
      await delay(25);
    }
    throw new Error(`${label} timed out`);
  }
  async function readPanelState() {
    return panel.webContents.executeJavaScript(`(() => {
      const raw = document.getElementById('state-detail')?.textContent || '';
      let state = null; try { state = JSON.parse(raw); } catch {}
      return { state, message: document.getElementById('message')?.textContent || '', status: document.getElementById('run-status')?.textContent || '' };
    })()`);
  }
  function physicalRect(spec) {
    const start = screen.dipToScreenPoint(spec.startDip);
    const end = screen.dipToScreenPoint(spec.endDip);
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
  }
  function makeSelection(display) {
    const x = Math.round(display.bounds.x + Math.min(100, Math.max(0, display.bounds.width - 62)));
    const y = Math.round(display.bounds.y + Math.min(100, Math.max(0, display.bounds.height - 42)));
    const spec = { startDip: { x, y }, endDip: { x: x + 60, y: y + 40 }, physical: null };
    spec.physical = physicalRect(spec);
    return spec;
  }
  async function selectInjected(spec) {
    const existing = new Set(overlayWindows);
    await panel.webContents.executeJavaScript("window.scopes.command('select')");
    const fresh = await waitFor(() => {
      const items = overlayWindows.filter(item => !existing.has(item) && !item.window.isDestroyed());
      return items.length > displayIndex ? items : null;
    }, 'recovery overlay');
    await Promise.all(fresh.flatMap(item => [item.ready, item.visible]));
    const overlay = fresh[displayIndex];
    if (!overlay || overlay.window.isDestroyed() || !overlay.window.isVisible()) throw new Error('recovery target overlay unavailable');
    cursorDip = { ...spec.startDip };
    await overlay.window.webContents.executeJavaScript("window.scopes.selection('down')");
    cursorDip = { ...spec.endDip };
    await overlay.window.webContents.executeJavaScript("window.scopes.selection('up')");
    await waitFor(() => overlay.window.isDestroyed(), 'recovery overlay close');
  }
  async function finish(passed, error = null) {
    if (finished) return;
    finished = true;
    clearTimeout(deadlineTimer);
    const finalState = panel && !panel.isDestroyed() ? await readPanelState().catch(() => null) : null;
    const report = {
      status: passed ? 'ok' : 'failed', passed, scenario, displayIndex,
      initial, recovery, displayEvents, powerEvents,
      finalState, generation: finalState?.state?.generation ?? null,
      dxgiRequestCounts: dxgiRequests.reduce((counts, request) => { counts[request.op] = (counts[request.op] || 0) + 1; return counts; }, {}),
      frameAcks: frameAcks.slice(-8), pixelsPersisted: false,
      error: error ? String(error.message || error) : null,
    };
    try { fs.mkdirSync(path.dirname(reportPath), { recursive: true }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); } catch { /* stdout remains authoritative */ }
    process.stdout.write(`RESIDENT_ELECTRON_RECOVERY ${JSON.stringify(report)}\n`);
    allowQuit = true;
    try { app.quit(); } catch { /* cleanup */ }
    setTimeout(() => { try { app.exit(passed ? 0 : 1); } catch { process.exitCode = passed ? 0 : 1; } }, 100);
  }
  function eventObserved() {
    if (scenario === 'suspend') return powerEvents.some(event => event.type === 'suspend');
    if (scenario === 'dpi') return displayEvents.some(event => event.type === 'display-metrics-changed');
    return displayEvents.length > 0;
  }

  deadlineTimer = setTimeout(() => void finish(false, new Error(`waiting for ${scenario} event timed out`)), durationSec * 1000);
  try {
    require(mainPath);
    await app.whenReady();
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, () => recordEvent(event, { displayCount: screen.getAllDisplays().length }));
    if (powerMonitor?.on) {
      powerMonitor.on('suspend', () => recordEvent('suspend'));
      powerMonitor.on('resume', () => recordEvent('resume'));
    }
    if (!screen.getAllDisplays()[displayIndex]) throw new Error(`display index ${displayIndex} is unavailable`);
    screen.getCursorScreenPoint = () => screen.dipToScreenPoint(cursorDip);
    await panelReady;
    await waitFor(() => readPanelState().then(value => value.state?.source === 'bars' ? value : null), 'initial panel');
    const display = screen.getAllDisplays()[displayIndex];
    const spec = makeSelection(display);
    await selectInjected(spec);
    const selected = await waitFor(() => readPanelState().then(value => value.state?.source === 'screen' && value.state?.running ? value : null), 'initial screen selection');
    const firstAck = await waitFor(() => frameAcks.find(result => result.count === spec.physical.width * spec.physical.height && result.invalid === 0), 'initial recovery capture ACK');
    initial = { rect: selected.state.rect, generation: selected.state.generation, ack: firstAck, monitors: selected.state.monitors };
    displayEvents.length = 0;
    powerEvents.length = 0;
    process.stdout.write(`RECOVERY_INTERACTIVE_READY ${JSON.stringify({ scenario, displayIndex, rect: initial.rect, generation: initial.generation, instruction: scenario === 'topology' ? '请暂时断开或禁用目标显示器，等待暂停提示；随后恢复显示器。' : scenario === 'dpi' ? '请临时改变目标显示器 DPI，等待暂停提示；随后可恢复原值。' : '请让系统进入睡眠并唤醒，等待暂停提示。', durationSec })}\n`);
    await waitFor(() => eventObserved(), `${scenario} event`, durationSec * 1000);
    const pausedState = await waitFor(() => readPanelState().then(value => value.state?.running === false ? value : null), 'recovery pause state', 12000);
    if (scenario === 'suspend') {
      await waitFor(() => powerEvents.some(event => event.type === 'resume'), 'system resume event', durationSec * 1000);
      const resumedState = await waitFor(() => readPanelState().then(value => value.state?.running === false && /系统已恢复/.test(value.message) ? value : null), 'post-resume reselection state', 12000);
      recovery = { paused: { state: pausedState.state, message: pausedState.message }, resumed: { state: resumedState.state, message: resumedState.message }, generation: resumedState.state.generation, eventObserved: true };
    } else {
      recovery = { state: pausedState.state, message: pausedState.message, generation: pausedState.state.generation, eventObserved: true };
    }
    const recoveryState = scenario === 'suspend' ? recovery.resumed.state : recovery.state;
    const recoveryMessage = scenario === 'suspend' ? recovery.resumed.message : recovery.message;
    const passed = recoveryState.generation > initial.generation && /重新框选|系统挂起|系统已恢复|显示器配置发生变化/.test(recoveryMessage);
    await finish(passed, passed ? null : new Error('recovery state did not pause with a new generation and prompt'));
  } catch (error) {
    await finish(false, error);
  }
}

if (process.versions.electron) void runElectronRecovery().catch(error => { console.error(error); process.exitCode = 1; try { require('electron').app.exit(1); } catch { process.exit(1); } });
else startLauncher();
