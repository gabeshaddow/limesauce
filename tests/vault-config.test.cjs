'use strict';
// A notes folder picked while the app runs opens after a restart, and the status says so.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');

test('status asks for a restart only when another folder was saved', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-vault-')), data = path.join(dir, 'data'), a = path.join(dir, 'a'), b = path.join(dir, 'b');
  for (const d of [data, a, b]) fs.mkdirSync(d);
  const save = (p) => fs.writeFileSync(path.join(data, 'folders.json'), JSON.stringify({ vaultRoot: p.replace(/\\/g, '/') }));
  save(a);
  const env = { ...process.env, CC_DATA_DIR: data, USERPROFILE: dir, HOME: dir, APPDATA: dir };
  delete env.OBSIDIAN_VAULT_PATH;
  const code = `const v=require(${JSON.stringify(path.join(__dirname, '..', 'vault-config.cjs'))});const one=v.status().restart;require('fs').writeFileSync(${JSON.stringify(path.join(data, 'folders.json'))},JSON.stringify({vaultRoot:${JSON.stringify(b.replace(/\\/g, '/'))}}));process.stdout.write(JSON.stringify([v.status().found,one,v.status().restart]))`;
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, ['-e', code], { env, encoding: 'utf8' })), [true, false, true]);
  fs.rmSync(dir, { recursive: true, force: true });
});
