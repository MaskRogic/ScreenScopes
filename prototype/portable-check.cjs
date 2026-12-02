'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validVersion } = require('./version-source.cjs');

const PORTABLE_SCHEMA_VERSION = 1;
const REQUIRED_APP_FILES = Object.freeze([
  'Start-ScreenScopes.cmd',
  'prototype/main.cjs',
  'prototype/version-source.cjs',
  'prototype/index.html',
  'prototype/overlay.html',
  'prototype/overlay.js',
  'prototype/i18n.js',
  'prototype/scope-mini.html',
  'prototype/scope-mini.css',
  'prototype/scope-mini.js',
  'prototype/scope-mini-geometry.cjs',
  'prototype/preload.cjs',
  'prototype/renderer.js',
  'prototype/onboarding.js',
  'prototype/style.css',
  'prototype/analyze.js',
  'prototype/analysis-node-worker.cjs',
  'prototype/analysis-transfer.cjs',
  'prototype/electron-capture.cjs',
  'prototype/analysis-worker.js',
  'prototype/reference-worker.js',
  'prototype/chart-surface.js',
  'prototype/chart-projection.js',
  'prototype/chart-statistics.js',
  'prototype/reference-comparison.js',
  'prototype/reference-session.js',
  'prototype/reference-recovery.cjs',
  'prototype/selection-overlay-state.cjs',
  'prototype/window-interaction.cjs',
  'prototype/window-state-trace.cjs',
  'prototype/shortcut-config.cjs',
  'prototype/layout-state.cjs',
  'prototype/product-state.cjs',
  'prototype/worker-lifecycle.cjs',
  'prototype/capture-experiments/resident-worker-contract.cjs',
  'prototype/capture-experiments/capture-geometry.cjs',
  'prototype/capture-experiments/panel-placement.cjs',
  'prototype/capture-experiments/reference-panel-placement.cjs',
  'prototype/selection-adjustment.cjs',
  'prototype/capture-worker.ps1',
  'prototype/Desktop.cs',
  'prototype/portable-launch.ps1',
]);
const OPTIONAL_APP_FILES = Object.freeze([
  'prototype/histogram.js',
]);
const REQUIRED_DISTRIBUTION_FILES = Object.freeze([
  'LICENSE', 'THIRD_PARTY_NOTICES.md', 'BUILDING.md', 'SOURCE.zip', 'SOURCE.md',
  'runtime/LICENSE', 'runtime/LICENSES.chromium.html',
]);
const RUNTIME_CANDIDATES = Object.freeze([
  'electron.exe',
  'runtime/electron.exe',
  'node_modules/electron/dist/electron.exe',
]);
const WORKER_CANDIDATES = Object.freeze([
  'native-dxgi-worker.exe',
  'runtime/native-dxgi-worker.exe',
  '.cache/dxgi-worker/native-dxgi-worker.exe',
]);

function exists(root, relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function firstExisting(root, candidates) {
  return candidates.find(candidate => exists(root, candidate)) || null;
}

function sha256(root, relativePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, relativePath))).digest('hex');
}

function isMutableRuntimePath(relativePath) {
  return relativePath === '.cache/prototype-user-data'
    || relativePath === '.cache/verification'
    || /^\.cache\/(?:prototype-session-\d+|verify-user-data-\d+)(?:\/|$)/.test(relativePath);
}

function isLauncherLog(relativePath) {
  return /^\.cache\/portable-launch-\d+\.(?:stdout|stderr)\.log$/.test(relativePath);
}

function findForbiddenInstallPaths(root) {
  const forbidden = [];
  // Portable entry points run directly. Installer scripts are forbidden under
  // both supported entry-point directories, regardless of the package name.
  for (const directory of ['', 'prototype']) {
    const absolute = path.join(root, directory);
    if (!fs.existsSync(absolute)) continue;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const installer = /^install.*\.(cmd|ps1)$/i.test(entry.name);
      // The portable contract has one root manifest; other package manifests
      // can retain obsolete installation metadata and must not ship.
      const otherManifest = !directory && /-manifest\.json$/i.test(entry.name) && !/^portable-manifest\.json$/i.test(entry.name);
      if (installer || otherManifest) forbidden.push(directory ? `${directory}/${entry.name}` : entry.name);
    }
  }
  return forbidden.sort();
}

