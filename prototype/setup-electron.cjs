const path = require('node:path');
const { spawnSync } = require('node:child_process');
process.env.electron_config_cache = path.resolve('.cache/electron');
const installer = path.join(path.dirname(require.resolve('electron/package.json')), 'install.js');
const result = spawnSync(process.execPath, [installer], { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
