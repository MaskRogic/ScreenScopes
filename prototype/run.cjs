const { spawn } = require('node:child_process');
const path = require('node:path');
process.env.electron_config_cache = path.resolve('.cache/electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const requestedArgs = process.argv.slice(2);
const electronArgs = [];
if (requestedArgs.includes('--no-sandbox')) electronArgs.push('--no-sandbox');
if (requestedArgs.includes('--disable-gpu')) electronArgs.push('--disable-gpu');
const child = spawn(require('electron'), [...electronArgs, path.join(__dirname, 'main.cjs'), ...requestedArgs], {
  stdio: 'inherit', windowsHide: true, env,
});
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
process.on('SIGINT', () => child.kill());
