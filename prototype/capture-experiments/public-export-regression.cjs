'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT_FILES, REQUIRED_SOURCE_FILES, PUBLIC_DOC_FILES, sourceFiles, createSourceArchive } = require('../source-archive.cjs');
const { exportPublic } = require('../public-export.cjs');
const { WINDOWS_POWERSHELL_ARCHIVE_IMPORT } = require('../powershell-archive.cjs');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-scopes-public-export-'));
const source = path.join(temporary, 'source');
const output = path.join(temporary, 'public');
const extracted = path.join(temporary, 'extracted');
const sentinel = 'PRIVATE-ORIGINAL-CONTENT-SENTINEL';
const excluded = [
  'AGENTS.md', 'Docs/RouteVerification.html', 'Docs/StreamDifferenceExample.html',
  'Docs/RealtimeCaptureResearch.md', 'Docs/DisplayBindingVerification.md',
  'Docs/CaptureExclusionVerification.md', 'Docs/ReferenceComparisonPlan.md',
  'Docs/UnreviewedNotes.md', 'Docs/nested/notes.md',
  '.git/config', '.cache/notes.md', 'node_modules/private.md',
];
function write(relative, content) {
  const target = path.join(source, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}
function inventory(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const relative = `${prefix}${entry.name}`;
    return entry.isDirectory() ? inventory(path.join(directory, entry.name), `${relative}/`) : [relative];
  }).sort();
}
function verifyFiles(directory, hashes) {
  for (const [relative, expected] of Object.entries(hashes)) {
    const bytes = fs.readFileSync(path.join(directory, relative));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), expected, relative);
    assert.equal(bytes.includes(sentinel), false, `private content absent: ${relative}`);
  }
  for (const relative of excluded) assert.equal(fs.existsSync(path.join(directory, relative)), false, `excluded: ${relative}`);
}
try {
  for (const relative of new Set([...ROOT_FILES, ...REQUIRED_SOURCE_FILES, ...PUBLIC_DOC_FILES, '.gitignore'])) {
    write(relative, `public fixture: ${relative}\n`);
  }
  for (const relative of excluded) write(relative, sentinel);
  const files = sourceFiles(source);
  for (const relative of excluded) assert.equal(files.includes(relative), false, `excluded from source inventory: ${relative}`);
  for (const relative of PUBLIC_DOC_FILES) assert.ok(files.includes(relative), `public document included: ${relative}`);

  const exported = exportPublic(source, output);
  assert.equal(exported.historyIncluded, false);
  assert.deepEqual(inventory(output), Object.keys(exported.files).sort());
  assert.deepEqual(Object.keys(exported.files).sort(), [...files, '.gitignore'].sort());
  verifyFiles(output, exported.files);
  assert.throws(() => exportPublic(source, output), /already exists/);
  assert.throws(() => exportPublic(source, path.join(source, 'output')), /outside the source tree/);

  const archive = path.join(temporary, 'SOURCE.zip');
  const archived = createSourceArchive(source, archive);
  const expand = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ErrorActionPreference='Stop'; ${WINDOWS_POWERSHELL_ARCHIVE_IMPORT}; Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${extracted.replace(/'/g, "''")}'`], { encoding: 'utf8', windowsHide: true });
  assert.equal(expand.status, 0, expand.stderr || expand.stdout);
  const contents = JSON.parse(fs.readFileSync(path.join(extracted, 'SOURCE-CONTENTS.json'), 'utf8'));
  assert.deepEqual(contents.files, archived.files);
  assert.deepEqual(Object.keys(contents.files).sort(), files);
  assert.deepEqual(inventory(extracted), [...files, 'SOURCE-CONTENTS.json'].sort());
  verifyFiles(extracted, contents.files);
  assert.equal(fs.existsSync(path.join(extracted, '.gitignore')), false);
  assert.throws(() => createSourceArchive(source, archive), /already exists/);
  fs.rmSync(path.join(source, 'Docs/DisplayBinding.md'));
  assert.throws(() => exportPublic(source, path.join(temporary, 'incomplete')), /Missing source archive input: Docs\/DisplayBinding.md/);
  assert.equal(fs.existsSync(path.join(temporary, 'incomplete')), false, 'missing public document fails before output is created');
  console.log(JSON.stringify({ status: 'ok', sourceFiles: files.length, exportedFiles: Object.keys(exported.files).length, excludedFixtures: excluded.length, sourceHashesVerified: true }));
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
