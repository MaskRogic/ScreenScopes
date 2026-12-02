const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const exe = path.resolve(__dirname, '..', '..', '.cache', 'dxgi-worker', 'native-dxgi-worker.exe');
if (!fs.existsSync(exe)) throw new Error('先运行 build-resident-worker.ps1');
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let text = '', binary = Buffer.alloc(0);
child.stdout.on('data', chunk => { binary = Buffer.concat([binary, chunk]); });
function send(value) { child.stdin.write(JSON.stringify(value) + '\n'); }
send({ id: 1, op: 'capture' });
send({ id: 2, op: 'init', x: 0, y: 0, width: 0, height: 32 });
send({ id: 3, op: 'unknown' });
setTimeout(() => { child.kill(); text = binary.toString('utf8'); const lines = text.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)); const passed = lines.length >= 3 && lines.every(item => item.error) && lines.map(item => item.id).includes(1) && lines.map(item => item.id).includes(2) && lines.map(item => item.id).includes(3); console.log(JSON.stringify({ status: passed ? 'ok' : 'failed', protocolNegativeCases: lines, pixelsPersisted: false })); process.exitCode = passed ? 0 : 1; }, 500);
