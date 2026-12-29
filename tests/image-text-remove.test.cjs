'use strict';
// Creative Studio 'Remove text' (issue e): Studio URLs resolve to files only inside the allowed roots, the
// result is always a new sibling file, and the LaMa tool gets the regions. Stubbed detect/spawn here; the real
// LaMa run on a real Studio image is in docs/evolve/PHASE-LIVE-EDIT.md.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const IT = require('../image-text-remove.cjs');

function comfy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rmtext-'));
  fs.mkdirSync(path.join(root, 'output', 'sub'), { recursive: true });
  const img = path.join(root, 'output', 'sub', 'Studio_00001_.png');
  fs.writeFileSync(img, 'png');
  return { root, img };
}

test('Studio URLs resolve inside the output folder only', () => {
  const { root, img } = comfy();
  const o = { comfyRoot: root };
  assert.equal(IT.resolveImage('http://127.0.0.1:8188/view?filename=Studio_00001_.png&subfolder=sub&type=output', o), img);
  const id = crypto.createHash('sha256').update(path.resolve(img).toLowerCase()).digest('hex').slice(0, 20);
  assert.equal(IT.resolveImage(`http://127.0.0.1:37840/output-${id}.png`, o), img, 'media-port key found by file identity');
  assert.equal(IT.resolveImage('file:///' + img.replace(/\\/g, '/'), o), img);
  assert.equal(IT.resolveImage('http://127.0.0.1:8188/view?filename=..%2F..%2Fsecret.png&type=output', o), null);
  assert.equal(IT.resolveImage(path.join(os.homedir(), 'x.png'), o), null, 'outside the roots');
});

test('the cleaned copy is a new sibling and never overwrites', () => {
  const { img } = comfy();
  const a = IT.siblingOut(img);
  assert.match(a, /Studio_00001__notext\.png$/);
  fs.writeFileSync(a, 'x');
  assert.match(IT.siblingOut(img), /_notext-2\.png$/);
  assert.match(IT.siblingOut(a), /_notext-2\.png$/, 'cleaning a cleaned copy does not stack suffixes');
});

test('find uses the image prompt; remove runs LaMa with the regions and returns the new file', async () => {
  const { root, img } = comfy();
  let prompt = null; let spawned = null;
  const R = IT.createImageTextRemover({
    comfyRoot: root, python: process.execPath,
    detect: async (f) => { prompt = f; return [{ x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.2, label: 'TITLE' }]; },
    spawnImpl: (bin, args) => {
      spawned = args;
      const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
      const out = args[args.indexOf('--out') + 1];
      setImmediate(() => { fs.writeFileSync(out, 'clean'); p.stdout.emit('data', `INPAINT_DONE ${out} 1.25 cuda\n`); p.emit('close', 0); });
      return p;
    },
  });
  const f = await R.findText('file:///' + img);
  assert.ok(f.ok); assert.equal(prompt, img); assert.equal(f.regions[0].label, 'TITLE');
  const SC = require('../source-clean.cjs');
  if (!fs.existsSync(SC.LAMA_MODEL)) return; // the model check runs first; this machine has it
  const r = await R.removeText('file:///' + img, f.regions);
  assert.ok(r.ok, r.error);
  assert.match(r.out, /_notext\.png$/); assert.equal(fs.readFileSync(img, 'utf8'), 'png', 'original untouched');
  assert.deepEqual(JSON.parse(spawned[spawned.indexOf('--regions') + 1]), [{ x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.2 }]);
  assert.equal(r.device, 'cuda'); assert.equal(r.modelSeconds, 1.25);
  assert.equal((await R.removeText('file:///' + img, [])).ok, false);
});
