'use strict';

process.stderr.write([
  'scope-restore-live-regression.cjs is retired and is not current verification evidence.',
  'Use `pnpm scope-icon:check` and `pnpm scope-icon-hidden:check` for the maintained synthetic checks.',
  'Native desktop behavior still requires manual verification; this retired entry does not run Electron or claim a pass.',
].join('\n') + '\n');
process.exitCode = 1;
