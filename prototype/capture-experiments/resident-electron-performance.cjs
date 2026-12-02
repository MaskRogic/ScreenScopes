'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const reportPath = path.resolve(root, '.cache', 'verification', 'performance.json');
const args = process.argv.slice(2);
const durationArg = args.find(arg => arg.startsWith('--duration='));
const duration = Math.max(1, Number(durationArg?.slice('--duration='.length) || 60) || 60);
const forwarded = args.length ? args : ['--backend=dxgi', '--benchmark', '--acceptance', '--duration=60', '--rate=5', '--show'];

delete process.env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), ['prototype/main.cjs', ...forwarded], {
  cwd: root,
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: false,
});

let stderr = '';
child.stderr.on('data', chunk => { stderr += String(chunk); });
const deadline = setTimeout(() => {
  if (child.exitCode === null && child.signalCode === null) child.kill();
}, (duration + 45) * 1000);

child.on('error', error => {
  clearTimeout(deadline);
  console.error(`STAGE3_PERFORMANCE_ERROR ${error.message}`);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  clearTimeout(deadline);
  let report = null;
  try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')); } catch { /* no completed report */ }
  if (report) {
    console.log(`STAGE3_PERFORMANCE ${JSON.stringify({
      timestamp: report.timestamp,
      backend: report.captureBackend,
      rect: report.rect,
      targetRate: report.targetRate,
      measuredDurationSec: report.measuredDurationSec,
      measuredFrames: report.measuredFrames,
      actualRate: report.actualRate,
      acceptanceRateFloor: report.acceptanceRateFloor,
      interAckRate: report.interAckRate,
      meanAckMs: report.meanAckMs,
      p50AckMs: report.p50AckMs,
      p95AckMs: report.p95AckMs,
      diagnosticPassed: report.diagnosticPassed,
      singleSourceThroughputPassed: report.singleSourceThroughputPassed,
      acceptancePassed: report.acceptancePassed,
      ueWorkloadTested: report.ueWorkloadTested,
      aBComparisonTested: report.aBComparisonTested,
      aBComparisonScope: report.aBComparisonScope,
      aBComparisonPassed: report.aBComparisonPassed,
      pixelsPersisted: false,
    })}`);
    process.exitCode = 0;
    return;
  }
  console.error(`STAGE3_PERFORMANCE_ERROR ${signal || `electron exited ${code}`}${stderr ? `: ${stderr.trim()}` : ''}`);
  process.exitCode = 1;
});
