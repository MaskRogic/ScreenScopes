'use strict';

const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const mainPath = path.join(root, 'prototype', 'main.cjs');
const defaultArgs = ['--backend=dxgi', '--benchmark', '--tiny', '--duration=30', '--show'];

function startLauncher() {
  process.env.electron_config_cache = path.resolve(root, '.cache', 'electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.argv.slice(2);
  const child = spawn(require('electron'), [__filename, ...(args.length ? args : defaultArgs)], {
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
  }, 16000);
  child.on('error', error => {
    clearTimeout(deadline);
    console.error(error);
    process.exitCode = 1;
  });
  child.on('exit', code => {
    clearTimeout(deadline);
    const reports = [...output.matchAll(/RESIDENT_ELECTRON_SMOKE (\{.*\})/g)];
    let report = null;
    try { report = reports.length ? JSON.parse(reports.at(-1)[1]) : null; } catch { /* child output is diagnostic only */ }
    process.exitCode = !timedOut && code === 0 && report?.passed === true && report?.childrenExited === true ? 0 : 1;
  });
}

async function runElectronSmoke() {
  const { app, ipcMain } = require('electron');
  const childProcess = require('node:child_process');
  const realSpawn = childProcess.spawn;
  const children = new Set();
  let dxgiChild = null;
  let captureRequests = 0;
  let workerExited = false;
  let panel = null;
  let phase = 'waiting';
  let pauseStartedAt = 0;
  let pausedDurationMs = 0;
  let pausedCaptureBaseline = 0;
  let pauseTimer = null;
  let deadlineTimer = null;
  let finished = false;
  let allowQuit = false;
  let firstAck = null;
  let resumedAck = null;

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
          try {
            const request = JSON.parse(String(chunk).trim());
            if (request.op === 'capture') captureRequests++;
          } catch { /* only count complete JSON request writes */ }
          return write(chunk, ...rest);
        };
      }
    }
    return child;
  };

  app.on('browser-window-created', (_event, window) => {
    if (!panel) panel = window;
  });
  app.on('will-quit', event => {
    if (finished && !allowQuit) event.preventDefault();
  });

  function waitForChildren(timeoutMs) {
    const allExited = () => [...children].every(child => child.exitCode !== null || child.signalCode !== null);
    if (allExited()) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(allExited()), timeoutMs);
      const check = () => {
        if (allExited()) {
          clearTimeout(timer);resolve(true);
        }
      };
      for (const child of children) child.once('exit', check);
    });
  }

  async function finish(passed, error = null) {
    if (finished) return;
    finished = true;
    clearTimeout(deadlineTimer);
    clearTimeout(pauseTimer);
    try { app.quit(); } catch { /* cleanup continues below */ }
    const childrenExited = await waitForChildren(3000);
    const resumedAfterPause = Boolean(
      resumedAck && firstAck
      && Number.isSafeInteger(resumedAck.generation)
      && Number.isSafeInteger(firstAck.generation)
      && resumedAck.generation > firstAck.generation,
    );
    const resumedCapture = captureRequests > pausedCaptureBaseline;
    const success = Boolean(passed && childrenExited && dxgiChild && workerExited && resumedCapture && resumedAfterPause);
    const report = {
      status: success ? 'ok' : 'failed',
      passed: success,
      workerSpawned: Boolean(dxgiChild),
      workerExited,
      childrenSpawned: children.size,
      childrenExited,
      captureRequests,
      pausedCaptureBaseline,
      resumedCapture,
      resumedAfterPause,
      firstAck: firstAck ? { count: firstAck.count, invalid: firstAck.invalid, generation: firstAck.generation } : null,
      resumedAck: resumedAck ? { count: resumedAck.count, invalid: resumedAck.invalid, generation: resumedAck.generation } : null,
      pauseMs: pausedDurationMs,
      error: error ? String(error.message || error) : null,
      pixelsPersisted: false,
    };
    process.stdout.write(`RESIDENT_ELECTRON_SMOKE ${JSON.stringify(report)}\n`);
    allowQuit = true;
    setTimeout(() => {
      try { app.exit(report.passed ? 0 : 1); } catch { process.exitCode = report.passed ? 0 : 1; }
    }, 100);
  }

  function fail(error) {
    void finish(false, error);
  }

  ipcMain.on('frame-done', (_event, result) => {
    if (finished) return;
    if (result?.error) return fail(new Error(`frame ACK error: ${result.error}`));
    if (result?.count !== 1024 || result?.invalid !== 0) return;
    if (phase === 'waiting') {
      firstAck = result;
      phase = 'pausing';
      if (!panel || panel.isDestroyed()) return fail(new Error('panel unavailable after first ACK'));
      panel.webContents.executeJavaScript("window.scopes.command('pause')").then(() => {
        if (finished) return;
        phase = 'paused';
        pauseStartedAt = Date.now();
        pausedCaptureBaseline = captureRequests;
        pauseTimer = setTimeout(async () => {
          pausedDurationMs = Date.now() - pauseStartedAt;
          if (pausedDurationMs < 700) return fail(new Error('paused interval was shorter than 700ms'));
          if (captureRequests !== pausedCaptureBaseline) return fail(new Error('capture continued while paused'));
          if (!panel || panel.isDestroyed()) return fail(new Error('panel unavailable before resume'));
          phase = 'resuming';
          try { await panel.webContents.executeJavaScript("window.scopes.command('pause')"); } catch (error) { return fail(error); }
        }, 800);
      }).catch(fail);
    } else if (phase === 'resuming') {
      resumedAck = result;
      void finish(true);
    }
  });

  try {
    require(mainPath);
  } catch (error) {
    return fail(error);
  }
  deadlineTimer = setTimeout(() => fail(new Error('Electron smoke deadline exceeded')), 12000);
}

if (process.versions.electron) void runElectronSmoke();
else startLauncher();
