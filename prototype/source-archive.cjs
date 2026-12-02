'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { WINDOWS_POWERSHELL_ARCHIVE_IMPORT } = require('./powershell-archive.cjs');

const ROOT_FILES = Object.freeze([
  'LICENSE', 'BUILDING.md', 'README.md', 'THIRD_PARTY_NOTICES.md',
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'Start-ScreenScopes.cmd', 'RunPrototype.cmd',
]);
const OPTIONAL_ROOT_FILES = Object.freeze(['CONTRIBUTING.md', 'SECURITY.md']);
const REQUIRED_SOURCE_FILES = Object.freeze([
  'prototype/source-archive.cjs', 'prototype/public-export.cjs', 'prototype/portable-stage.cjs',
  'prototype/portable-release.cjs', 'prototype/portable-check.cjs', 'prototype/powershell-archive.cjs',
  'prototype/capture-experiments/native-dxgi-worker.cpp',
  'prototype/capture-experiments/build-resident-worker.ps1',
]);
// New documents require an explicit publication decision before distribution.
const PUBLIC_DOC_FILES = Object.freeze([
  'Docs/README.md', 'Docs/CurrentStatus.md', 'Docs/Dependencies.md',
  'Docs/ScreenScopesSpecification.md', 'Docs/PrototypeStatus.md', 'Docs/Usage.md',
  'Docs/DxgiResidentBackend.md', 'Docs/NativeCaptureRoute.md',
  'Docs/DisplayBinding.md', 'Docs/CaptureExclusion.md', 'Docs/ReferenceComparison.md',
  'Docs/MouseLatencyDiagnostic.md', 'Docs/WindowZOrder.md',
  'Docs/Portable-README.md', 'Docs/Releasing.md',
]);
const SOURCE_DIRECTORIES = Object.freeze([
  ['prototype', /\.(?:cjs|js|ps1|cs|cpp|html|css|cmd)$/i],
  ['prototype/capture-experiments', /\.(?:cjs|js|ps1|cs|cpp|html|css)$/i],
  ['.github/workflows', /\.ya?ml$/i],
  ['Assets/ReferenceFixtures', /\.(?:png|md|json)$/i],
]);

function sourceFiles(root) {
  root = path.resolve(root);
  const files = [...ROOT_FILES, ...REQUIRED_SOURCE_FILES, ...PUBLIC_DOC_FILES];
  for (const relative of OPTIONAL_ROOT_FILES) if (fs.existsSync(path.join(root, relative))) files.push(relative);
  for (const [directory, allowed] of SOURCE_DIRECTORIES) {
    const absolute = path.join(root, directory);
    if (!fs.existsSync(absolute)) continue;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error(`Source archive rejects symbolic links: ${directory}/${entry.name}`);
      if (entry.isFile() && allowed.test(entry.name)) files.push(`${directory}/${entry.name}`);
    }
  }
  for (const relative of files) {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute) || !fs.lstatSync(absolute).isFile()) throw new Error(`Missing source archive input: ${relative}`);
    // Reject a linked directory as well as a linked file.
    let parent = path.dirname(absolute);
    while (parent !== root) {
      if (fs.lstatSync(parent).isSymbolicLink()) throw new Error(`Source archive rejects symbolic links: ${relative}`);
      parent = path.dirname(parent);
    }
  }
  return [...new Set(files)].sort();
}

function createSourceArchive(sourceRoot, archivePath) {
  const root = path.resolve(sourceRoot);
  if (fs.existsSync(archivePath)) throw new Error('Source archive output already exists');
  const files = sourceFiles(root);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-source-'));
  try {
    const hashes = {};
    for (const relative of files) {
      const source = path.join(root, relative);
      const target = path.join(temporary, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const bytes = fs.readFileSync(source);
      fs.writeFileSync(target, bytes);
      hashes[relative] = crypto.createHash('sha256').update(bytes).digest('hex');
    }
    fs.writeFileSync(path.join(temporary, 'SOURCE-CONTENTS.json'), `${JSON.stringify({ schemaVersion: 1, files: hashes }, null, 2)}\n`);
    const script = [
      '$ErrorActionPreference = "Stop"',
      WINDOWS_POWERSHELL_ARCHIVE_IMPORT,
      `Compress-Archive -Path '${path.join(temporary, '*').replace(/'/g, "''")}' -DestinationPath '${path.resolve(archivePath).replace(/'/g, "''")}'`,
    ].join(';');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0 || !fs.existsSync(archivePath)) throw new Error(`Source archive creation failed: ${result.stderr || result.stdout || result.error || result.status}`);
    return { relativePath: path.basename(archivePath), files: hashes };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

module.exports = { ROOT_FILES, REQUIRED_SOURCE_FILES, PUBLIC_DOC_FILES, SOURCE_DIRECTORIES, sourceFiles, createSourceArchive };
