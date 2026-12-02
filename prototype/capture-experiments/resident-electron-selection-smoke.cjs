/*
 * WARNING: The default is live: it opens the real Electron panel/selection
 * overlays and DXGI reads current desktop pixels for two small regions. Only
 * geometry/state/counts are reported; raw pixels stay in memory. Default
 * selection coordinates are injected in Electron—no OS cursor/input is sent.
 * `--os-input` instead foregrounds the overlay, moves the real cursor and
 * injects mouse/Escape input (first selection spans the display); cursor
 * restoration is best-effort and focus is not restored. No `--self-check`.
 */
'use strict';

const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const mainPath = path.join(root, 'prototype', 'main.cjs');
const defaultArgs = ['--backend=dxgi'];
const osInput = process.argv.includes('--os-input');
const displayIndexArg = process.argv.find(arg => arg.startsWith('--display-index='));
const parsedDisplayIndex = displayIndexArg ? Number(displayIndexArg.slice('--display-index='.length)) : 0;
const displayIndex = Number.isInteger(parsedDisplayIndex) && parsedDisplayIndex >= 0 ? parsedDisplayIndex : 0;

function startLauncher() {
  process.env.electron_config_cache = path.resolve(root, '.cache', 'electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.argv.slice(2);
  const hasBackend = args.some(arg => arg === '--backend' || arg.startsWith('--backend='));
  const forwardedArgs = hasBackend ? args : [...defaultArgs, ...args];
  const child = spawn(require('electron'), [__filename, ...forwardedArgs], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  });
  let output = '';
  let timedOut = false;
  const killTree = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
    else child.kill('SIGTERM');
  };
  child.stdout.on('data', chunk => {
    const text = String(chunk);
    output += text;
    process.stdout.write(text);
  });
  child.stderr.on('data', chunk => process.stderr.write(String(chunk)));
  const deadline = setTimeout(() => {
    timedOut = true;
    killTree();
  }, 34000);
  child.on('error', error => {
    clearTimeout(deadline);
    console.error(error);
    process.exitCode = 1;
  });
  child.on('exit', code => {
    clearTimeout(deadline);
    const reports = [...output.matchAll(/RESIDENT_ELECTRON_SELECTION_SMOKE (\{.*\})/g)];
    let report = null;
    try { report = reports.length ? JSON.parse(reports.at(-1)[1]) : null; } catch { /* child output is diagnostic only */ }
    process.exitCode = !timedOut && code === 0 && report?.passed === true && report?.childrenExited === true ? 0 : 1;
  });
}

