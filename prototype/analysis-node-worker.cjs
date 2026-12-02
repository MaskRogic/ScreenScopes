'use strict';

const { parentPort } = require('node:worker_threads');
const { analyze } = require('./analyze.js');

parentPort.on('message', message => {
  const { id, frame } = message || {};
  try {
    const result = analyze({ ...frame, bytes: new Uint8Array(frame.bytes), includeRgba: false });
    const { rgba: _rgba, ...transferable } = result;
    parentPort.postMessage({ id, ...transferable }, [result.sample.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: error.message });
  }
});
