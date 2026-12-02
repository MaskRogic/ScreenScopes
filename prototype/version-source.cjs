'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SAFE_FALLBACK_VERSION = '0.0.0';
const MAX_VERSION_LENGTH = 128;

function validVersion(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= MAX_VERSION_LENGTH && !/\s/.test(value.trim())
    ? value.trim()
    : null;
}

function readJsonVersion(filePath) {
  try {
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'))?.version;
    return validVersion(value);
  } catch {
    return null;
  }
}

function uniquePaths(paths) {
  return [...new Set(paths.filter(Boolean).map(filePath => path.resolve(filePath)))];
}

/**
 * Resolve the product version without shipping the development package.json.
 * A portable package's manifest lives beside the prototype directory, while
 * development runs use the repository package.json before Electron metadata.
 */
function resolveAppVersion({ app = null, mainDir = __dirname, cwd = process.cwd(), packagePath = null } = {}) {
  let appPath = null;
  try {
    appPath = typeof app?.getAppPath === 'function' ? app.getAppPath() : null;
  } catch {
    appPath = null;
  }

  const manifestPaths = uniquePaths([
    path.join(mainDir, '..', 'PORTABLE-MANIFEST.json'),
    appPath && path.join(appPath, 'PORTABLE-MANIFEST.json'),
    appPath && path.join(appPath, '..', 'PORTABLE-MANIFEST.json'),
    path.join(cwd, 'PORTABLE-MANIFEST.json'),
  ]);
  for (const manifestPath of manifestPaths) {
    const version = readJsonVersion(manifestPath);
    if (version) return version;
  }

  const developmentPackagePath = packagePath || path.join(mainDir, '..', 'package.json');
  const packageVersion = readJsonVersion(developmentPackagePath);
  if (packageVersion) return packageVersion;

  try {
    const electronVersion = validVersion(typeof app?.getVersion === 'function' ? app.getVersion() : null);
    if (electronVersion) return electronVersion;
  } catch {
    // Electron metadata is optional and may be unavailable during startup.
  }
  return SAFE_FALLBACK_VERSION;
}

module.exports = { SAFE_FALLBACK_VERSION, resolveAppVersion, validVersion };
