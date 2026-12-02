'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspectPortableLayout, sha256, REQUIRED_APP_FILES, REQUIRED_DISTRIBUTION_FILES } = require('../portable-check.cjs');
const installerFixtures = require('./portable-installer-fixtures.cjs');
const sourceRoot = path.resolve(__dirname, '..', '..');
const indexHtml = fs.readFileSync(path.join(sourceRoot, 'prototype', 'index.html'), 'utf8');
const localScripts = [...indexHtml.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)]
  .map(match => match[1])
  .filter(source => !/^(?:[a-z]+:|\/\/|\/)/i.test(source));
for (const script of localScripts) {
  const relativePath = path.posix.normalize(path.posix.join('prototype', script.replaceAll('\\', '/')));
  assert.ok(REQUIRED_APP_FILES.includes(relativePath), `${script} loaded by index.html must be a required portable file`);
  assert.ok(fs.existsSync(path.join(sourceRoot, relativePath)), `${script} loaded by index.html must exist in the source tree`);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-portable-'));
try {
  for (const relativePath of [
    ...REQUIRED_APP_FILES,
    ...REQUIRED_DISTRIBUTION_FILES,
    'prototype/capture-worker.ps1', 'prototype/Desktop.cs',
    'prototype/window-state-trace.cjs',
    'prototype/reference-recovery.cjs',
    'prototype/portable-launch.ps1',
    'runtime/electron.exe', 'runtime/native-dxgi-worker.exe',
  ]) {
    const target = path.join(tempRoot, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'fixture', 'utf8');
  }
  fs.mkdirSync(path.join(tempRoot, 'prototype'), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, 'prototype', 'portable-launch.ps1'), '& .\\runtime\\electron.exe prototype\\main.cjs\n', 'utf8');
  const ready = inspectPortableLayout(tempRoot);
  assert.equal(ready.portableReady, true);
  assert.deepEqual(ready.missingAppFiles, [], 'fixture must include every required portable app file');
  assert.equal(ready.nodeRequiredByPortableLauncher, false);
  assert.equal(ready.visualStudioRequiredAtRuntime, false);
  assert.deepEqual(ready.commandLaunchers, ['Start-ScreenScopes.cmd']);
  for (const legalFile of REQUIRED_DISTRIBUTION_FILES) {
    const bytes = fs.readFileSync(path.join(tempRoot, legalFile));
    fs.rmSync(path.join(tempRoot, legalFile));
    const missing = inspectPortableLayout(tempRoot);
    assert.equal(missing.portableReady, false, `missing ${legalFile} blocks distribution`);
    assert.ok(missing.missingDistributionFiles.includes(legalFile));
    fs.writeFileSync(path.join(tempRoot, legalFile), bytes);
  }
  fs.rmSync(path.join(tempRoot, 'runtime/electron.exe'));
  assert.equal(inspectPortableLayout(tempRoot).portableReady, false, 'missing Electron runtime blocks readiness');
  fs.writeFileSync(path.join(tempRoot, 'runtime/electron.exe'), 'fixture');
  fs.rmSync(path.join(tempRoot, 'prototype/window-state-trace.cjs'));
  assert.ok(inspectPortableLayout(tempRoot).missingAppFiles.includes('prototype/window-state-trace.cjs'));
  fs.writeFileSync(path.join(tempRoot, 'prototype/window-state-trace.cjs'), 'fixture');
  assert.deepEqual(ready.forbiddenInstallPaths, []);
  for (const forbidden of installerFixtures) {
    const target = path.join(tempRoot, forbidden);
    fs.writeFileSync(target, 'fixture', 'utf8');
    const contaminated = inspectPortableLayout(tempRoot);
    assert.equal(contaminated.portableReady, false, `${forbidden} must block portable readiness`);
    assert.deepEqual(contaminated.forbiddenInstallPaths, [forbidden]);
    fs.rmSync(target);
  }
  fs.writeFileSync(path.join(tempRoot, 'prototype/setup-electron.cjs'), 'fixture', 'utf8');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true, 'development setup helpers are not installer entry points');
  fs.rmSync(path.join(tempRoot, 'prototype/setup-electron.cjs'));
  const payloadFiles = [...REQUIRED_APP_FILES, ...REQUIRED_DISTRIBUTION_FILES, 'prototype/capture-worker.ps1', 'prototype/Desktop.cs', 'prototype/window-state-trace.cjs', 'prototype/reference-recovery.cjs', 'prototype/portable-launch.ps1', 'runtime/electron.exe', 'runtime/native-dxgi-worker.exe'];
  const payloadHashes = Object.fromEntries(payloadFiles.map(file => [file, sha256(tempRoot, file)]));
  fs.writeFileSync(path.join(tempRoot, 'PORTABLE-MANIFEST.json'), JSON.stringify({ version: '0.1.0-portable-fixture', fileHashes: payloadHashes }), 'utf8');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true);
  const mutableLog = path.join(tempRoot, '.cache', 'prototype-user-data', 'window-state-fixture.jsonl');
  const mutableDiagnostic = path.join(tempRoot, '.cache', 'verification', 'startup-failure.json');
  const launcherStdout = path.join(tempRoot, '.cache', 'portable-launch-1234.stdout.log');
  const launcherStderr = path.join(tempRoot, '.cache', 'portable-launch-1234.stderr.log');
  fs.mkdirSync(path.dirname(mutableLog), { recursive: true });
  fs.writeFileSync(mutableLog, '{"runtime":"data"}\n');
  fs.mkdirSync(path.dirname(mutableDiagnostic), { recursive: true });
  fs.writeFileSync(mutableDiagnostic, '{"runtime":"log"}\n');
  fs.writeFileSync(launcherStdout, 'launcher output\n');
  fs.writeFileSync(launcherStderr, 'launcher errors\n');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true, 'app-created user data does not invalidate immutable payload hashes');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true, 'the exact direct-cache launcher log paths are permitted');
  fs.mkdirSync(path.join(tempRoot, '.cache', 'prototype-session-1234'), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, '.cache', 'prototype-session-1234', 'session.bin'), 'runtime state');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true, 'app-created session data is mutable runtime state');
  fs.writeFileSync(path.join(tempRoot, '.cache', 'unexpected-script.js'), 'unexpected');
  assert.match(inspectPortableLayout(tempRoot).diagnostics.join('\n'), /unexpected/, 'unrecognized cache payload must remain immutable and rejected');
  fs.rmSync(path.join(tempRoot, '.cache', 'unexpected-script.js'));
  const namedLogHash = sha256(tempRoot, '.cache/portable-launch-1234.stdout.log');
  const manifestWithLauncherLog = { version: '0.1.0-portable-fixture', fileHashes: { ...payloadHashes, '.cache/portable-launch-1234.stdout.log': namedLogHash } };
  fs.writeFileSync(path.join(tempRoot, 'PORTABLE-MANIFEST.json'), JSON.stringify(manifestWithLauncherLog), 'utf8');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, true, 'manifest-listed launcher logs remain hash-verified');
  fs.appendFileSync(launcherStdout, 'tampered');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, false, 'manifest-listed launcher logs cannot bypass hash verification');
  fs.writeFileSync(launcherStdout, 'launcher output\n');
  fs.writeFileSync(path.join(tempRoot, '.cache', 'portable-launch-not-a-pid.stdout.log'), 'unexpected');
  assert.match(inspectPortableLayout(tempRoot).diagnostics.join('\n'), /unexpected/, 'non-PID launcher-like files remain rejected');
  fs.rmSync(path.join(tempRoot, '.cache', 'portable-launch-not-a-pid.stdout.log'));
  fs.writeFileSync(path.join(tempRoot, '.cache', 'portable-launch-1234.extra.log'), 'unexpected');
  assert.match(inspectPortableLayout(tempRoot).diagnostics.join('\n'), /unexpected/, 'unrecognized launcher log suffixes remain rejected');
  fs.rmSync(path.join(tempRoot, '.cache', 'portable-launch-1234.extra.log'));
  fs.writeFileSync(path.join(tempRoot, 'prototype/unexpected.js'), 'unexpected');
  assert.match(inspectPortableLayout(tempRoot).diagnostics.join('\n'), /unexpected/);
  fs.rmSync(path.join(tempRoot, 'prototype/unexpected.js'));
  fs.writeFileSync(path.join(tempRoot, 'LEGACY-MANIFEST.json'), '{}', 'utf8');
  const forbiddenInstall = inspectPortableLayout(tempRoot);
  assert.equal(forbiddenInstall.portableReady, false);
  assert.deepEqual(forbiddenInstall.forbiddenInstallPaths, ['LEGACY-MANIFEST.json']);
  fs.rmSync(path.join(tempRoot, 'LEGACY-MANIFEST.json'));
  fs.appendFileSync(path.join(tempRoot, 'prototype/main.cjs'), 'tampered', 'utf8');
  const tampered = inspectPortableLayout(tempRoot);
  assert.equal(tampered.portableReady, false);
  assert.match(tampered.diagnostics.join('\n'), /哈希不匹配/);

  fs.writeFileSync(path.join(tempRoot, 'prototype', 'Start-ScreenScopes.cmd'), '@echo off\n');
  assert.equal(inspectPortableLayout(tempRoot).portableReady, false, 'nested CMD launchers are forbidden');
  fs.rmSync(path.join(tempRoot, 'prototype', 'Start-ScreenScopes.cmd'));

  fs.rmSync(path.join(tempRoot, 'runtime', 'native-dxgi-worker.exe'));
  const missingWorker = inspectPortableLayout(tempRoot);
  assert.equal(missingWorker.portableReady, false);
  assert.match(missingWorker.diagnostics.join('\n'), /预构建 native-dxgi-worker/);

  fs.writeFileSync(path.join(tempRoot, 'prototype', 'portable-launch.ps1'), '& node prototype\\run.cjs\n', 'utf8');
  const devLauncher = inspectPortableLayout(tempRoot, { requireDxgiWorker: false });
  assert.equal(devLauncher.portableReady, false);
  assert.equal(devLauncher.nodeRequiredByPortableLauncher, true);
  assert.match(devLauncher.diagnostics.join('\n'), /开发入口/);
  console.log(JSON.stringify({ status: 'ok', ready: true, singleLauncher: true, indexScriptClosure: localScripts.length, mutableUserData: true, installerCases: installerFixtures.length, missingWorker: true, devLauncher: true }));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
