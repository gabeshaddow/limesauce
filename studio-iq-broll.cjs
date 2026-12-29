'use strict';
// Studio IQ B-roll search (vidIQ "B-roll search", parity row 61), local and free: instead of a stock
// library it searches the owner's own generated media by what is in it. Captions come from what made the file:
// the Creative Studio prompt (studio-generations.json), the Faceless scene's visual line (script.json),
// or a description by the local vision model (Qwen3-VL 4B in ComfyUI) stored once per file; the file name
// is the last resort. Search is word overlap with light stemming; nothing leaves the PC.
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `CREATE TABLE IF NOT EXISTS broll_captions (file TEXT PRIMARY KEY, mtime INTEGER, caption TEXT, at INTEGER);`;
const STOP = new Set('a an the and or of in on at to for with by from is are was be it its this that these those no not very into over under near as up down out off some any all one two three each per than then there here who what which when where how why your our my his her their them they we you i'.split(' '));
const IMG = /\.(png|jpe?g|webp)$/i, VID = /\.(mp4|mov|webm)$/i;
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(ing|ers|er|ed|es|s)$/, '').slice(0, 12);
function tokens(s) { return [...new Set(String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem))]; }

/** Every captionable file with the best caption we have (prompt > scene > stored vision > name). */
function collect({ comfyOutput = null, generations = [], facelessRoot = null, stored = new Map(), maxFaceless = 40 } = {}) {
  const out = new Map();
  const add = (file, caption, from) => {
    let st; try { st = fs.statSync(file); } catch { return; }
    if (!st.isFile()) return;
    const key = path.resolve(file);
    if (out.has(key) && out.get(key).captionFrom !== 'name') return;
    out.set(key, { file: key, kind: VID.test(file) ? 'video' : 'image', caption: String(caption || '').replace(/\s*\[instrumental\]\s*/i, '').slice(0, 400), captionFrom: from, mtime: Math.round(st.mtimeMs), tool: from === 'scene' ? 'Faceless' : 'Creative Studio' });
  };
  if (comfyOutput) {
    for (const g of generations || []) {
      if (g.status !== 'success' || !Array.isArray(g.media)) continue;
      for (const m of g.media) if (m && m.filename && (IMG.test(m.filename) || VID.test(m.filename))) add(path.join(comfyOutput, m.subfolder || '', m.filename), g.prompt, 'prompt');
    }
  }
  if (facelessRoot) {
    for (const group of ['shorts', 'publish', 'test']) {
      let dirs = []; try { dirs = fs.readdirSync(path.join(facelessRoot, group)).map((d) => path.join(facelessRoot, group, d)); } catch { dirs = []; }
      for (const d of dirs.slice(-maxFaceless)) {
        let script = null; try { script = JSON.parse(fs.readFileSync(path.join(d, 'script.json'), 'utf8')); } catch { script = null; }
        let files = []; try { files = fs.readdirSync(d); } catch { files = []; }
        for (const f of files) {
          const m = /^beat-(\d+)\.(png|jpe?g)$/i.exec(f);
          if (m && script && Array.isArray(script.beats)) { const b = script.beats[Number(m[1]) - 1]; if (b && b.visual) add(path.join(d, f), b.visual, 'scene'); }
        }
      }
    }
  }
  if (comfyOutput) {
    let files = []; try { files = fs.readdirSync(comfyOutput); } catch { files = []; }
    for (const f of files) if (/^Studio_/i.test(f) && (IMG.test(f) || VID.test(f))) add(path.join(comfyOutput, f), f.replace(/[_-]+/g, ' ').replace(/\.\w+$/, ''), 'name');
  }
  for (const it of out.values()) { const s = stored.get(it.file); if (it.captionFrom === 'name' && s && s.mtime === it.mtime) { it.caption = s.caption; it.captionFrom = 'vision'; } }
  return [...out.values()];
}

/** Rank by word overlap with the caption (and a little with the file name); ties go to the newest file. */
function search(items, q, { limit = 12, kind = null } = {}) {
  const want = tokens(q);
  if (!want.length) return [];
  return items.filter((it) => !kind || it.kind === kind).map((it) => {
    const cap = new Set(tokens(it.caption)), name = new Set(tokens(path.basename(it.file)));
    const hits = want.filter((w) => cap.has(w));
    const score = hits.length * 2 + want.filter((w) => !cap.has(w) && name.has(w)).length;
    return { ...it, hits, score: Math.round(score / (want.length * 2) * 100) };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.mtime - a.mtime).slice(0, limit);
}

/** Describe up to `max` files that only have a file name, with the local vision model; stores each caption. */
async function describeMissing(db, items, vision, { max = 12, onStep = () => {}, frameOf = null } = {}) {
  db.exec(SCHEMA);
  const todo = items.filter((it) => it.captionFrom === 'name' && it.kind === 'image').slice(0, max);
  let done = 0; const errors = [];
  for (const [i, it] of todo.entries()) {
    onStep(`Describing ${i + 1} of ${todo.length} with the local vision model`);
    const r = await vision.describe(frameOf ? await frameOf(it) : it.file, { onWait: (w) => onStep('Vision: ' + w) });
    if (!r.ok) { errors.push(r.error); break; }
    if (!String(r.text || '').trim()) { errors.push('The vision model answered with empty text (ComfyUI TextGenerate); nothing stored.'); break; }
    db.prepare('INSERT OR REPLACE INTO broll_captions VALUES (?,?,?,?)').run(it.file, it.mtime, r.text, Date.now()); done++;
  }
  return { described: done, waiting: todo.length - done, errors };
}
function storedCaptions(db) { db.exec(SCHEMA); return new Map(db.prepare('SELECT file, mtime, caption FROM broll_captions').all().map((r) => [r.file, r])); }

module.exports = { collect, search, tokens, describeMissing, storedCaptions, SCHEMA };
