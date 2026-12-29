'use strict';
// The main window: links open in the owner's browser, and starting the app again brings the window back.
// main.js cannot be loaded without Electron, so its own code is read from the file and run with stand-ins.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');

test('links from the main window open outside the app, and never as a bare app window', () => {
  const code = /\nfunction createWindow\(\) \{\n[\s\S]*?\n\}\n/.exec(src)[0];
  let handler = null; const opened = [];
  class BrowserWindow { constructor() { this.webContents = { on() {}, once() {}, setWindowOpenHandler: (f) => { handler = f; } }; } loadFile() {} }
  const shell = { openExternal: async (u) => { opened.push(['browser', u]); }, openPath: async (p) => { opened.push(['file', p]); } };
  new Function('BrowserWindow', 'shell', 'path', '__dirname', 'require', 'process', 'let win;' + code + 'createWindow();')(BrowserWindow, shell, path, ROOT, (m) => (/^\.\/(event-stream|file-saver)\.cjs$/.test(m) ? { attach() {} } : require(m)), { platform: 'win32', env: {} });
  assert.equal(typeof handler, 'function', 'the main window decides what a new window does');
  const video = path.join(ROOT, 'my reel #2.mp4');
  for (const url of ['https://github.com/x', pathToFileURL(video).href, pathToFileURL(path.join(ROOT, 'run.exe')).href, 'javascript:alert(1)', 'about:blank', 'file:///%zz.mp4']) assert.deepEqual(handler({ url }), { action: 'deny' }, url);
  assert.deepEqual(opened, [['browser', 'https://github.com/x'], ['file', video]]);
});

test('starting the app again makes a new window when the main one is gone', () => {
  const code = /app\.on\('second-instance', (\(\) => \{[\s\S]*?\})\);\n/.exec(src)[1];
  const run = (win, ready) => { const did = []; new Function('win', 'app', 'createWindow', `(${code})()`)(win && { isDestroyed: () => !!win.dead, isMinimized: () => true, restore: () => did.push('restore'), focus: () => did.push('focus') }, { isReady: () => ready }, () => did.push('create')); return did; };
  assert.deepEqual(run({ dead: true }, true), ['create']);
  assert.deepEqual(run(null, false), [], 'still starting: the first window is on its way');
  assert.deepEqual(run({}, true), ['restore', 'focus']);
});
