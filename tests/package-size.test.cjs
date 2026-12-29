'use strict';
// The installer carries one language pack, not 55.
const test = require('node:test');
const assert = require('node:assert');
const yml = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron-builder.yml'), 'utf8').replace(/\r\n/g, '\n');
test('only the English language pack is packed', () => { assert.match(yml, /\nelectronLanguages:\n  - en-US\n\n/); });
