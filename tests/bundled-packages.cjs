'use strict';
// Runs a real vite build of the screens in memory (nothing is written) and answers which packages ended up in it:
// code (the workers too), style sheets, fonts and other files. Used by tests/third-party-licences.test.cjs.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const UI = path.join(__dirname, '..', 'renderer2');

/** "x/node_modules/@a/b/dist/c.js" -> "@a/b", the package the file belongs to; null for the app's own files. */
function packageOf(id) {
  const s = String(id).replace(/\\/g, '/').replace(/^\0/, '');
  const at = s.lastIndexOf('/node_modules/'); if (at < 0) return null;
  const p = s.slice(at + 14).split('/');
  return p[0].startsWith('@') ? p[0] + '/' + p[1] : p[0];
}

async function bundledPackages() {
  const { build } = await import(pathToFileURL(path.join(UI, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  const found = new Map(); // package -> one file of it that shipped
  const add = (id) => { const p = packageOf(id); if (p && !found.has(p)) found.set(p, id); };
  const recorder = () => ({
    name: 'record-packages',
    generateBundle(_o, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === 'chunk') { for (const [id, m] of Object.entries(f.modules)) if (m.renderedLength > 0) { if (id.startsWith('\0vite/')) found.set('vite', id); else add(id); } }
        else for (const n of f.originalFileNames || []) add(path.resolve(UI, n));
      }
      for (const id of this.getWatchFiles()) if (/\.css$/.test(id.split('?')[0])) add(id); // pulled in with @import, so no module of their own
    },
  });
  await build({ root: UI, configFile: path.join(UI, 'vite.config.ts'), logLevel: 'error', build: { write: false }, plugins: [recorder()], worker: { plugins: () => [recorder()] } });
  return found;
}

module.exports = { bundledPackages, packageOf };
