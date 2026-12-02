'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const exe = path.resolve(__dirname, '..', '..', '.cache', 'dxgi-worker', 'native-dxgi-worker.exe');
if (!fs.existsSync(exe)) throw new Error('先运行 build-resident-worker.ps1');

const malformed = [
  '{"id":1,"op":"close"} trailing',
  '{"id":2,"op":"close","id":3}',
  '{"id":3,"op":"close" "x":1}',
  '{"id":4.5,"op":"close"}',
  '{"id":9007199254740992,"op":"close"}',
  '{"id":6,"op":"close","bad":1}',
  '{"id":7,"op":"wat"}',
  '{"id":"8","op":"close"}',
  '{"id":9,"op":"init","x":0,"y":0,"width":1}',
  '{"id":10,"op":"close","x":0}',
  '{"id":11,"op":"\\uD800"}',
  '{"id":12,"op":"close","bad\\u000a":1}',
  '{"id":13,"op":"init","x":1,"y":0,"width":9223372036854775807,"height":1}',
  '[]',
  `{"id":15,"op":"close"}${'a'.repeat(16 * 1024)}`,
];

const result = spawnSync(exe, [], {
  input: `${malformed.join('\n')}\n`,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 10000,
  maxBuffer: 1024 * 1024,
});
assert.ifError(result.error);
assert.equal(result.signal, null, result.stderr || 'worker was terminated');

const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
assert.equal(lines.length, malformed.length, result.stdout);
const responses = lines.map(line => JSON.parse(line));
for (const response of responses) {
  assert.equal(typeof response.error, 'string', `missing error response: ${JSON.stringify(response)}`);
  assert.ok(response.error.startsWith('invalid request: '), `unexpected error response: ${JSON.stringify(response)}`);
}

console.log(JSON.stringify({
  status: 'ok',
  test: 'request-schema-regression',
  malformedRequests: malformed.length,
  workerExitCode: result.status,
  pixelsPersisted: false,
}));
