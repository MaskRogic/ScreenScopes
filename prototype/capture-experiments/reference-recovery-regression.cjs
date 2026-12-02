'use strict';
const assert = require('node:assert/strict');
const { createReferenceRecoverySession } = require('../reference-recovery.cjs');
const records = new Map();
const fs = {
  mkdirSync() {},
  readFileSync(name) { if(!records.has(name))throw Object.assign(new Error('missing'),{code:'ENOENT'});return records.get(name); },
  writeFileSync(name, value) { records.set(name, value); },
  renameSync(from, to) { records.set(to, records.get(from));records.delete(from); },
};
const open = () => createReferenceRecoverySession({fs,filePath:'session.json'});
const first = open();assert.equal(first.status().mode,'restore');first.close();
const clean = open();assert.equal(clean.status().mode,'restore');
const crashed = open();assert.equal(crashed.status().mode,'recover');crashed.defer();crashed.close();
const deferred = open();assert.equal(deferred.status().mode,'deferred');deferred.restored();deferred.close();
assert.equal(open().status().mode,'restore');
records.set('session.json','{broken');assert.equal(open().status().mode,'recover');
records.set('session.json',JSON.stringify({schemaVersion:99,cleanExit:true}));assert.equal(open().status().mode,'recover');
assert.deepEqual(Object.keys(JSON.parse(records.get('session.json'))).sort(),['cleanExit','deferred','schemaVersion']);
console.log(JSON.stringify({status:'ok',normalRestore:true,uncleanRecovery:true,deferPersists:true,originalPixelsPersisted:false}));
