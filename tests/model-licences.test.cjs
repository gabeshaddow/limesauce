'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { civitaiLicence, licenceLine, lookupOne } = require('../model-licences.cjs');

const SHA = 'a'.repeat(64);
const reply = (map) => async (url) => {
  const hit = Object.entries(map).find(([k]) => url.includes(k));
  if (!hit) return { ok: false, status: 404, json: async () => null };
  return { ok: true, status: 200, json: async () => hit[1] };
};

test('Civitai permissions read as plain words', () => {
  const l = civitaiLicence({ id: 5, name: 'X', allowCommercialUse: ['Image', 'Rent'], allowNoCredit: false, allowDerivatives: true }, { id: 9, baseModel: 'SDXL 1.0' });
  assert.strictEqual(l.sellImages, true);
  assert.strictEqual(l.sellModel, false);
  assert.strictEqual(l.creditRequired, true);
  assert.strictEqual(l.url, 'https://civitai.com/models/5?modelVersionId=9');
  assert.strictEqual(licenceLine({ status: 'found', ...l }), 'Licence (Civitai, exact file): sell images ok, credit required, merges ok');
  assert.strictEqual(civitaiLicence({ id: 1, allowCommercialUse: 'None' }, null).sellImages, false);
});

test('Civitai answers only when the response names the same hash', async () => {
  const good = await lookupOne({ file: 'm/x.safetensors', sha: SHA, fetchImpl: reply({ 'by-hash': { id: 9, modelId: 5, files: [{ hashes: { SHA256: SHA.toUpperCase() } }] }, 'models/5': { id: 5, name: 'X', allowCommercialUse: [], allowNoCredit: true, allowDerivatives: false } }) });
  assert.strictEqual(good.source, 'civitai');
  assert.strictEqual(good.matchedBy, 'exact file hash');
  const wrong = await lookupOne({ file: 'm/x.safetensors', sha: SHA, fetchImpl: reply({ 'by-hash': { id: 9, modelId: 5, files: [{ hashes: { SHA256: 'b'.repeat(64) } }] } }) });
  assert.strictEqual(wrong.status, 'none');
});

test('Hugging Face answers only for a repo holding the exact file name', async () => {
  const hf = await lookupOne({ file: 'm/wan2.1_vace.safetensors', sha: null, fetchImpl: reply({ 'huggingface.co/api/models': [{ id: 'Other/thing', siblings: [{ rfilename: 'wan2.1_vace_v2.safetensors' }] }, { id: 'Comfy-Org/Wan-2.1', tags: ['license:apache-2.0'], siblings: [{ rfilename: 'split_files/wan2.1_vace.safetensors' }] }] }) });
  assert.strictEqual(hf.model, 'Comfy-Org/Wan-2.1');
  assert.strictEqual(hf.licenceId, 'apache-2.0');
  assert.match(licenceLine(hf), /apache-2\.0, from Comfy-Org\/Wan-2\.1 .*re-upload/);
});

test('a failed lookup says so instead of guessing', async () => {
  const r = await lookupOne({ file: 'm/x.safetensors', sha: SHA, fetchImpl: async () => { throw new Error('offline'); } });
  assert.strictEqual(r.status, 'error');
  assert.match(licenceLine(r), /lookup failed \(offline\)/);
});
