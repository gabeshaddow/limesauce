'use strict';
// The optional model-presets.json in the app's data folder: laid over the shipped list, checked, never run.
// Also: what the app makes of a community model it has never heard of. Every name here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../model-presets.cjs');
const own = require('./fixtures/own-models.cjs');
const { fitEffects } = require('../studio-cards.cjs');
const { pickStillModel } = require('../still-model.cjs');
const { videoEngineFor } = require('../local-models/routing.cjs');

const KREA = 'krea2_turbo_fp8_scaled.safetensors';
function folder(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-presets-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (text !== undefined) fs.writeFileSync(path.join(dir, P.PERSONAL_NAME), text);
  return dir;
}

test('no file means the shipped list, as it is', (t) => {
  const shipped = P.load(P.DEFAULT_FILE);
  assert.equal(P.readPersonal(folder(t), assert.fail), null);
  assert.equal(P.mergePersonal(shipped, null), shipped);
});

test('a personal entry is added, and one for a shipped model changes only the fields it has', (t) => {
  const log = [], dir = folder(t, '\uFEFF' + JSON.stringify({ models: { 'sample_one_krea2.safetensors': { role: 'lora', family: 'krea2', triggerWords: ['one'], loraStrength: 0.6 }, [KREA]: { steps: 5 } }, show: { 'sample_one_krea2.safetensors': { label: 'One' } } }));
  const mine = P.readPersonal(dir, (m) => log.push(m)), shipped = P.load(P.DEFAULT_FILE), before = JSON.stringify(shipped), doc = P.mergePersonal(shipped, mine);
  assert.deepEqual(log, []);
  assert.equal(P.resolve({ base: KREA }, doc).steps, 5); assert.equal(doc.models[KREA].vae, shipped.models[KREA].vae);
  const r = P.resolve({ lora: 'sample_one_krea2.safetensors', base: KREA }, doc);
  assert.deepEqual([r.family, r.loraStrength, r.loader], ['krea2', 0.6, 'UNETLoader']);
  assert.equal(doc.show['sample_one_krea2.safetensors'].label, 'One');
  assert.equal(JSON.stringify(shipped), before, 'the shipped list itself is not changed');
});

test('a broken file is left out with one line in the log, and is read again once it is mended', (t) => {
  for (const text of ['{ "models": ', '[]', '"words"', 'null', 'module.exports = {}', '']) {
    const log = [], dir = folder(t, text);
    assert.equal(P.readPersonal(dir, (m) => log.push(m)), null, text); P.readPersonal(dir, (m) => log.push(m));
    assert.equal(log.length, 1, text); assert.match(log[0], /is not used/);
  }
  const log = [], dir = folder(t, '{'); P.readPersonal(dir, (m) => log.push(m));
  fs.writeFileSync(path.join(dir, P.PERSONAL_NAME), JSON.stringify({ stills: ['sample.safetensors'] }));
  assert.deepEqual(P.readPersonal(dir, assert.fail).stills, ['sample.safetensors']);
});

test('parts of the wrong kind are dropped and named, the rest is kept, and no key reaches the program itself', () => {
  const raw = JSON.parse('{"models":{"__proto__":{"family":"wan"},"constructor":{"family":"wan"},"a":{"family":5,"steps":"many","cfg":2,"sampler":"euler","run":"rm","triggerWords":[1]},"b":"text"},"show":[],"stills":"x","motionRepair":7,"route":{"a":{"modelFamily":"spaceship","partOf":"Swap"}}}');
  const { doc, problems } = P.cleanPersonal(raw);
  assert.deepEqual({ ...doc.models }, { a: { cfg: 2, sampler: 'euler' } }); assert.deepEqual({ ...doc.route }, { a: { partOf: 'Swap' } });
  assert.deepEqual([doc.stills, doc.motionRepair], [[], null]);
  for (const p of ['models: __proto__', 'models: constructor', 'models: a: family', 'models: a: run', 'models: b', 'show', 'stills', 'motionRepair', 'route: a: modelFamily']) assert.ok(problems.includes(p), p);
  assert.equal({}.family, undefined);
  assert.deepEqual(P.cleanPersonal(JSON.parse(fs.readFileSync(own.FILE, 'utf8'))).problems, [], 'the made-up example has the right shape');
});

