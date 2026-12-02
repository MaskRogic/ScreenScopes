'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { sourceFiles } = require('./source-archive.cjs');

function exportPublic(sourceRoot, destination) {
  const root = fs.realpathSync(sourceRoot);
  const requestedOutput = path.resolve(destination);
  // Resolve the parent so a directory junction cannot redirect the export into source.
  const output = path.join(fs.realpathSync(path.dirname(requestedOutput)), path.basename(requestedOutput));
  const relative = path.relative(root, output);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('Public export must be outside the source tree');
  }
  if (fs.existsSync(output)) throw new Error('Public export output already exists');
  const files = [...sourceFiles(root), '.gitignore'].sort();
  const ignore = fs.lstatSync(path.join(root, '.gitignore'));
  if (!ignore.isFile() || ignore.isSymbolicLink()) throw new Error('Public export requires a regular .gitignore file');
  const hashes = {};
  fs.mkdirSync(output, { recursive: true });
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file));
    const target = path.join(output, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: 'wx' });
    const expected = crypto.createHash('sha256').update(bytes).digest('hex');
    const copied = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
    if (copied !== expected) throw new Error(`Public export hash mismatch: ${file}`);
    hashes[file] = expected;
  }
  return { schemaVersion: 1, historyIncluded: false, files: hashes };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node prototype/public-export.cjs <new-output-directory>');
    console.log(JSON.stringify(exportPublic(path.resolve(__dirname, '..'), process.argv[2]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { exportPublic };
