'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nativeProbeExitCode } = require('./native-probe-verdict.cjs');

const good = { status: 'ok', cleanup: { temporaryBuildStatus: 'verified', temporaryBuildRemoved: true } };
assert.equal(nativeProbeExitCode('list-outputs', good, 0, false), 0);
for (const [report, code, timeout] of [
  [{ ...good, status: 'build-failed' }, 0, false], [good, 1, false], [good, null, false],
  [good, 0, true], [{ ...good, cleanup: { temporaryBuildStatus: 'failed' } }, 0, false],
  [{ ...good, cleanup: { temporaryBuildStatus: 'verified', temporaryBuildRemoved: false } }, 0, false],
]) assert.equal(nativeProbeExitCode('list-outputs', report, code, timeout), 1);
assert.equal(nativeProbeExitCode('capability', good, 0, false), 1);
assert.equal(nativeProbeExitCode('capture', { ...good, nativeReadbackAttempted: true, acceptancePassed: false }, 0, false), 1);

// Exercises the real Node -> PowerShell -> native chain, not a copied verdict.
const result = spawnSync(process.execPath, [path.join(__dirname, 'native-pixel-probe.cjs'),
  '--list-outputs', '--adapter-index', '0'], { encoding: 'utf8', windowsHide: true, timeout: 65000 });
assert.ifError(result.error);
const report = JSON.parse(result.stdout);
assert.equal(report.status, 'build-failed');
assert.match(report.error, /require AllowIndexFallback/);
assert.notEqual(result.status, 0, 'failed enumeration must not report process success');
assert.equal(report.pixelsPersisted, false);
console.log(JSON.stringify({ status: 'ok', test: 'failed-enumeration-exit-code', exitCode: result.status }));
const geometry = spawnSync(process.execPath, [path.join(__dirname, 'native-pixel-probe.cjs'),
  '--window-geometry', '--window-handle', '1', '--window-process-id', '1'],
{ encoding: 'utf8', windowsHide: true, timeout: 65000 });
assert.ifError(geometry.error);
assert.notEqual(geometry.status, 0);
const geometryReport = JSON.parse(geometry.stdout);
assert.equal(geometryReport.status, 'geometry-unverified');
assert.equal(geometryReport.reason, 'window-handle-or-owner-mismatch');
console.log(JSON.stringify({ status: 'ok', test: 'invalid-window-rejected' }));
