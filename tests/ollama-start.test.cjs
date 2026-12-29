'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { createStarter, spawnOllama, ollamaExe } = require('../ollama-start.cjs');
const { createChatModels } = require('../chat-models.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'os-'));

test('Ollama that is installed but off is started once and waited for', async () => {
  let on = false, starts = 0, looks = 0;
  const s = createStarter({ exe: () => 'o.exe', launch: async () => { starts++; }, sleep: async () => { if (++looks > 2) on = true; }, fetchImpl: async () => { if (!on) throw new Error('off'); return { ok: true }; } });
  assert.deepEqual(await Promise.all([s.start(), s.start()]), [{ ok: true }, { ok: true }]);
  assert.equal(starts, 1); assert.deepEqual(await s.start(), { ok: true }); assert.equal(starts, 1, 'already on: nothing is started');
});
test('a start that cannot work says what to do', async () => {
  const off = async () => { throw new Error('off'); }, mk = (o) => createStarter({ fetchImpl: off, sleep: async () => {}, tries: 2, ...o });
  assert.match((await mk({ exe: () => '' }).start()).error, /not found/);
  assert.match((await mk({ exe: () => 'o', launch: async () => { throw new Error('x'); } }).start()).error, /Start menu/);
  assert.match((await mk({ exe: () => 'o', launch: async () => {} }).start()).error, /slow to start/);
});
test('it is found in its usual folder or on the PATH, and starts with the folder the models are in', async () => {
  const dir = tmp(), exe = path.join(dir, 'Programs', 'Ollama', 'ollama.exe');
  assert.equal(ollamaExe({ LOCALAPPDATA: dir }), ''); fs.mkdirSync(path.dirname(exe), { recursive: true }); fs.writeFileSync(exe, '');
  assert.equal(ollamaExe({ LOCALAPPDATA: dir }), exe); assert.equal(ollamaExe({ PATH: path.dirname(exe) }), exe);
  let env; await spawnOllama(exe, { settings: async () => ({ OLLAMA_MODELS: 'D:\\m' }), spawn: (_e, _a, o) => { env = o.env; const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit('spawn')); return c; } });
  assert.equal(env.OLLAMA_MODELS, 'D:\\m');
});
test('the list tells installed but off from not installed', async () => {
  const list = async (installed) => (await createChatModels({ file: path.join(tmp(), 'c.json'), ollama: { models: async () => null, loaded: async () => [] }, ollamaInstalled: () => installed }).list()).groups[0];
  assert.deepEqual([(await list(true)).ready, (await list(true)).installed, (await list(false)).installed], [false, true, false]);
});
