'use strict';
// A made-up personal pack with a folder map, for tests that work in a mapped vault. Require it before the module under test.
const dirs = ['0 Home', '1 Personal', '2 Business', '3 Projects', '4 People', '5 Decisions', '6 Workflows', '7 Tasks', '8 Reference', '9 History', 'Agents', 'Inbox'];
const map = { folders: dirs.map((dir) => ({ dir, purpose: dir + '.', use: 'Read.', topics: [dir.toLowerCase()] })) };
require('../../personal-pack.cjs').useForThisProcess({ 'vault-map': map });
/** The same pack on disk, for a test that starts another process: pass the result as CC_DATA_DIR. */
function dataDir() {
  const fs = require('node:fs'), path = require('node:path');
  const d = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mapped-'));
  fs.mkdirSync(path.join(d, 'personal')); fs.writeFileSync(path.join(d, 'personal', 'vault-map.json'), JSON.stringify(map));
  return d;
}
module.exports = { dirs, map, dataDir };
