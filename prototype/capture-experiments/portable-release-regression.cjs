'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DEFAULT_ZIP, releasePortable } = require('../portable-release.cjs');
const { inspectPortableLayout, sha256 } = require('../portable-check.cjs');
const { resolveAppVersion } = require('../version-source.cjs');
const installerFixtures = require('./portable-installer-fixtures.cjs');
const { WINDOWS_POWERSHELL_ARCHIVE_IMPORT } = require('../powershell-archive.cjs');

const root = path.resolve(__dirname, '..', '..');
assert.equal(DEFAULT_ZIP, path.join(root, '.cache', 'ScreenScopes-Portable.zip'), 'default release path must use the public portable artifact name');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-release-'));
const stage = path.join(temp, 'stage');
const archive = path.join(temp, 'ScreenScopes-Portable.zip');
const extracted = path.join(temp, 'extracted');
assert.equal(fs.existsSync(path.join(root, 'prototype', 'chart-surface.js')), true, 'release regression requires the integrated local chart-surface module');
try {
  const result = releasePortable({ sourceRoot: root, stageRoot: stage, archivePath: archive });
  assert.equal(fs.existsSync(archive), true);
  assert.equal(result.stageReport.portableReady, true);
  assert.equal(result.version, '0.1.1-experimental.20261118');
  assert.ok(result.manifest.fileHashes && Object.keys(result.manifest.fileHashes).length > 10);
  assert.equal(result.manifest.workerSha256, result.manifest.fileHashes[result.manifest.worker]);
  const actualArchiveHash = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  assert.equal(actualArchiveHash, result.archiveSha256);
  assert.equal(fs.readFileSync(`${archive}.sha256`, 'utf8').split(/\s+/)[0], actualArchiveHash);

  fs.mkdirSync(extracted, { recursive: true });
  const expand = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ErrorActionPreference = 'Stop'; ${WINDOWS_POWERSHELL_ARCHIVE_IMPORT}; Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${extracted.replace(/'/g, "''")}' -Force`], { encoding: 'utf8' });
  assert.equal(expand.status, 0, expand.stderr || expand.stdout);
  const extractedManifest = JSON.parse(fs.readFileSync(path.join(extracted, 'PORTABLE-MANIFEST.json'), 'utf8'));
  assert.equal(extractedManifest.version, result.version);
  const runtimeVersion = resolveAppVersion({
    app: { getAppPath: () => path.join(extracted, 'prototype'), getVersion: () => '44.10.1' },
    mainDir: path.join(extracted, 'prototype'),
    cwd: extracted,
  });
  assert.equal(runtimeVersion, extractedManifest.version, 'ZIP manifest version must be the version selected by the portable runtime');
  assert.equal(extractedManifest.workerSha256, result.manifest.workerSha256);
  assert.equal(extractedManifest.sourceHashes.main, extractedManifest.correspondingSource.files['prototype/main.cjs']);
  assert.equal(extractedManifest.sourceHashes.workerCpp, extractedManifest.correspondingSource.files['prototype/capture-experiments/native-dxgi-worker.cpp']);
  assert.equal(extractedManifest.sourceHashes.workerBuild, extractedManifest.correspondingSource.files['prototype/capture-experiments/build-resident-worker.ps1']);
  const report = inspectPortableLayout(extracted);
  assert.equal(report.portableReady, true, report.diagnostics.join('; '));
  for (const relativePath of ['LICENSE', 'BUILDING.md', 'SOURCE.zip', 'SOURCE.md', 'THIRD_PARTY_NOTICES.md', 'runtime/LICENSE', 'runtime/LICENSES.chromium.html']) {
    assert.equal(fs.existsSync(path.join(extracted, relativePath)), true, `${relativePath} must ship with the portable release`);
  }
  for (const [relativePath, expected] of Object.entries(extractedManifest.fileHashes)) assert.equal(sha256(extracted, relativePath), expected, relativePath);
  for (const forbidden of installerFixtures) assert.equal(fs.existsSync(path.join(extracted, forbidden)), false, `${forbidden} must not ship`);
  const malformedArchive = path.join(temp, 'malformed.zip');
  assert.throws(() => releasePortable({ sourceRoot: root, stageRoot: path.join(temp, 'malformed-stage'), archivePath: malformedArchive, zipFn: (_stage, output) => fs.writeFileSync(output, 'not a zip', 'utf8') }), /ZIP 校验解压失败/);
  console.log(JSON.stringify({ status: 'ok', zip: path.basename(archive), portableReady: report.portableReady, version: extractedManifest.version, archiveSha256: actualArchiveHash }));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
