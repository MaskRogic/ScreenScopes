'use strict';

globalThis.ReferenceComparison = require('./reference-comparison.js');
const { createStore, validReference } = require('./reference-session.js');

module.exports = { createStore, validReference };
