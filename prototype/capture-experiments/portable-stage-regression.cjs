'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MANIFEST_NAME, stagePortable } = require('../portable-stage.cjs');
const { REQUIRED_APP_FILES } = require('../portable-check.cjs');
const { releasePortable } = require('../portable-release.cjs');
const { WINDOWS_POWERSHELL_ARCHIVE_IMPORT } = require('../powershell-archive.cjs');
const installerFixtures = require('./portable-installer-fixtures.cjs');
const { ROOT_FILES, REQUIRED_SOURCE_FILES, PUBLIC_DOC_FILES, sourceFiles } = require('../source-archive.cjs');
const { spawnSync } = require('node:child_process');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const archiveModuleIsolationChild = process.argv.includes('--archive-module-isolation-child');
function assertLocalMarkdownLinksResolve(markdown, markdownPath, root) {
  for (const [, destination] of markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(destination)) continue;
    const target = destination.split(/[?#]/, 1)[0];
    if (!target) continue;
    assert.ok(fs.existsSync(path.resolve(root, path.dirname(markdownPath), target)), `${markdownPath} source link resolves: ${destination}`);
  }
}

if (!archiveModuleIsolationChild) {
  assertArchiveModuleIsolation();
  process.exit(0);
}

for (const relativePath of ['Docs/Portable-README.md', 'Docs/Dependencies.md']) {
  assertLocalMarkdownLinksResolve(fs.readFileSync(path.join(repositoryRoot, relativePath), 'utf8'), relativePath, repositoryRoot);
}

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8');
const portableLaunchSource = fs.readFileSync(path.join(__dirname, '..', 'portable-launch.ps1'), 'utf8');
assert.match(mainSource, /dxgiWorkerPath=fs\.existsSync\(bundledWorkerPath\)\?bundledWorkerPath:cachedWorkerPath/);
assert.match(mainSource, /dxgiNative=spawn\(dxgiWorkerPath,\[\]/, 'DXGI spawn must use the selected portable worker path');
assert.match(portableLaunchSource, /Start-Process[\s\S]*-WindowStyle Hidden[\s\S]*-Wait[\s\S]*-PassThru/, 'portable launcher must hide the helper process, wait for Electron, and propagate its exit code');
assert.match(portableLaunchSource, /Remove-Item Env:ELECTRON_RUN_AS_NODE/, 'portable launcher must clear Electron run-as-node mode');
assert.match(fs.readFileSync(path.resolve(__dirname, '..', '..', 'Start-ScreenScopes.cmd'), 'utf8'), /portable-launch\.ps1" --backend=dxgi %\*/);
assert.doesNotMatch(fs.readFileSync(path.resolve(__dirname, '..', '..', 'Start-ScreenScopes.cmd'), 'utf8'), /backend=gdi/);
assert.match(mainSource, /Use the default Start-ScreenScopes\.cmd entry/);
assert.match(mainSource, /请使用根目录默认入口 Start-ScreenScopes\.cmd/);
assert.doesNotMatch(mainSource, /Start-ScreenScopes-GDI\.cmd/);

const source = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-stage-source-'));
const output = path.join(source, '.cache', 'portable');
try {
  for (const relativePath of [
    ...REQUIRED_APP_FILES,
    ...ROOT_FILES,
    ...REQUIRED_SOURCE_FILES,
    ...PUBLIC_DOC_FILES,
    'prototype/capture-experiments/native-dxgi-worker.cpp', 'prototype/capture-experiments/build-resident-worker.ps1',
    'prototype/portable-launch.ps1', 'prototype/portable-check.cjs', 'Docs/Portable-README.md', 'THIRD_PARTY_NOTICES.md', 'Docs/Dependencies.md', 'Docs/Usage.md',
    'node_modules/electron/package.json',
    'node_modules/electron/dist/electron.exe', 'node_modules/electron/dist/LICENSE', 'node_modules/electron/dist/LICENSES.chromium.html', 'node_modules/electron/dist/resources/app.asar',
    '.cache/dxgi-worker/native-dxgi-worker.exe',
  ]) {
    const target = path.join(source, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'fixture', 'utf8');
  }
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version: '0.1.0-portable-stage-fixture' }), 'utf8');
  fs.writeFileSync(path.join(source, 'node_modules/electron/package.json'), JSON.stringify({ version: '44.12.1' }), 'utf8');
  fs.writeFileSync(path.join(source, 'THIRD_PARTY_NOTICES.md'), 'third-party license notes', 'utf8');
  for (const relativePath of ['Docs/Portable-README.md', 'Docs/Dependencies.md']) {
    fs.copyFileSync(path.join(repositoryRoot, relativePath), path.join(source, relativePath));
  }
  fs.mkdirSync(path.join(source, '.git'), { recursive: true });
  fs.writeFileSync(path.join(source, '.git', 'private.json'), 'must not distribute');
  fs.mkdirSync(path.join(source, 'prototype', 'private-archive'), { recursive: true });
  fs.writeFileSync(path.join(source, 'prototype', 'private-archive', 'conversation.js'), 'must not distribute');
  fs.writeFileSync(path.join(source, 'prototype', 'native-worker.exe'), 'must not distribute');
  assert.equal(sourceFiles(source).some(file => /private|\.exe$|\.git\//.test(file)), false, 'source archive excludes private directories and binaries');
  const result = stagePortable(source, output);
  assert.equal(result.manifest.portableReady, true);
  assert.equal(result.manifest.pixelsPersisted, false);
  assert.equal(typeof result.manifest.fileHashes['prototype/capture-experiments/reference-panel-placement.cjs'], 'string');
  assert.equal(fs.existsSync(path.join(output, 'prototype/capture-experiments/reference-panel-placement.cjs')), true);
  assert.equal(typeof result.manifest.fileHashes['prototype/window-state-trace.cjs'], 'string');
  assert.equal(typeof result.manifest.fileHashes['prototype/reference-recovery.cjs'], 'string');
  assert.equal(fs.existsSync(path.join(output, 'runtime', 'electron.exe')), true);
  assert.equal(fs.existsSync(path.join(output, 'runtime', 'native-dxgi-worker.exe')), true);
  assert.equal(fs.existsSync(path.join(output, 'Start-ScreenScopes.cmd')), true);
  assert.deepEqual(result.report.commandLaunchers, ['Start-ScreenScopes.cmd']);
  assert.equal(fs.existsSync(path.join(output, 'prototype', 'Start-ScreenScopes.cmd')), false);
  assert.equal(fs.readFileSync(path.join(output, 'THIRD_PARTY_NOTICES.md'), 'utf8'), 'third-party license notes');
  const readme = fs.readFileSync(path.join(output, 'README.md'), 'utf8');
  for (const link of readme.matchAll(/\]\(([^)]+)\)/g)) assert.ok(fs.existsSync(path.join(output, link[1])), `relocated README link resolves: ${link[1]}`);
  assert.match(readme, /\[SOURCE\.zip\]\(SOURCE\.zip\)/, 'portable root README must link to its generated source archive');
  assert.match(readme, /\[SOURCE\.md\]\(SOURCE\.md\)/, 'portable root README must link to its generated source guide');
  const extractedSource = path.join(source, '.cache', 'extracted-source');
  const expand = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ErrorActionPreference='Stop'; ${WINDOWS_POWERSHELL_ARCHIVE_IMPORT}; Expand-Archive -LiteralPath '${path.join(output, 'SOURCE.zip').replace(/'/g, "''")}' -DestinationPath '${extractedSource.replace(/'/g, "''")}'`], { encoding: 'utf8' });
  assert.equal(expand.status, 0, expand.stderr || expand.stdout);
  for (const relative of [...ROOT_FILES, ...REQUIRED_SOURCE_FILES]) assert.equal(fs.readFileSync(path.join(extractedSource, relative), 'utf8'), fs.readFileSync(path.join(source, relative), 'utf8'), `matching corresponding source: ${relative}`);
  const sourceContents = JSON.parse(fs.readFileSync(path.join(extractedSource, 'SOURCE-CONTENTS.json'), 'utf8'));
  assert.deepEqual(sourceContents.files, result.manifest.correspondingSource.files);
  assert.equal(fs.existsSync(path.join(extractedSource, '.git')), false);
  assert.equal(fs.existsSync(path.join(extractedSource, 'prototype/private-archive')), false);
  assert.equal(fs.existsSync(path.join(extractedSource, 'prototype/native-worker.exe')), false);
  assert.equal(fs.existsSync(path.join(output, 'Docs/Portable-README.md')), false, 'portable README source is staged only at package root');
  for (const forbidden of installerFixtures) assert.equal(fs.existsSync(path.join(output, forbidden)), false, `${forbidden} must not ship`);
  for (const relativePath of ['scope-mini.html', 'scope-mini.css', 'scope-mini.js', 'selection-adjustment.cjs']) assert.equal(fs.existsSync(path.join(output, 'prototype', relativePath)), true, `${relativePath} is included in portable staging`);
  for (const relativePath of ['run.cjs', 'portable-stage.cjs', 'capture-experiments/portable-stage-regression.cjs']) assert.equal(fs.existsSync(path.join(output, 'prototype', relativePath)), false, `${relativePath} is not a runtime file`);
  assert.equal(Object.keys(result.manifest.fileHashes).length, countFiles(output) - 1, 'manifest covers all staged files except its self-referential manifest');
  assert.equal(fs.existsSync(path.join(output, MANIFEST_NAME)), true);
  const originalManifest = fs.readFileSync(path.join(output, MANIFEST_NAME), 'utf8');
  fs.renameSync(path.join(source, 'LICENSE'), path.join(source, 'LICENSE.held'));
  assert.throws(() => stagePortable(source, output), /Missing source archive input: LICENSE/);
  assert.equal(fs.readFileSync(path.join(output, MANIFEST_NAME), 'utf8'), originalManifest, 'missing license preserves existing staging output');
  fs.renameSync(path.join(source, 'LICENSE.held'), path.join(source, 'LICENSE'));
  const requiredPayload = path.join(source, 'prototype', 'selection-adjustment.cjs');
  fs.renameSync(requiredPayload, `${requiredPayload}.held`);
  assert.throws(() => stagePortable(source, path.join(source, '.cache', 'missing-payload')), /缺少 staging 输入/);
  fs.renameSync(`${requiredPayload}.held`, requiredPayload);
  const archive = path.join(source, 'portable.zip');
  fs.writeFileSync(archive, 'previous release', 'utf8');
  for (const forbidden of installerFixtures) {
    const target = path.join(source, forbidden);
    fs.writeFileSync(target, 'fixture', 'utf8');
    assert.throws(() => stagePortable(source, output), /安装路径/, `${forbidden} must block staging`);
    assert.throws(() => releasePortable({
      sourceRoot: source, stageRoot: output, archivePath: path.join(source, `rejected-${forbidden.replace(/[^a-z0-9]/gi, '_')}.zip`),
      zipFn: () => assert.fail('installer contamination must be rejected before ZIP creation'),
    }), /安装路径/, `${forbidden} must block release`);
    assert.equal(fs.readFileSync(path.join(output, MANIFEST_NAME), 'utf8'), originalManifest, 'rejected source preserves the previous stage');
    assert.equal(fs.readFileSync(archive, 'utf8'), 'previous release', 'rejected source preserves the previous archive');
    fs.rmSync(target);
  }
  const staleSource = path.join(source, 'prototype', 'capture-experiments', 'native-dxgi-worker.cpp');
  const staleWorker = path.join(source, '.cache', 'dxgi-worker', 'native-dxgi-worker.exe');
  const now = Date.now() / 1000;
  fs.utimesSync(staleWorker, now - 10, now - 10);
  assert.throws(() => stagePortable(source, path.join(source, '.cache', 'portable-stale')), /worker is stale/);
  assert.ok(fs.existsSync(staleSource));
  assert.throws(() => stagePortable(source, source), /项目根目录/);
  assert.throws(() => stagePortable(source, path.dirname(source)), /父目录/);
  assert.throws(() => stagePortable(source, path.parse(source).root), /文件系统根目录/);
  const external = path.join(source, 'existing-external');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'keep.txt'), 'keep');
  assert.throws(() => stagePortable(source, external), /拒绝覆盖/);
  assert.equal(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8'), 'keep');
  const existingArchive = path.join(source, 'existing.zip');
  fs.writeFileSync(existingArchive, 'preserve archive');
  assert.throws(() => releasePortable({ sourceRoot: source, stageRoot: output, archivePath: existingArchive }), /ZIP 输出文件已存在/);
  assert.equal(fs.readFileSync(existingArchive, 'utf8'), 'preserve archive');
  console.log(JSON.stringify({ status: 'ok', portableReady: true, workerBundled: true, rejectedStageCases: installerFixtures.length, rejectedReleaseCases: installerFixtures.length }));
} finally {
  fs.rmSync(source, { recursive: true, force: true });
}

function countFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).reduce((count, entry) => count + (entry.isDirectory() ? countFiles(path.join(directory, entry.name)) : 1), 0);
}

function assertArchiveModuleIsolation() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-archive-module-'));
  const moduleRoot = path.join(temporary, 'modules');
  const moduleDirectory = path.join(moduleRoot, 'Microsoft.PowerShell.Archive');
  const modulePath = path.join(moduleDirectory, 'Microsoft.PowerShell.Archive.psd1');
  const moduleSource = path.join(moduleDirectory, 'Microsoft.PowerShell.Archive.psm1');
  try {
    fs.mkdirSync(moduleDirectory, { recursive: true });
    fs.writeFileSync(moduleSource, [
      "function Compress-Archive { throw 'SCREENSCOPES_POISONED_ARCHIVE_MODULE' }",
      "function Expand-Archive { throw 'SCREENSCOPES_POISONED_ARCHIVE_MODULE' }",
      'Export-ModuleMember -Function Compress-Archive, Expand-Archive',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(modulePath, [
      '@{',
      "  RootModule = 'Microsoft.PowerShell.Archive.psm1'",
      "  ModuleVersion = '99.0.0'",
      "  GUID = '4d138c26-4ac3-4e25-8def-c6b9a66d6f54'",
      "  FunctionsToExport = @('Compress-Archive', 'Expand-Archive')",
      '  CmdletsToExport = @()',
      '  VariablesToExport = @()',
      '  AliasesToExport = @()',
      '}',
      '',
    ].join('\n'), 'utf8');

    const environment = {
      ...process.env,
      PSModulePath: [moduleRoot, process.env.PSModulePath].filter(Boolean).join(path.delimiter),
    };
    for (const invocation of [
      "Compress-Archive -Path 'unused' -DestinationPath 'unused.zip'",
      "Expand-Archive -LiteralPath 'unused.zip' -DestinationPath 'unused'",
    ]) {
      const probe = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference='Stop'; ${invocation}`], {
        encoding: 'utf8', windowsHide: true, env: environment,
      });
      assert.notEqual(probe.status, 0, `${invocation} must be intercepted by the test module`);
      assert.match(`${probe.stdout}\n${probe.stderr}`, /SCREENSCOPES_POISONED_ARCHIVE_MODULE/, `${invocation} must load the higher-version PSModulePath fixture`);
    }

    const regression = spawnSync(process.execPath, [__filename, '--archive-module-isolation-child'], {
      cwd: repositoryRoot, encoding: 'utf8', windowsHide: true, env: environment,
    });
    assert.equal(regression.status, 0, `portable-stage Archive call sites must use the bundled Windows PowerShell module:\n${regression.stderr || regression.stdout}`);
    const report = JSON.parse(regression.stdout);
    assert.equal(report.status, 'ok', 'portable-stage regression must pass under the poisoned PSModulePath');
    console.log(JSON.stringify({ ...report, archiveModuleIsolation: 'verified', poisonProbes: 2 }));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
