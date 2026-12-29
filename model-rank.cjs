'use strict';
// Which chat model is the best one for this computer. Two facts decide: does it fit in the graphics card, and how
// strong is it. Strongest first, looked up on 2026-12-22:
//   Muse Glimmer 1.5 (31) and Qwen4 35B A3B (24): Artificial Analysis Intelligence Index v5.1. Qwen3.8 27B (20): v5.0.2.
//   Gemma 4 31B (39), Gemma 4 26B (31), GPT OSS 20B (about 24): an older version of the same index, so they are only
//   ordered among themselves and stand below the three above.
//   Gemma 4 12B: no score there, listed for 12 to 16 GB cards by the locul.ai size guide. Bonsai 2 9B: no score, here
//   because it is the one that fits small computers.
// Models that are not in this table are never called best, because nothing is known about them here.
const GB = 1e9;
const RANK = [
  { is: /muse-glimmer-1\.5/, name: 'muse-glimmer-1.5:30b', bytes: 19.2 * GB },
  { is: /qwen4(?=.*35b)|^qwen4:latest$/, light: true }, // only part of it works at a time, so it runs well even when it is bigger than the card
  { is: /qwen3\.8(?=.*27b)|^qwen3\.8:latest$/, name: 'qwen3.8:27b', bytes: 17.7 * GB },
  { is: /gemma-?4.*31b/ },
  { is: /gemma-?4.*26b/, light: true },
  { is: /gpt-oss.*20b|^gpt-oss:latest$/, name: 'gpt-oss:20b', bytes: 13.8 * GB },
  { is: /gemma-?4.*12b/, name: 'gemma4:12b', bytes: 8 * GB },
  { is: /bonsai-2(?=.*9b)|^bonsai-2:latest$/, name: 'bonsai-2:9b', bytes: 3.2 * GB },
];
const rankOf = (name) => { const i = RANK.findIndex((r) => r.is.test(String(name).toLowerCase())); return i < 0 ? Infinity : i; };

/** How a model of this size will run here. A little room is kept for the conversation itself. */
function fitOf(bytes, card, ram) {
  if (!bytes || !card) return '';
  if (bytes + 2 * GB <= card) return 'fits';
  return bytes + 2 * GB <= card + ram * 0.7 ? 'slow' : 'big';
}
/** Without a readable graphics card the processor does the work, so only small models are sensible. */
const suits = (bytes, { card, ram }) => (card ? fitOf(bytes, card, ram) === 'fits' : bytes <= Math.min(9 * GB, ram * 0.3));

/** The best model to download for this computer: { name, why }, or null when none of them suits it. */
function bestToGet(pc) {
  const r = RANK.find((x) => x.name && suits(x.bytes, pc));
  return r ? { name: r.name, why: pc.card ? 'Strongest one that fits your graphics card' : 'Strongest one that suits your memory' } : null;
}
/** The best of the models already here: its name, or null when none of them is known. */
function bestHere(models, pc) {
  const ok = models.filter((m) => { const i = rankOf(m.name); return i !== Infinity && (suits(m.bytes, pc) || (RANK[i].light && fitOf(m.bytes, pc.card, pc.ram) === 'slow')); });
  return ok.length ? ok.reduce((a, b) => (rankOf(b.name) < rankOf(a.name) ? b : a)).name : null;
}
module.exports = { RANK, rankOf, fitOf, bestToGet, bestHere };
