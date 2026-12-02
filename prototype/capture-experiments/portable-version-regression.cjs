'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SAFE_FALLBACK_VERSION, resolveAppVersion } = require('../version-source.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-version-'));
const prototypeDir = path.join(root, 'prototype');
const appVersion = '44.10.1';
const manifestVersion = '0.1.0-experimental.portable-fixture';
const packageVersion = '0.1.0-experimental.development-fixture';
fs.mkdirSync(prototypeDir, { recursive: true });
const fakeApp = { getAppPath: () => prototypeDir, getVersion: () => appVersion };
try {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: packageVersion }), 'utf8');
  fs.writeFileSync(path.join(root, 'PORTABLE-MANIFEST.json'), JSON.stringify({ version: manifestVersion }), 'utf8');
  assert.equal(resolveAppVersion({ app: fakeApp, mainDir: prototypeDir, cwd: root }), manifestVersion, 'portable manifest must win over package.json and Electron version');

  fs.rmSync(path.join(root, 'PORTABLE-MANIFEST.json'));
  assert.equal(resolveAppVersion({ app: fakeApp, mainDir: prototypeDir, cwd: root }), packageVersion, 'development package.json must be used without a manifest');

  fs.rmSync(path.join(root, 'package.json'));
  assert.equal(resolveAppVersion({ app: fakeApp, mainDir: prototypeDir, cwd: root }), appVersion, 'Electron version is the last compatibility fallback');

  fs.writeFileSync(path.join(root, 'PORTABLE-MANIFEST.json'), '{ invalid json', 'utf8');
  assert.equal(resolveAppVersion({ app: { getAppPath: () => prototypeDir, getVersion: () => { throw new Error('unavailable'); } }, mainDir: prototypeDir, cwd: root }), SAFE_FALLBACK_VERSION, 'unreadable version sources must use a safe fallback');
  console.log(JSON.stringify({ status: 'ok', manifestVersion, packageVersion, electronFallback: appVersion, safeFallback: SAFE_FALLBACK_VERSION }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
