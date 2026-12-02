'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createSourceArchive, sourceFiles } = require('./source-archive.cjs');
const { findForbiddenInstallPaths, inspectPortableLayout, REQUIRED_APP_FILES, OPTIONAL_APP_FILES, sha256 } = require('./portable-check.cjs');

const STAGE_SCHEMA_VERSION = 1;
const MANIFEST_NAME = 'PORTABLE-MANIFEST.json';
const DEFAULT_OUTPUT = path.resolve(__dirname, '..', '.cache', 'portable');

function resolveExisting(sourceRoot, relativePath) {
  const absolute = path.resolve(sourceRoot, relativePath);
  if (!fs.existsSync(absolute)) throw new Error(`缺少 staging 输入: ${relativePath}`);
  return absolute;
}

function isWithin(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

function validateOutputPath(sourceRoot, outputRoot) {
  const root = path.parse(outputRoot).root;
  if (outputRoot === root) throw new Error('拒绝把便携 staging 输出到文件系统根目录');
  if (outputRoot === sourceRoot) throw new Error('拒绝把便携 staging 输出覆盖项目根目录');
  if (isWithin(sourceRoot, outputRoot)) throw new Error('拒绝把便携 staging 输出到项目根目录的父目录');
  const internalRoot = path.resolve(sourceRoot, '.cache', 'portable');
  const internal = isWithin(outputRoot, internalRoot);
  const marker = path.join(outputRoot, MANIFEST_NAME);
  if (fs.existsSync(outputRoot) && !internal) {
    throw new Error('外部 staging 目录已存在，拒绝覆盖');
  }
  return { internal, marker };
}

function copy(sourceRoot, outputRoot, relativePath) {
  const source = resolveExisting(sourceRoot, relativePath);
  const target = path.join(outputRoot, relativePath);
  const stat = fs.statSync(source);
  if (!stat.isDirectory()) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { force: true });
    return;
  }
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const childSource = path.join(source, entry.name);
    const childTarget = path.join(target, entry.name);
    fs.cpSync(childSource, childTarget, { recursive: entry.isDirectory(), force: true });
  }
}

