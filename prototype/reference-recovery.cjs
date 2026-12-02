'use strict';

// Only the main process owns the session marker. Closing a scope cannot mark
// the application clean; reference analysis remains in the existing store.
function createReferenceRecoverySession({ fs, filePath }) {
  let previous = null;
  let unreadable = false;
  try { previous = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    unreadable = error instanceof SyntaxError;
  }
  let deferred = previous?.deferred === true;
  const needsRecovery = unreadable || Boolean(previous && previous.schemaVersion !== 1) || previous?.cleanExit === false;
  let mode = deferred ? 'deferred' : needsRecovery ? 'recover' : 'restore';
  function write(cleanExit) {
    const path = require('node:path');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ schemaVersion:1, cleanExit, deferred }), 'utf8');
    fs.renameSync(temporary, filePath);
  }
  write(false);
  return {
    status: () => ({ mode }),
    defer() { deferred = true; mode = 'deferred'; write(false); },
    restored() { deferred = false; mode = 'restore'; write(false); },
    close() { write(true); },
  };
}
module.exports = { createReferenceRecoverySession };
