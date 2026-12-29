// Security gate tests — pure node, no electron.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecurity } = require('../security.cjs');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sec-')), 'security.json');
}

test('setup flow: fresh -> setupRequired, setPassword unlocks, persisted across restart', () => {
  const file = tmpFile();
  const s1 = createSecurity(file);
  assert.deepEqual(s1.status(), { setupRequired: true, locked: false });

  assert.ok(s1.setPassword('short').error); // too short
  assert.ok(s1.setPassword('supersecret1').ok);
  assert.deepEqual(s1.status(), { setupRequired: false, locked: false }); // setup unlocks the run

  // simulate app restart: new instance, locked again
  const s2 = createSecurity(file);
  assert.deepEqual(s2.status(), { setupRequired: false, locked: true });
  assert.deepEqual(s2.requireUnlock(), { ok: false, error: 'locked' });
  assert.deepEqual(s2.unlock('wrong-password').error, 'wrong-password');
  assert.ok(s2.unlock('supersecret1').ok);
  assert.deepEqual(s2.status(), { setupRequired: false, locked: false });
  assert.ok(s2.requireUnlock().ok);
});

test('password file stores only salt+hash, never the plaintext', () => {
  const file = tmpFile();
  const s = createSecurity(file);
  s.setPassword('hunter2secret');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('hunter2secret'));
  const rec = JSON.parse(raw);
  assert.match(rec.hash, /^[0-9a-f]{64}$/);
  assert.match(rec.salt, /^[0-9a-f]{32}$/);
});

test('setPassword refuses to overwrite an existing password', () => {
  const file = tmpFile();
  const s = createSecurity(file);
  s.setPassword('supersecret1');
  assert.ok(createSecurity(file).setPassword('othersecret1').error);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(createSecurity(file).unlock('supersecret1').ok);
  assert.ok(createSecurity(file).unlock('othersecret1').error);
});

test('changePassword needs the current one, enforces length, rehashes and keeps the session unlocked', () => {
  const file = tmpFile();
  const s = createSecurity(file);
  s.setPassword('supersecret1');
  assert.deepEqual(s.changePassword('wrongpass1', 'freshsecret1').error, 'wrong-password');
  assert.ok(s.changePassword('supersecret1', 'short').error); // too short
  assert.ok(s.changePassword('supersecret1', 'freshsecret1').ok);
  assert.ok(s.requireUnlock().ok); // the changer stays unlocked
  // old password is dead, new one works, after a simulated restart too
  const s2 = createSecurity(file);
  assert.ok(s2.unlock('supersecret1').error);
  assert.deepEqual(s2.changePassword('wrongpass1', 'thirdsecret1').error, 'wrong-password');
  assert.ok(s2.unlock('freshsecret1').ok);
});

test('changePassword on a fresh install reports no-password-set', () => {
  const s = createSecurity(tmpFile());
  assert.deepEqual(s.changePassword('anything12', 'otherthing1').error, 'no-password-set');
});

test('missing file on unlock reports no-password-set (not a crash)', () => {
  const s = createSecurity(tmpFile());
  assert.deepEqual(s.unlock('anything123'), { ok: false, error: 'no-password-set' });
});

test('new passwords use scrypt; old SHA-256 records still unlock and are upgraded', () => {
  const crypto = require('node:crypto');
  const file = tmpFile();
  createSecurity(file).setPassword('supersecret1');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).kdf, 'scrypt');
  const legacy = tmpFile();
  const salt = 'ab'.repeat(16);
  fs.writeFileSync(legacy, JSON.stringify({ salt, hash: crypto.createHash('sha256').update(salt + ':oldsecret1').digest('hex') }));
  assert.equal(createSecurity(legacy).unlock('wrongsecret').error, 'wrong-password');
  assert.ok(createSecurity(legacy).unlock('oldsecret1').ok);
  const rec = JSON.parse(fs.readFileSync(legacy, 'utf8'));
  assert.equal(rec.kdf, 'scrypt');
  assert.notEqual(rec.salt, salt);
  assert.ok(createSecurity(legacy).unlock('oldsecret1').ok, 'still unlocks after the upgrade');
});

test('lock() relocks Knowledge until the password is given again', () => {
  const s = createSecurity(tmpFile());
  s.setPassword('supersecret1');
  assert.equal(s.status().locked, false);
  s.lock();
  assert.equal(s.status().locked, true);
  assert.ok(s.unlock('supersecret1').ok);
  assert.equal(s.status().locked, false);
});

test('unlock once: it stays open after a restart, until Lock; a changed or foreign record never opens it', () => {
  const file = tmpFile(); let mark = '';
  const keep = { get: () => mark, set: (m) => { mark = m; }, clear: () => { mark = ''; } };
  const a = createSecurity(file, { keep }); a.setPassword('supersecret1'); a.lock();
  assert.equal(a.remember(true).ok, false, 'a locked app cannot mark itself open');
  assert.ok(a.unlock('supersecret1').ok); assert.ok(a.remember(true).ok);
  assert.ok(!mark.includes('supersecret1') && mark !== JSON.parse(fs.readFileSync(file, 'utf8')).hash, 'neither the password nor its hash is kept');
  assert.equal(createSecurity(file, { keep }).status().locked, false, 'open after a restart');
  assert.equal(createSecurity(file).status().locked, true, 'without the mark it asks');
  assert.ok(a.changePassword('supersecret1', 'freshsecret1').ok);
  assert.equal(createSecurity(file, { keep }).status().locked, false, 'changing it here keeps it open');
  const other = tmpFile(); createSecurity(other).setPassword('supersecret1');
  assert.equal(createSecurity(other, { keep }).status().locked, true, 'the mark fits one password record only');
  a.lock(); assert.equal(createSecurity(file, { keep }).status().locked, true, 'Lock is remembered too');
  const broken = { get: () => { throw new Error('keychain'); }, set() { throw new Error('keychain'); }, clear() {} };
  const b = createSecurity(file, { keep: broken }); assert.equal(b.status().locked, true);
  assert.ok(b.unlock('freshsecret1').ok); assert.equal(b.remember(true).ok, false); assert.equal(b.status().locked, false);
});
