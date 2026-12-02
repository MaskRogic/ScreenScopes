'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { stagePortable } = require('./portable-stage.cjs');
const { inspectPortableLayout } = require('./portable-check.cjs');
const { ROOT_FILES, REQUIRED_SOURCE_FILES } = require('./source-archive.cjs');
const { WINDOWS_POWERSHELL_ARCHIVE_IMPORT } = require('./powershell-archive.cjs');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_STAGE = path.join(ROOT, '.cache', 'portable');
const DEFAULT_ZIP = path.join(ROOT, '.cache', 'ScreenScopes-Portable.zip');
const DEFAULT_SHA = `${DEFAULT_ZIP}.sha256`;

function zipDirectory(stageRoot, archivePath) {
  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  if (fs.existsSync(archivePath)) throw new Error('ZIP 输出文件已存在，拒绝覆盖');
  const script = [
    '$ErrorActionPreference = "Stop"',
    WINDOWS_POWERSHELL_ARCHIVE_IMPORT,
    `$stage = '${stageRoot.replace(/'/g, "''")}'`,
    `$archive = '${archivePath.replace(/'/g, "''")}'`,
    "Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $archive -Force",
  ].join(';');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`ZIP 创建失败: ${result.stderr || result.stdout || result.status}`);
  if (!fs.existsSync(archivePath)) throw new Error('ZIP 创建后文件不存在');
}

function releasePortable({ sourceRoot = ROOT, stageRoot = DEFAULT_STAGE, archivePath = DEFAULT_ZIP, shaPath = null, zipFn = zipDirectory } = {}) {
  shaPath = shaPath || `${archivePath}.sha256`;
  if (fs.existsSync(archivePath)) throw new Error('ZIP 输出文件已存在，拒绝覆盖');
  if (fs.existsSync(shaPath)) throw new Error('SHA-256 输出文件已存在，拒绝覆盖');
  const staged = stagePortable(sourceRoot, stageRoot);
  const stageReport = inspectPortableLayout(stageRoot);
  if (!stageReport.portableReady) throw new Error(`release staging 未通过: ${stageReport.diagnostics.join('; ')}`);
  zipFn(stageRoot, archivePath);
  const verifyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-release-'));
  try {
    const expand = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference = 'Stop'; ${WINDOWS_POWERSHELL_ARCHIVE_IMPORT}; Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${verifyRoot.replace(/'/g, "''")}' -Force`], { encoding: 'utf8' });
    if (expand.status !== 0) throw new Error(`ZIP 校验解压失败: ${expand.stderr || expand.stdout || expand.status}`);
    const archiveReport = inspectPortableLayout(verifyRoot);
    if (!archiveReport.portableReady) throw new Error(`ZIP 解压后便携检查失败: ${archiveReport.diagnostics.join('; ')}`);
    const archiveManifestPath = path.join(verifyRoot, 'PORTABLE-MANIFEST.json');
    const archiveManifest = JSON.parse(fs.readFileSync(archiveManifestPath, 'utf8'));
    if (archiveManifest.workerSha256 !== crypto.createHash('sha256').update(fs.readFileSync(path.join(verifyRoot, archiveReport.worker.relativePath))).digest('hex')) {
      throw new Error('ZIP 解压后 workerSha256 校验失败');
    }
    for (const [relativePath, expected] of Object.entries(archiveManifest.fileHashes || {})) {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(verifyRoot, relativePath))).digest('hex');
      if (actual !== expected) throw new Error(`ZIP 解压后 fileHashes 校验失败: ${relativePath}`);
    }
    const sourceRoot = path.join(verifyRoot, '.source-verification');
    const expandSource = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `$ErrorActionPreference = 'Stop'; ${WINDOWS_POWERSHELL_ARCHIVE_IMPORT}; Expand-Archive -LiteralPath '${path.join(verifyRoot, 'SOURCE.zip').replace(/'/g, "''")}' -DestinationPath '${sourceRoot.replace(/'/g, "''")}'`], { encoding: 'utf8', windowsHide: true });
    if (expandSource.status !== 0) throw new Error(`Corresponding source ZIP extraction failed: ${expandSource.stderr || expandSource.stdout || expandSource.status}`);
    const sourceContents = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'SOURCE-CONTENTS.json'), 'utf8'));
    if (JSON.stringify(sourceContents.files) !== JSON.stringify(archiveManifest.correspondingSource?.files)) throw new Error('Corresponding source inventory does not match the portable manifest');
    for (const relative of [...ROOT_FILES, ...REQUIRED_SOURCE_FILES]) {
      if (!sourceContents.files[relative]) throw new Error(`Corresponding source inventory omits ${relative}`);
    }
    for (const [relative, expected] of Object.entries(sourceContents.files)) {
      if (path.isAbsolute(relative) || path.posix.normalize(relative) !== relative || relative.startsWith('../') || relative.includes('\\')) throw new Error('Invalid corresponding source path');
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceRoot, relative))).digest('hex');
      if (actual !== expected) throw new Error(`Corresponding source hash mismatch: ${relative}`);
    }
    const sourceHashPaths = { main: 'prototype/main.cjs', workerCpp: 'prototype/capture-experiments/native-dxgi-worker.cpp', workerBuild: 'prototype/capture-experiments/build-resident-worker.ps1' };
    for (const [key, relative] of Object.entries(sourceHashPaths)) {
      if (archiveManifest.sourceHashes?.[key] !== sourceContents.files[relative]) throw new Error(`Corresponding source does not match the build input: ${relative}`);
    }
  } finally {
    fs.rmSync(verifyRoot, { recursive: true, force: true });
  }
  const archiveSha256 = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
  fs.mkdirSync(path.dirname(shaPath), { recursive: true });
  fs.writeFileSync(shaPath, `${archiveSha256}  ${path.basename(archivePath)}\n`, 'utf8');
  return {
    archivePath,
    shaPath,
    archiveSha256,
    version: staged.manifest.version,
    manifest: staged.manifest,
    stageReport,
  };
}

if (require.main === module) {
  const sourceArg = process.argv.find(value => value.startsWith('--source='));
  const stageArg = process.argv.find(value => value.startsWith('--stage='));
  const archiveArg = process.argv.find(value => value.startsWith('--out='));
  try {
    console.log(JSON.stringify(releasePortable({
      sourceRoot: sourceArg ? sourceArg.slice('--source='.length) : ROOT,
      stageRoot: stageArg ? stageArg.slice('--stage='.length) : DEFAULT_STAGE,
      archivePath: archiveArg ? archiveArg.slice('--out='.length) : DEFAULT_ZIP,
      shaPath: `${archiveArg ? archiveArg.slice('--out='.length) : DEFAULT_ZIP}.sha256`,
    }), null, 2));
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
}

module.exports = { DEFAULT_STAGE, DEFAULT_ZIP, DEFAULT_SHA, releasePortable, zipDirectory };
