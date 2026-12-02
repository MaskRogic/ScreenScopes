'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const exe = path.resolve(__dirname, '..', '..', '.cache', 'dxgi-worker', 'native-dxgi-worker.exe');
if (!fs.existsSync(exe)) throw new Error('先运行 build-resident-worker.ps1');

const result = spawnSync(exe, ['--dpi-self-check'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
assert.ifError(result.error);
assert.equal(result.status, 0, result.stderr || result.stdout);
const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
assert.equal(lines.length, 1, result.stdout);
const report = JSON.parse(lines[0]);
assert.equal(report.status, 'ok');
assert.equal(report.test, 'dpi-setup');
assert.equal(report.cases, 5);
assert.equal(report.passed, true);
assert.equal(report.pixelsPersisted, false);
console.log(JSON.stringify(report));