async function runElectronSelectionSmoke() {
  const { app, ipcMain, screen } = require('electron');
  const childProcess = require('node:child_process');
  const realSpawn = childProcess.spawn;
  const children = new Set();
  const dxgiRequests = [];
  const captureRequests = [];
  const frameAcks = [];
  let dxgiChild = null;
  let workerExited = false;
  let panel = null;
  let panelReadyResolve;
  let killArmed = false;
  let killIssued = false;
  let finished = false;
  let allowQuit = false;
  let deadlineTimer = null;
  let firstAck = null;
  let secondAck = null;
  let runningBeforeKill = null;
  let failureState = null;
  let lastPanelState = null;
  const overlayWindows = [];
  const selectionWaiters = [];
  const panelReady = new Promise(resolve => { panelReadyResolve = resolve; });
  let cursorDip = { x: 0, y: 0 };
  let pausedCaptureBaseline = null;
  let pausedCaptureCount = null;
  let cancelSelection = null;
  let pausedMinimize = null;
  let runningMinimize = null;
  const osInputTraces = [];

  childProcess.spawn = function wrappedSpawn(...args) {
    const child = realSpawn(...args);
    children.add(child);
    child.once('exit', () => {
      if (child === dxgiChild) workerExited = true;
    });
    const command = String(args[0] || '').toLowerCase();
    if (command.includes('native-dxgi-worker.exe')) {
      dxgiChild = child;
      if (child.stdin) {
        const write = child.stdin.write.bind(child.stdin);
        child.stdin.write = (chunk, ...rest) => {
          let request = null;
          try {
            request = JSON.parse(String(chunk).trim());
            dxgiRequests.push(request);
            if (request.op === 'capture') captureRequests.push(request);
          } catch { /* only count complete JSON request writes */ }
          const result = write(chunk, ...rest);
          if (request?.op === 'capture' && killArmed && !killIssued) {
            killIssued = true;
            try { child.kill(); } catch { /* cleanup below still waits for exit */ }
          }
          return result;
        };
      }
    }
    return child;
  };

  app.on('browser-window-created', (_event, window) => {
    if (!panel) {
      panel = window;
      window.webContents.once('did-finish-load', () => panelReadyResolve(window));
      return;
    }
    const ready = new Promise(resolve => window.webContents.once('did-finish-load', () => resolve(window)));
    const visible = new Promise((resolve, reject) => {
      const check = () => {
        if (window.isDestroyed()) return reject(new Error('overlay destroyed before positioning completed'));
        if (window.isVisible()) return resolve(window);
        setTimeout(check, 10);
      };
      check();
    });
    overlayWindows.push({ window, ready, visible });
  });
  app.on('will-quit', event => {
    if (finished && !allowQuit) event.preventDefault();
  });
  ipcMain.on('selection', (event, action) => {
    for (let index = selectionWaiters.length - 1; index >= 0; index--) {
      const waiter = selectionWaiters[index];
      if (waiter.sender !== event.sender || waiter.action !== action) continue;
      selectionWaiters.splice(index, 1);
      setImmediate(waiter.resolve);
      break;
    }
  });
  ipcMain.on('frame-done', (_event, result) => {
    if (result && Number.isSafeInteger(result.count)) frameAcks.push(result);
  });

  function allChildrenExited() {
    return [...children].every(child => child.exitCode !== null || child.signalCode !== null);
  }

  function waitForChildren(timeoutMs) {
    if (allChildrenExited()) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(allChildrenExited()), timeoutMs);
      const check = () => {
        if (!allChildrenExited()) return;
        clearTimeout(timer);
        resolve(true);
      };
      for (const child of children) child.once('exit', check);
    });
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function runOsInput(spec, action, targetWindow) {
    const start = screen.dipToScreenPoint(spec.startDip);
    const end = screen.dipToScreenPoint(spec.endDip);
    const nativeHandle = targetWindow.getNativeWindowHandle();
    const targetHwnd = nativeHandle.length >= 8
      ? nativeHandle.readBigUInt64LE().toString()
      : nativeHandle.readUInt32LE().toString();
    const trace = { action, start, end, targetHwnd };
    osInputTraces.push(trace);
    const cancel = action === 'cancel';
    const tail = cancel
      ? '[ScreenScopesInput]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)\n  [ScreenScopesInput]::keybd_event(0x1B, 0, 0x0002, [UIntPtr]::Zero)'
      : '[ScreenScopesInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)';
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ScreenScopesInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT {
    public uint type; public MOUSEINPUT mi;
  }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  public static uint SendMouse(uint flags) {
    var input = new INPUT { type = 0, mi = new MOUSEINPUT { dwFlags = flags } };
    return SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
}
'@
$old = New-Object ScreenScopesInput+POINT
[ScreenScopesInput]::GetCursorPos([ref]$old) | Out-Null
try {
  $target = [IntPtr]${targetHwnd}
  $bring = [ScreenScopesInput]::BringWindowToTop($target)
  $foreground = [ScreenScopesInput]::SetForegroundWindow($target)
  Start-Sleep -Milliseconds 120
  [ScreenScopesInput]::SetCursorPos(${start.x}, ${start.y}) | Out-Null
  Start-Sleep -Milliseconds 120
  $down = [ScreenScopesInput]::SendMouse(0x0002)
  Start-Sleep -Milliseconds 80
  [ScreenScopesInput]::SetCursorPos(${end.x}, ${end.y}) | Out-Null
  Start-Sleep -Milliseconds 120
  if (${cancel ? '$true' : '$false'}) {
    [ScreenScopesInput]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
    [ScreenScopesInput]::keybd_event(0x1B, 0, 0x0002, [UIntPtr]::Zero)
  } else {
    $up = [ScreenScopesInput]::SendMouse(0x0004)
  }
  Start-Sleep -Milliseconds 80
  $actual = New-Object ScreenScopesInput+POINT
  [ScreenScopesInput]::GetCursorPos([ref]$actual) | Out-Null
  [pscustomobject]@{ x = $actual.X; y = $actual.Y; oldX = $old.X; oldY = $old.Y; bring = [bool]$bring; foreground = [bool]$foreground; foregroundHwnd = ([ScreenScopesInput]::GetForegroundWindow()).ToInt64(); down = [int]$down; up = [int]$up } | ConvertTo-Json -Compress
} catch {
  [ScreenScopesInput]::SetCursorPos($old.X, $old.Y) | Out-Null
  throw
}
`;
    return new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true }, (error, stdout, stderr) => {
        if (error) {
          trace.error = `OS input failed: ${String(stderr || error.message).trim()}`;
          reject(new Error(trace.error));
        }
        else {
          const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
          let endPoint = null;
          try { endPoint = lines.length ? JSON.parse(lines.at(-1)) : null; } catch { /* diagnostics only */ }
          if (!endPoint || !Number.isInteger(endPoint.x) || !Number.isInteger(endPoint.y)
            || !Number.isInteger(endPoint.oldX) || !Number.isInteger(endPoint.oldY)) {
            trace.stdout = String(stdout || '').trim();
            trace.stderr = String(stderr || '').trim();
            trace.error = `OS input did not report its final cursor position: ${trace.stdout}`;
            reject(new Error(trace.error));
            return;
          }
          trace.result = endPoint;
          resolve({ start: { x: start.x, y: start.y }, end: { x: endPoint.x, y: endPoint.y }, old: { x: endPoint.oldX, y: endPoint.oldY } });
        }
      });
    });
  }

  function restoreOsCursor(point) {
    const script = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ScreenScopesRestoreCursor {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
}
'@
[ScreenScopesRestoreCursor]::SetCursorPos(${point.x}, ${point.y}) | Out-Null
`;
    return new Promise((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true }, error => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async function waitFor(predicate, label, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const value = await predicate();
        if (value) return value;
      } catch { /* the target window may still be loading */ }
      await delay(25);
    }
    throw new Error(`${label} timed out`);
  }

  async function readPanelState() {
    if (!panel || panel.isDestroyed()) throw new Error('panel unavailable');
    const value = await panel.webContents.executeJavaScript(`(() => {
      const raw = document.getElementById('state-detail')?.textContent || '';
      let state = null;
      try { state = JSON.parse(raw); } catch {}
      return {
        state,
        message: document.getElementById('message')?.textContent || '',
        status: document.getElementById('run-status')?.textContent || '',
      };
    })()`);
    lastPanelState = value;
    return value;
  }

  function physicalRect(spec) {
    const start = screen.dipToScreenPoint(spec.startDip);
    const end = screen.dipToScreenPoint(spec.endDip);
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  }

  function makeDipSelection(display, width, height, offsetX, offsetY) {
    const bounds = display.bounds;
    const x = Math.min(bounds.x + offsetX, bounds.x + bounds.width - width - 1);
    const y = Math.min(bounds.y + offsetY, bounds.y + bounds.height - height - 1);
    const spec = {
      startDip: { x: Math.round(x), y: Math.round(y) },
      endDip: { x: Math.round(x) + width, y: Math.round(y) + height },
      requestedDip: { width, height },
    };
    spec.physical = physicalRect(spec);
    if (spec.physical.width < 2 || spec.physical.height < 2) throw new Error('DIP selection converted to a degenerate physical rectangle');
    return spec;
  }

  function sameRect(left, right) {
    return left && right
      && left.x === right.x && left.y === right.y
      && left.width === right.width && left.height === right.height;
  }

  function waitForSelectionEvent(sender, action, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const waiter = {
        sender,
        action,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        const index = selectionWaiters.indexOf(waiter);
        if (index >= 0) selectionWaiters.splice(index, 1);
        reject(new Error(`selection ${action} IPC timed out`));
      }, timeoutMs);
      selectionWaiters.push(waiter);
    });
  }

  async function selectWithOverlay(spec, action = 'up') {
    const existing = new Set(overlayWindows);
    const command = panel.webContents.executeJavaScript("window.scopes.command('select')");
    await command;
    const fresh = await waitFor(
      () => {
        const windows = overlayWindows.filter(item => !existing.has(item) && !item.window.isDestroyed());
        return windows.length ? windows : null;
      },
      'overlay window',
    );
    await Promise.all(fresh.flatMap(item => [item.ready, item.visible]));
    const indexedOverlay = fresh[displayIndex];
    const overlay = indexedOverlay && !indexedOverlay.window.isDestroyed() && indexedOverlay.window.isVisible()
      ? indexedOverlay
      : fresh.find(item => !item.window.isDestroyed() && item.window.isVisible());
    if (!overlay) throw new Error('no visible overlay window');
    const downHandled = waitForSelectionEvent(overlay.window.webContents, 'down');
    let osInputResult = null;
    if (osInput) {
      const input = runOsInput(spec, action, overlay.window);
      await downHandled;
      osInputResult = await input;
      if (action !== 'cancel' && spec.requestedDip.width > 0 && spec.requestedDip.height > 0) {
        spec.physical = {
          x: Math.min(osInputResult.start.x, osInputResult.end.x),
          y: Math.min(osInputResult.start.y, osInputResult.end.y),
          width: Math.abs(osInputResult.end.x - osInputResult.start.x),
          height: Math.abs(osInputResult.end.y - osInputResult.start.y),
        };
      }
    } else {
      cursorDip = { ...spec.startDip };
      await overlay.window.webContents.executeJavaScript("window.scopes.selection('down')");
      await downHandled;
      cursorDip = { ...spec.endDip };
      const actionHandled = waitForSelectionEvent(overlay.window.webContents, action);
      let actionError = null;
      try {
        await overlay.window.webContents.executeJavaScript(`window.scopes.selection('${action}')`);
      } catch (error) {
        actionError = error;
      }
      await actionHandled;
      if (actionError && !overlay.window.isDestroyed()) throw actionError;
    }
    try {
      await waitFor(() => overlay.window.isDestroyed(), 'overlay close after selection');
    } finally {
      if (osInputResult?.old) await restoreOsCursor(osInputResult.old);
    }
  }

  async function finish(passed, error = null) {
    if (finished) return;
    finished = true;
    clearTimeout(deadlineTimer);
    if (dxgiChild && !workerExited && !killIssued) {
      killIssued = true;
      try { dxgiChild.kill(); } catch { /* cleanup continues below */ }
    }
    try { app.quit(); } catch { /* cleanup continues below */ }
    const childrenExited = await waitForChildren(5000);
    const firstInit = dxgiRequests.find(request => request.op === 'init' && sameRect(request, firstSpec?.physical));
    const secondInit = dxgiRequests.find(request => request.op === 'init' && sameRect(request, secondSpec?.physical));
    const passedReport = Boolean(
      passed
      && cancelSelection?.passed
      && pausedMinimize?.passed
      && runningMinimize?.passed
      && childrenExited
      && dxgiChild
      && workerExited
      && firstAck
      && secondAck
      && firstInit
      && secondInit
      && runningBeforeKill
      && failureState?.state?.running === false
      && /错误|失败|退出|error|failed/i.test(failureState.message),
    );
    const selectionMatrixPassed = Boolean(
      cancelSelection?.passed
      && pausedMinimize?.passed
      && runningMinimize?.passed,
    );
    const report = {
      status: passedReport ? 'ok' : 'failed',
      passed: passedReport,
      selectionMatrixPassed,
      workerSpawned: Boolean(dxgiChild),
      workerExited,
      childrenSpawned: children.size,
      childrenExited,
      cursorInput: osInput ? 'real OS mouse/keyboard input via user32' : 'harness-injected DIP points; no OS mouse movement or drag',
      displayIndex,
      displayDevice: firstSpec?.displayDevice || null,
      firstSelection: firstSpec ? {
        dip: { start: firstSpec.startDip, end: firstSpec.endDip, requested: firstSpec.requestedDip },
        physical: firstSpec.physical,
        init: firstInit ? { x: firstInit.x, y: firstInit.y, width: firstInit.width, height: firstInit.height } : null,
        ack: firstAck ? { count: firstAck.count, invalid: firstAck.invalid, generation: firstAck.generation } : null,
      } : null,
      secondSelection: secondSpec ? {
        dip: { start: secondSpec.startDip, end: secondSpec.endDip, requested: secondSpec.requestedDip },
        physical: secondSpec.physical,
        init: secondInit ? { x: secondInit.x, y: secondInit.y, width: secondInit.width, height: secondInit.height } : null,
        ack: secondAck ? { count: secondAck.count, invalid: secondAck.invalid, generation: secondAck.generation } : null,
      } : null,
      captureRequests: captureRequests.map(request => ({ width: request.width, height: request.height })),
      selectionMatrix: {
        cancel: cancelSelection,
        pausedMinimize,
        runningMinimize,
      },
      selectionMatrixCaptureCounts: {
        cancelBefore: cancelSelection?.captureCountBefore ?? null,
        cancelAfter: cancelSelection?.captureCountAfter ?? null,
        pausedMinimizeBaseline: pausedMinimize?.captureBaseline ?? null,
        pausedMinimizeDuring: pausedMinimize?.minimizedCaptureCount ?? null,
        pausedMinimizeAfterRestore: pausedMinimize?.restoredCaptureCount ?? null,
        runningMinimizeBaseline: runningMinimize?.captureBaseline ?? null,
        runningMinimizeDuring: runningMinimize?.minimizedCaptureCount ?? null,
        runningRestore: runningMinimize?.restoredCaptureCount ?? null,
      },
      selectionMatrixGenerations: {
        cancelBefore: cancelSelection?.generationBefore ?? null,
        cancelAfter: cancelSelection?.generationAfter ?? null,
        pausedMinimizeBefore: pausedMinimize?.generationBefore ?? null,
        pausedMinimized: pausedMinimize?.minimizedGeneration ?? null,
        pausedRestored: pausedMinimize?.restoredGeneration ?? null,
        runningMinimizeBefore: runningMinimize?.generationBefore ?? null,
        runningMinimized: runningMinimize?.minimizedGeneration ?? null,
        runningRestored: runningMinimize?.restoredGeneration ?? null,
        runningRestoreAck: runningMinimize?.restoreAckGeneration ?? null,
      },
      pausedCaptureBaseline,
      pausedCaptureCount,
      runningBeforeKill,
      failureState,
      lastPanelState,
      osInputTraces,
      killIssued,
      error: error ? String(error.message || error) : null,
      pixelsPersisted: false,
    };
    try {
      const reportPath = path.resolve(root, '.cache', 'verification', 'resident-electron-selection-smoke.json');
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    } catch { /* stdout remains the authoritative diagnostic channel */ }
    process.stdout.write(`RESIDENT_ELECTRON_SELECTION_SMOKE ${JSON.stringify(report)}\n`);
    allowQuit = true;
    setTimeout(() => {
      try { app.exit(report.passed ? 0 : 1); } catch { process.exitCode = report.passed ? 0 : 1; }
    }, 100);
  }

  let firstSpec = null;
  let secondSpec = null;

  deadlineTimer = setTimeout(() => {
    void finish(false, new Error('Electron selection smoke deadline exceeded'));
  }, 32000);

  try {
    require(mainPath);
    await app.whenReady();
    const displays = screen.getAllDisplays();
    if (!displays.length) throw new Error('no display available for selection smoke');
    const display = displays[displayIndex];
    if (!display) throw new Error(`display index ${displayIndex} is out of range (count=${displays.length})`);
    // Electron's screen module is a guarded proxy before app.ready. Install
    // the harness-only DIP cursor after readiness and before selection.
    if (!osInput) screen.getCursorScreenPoint = () => screen.dipToScreenPoint(cursorDip);
    firstSpec = makeDipSelection(display, 32, 24, 8, 8);
    secondSpec = makeDipSelection(display, 48, 20, 96, 64);
    await panelReady;
    const initialState = await waitFor(() => readPanelState().then(value => value.state?.running === true ? value : null), 'initial running state');
    const centerDip = {
      x: Math.round(display.bounds.x + display.bounds.width / 2),
      y: Math.round(display.bounds.y + display.bounds.height / 2),
    };
    const centerPhysical = screen.dipToScreenPoint(centerDip);
    firstSpec.displayDevice = initialState.state?.monitors?.find(item => centerPhysical.x >= item.x && centerPhysical.x < item.x + item.width && centerPhysical.y >= item.y && centerPhysical.y < item.y + item.height)?.device || null;
    if (osInput) {
      const monitor = initialState.state?.monitors?.find(item => centerPhysical.x >= item.x && centerPhysical.x < item.x + item.width && centerPhysical.y >= item.y && centerPhysical.y < item.y + item.height);
      if (!monitor) throw new Error('OS input hit-test point is outside the native monitor map');
      firstSpec = { startDip: centerDip, endDip: centerDip, requestedDip: { width: 0, height: 0 }, physical: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height } };
    }
    await panel.webContents.executeJavaScript("window.scopes.command('border', false)");

    await selectWithOverlay(firstSpec);
    const firstRectState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state && sameRect(value.state.rect, firstSpec.physical) ? value : null;
    }, 'first physical rectangle');
    if (!firstRectState.state.running) throw new Error('first selection did not resume running state');
    await waitFor(() => dxgiRequests.find(request => request.op === 'init' && sameRect(request, firstSpec.physical)), 'first DXGI init');
    firstAck = await waitFor(
      () => frameAcks.find(result => result.count === firstSpec.physical.width * firstSpec.physical.height
        && result.invalid === 0 && result.generation === firstRectState.state.generation),
      'first capture ACK',
    );
    if (firstAck.generation !== firstRectState.state.generation) throw new Error('first ACK generation mismatch');

    pausedCaptureBaseline = captureRequests.length;
    await panel.webContents.executeJavaScript("window.scopes.command('pause')");
    await waitFor(() => readPanelState().then(value => value.state?.running === false), 'paused state');
    if (captureRequests.length !== pausedCaptureBaseline) throw new Error('capture started while pausing');
    await selectWithOverlay(secondSpec);
    const secondRectState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state && sameRect(value.state.rect, secondSpec.physical) ? value : null;
    }, 'second physical rectangle');
    if (secondRectState.state.running !== false) throw new Error('second selection did not remain paused');
    await waitFor(() => dxgiRequests.find(request => request.op === 'init' && sameRect(request, secondSpec.physical)), 'second DXGI init');
    await delay(300);
    pausedCaptureCount = captureRequests.length;
    if (pausedCaptureCount !== pausedCaptureBaseline) throw new Error('capture continued while paused during second selection');

    const pausedRectBeforeCancel = { ...secondRectState.state.rect };
    const pausedGenerationBeforeCancel = secondRectState.state.generation;
    const initCountBeforeCancel = dxgiRequests.filter(request => request.op === 'init').length;
    const captureCountBeforeCancel = captureRequests.length;
    await selectWithOverlay(firstSpec, 'cancel');
    const cancelledState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state
        && sameRect(value.state.rect, pausedRectBeforeCancel)
        && value.state.source === 'screen'
        && value.state.running === false
        && value.state.generation > pausedGenerationBeforeCancel
        ? value
        : null;
    }, 'cancelled selection state');
    const initCountAfterCancel = dxgiRequests.filter(request => request.op === 'init').length;
    const captureCountAfterCancel = captureRequests.length;
    if (initCountAfterCancel !== initCountBeforeCancel) throw new Error('cancel started a new DXGI init');
    if (captureCountAfterCancel !== captureCountBeforeCancel) throw new Error('cancel started a new capture');
    cancelSelection = {
      passed: true,
      rectBefore: pausedRectBeforeCancel,
      rectAfter: { ...cancelledState.state.rect },
      sourceAfter: cancelledState.state.source,
      runningAfter: cancelledState.state.running,
      initCountBefore: initCountBeforeCancel,
      initCountAfter: initCountAfterCancel,
      captureCountBefore: captureCountBeforeCancel,
      captureCountAfter: captureCountAfterCancel,
      generationBefore: pausedGenerationBeforeCancel,
      generationAfter: cancelledState.state.generation,
    };

    const pausedMinimizeGeneration = cancelledState.state.generation;
    const pausedMinimizeCaptureBaseline = captureRequests.length;
    panel.minimize();
    await waitFor(() => panel.isMinimized(), 'paused panel minimize event');
    const pausedMinimizedState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === false && value.state.generation > pausedMinimizeGeneration ? value : null;
    }, 'paused minimized state');
    await delay(350);
    const pausedMinimizedCaptureCount = captureRequests.length;
    if (pausedMinimizedCaptureCount !== pausedMinimizeCaptureBaseline) throw new Error('paused minimize changed capture count');
    panel.restore();
    await waitFor(() => !panel.isMinimized(), 'paused panel restore event');
    const pausedRestoredState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === false && value.state.generation > pausedMinimizedState.state.generation ? value : null;
    }, 'paused restored state');
    await delay(350);
    const pausedRestoredCaptureCount = captureRequests.length;
    if (pausedRestoredCaptureCount !== pausedMinimizeCaptureBaseline) throw new Error('paused restore scheduled capture');
    pausedMinimize = {
      passed: true,
      captureBaseline: pausedMinimizeCaptureBaseline,
      minimizedCaptureCount: pausedMinimizedCaptureCount,
      restoredCaptureCount: pausedRestoredCaptureCount,
      generationBefore: pausedMinimizeGeneration,
      minimizedGeneration: pausedMinimizedState.state.generation,
      restoredGeneration: pausedRestoredState.state.generation,
    };

    await panel.webContents.executeJavaScript("window.scopes.command('pause')");
    const resumedState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === true ? value : null;
    }, 'resumed state');
    secondAck = await waitFor(
      () => frameAcks.find(result => result.count === secondSpec.physical.width * secondSpec.physical.height
        && result.invalid === 0 && result.generation === resumedState.state.generation),
      'second capture ACK',
    );
    if (secondAck.generation !== resumedState.state.generation) throw new Error('second ACK generation mismatch');
    const runningMinimizeGeneration = resumedState.state.generation;
    const runningMinimizeCaptureBaseline = captureRequests.length;
    panel.minimize();
    await waitFor(() => panel.isMinimized(), 'running panel minimize event');
    const runningMinimizedState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === true && value.state.generation > runningMinimizeGeneration ? value : null;
    }, 'running minimized state');
    await delay(650);
    const runningMinimizedCaptureCount = captureRequests.length;
    if (runningMinimizedCaptureCount !== runningMinimizeCaptureBaseline) throw new Error('running minimize started a capture');
    panel.restore();
    await waitFor(() => !panel.isMinimized(), 'running panel restore event');
    const runningRestoredState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === true && value.state.generation > runningMinimizedState.state.generation ? value : null;
    }, 'running restored state');
    const runningRestoreAck = await waitFor(
      () => frameAcks.find(result => result.count === secondSpec.physical.width * secondSpec.physical.height
        && result.invalid === 0 && result.generation === runningRestoredState.state.generation),
      'running restore capture ACK',
      8000,
    );
    const runningRestoredCaptureCount = captureRequests.length;
    if (runningRestoredCaptureCount <= runningMinimizedCaptureCount) throw new Error('running restore did not capture');
    runningMinimize = {
      passed: true,
      captureBaseline: runningMinimizeCaptureBaseline,
      minimizedCaptureCount: runningMinimizedCaptureCount,
      restoredCaptureCount: runningRestoredCaptureCount,
      generationBefore: runningMinimizeGeneration,
      minimizedGeneration: runningMinimizedState.state.generation,
      restoredGeneration: runningRestoredState.state.generation,
      restoreAckGeneration: runningRestoreAck.generation,
    };

    runningBeforeKill = (await readPanelState()).state?.running === true;
    if (!runningBeforeKill) throw new Error('state was not running before DXGI worker kill');

    killArmed = true;
    await waitFor(() => killIssued, 'DXGI worker kill', 5000);
    failureState = await waitFor(async() => {
      const value = await readPanelState();
      return value.state?.running === false && /错误|失败|退出|error|failed/i.test(value.message) ? value : null;
    }, 'capture failure state after worker kill', 8000);
    await finish(true);
  } catch (error) {
    await finish(false, error);
  }
}

if (process.versions.electron) {
  void runElectronSelectionSmoke().catch(error => {
    console.error(error);
    process.exitCode = 1;
    try { require('electron').app.exit(1); } catch { process.exit(1); }
  });
} else startLauncher();
