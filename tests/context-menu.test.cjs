'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { itemsFor } = require('../context-menu.cjs');
const roles = (l) => l.map((x) => x.role || x.label || x.type);

test('text field: undo, cut, copy, paste, select all', () => {
  const l = itemsFor({ isEditable: true, editFlags: { canUndo: true, canCut: true, canCopy: true, canPaste: true } });
  assert.deepEqual(roles(l), ['undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'separator', 'selectAll']);
  assert.equal(l.find((x) => x.role === 'paste').enabled, true);
});
test('selected page text: Copy only; links and images add their own copy', () => {
  assert.deepEqual(roles(itemsFor({ selectionText: 'hello', editFlags: {} })), ['copy']);
  assert.deepEqual(roles(itemsFor({ linkURL: 'https://x.com', mediaType: 'image', srcURL: 'file:///a.png', editFlags: {} })), ['Copy link', 'separator', 'Copy image']);
  assert.deepEqual(itemsFor({ editFlags: {} }), []);
});
test('misspelled word: suggestions first', () => {
  assert.equal(itemsFor({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'], editFlags: {} })[0].label, 'the');
});
