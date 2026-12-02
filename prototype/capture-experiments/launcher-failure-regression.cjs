'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const sourceRoot = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-launch-failure-'));
try {
  const root = path.join(temp, 'portable');
  const prototype = path.join(root, 'prototype');
  fs.mkdirSync(prototype, { recursive: true });
  fs.copyFileSync(path.join(sourceRoot, 'portable-launch.ps1'), path.join(prototype, 'portable-launch.ps1'));
  fs.copyFileSync(path.resolve(sourceRoot, '..', 'Start-ScreenScopes.cmd'), path.join(root, 'Start-ScreenScopes.cmd'));
  const launch = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(prototype, 'portable-launch.ps1'), '-NonInteractive', '--backend=dxgi'], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(launch.status, 0, 'missing Electron must return non-zero');
  const launchLogs = fs.readdirSync(path.join(root, '.cache')).filter(name => name.startsWith('portable-launch-'));
  assert.ok(launchLogs.length > 0, 'launch failure must create a log');
  assert.match(`${launch.stdout}\n${launch.stderr}`, /Electron runtime|could not start/i);
  fs.rmSync(path.join(root, '.cache'), { recursive: true, force: true });
  fs.writeFileSync(path.join(root, '.cache'), 'occupied', 'utf8');
  const fallbackTemp = path.join(temp, 'fallback-temp');
  fs.mkdirSync(fallbackTemp, { recursive: true });
  const fallback = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(prototype, 'portable-launch.ps1'), '-NonInteractive', '--backend=dxgi'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TEMP: fallbackTemp, TMP: fallbackTemp } });
  assert.notEqual(fallback.status, 0, 'missing Electron must still fail when the package log directory is unavailable');
  assert.ok(fs.readdirSync(fallbackTemp).some(name => name === 'ScreenScopes'), 'launcher must fall back to TEMP when .cache cannot be created');
  assert.ok(fs.readdirSync(path.join(fallbackTemp, 'ScreenScopes')).some(name => name.startsWith('portable-launch-')), 'fallback log must be written');
  const cmdLaunch = spawnSync('cmd.exe', ['/d', '/c', 'call', path.join(root, 'Start-ScreenScopes.cmd')], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SCREENSCOPES_NONINTERACTIVE: '1' } });
  assert.notEqual(cmdLaunch.status, 0, 'no-argument launcher must propagate a startup failure');
  console.log(JSON.stringify({ status: 'ok', launchFailureVisible: true, fallbackLog: true }));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
