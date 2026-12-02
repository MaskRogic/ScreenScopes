'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.resolve(__dirname, '..', 'main.cjs'), 'utf8');
const renderer = fs.readFileSync(path.resolve(__dirname, '..', 'renderer.js'), 'utf8');
const harness = fs.readFileSync(path.join(__dirname, 'mouse-latency-diagnostic.cjs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));

assert.match(main, /const \{ monitorEventLoopDelay \} = require\('node:perf_hooks'\)/);
assert.match(main, /eventLoopMonitor\.enable\(\)/);
assert.match(main, /benchmarkWarmupRemaining===0\)\{benchmarkStartedAt=ackAt;benchmarkFrames=\[\];if\(eventLoopMonitorEnabled\)eventLoopMonitor\.reset\(\);\}/);
assert.match(main, /sourcesMs:sourcesDone-monitorsDone/);
assert.match(main, /electronCaptureProfile:captureProfileSummary/);
assert.match(main, /mainAndIpcRemainderMs:summarizeLatency\(mainAndIpcMs\)/);
assert.match(main, /scopeLoad:scopeSummary/);
assert.match(main, /OS cursor\/input latency is not directly measured by process timing/);
assert.match(main, /const reportDirectory=diagnosticId\?path\.resolve\('\.cache','verification','mouse-latency',diagnosticId\)/);
assert.match(renderer, /rendererElapsedMs:performance\.now\(\)-frameStarted/);
assert.match(harness, /'electron,dxgi'/);
assert.match(harness, /'--benchmark', full \? '--full' : '--tiny'/);
assert.match(harness, /--diagnostic-id=\$\{diagnosticId\}/);
assert.match(harness, /setTimeout\(\(\) => \{ timedOut = true; child\.kill\(\); \}, \(duration \+ 45\) \* 1000\)/);
assert.match(harness, /Process timings do not measure Windows OS cursor\/input latency/);
assert.equal(packageJson.scripts['mouse-latency:check'], 'node prototype/capture-experiments/mouse-latency-diagnostic-regression.cjs');
assert.equal(packageJson.scripts['mouse-latency:diagnose'], 'node prototype/capture-experiments/mouse-latency-diagnostic.cjs');

console.log(JSON.stringify({
  status: 'ok',
  test: 'mouse-latency-diagnostic',
  measured: ['desktopCapturer.getSources', 'main event-loop delay', 'analysis', 'renderer receive-to-ACK', 'Scope render targets'],
  osInputLatencyClaimed: false,
}));
