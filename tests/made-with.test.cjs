'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { madeWith, findRun, fromComfyGraph, pngText } = require('../made-with.cjs');

const GRAPH = {
  '3': { class_type: 'KSampler', inputs: { seed: 42, steps: 12, cfg: 6, sampler_name: 'euler', scheduler: 'normal', positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0], model: ['4', 0] } },
  '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'juggernaut.safetensors' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 768, batch_size: 1 } },
  '6': { class_type: 'CLIPTextEncode', inputs: { text: 'a red apple', clip: ['4', 1] } },
  '7': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['4', 1] } },
};

function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function png(text) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(text)) parts.push(chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'utf8')])));
  parts.push(chunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0]))), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

test('a ComfyUI graph gives the prompt, negative, seed and settings', () => {
  assert.deepStrictEqual(fromComfyGraph(GRAPH), { prompt: 'a red apple', negative: 'blurry', seed: 42, steps: 12, cfg: 6, sampler: 'euler', scheduler: 'normal', model: 'juggernaut.safetensors', width: 1024, height: 768 });
  assert.strictEqual(fromComfyGraph({ '1': { class_type: 'LoadImage', inputs: {} } }), null);
});

test('a zeroed-out negative is empty, not the positive text', () => {
  const g = JSON.parse(JSON.stringify(GRAPH));
  g['7'] = { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['6', 0] } };
  assert.strictEqual(fromComfyGraph(g).negative, '');
});

test('PNG text chunks are read, and a PNG with a graph says how it was made', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-'));
  const f = path.join(dir, 'CCImage_00001_.png');
  fs.writeFileSync(f, png({ prompt: JSON.stringify(GRAPH), workflow: '{}' }));
  assert.ok(pngText(f).prompt);
  const m = madeWith(f, {});
  assert.strictEqual(m.from, 'png');
  assert.strictEqual(m.seed, 42);
  assert.strictEqual(m.prompt, 'a red apple');
  const plain = path.join(dir, 'plain.png');
  fs.writeFileSync(plain, png({}));
  assert.deepStrictEqual(madeWith(plain, {}), { ok: true, from: null });
});

test('a saved run wins, and the PNG fills only what the run did not keep', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-'));
  const f = path.join(dir, 'Studio_00021_.png');
  fs.writeFileSync(f, png({ prompt: JSON.stringify(GRAPH) }));
  const gens = path.join(dir, 'studio-generations.json');
  fs.writeFileSync(gens, JSON.stringify([{ id: 'r1', ts: 1, modelId: 'abc', modelTitle: 'Juggernaut', prompt: 'a red apple, studio', settings: { aspectRatio: '4:3' }, media: [{ filename: 'Studio_00021_.png' }] }]));
  const m = madeWith(f, { generationsFile: gens });
  assert.strictEqual(m.from, 'run');
  assert.strictEqual(m.modelId, 'abc');
  assert.strictEqual(m.prompt, 'a red apple, studio');
  assert.strictEqual(m.seed, 42);
  assert.deepStrictEqual(m.composer, { aspectRatio: '4:3' });
  assert.strictEqual(m.checkpoint, 'juggernaut.safetensors');
});

test('a Music Generator run keeps style, lyrics, length, seed and engine', () => {
  const run = { modelId: 'music-yue2', modelTitle: 'YuE2 Music', prompt: 'lo-fi [instrumental]', settings: { style: 'lo-fi', lyrics: '[verse]\nhi', instrumental: false, seconds: 60, seed: 7 }, media: [{ url: 'file:///D:/out/MusicStudio_00003.mp3' }] };
  assert.strictEqual(findRun([run], 'D:/x/MusicStudio_00003.mp3'), run);
  assert.strictEqual(findRun([run], 'D:/x/MusicStudio_00004.mp3'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-'));
  const gens = path.join(dir, 'g.json');
  fs.writeFileSync(gens, JSON.stringify([run]));
  const m = madeWith(path.join(dir, 'MusicStudio_00003.mp3'), { generationsFile: gens });
  assert.strictEqual(m.tool, 'music');
  assert.strictEqual(m.prompt, 'lo-fi');
  assert.strictEqual(m.seed, 7);
  assert.strictEqual(m.seconds, 60);
  assert.strictEqual(m.lyrics, '[verse]\nhi');
});