function stagePortable(sourceRoot, outputRoot = DEFAULT_OUTPUT) {
  const resolvedSource = path.resolve(sourceRoot || path.resolve(__dirname, '..'));
  const resolvedOutput = path.resolve(outputRoot);
  const outputPolicy = validateOutputPath(resolvedSource, resolvedOutput);
  const forbiddenInstallPaths = findForbiddenInstallPaths(resolvedSource);
  if (forbiddenInstallPaths.length) throw new Error(`便携 staging 源包含已废弃安装路径: ${forbiddenInstallPaths.join(', ')}`);
  const workerSource = resolveExisting(resolvedSource, '.cache/dxgi-worker/native-dxgi-worker.exe');
  const workerCpp = resolveExisting(resolvedSource, 'prototype/capture-experiments/native-dxgi-worker.cpp');
  const workerBuild = resolveExisting(resolvedSource, 'prototype/capture-experiments/build-resident-worker.ps1');
  const workerMtime = fs.statSync(workerSource).mtimeMs;
  const staleInputs = [workerCpp, workerBuild].filter(file => fs.statSync(file).mtimeMs > workerMtime);
  if (staleInputs.length) throw new Error(`DXGI worker is stale; rebuild before staging: ${staleInputs.map(file => path.relative(resolvedSource, file)).join(', ')}`);
  // Check source and legal inputs before replacing an earlier staging output.
  sourceFiles(resolvedSource);
  // The output is a generated staging directory. Remove an older staging
  // snapshot before copying so deleted source files cannot survive into a new
  // package and keep an old manifest claiming readiness.
  if (fs.existsSync(resolvedOutput)) fs.rmSync(resolvedOutput, { recursive: true, force: true });
  fs.mkdirSync(resolvedOutput, { recursive: true });

  for (const relativePath of REQUIRED_APP_FILES) copy(resolvedSource, resolvedOutput, relativePath);
  for (const relativePath of [
    'prototype/capture-worker.ps1', 'prototype/Desktop.cs',
    'Docs/Portable-README.md', 'THIRD_PARTY_NOTICES.md', 'Docs/Dependencies.md', 'Docs/Usage.md', 'LICENSE', 'BUILDING.md',
  ]) copy(resolvedSource, resolvedOutput, relativePath);
  const portableReadme = fs.readFileSync(path.join(resolvedOutput, 'Docs/Portable-README.md'), 'utf8')
    .replace(/`SOURCE\.zip`/g, '[SOURCE.zip](SOURCE.zip)')
    .replace(/`SOURCE\.md`/g, '[SOURCE.md](SOURCE.md)')
    .replace(/\]\(Usage\.md\)/g, '](Docs/Usage.md)')
    .replace(/\]\(Dependencies\.md\)/g, '](Docs/Dependencies.md)')
    .replace(/\]\(\.\.\/THIRD_PARTY_NOTICES\.md\)/g, '](THIRD_PARTY_NOTICES.md)')
    .replace(/\]\(\.\.\/LICENSE\)/g, '](LICENSE)')
    .replace(/\]\(\.\.\/BUILDING\.md\)/g, '](BUILDING.md)');
  fs.writeFileSync(path.join(resolvedOutput, 'README.md'), portableReadme);
  fs.rmSync(path.join(resolvedOutput, 'Docs/Portable-README.md'));
  const correspondingSource = createSourceArchive(resolvedSource, path.join(resolvedOutput, 'SOURCE.zip'));
  fs.writeFileSync(path.join(resolvedOutput, 'SOURCE.md'), '# Corresponding source\n\nThis application is licensed under GPL-3.0-or-later; see LICENSE.\n\nSOURCE.zip contains the matching project source, native worker source, build scripts, package lockfile, and BUILDING.md. Extract it into a new directory and follow BUILDING.md to build a modified application. SOURCE-CONTENTS.json inside the archive records SHA-256 hashes of its source files.\n\nElectron and its bundled components retain their upstream licenses; see THIRD_PARTY_NOTICES.md and the runtime license files.\n');
  for (const relativePath of OPTIONAL_APP_FILES) {
    if (fs.existsSync(path.join(resolvedSource, relativePath))) copy(resolvedSource, resolvedOutput, relativePath);
  }
  const electronPackage = JSON.parse(fs.readFileSync(resolveExisting(resolvedSource, 'node_modules/electron/package.json'), 'utf8'));
  if (electronPackage.version !== '44.10.1') throw new Error(`Electron runtime version must be 44.10.1; found ${electronPackage.version || 'unknown'}`);
  const electronDist = resolveExisting(resolvedSource, 'node_modules/electron/dist');
  for (const relativePath of ['electron.exe', 'LICENSE', 'LICENSES.chromium.html']) {
    resolveExisting(electronDist, relativePath);
  }
  const runtimeTarget = path.join(resolvedOutput, 'runtime');
  fs.mkdirSync(runtimeTarget, { recursive: true });
  fs.cpSync(electronDist, runtimeTarget, { recursive: true, force: true });
  fs.copyFileSync(workerSource, path.join(runtimeTarget, 'native-dxgi-worker.exe'));
  copy(resolvedSource, resolvedOutput, 'prototype/portable-launch.ps1');
  copy(resolvedSource, resolvedOutput, 'prototype/portable-check.cjs');

  const report = inspectPortableLayout(resolvedOutput);
  if (!report.portableReady) throw new Error(`便携 staging 未通过: ${report.diagnostics.join('；')}`);
  function listPayloadFiles(directory, relative = '') {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const rel = path.posix.join(relative, entry.name);
      return entry.isDirectory() ? listPayloadFiles(path.join(directory, entry.name), rel) : [rel];
    });
  }
  const fileHashes = Object.fromEntries(listPayloadFiles(resolvedOutput).map(relativePath => [relativePath, sha256(resolvedOutput, relativePath)]));
  let packageVersion = null;
  try { packageVersion = JSON.parse(fs.readFileSync(path.join(resolvedSource, 'package.json'), 'utf8')).version || null; } catch { /* optional provenance */ }
  const manifest = {
    schemaVersion: STAGE_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    sourceRoot: null,
    outputRoot: null,
    runtime: report.runtime.relativePath,
    worker: report.worker.relativePath,
    launcher: report.launcher.relativePath,
    internalOutput: outputPolicy.internal,
    portableReady: true,
    version: packageVersion,
    provenance: {
      sourceRevision: process.env.SOURCE_REVISION || null,
      sourceContentSha256: crypto.createHash('sha256').update(JSON.stringify(fileHashes)).digest('hex'),
    },
    fileHashes,
    sourceHashes: {
      main: sha256(resolvedSource, 'prototype/main.cjs'),
      workerCpp: sha256(resolvedSource, 'prototype/capture-experiments/native-dxgi-worker.cpp'),
      workerBuild: sha256(resolvedSource, 'prototype/capture-experiments/build-resident-worker.ps1'),
    },
    correspondingSource,
    workerMtime: new Date(workerMtime).toISOString(),
    workerSha256: fileHashes[report.worker.relativePath],
    pixelsPersisted: false,
    originalReferencePixelsPersisted: false,
  };
  fs.writeFileSync(path.join(resolvedOutput, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const finalReport = inspectPortableLayout(resolvedOutput);
  if (!finalReport.portableReady) throw new Error(`便携 manifest 完整性检查失败: ${finalReport.diagnostics.join('；')}`);
  return { manifest, report: finalReport };
}

if (require.main === module) {
  const sourceArg = process.argv.find(value => value.startsWith('--source='));
  const outArg = process.argv.find(value => value.startsWith('--out='));
  try {
    const result = stagePortable(sourceArg ? sourceArg.slice('--source='.length) : path.resolve(__dirname, '..'), outArg ? outArg.slice('--out='.length) : DEFAULT_OUTPUT);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { DEFAULT_OUTPUT, MANIFEST_NAME, STAGE_SCHEMA_VERSION, stagePortable, validateOutputPath };
