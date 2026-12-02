/*
 * WARNING: There is no offline `--self-check`. Default shows the Electron
 * panel and reads a real desktop region through Electron then DXGI; no OS
 * input is injected. `--full` reads the whole first display. Reports persist
 * geometry/metrics, not raw pixel buffers; timings do not measure Windows
 * cursor latency. Run only when visible windows and desktop capture are OK.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const durationArg = process.argv.find(value => value.startsWith('--duration='));
const duration = Math.max(5, Math.min(60, Number(durationArg?.slice('--duration='.length) || 15) || 15));
const rateArg = process.argv.find(value => value.startsWith('--rate='));
const rate = Math.max(1, Math.min(5, Number(rateArg?.slice('--rate='.length) || 2) || 2));
const full = process.argv.includes('--full');
const backendsArg = process.argv.find(value => value.startsWith('--backends='));
const backends = (backendsArg?.slice('--backends='.length) || 'electron,dxgi').split(',').filter(Boolean);
const diagnosticId = `run-${Date.now()}-${process.pid}`;
if (!backends.length || backends.some(backend => !['electron', 'dxgi'].includes(backend))) {
  throw new Error('--backends must contain electron and/or dxgi');
}

function reportPath(backend) {
  return path.join(root, '.cache', 'verification', 'mouse-latency', diagnosticId, `performance-${backend}.json`);
}

function runBackend(backend) {
  return new Promise((resolve, reject) => {
    const args = [
      path.join(root, 'prototype', 'main.cjs'),
      '--benchmark', full ? '--full' : '--tiny', `--backend=${backend}`, `--duration=${duration}`, `--rate=${rate}`, '--show', `--diagnostic-id=${diagnosticId}`,
    ];
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let logs = '';
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, (duration + 45) * 1000);
    child.stdout.on('data', chunk => { logs += String(chunk); });
    child.stderr.on('data', chunk => { logs += String(chunk); });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      if (timedOut) { reject(new Error(`${backend} diagnostic exceeded ${(duration + 45)} seconds`)); return; }
      let report;
      try { report = JSON.parse(fs.readFileSync(reportPath(backend), 'utf8')); }
      catch {
        reject(new Error(`${backend} diagnostic produced no report (exit=${signal || code}): ${logs.trim()}`));
        return;
      }
      resolve({ backend, exitCode: code, report });
    });
  });
}

async function main() {
  const results = [];
  for (const backend of backends) results.push(await runBackend(backend));
  const comparison = results.map(({ backend, exitCode, report }) => ({
    backend,
    exitCode,
    rectangle: report.rect,
    durationSec: report.measuredDurationSec,
    frames: report.measuredFrames,
    captureMs: report.latency?.captureMs,
    electronCaptureProfile: report.latency?.electronCaptureProfile,
    eventLoopDelayMs: report.latency?.eventLoopDelayMs,
    analysisMs: report.latency?.analysisMs,
    rendererReceiveToAckMs: report.latency?.rendererReceiveToAckMs,
    mainAndIpcRemainderMs: report.latency?.mainAndIpcRemainderMs,
    scopeLoad: report.scopeLoad,
    note: 'Process timings do not measure Windows OS cursor/input latency.',
  }));
  console.log(JSON.stringify({ status: 'complete', comparison, pixelsPersisted: false }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