test('an effect uses the add-on from the personal file, else a fitting one on this PC, else says what is missing', () => {
  const effect = { id: 'x', name: 'X', engine: 'h3', defaultPrompt: 'a walk', tips: 'Tip.', find: { words: 'first[_ -]?person|pov', addOn: true, says: 'a first-person add-on for MiniMax H3' } };
  const row = { name: 'sample_pov_minimaxh3.safetensors', title: 'Sample', action: 'lora-load', compatible: true, preset: { promptPrefix: 'smpov' } };
  const [found] = fitEffects([effect], [row], () => 'h3', {});
  assert.deepEqual([found.model, found.defaultPrompt], [row.name, 'smpov, a walk']); assert.match(found.tips, /Keep the word smpov/);
  assert.equal(fitEffects([effect], [row], () => 'h3', { x: { model: 'sample_other.safetensors', defaultPrompt: 'mine' } })[0].model, 'sample_other.safetensors');
  const [none] = fitEffects([effect], [], () => 'h3', {});
  assert.deepEqual([none.model, none.wants], ['', 'a first-person add-on for MiniMax H3']);
  assert.equal(fitEffects([{ ...effect, model: KREA }], [], () => 'h3', {})[0].model, KREA, 'an official model stays when nothing better is here');
});

test('a community model nobody listed gets its family from Civitai or its name, never a wrong one', () => {
  const doc = P.load(P.DEFAULT_FILE), fam = (name, base) => P.familyOf(name, base, doc);
  for (const [name, base, want] of [['sample_a.safetensors', 'Krea 2', 'krea2'], ['sample_b.safetensors', 'Anima', 'anima'], ['sample_c.safetensors', 'SD 1.5', 'sd15'], ['sample_d.safetensors', 'Illustrious', 'illustrious'],
    ['sample_e.safetensors', 'Pony', 'pony'], ['sample_f.safetensors', 'SDXL 1.0', 'sdxl'], ['sample_g.safetensors', 'MiniMax H3', 'minimax-h3'], ['sample_h.safetensors', 'LTXV 2.5', 'ltx'], ['sample_i.safetensors', 'Wan Video 2.2', 'wan'],
    ['MMH3-look.safetensors', '', 'minimax-h3'], ['sample_h3_look.safetensors', '', 'minimax-h3'], ['sample_krea2.safetensors', '', 'krea2'], ['sample_animate.safetensors', '', null], ['sample_tooth3d.safetensors', '', null], ['sample_h370.safetensors', '', null], ['sample_nothing.safetensors', '', null]]) assert.equal(fam(name, base), want, name + ' ' + base);
  assert.equal(P.resolve({ base: 'sample_c.safetensors', catalogBase: 'SD 1.5' }, doc).loader, 'CheckpointLoaderSimple');
  assert.equal(videoEngineFor({ name: 'sample_look.safetensors', base: 'MiniMax H3', action: 'lora-load' }), 'h3');
});

test('a still for the editor: the personal order first, then a realistic model, then Krea 2', () => {
  const row = (name, base) => ({ id: name, name, base, action: 'generate', compatible: true });
  const rows = [row('sample_anime.safetensors', 'SD 1.5'), row(KREA, 'Krea 2'), row('sample_realistic.safetensors', 'SD 1.5')];
  assert.equal(pickStillModel(rows, [KREA]).name, KREA);
  assert.equal(pickStillModel(rows, []).name, 'sample_realistic.safetensors');
  assert.equal(pickStillModel(rows, ['sample_gone.safetensors']).name, 'sample_realistic.safetensors');
});

test('family settings and numbers are checked too: a bad one never reaches a shipped model', () => {
  const { doc, problems } = P.cleanPersonal({ families: { krea2: { loader: 7, steps: 'lots', cfg: {}, negative: { x: 1 }, sampler: [1], vae: 'mine.safetensors' } }, models: { a: { steps: 1e12, cfg: -5, width: -8, loraStrength: 900, height: 1024 } } });
  assert.deepEqual({ ...doc.families }, { krea2: { vae: 'mine.safetensors' } }); assert.deepEqual({ ...doc.models }, { a: { height: 1024 } });
  for (const p of ['families: krea2: negative', 'families: krea2: steps', 'models: a: steps', 'models: a: cfg', 'models: a: width', 'models: a: loraStrength']) assert.ok(problems.includes(p), p);
  const shipped = P.load(P.DEFAULT_FILE);
  assert.deepEqual(P.resolve({ base: KREA }, P.mergePersonal(shipped, P.cleanPersonal({ families: { krea2: { negative: { x: 1 } } } }).doc)).negative, P.resolve({ base: KREA }, shipped).negative);
  assert.deepEqual(P.cleanPersonal({ families: shipped.families, models: shipped.models }).problems, [], 'every shipped setting is inside the limits');
});
