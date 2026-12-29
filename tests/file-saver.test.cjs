const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { attach, freePath } = require('../file-saver.cjs');

const DIR = path.join(path.sep, 'dl');

test('a name in use gets a number, and a file still being written counts as in use', () => {
  const there = new Set([path.join(DIR, 'a.png')]);
  const exists = (f) => there.has(f);
  assert.equal(freePath(DIR, 'b.png', new Set(), exists), path.join(DIR, 'b.png'));
  assert.equal(freePath(DIR, 'a.png', new Set(), exists), path.join(DIR, 'a (1).png'));
  assert.equal(freePath(DIR, 'a.png', new Set([path.join(DIR, 'a (1).png').toLowerCase()]), exists), path.join(DIR, 'a (2).png'));
});

test('a name can never leave the folder', () => {
  for (const name of ['../../x.png', '..\\..\\x.png', '', '..', 'a:b?.png']) assert.equal(path.dirname(freePath(DIR, name, new Set(), () => false)), DIR);
});

function setup() {
  const session = new EventEmitter(), said = [];
  const page = { session };
  attach(page, () => DIR, (one) => said.push(one), () => {});
  const start = (url, from = page) => {
    const item = Object.assign(new EventEmitter(), { getURL: () => url, getFilename: () => 'never-there-4711.png', setSavePath(p) { this.path = p; } });
    session.emit('will-download', {}, item, from);
    return item;
  };
  return { said, start };
}

test('our own files are saved without a window and the page hears how it went', () => {
  const { said, start } = setup();
  const one = start('blob:file:///1'), two = start('blob:file:///2');
  assert.equal(one.path, path.join(DIR, 'never-there-4711.png'));
  assert.equal(two.path, path.join(DIR, 'never-there-4711 (1).png'));
  one.emit('done', {}, 'completed');
  two.emit('done', {}, 'interrupted');
  assert.deepEqual(said, [
    { url: 'blob:file:///1', ok: true, name: 'never-there-4711.png' },
    { url: 'blob:file:///2', ok: false, name: 'never-there-4711 (1).png' },
  ]);
});

test('files from web pages and from pages shown inside the app still ask', () => {
  const { start } = setup();
  assert.equal(start('https://example.com/a.exe').path, undefined);
  assert.equal(start('blob:https://example.com/1').path, undefined);
  assert.equal(start('blob:file:///1', {}).path, undefined);
});
