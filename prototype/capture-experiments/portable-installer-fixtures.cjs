'use strict';

// Historical entry points and generic variants must all fail the portable contract.
module.exports = Object.freeze([
  'Install-InternalTrial.cmd',
  'prototype/Install-InternalTrial.cmd',
  'prototype/install-internal-trial.ps1',
  'INTERNAL-TRIAL-MANIFEST.json',
  'Install-Legacy.cmd',
  'prototype/Install-Legacy.cmd',
  'prototype/install-legacy.ps1',
  'LEGACY-MANIFEST.json',
  'INSTALL-CUSTOM.CMD',
  'prototype/Install-Custom.PS1',
  'CUSTOM-MANIFEST.JSON',
]);