function inspectPortableLayout(root, options = {}) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const appFiles = REQUIRED_APP_FILES.map(relativePath => ({ relativePath, present: exists(resolvedRoot, relativePath) }));
  const runtime = firstExisting(resolvedRoot, RUNTIME_CANDIDATES);
  const worker = firstExisting(resolvedRoot, WORKER_CANDIDATES);
  const launcherPath = options.launcher || 'prototype/portable-launch.ps1';
  const launcherPresent = exists(resolvedRoot, launcherPath);
  const launcherText = launcherPresent ? fs.readFileSync(path.join(resolvedRoot, launcherPath), 'utf8') : '';
  const launcherRequiresNode = /(?:^|[;&|]\s*)(?:node(?:\.exe)?|pnpm)(?:\s|$)/im.test(launcherText);
  const missingAppFiles = appFiles.filter(item => !item.present).map(item => item.relativePath);
  const missingDistributionFiles = REQUIRED_DISTRIBUTION_FILES.filter(relative => !exists(resolvedRoot, relative));
  const forbiddenInstallPaths = findForbiddenInstallPaths(resolvedRoot);
  const commandLaunchers = [];
  function collectLaunchers(directory, relative = '') {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const rel = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) collectLaunchers(path.join(directory, entry.name), rel);
      else if (/\.cmd$/i.test(entry.name)) commandLaunchers.push(rel);
    }
  }
  collectLaunchers(resolvedRoot);
  const requireWorker = options.requireDxgiWorker !== false;
  let manifest = null;
  const manifestPath = path.join(resolvedRoot, 'PORTABLE-MANIFEST.json');
  if (fs.existsSync(manifestPath)) {
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
    catch (error) { manifest = { parseError: error.message }; }
  }
  const checks = {
    schemaVersion: PORTABLE_SCHEMA_VERSION,
    root: resolvedRoot,
    appFiles,
    runtime: runtime ? { relativePath: runtime, present: true } : { relativePath: null, present: false },
    worker: worker ? { relativePath: worker, present: true } : { relativePath: null, present: false },
    launcher: { relativePath: launcherPath, present: launcherPresent, requiresNode: launcherRequiresNode },
    nodeRequiredByPortableLauncher: launcherRequiresNode,
    visualStudioRequiredAtRuntime: false,
    nodeRequiredAtRuntime: false,
    missingAppFiles,
    missingDistributionFiles,
    forbiddenInstallPaths,
    commandLaunchers,
    manifestVersion: validVersion(manifest?.version),
    diagnostics: [],
    integrity: { checked: false, mismatches: [] },
  };
  if (missingAppFiles.length) checks.diagnostics.push(`缺少应用文件: ${missingAppFiles.join(', ')}`);
  if (missingDistributionFiles.length) checks.diagnostics.push(`缺少许可或对应源码文件: ${missingDistributionFiles.join(', ')}`);
  if (forbiddenInstallPaths.length) checks.diagnostics.push(`便携包包含已废弃安装路径: ${forbiddenInstallPaths.join(', ')}`);
  if (commandLaunchers.length !== 1 || commandLaunchers[0] !== 'Start-ScreenScopes.cmd') checks.diagnostics.push(`便携包必须且只能包含根目录 Start-ScreenScopes.cmd: ${commandLaunchers.join(', ') || 'none'}`);
  if (!runtime) checks.diagnostics.push('缺少 Electron runtime electron.exe；便携包不能依赖用户安装 Node。');
  if (requireWorker && !worker) checks.diagnostics.push('缺少预构建 native-dxgi-worker.exe；DXGI 后端不能在终端机现场编译。');
  if (launcherRequiresNode) checks.diagnostics.push('当前 launch.ps1 是开发入口，仍通过 Node 启动；便携入口需要改为直接启动 Electron runtime。');
  const expectedHashes = options.expectedHashes || manifest?.fileHashes;
  if (manifest?.parseError) checks.diagnostics.push(`便携 manifest 无法解析: ${manifest.parseError}`);
  if (manifest && !checks.manifestVersion) checks.diagnostics.push('便携 manifest 缺少有效 version；运行时 footer 无法可靠显示产品版本。');
  if (manifest && !expectedHashes) checks.diagnostics.push('便携 manifest 缺少运行时文件哈希。');
  if (expectedHashes && typeof expectedHashes === 'object') {
    checks.integrity.checked = true;
    const actualFiles = new Set();
    function collectFiles(directory, relative = '') {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const rel = path.posix.join(relative, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (isMutableRuntimePath(rel)) continue;
          collectFiles(path.join(directory, entry.name), rel);
        } else if (rel !== 'PORTABLE-MANIFEST.json' && !isLauncherLog(rel)) actualFiles.add(rel);
      }
    }
    collectFiles(resolvedRoot);
    for (const [relativePath, expected] of Object.entries(expectedHashes)) {
      actualFiles.delete(relativePath);
      if (!exists(resolvedRoot, relativePath)) { checks.integrity.mismatches.push(`${relativePath}: missing`); continue; }
      const actual = sha256(resolvedRoot, relativePath);
      if (actual !== expected) checks.integrity.mismatches.push(`${relativePath}: ${actual} != ${expected}`);
    }
    for (const relativePath of actualFiles) checks.integrity.mismatches.push(`${relativePath}: unexpected`);
    if (checks.integrity.mismatches.length) checks.diagnostics.push(`便携文件哈希不匹配: ${checks.integrity.mismatches.join(', ')}`);
  }
  checks.portableReady = checks.missingAppFiles.length === 0 && missingDistributionFiles.length === 0 && checks.forbiddenInstallPaths.length === 0 && commandLaunchers.length === 1 && commandLaunchers[0] === 'Start-ScreenScopes.cmd' && Boolean(runtime) && (!requireWorker || Boolean(worker)) && !launcherRequiresNode
    && !manifest?.parseError && (!manifest || (Boolean(checks.manifestVersion) && Boolean(expectedHashes))) && checks.integrity.mismatches.length === 0;
  return checks;
}

function assertPortableReady(report) {
  if (!report || report.schemaVersion !== PORTABLE_SCHEMA_VERSION) throw new Error('便携检查报告 schema 无效');
  if (!report.portableReady) throw new Error(report.diagnostics.join('；') || '便携目录未就绪');
  return report;
}

if (require.main === module) {
  const rootArg = process.argv.find(value => value.startsWith('--root='));
  const requireWorker = !process.argv.includes('--allow-missing-worker');
  const report = inspectPortableLayout(rootArg ? rootArg.slice('--root='.length) : process.cwd(), { requireDxgiWorker: requireWorker });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.portableReady ? 0 : 1;
}

module.exports = { findForbiddenInstallPaths, PORTABLE_SCHEMA_VERSION, REQUIRED_APP_FILES, REQUIRED_DISTRIBUTION_FILES, OPTIONAL_APP_FILES, inspectPortableLayout, assertPortableReady, sha256 };
