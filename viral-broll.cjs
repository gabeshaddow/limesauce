'use strict';
// B-roll and overlays for story and faceless presets: local images or clips (ComfyUI stills, Creative
// Studio renders, the owner's own media folders) dropped in on noun phrases at the preset's interval, with a
// slow push-in, plus an optional progress bar. Never uses reference footage.
const fs = require('node:fs');
const path = require('node:path');

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'is', 'it', 'i', 'you', 'he', 'she', 'we', 'they', 'my', 'your', 'that', 'this', 'was', 'are', 'be', 'do', 'just', 'like', 'what', 'know', 'saying', 'man', 'yeah', 'got', 'get', 'go', 'me', 'him', 'her', 'them', 'there', 'then', 'when', 'have', 'had', 'not', 'all', 'can', 'will', 'would', 'could', 'about', 'really', 'very', 'thing', 'things', 'else', 'take', 'around', 'full', 'look', 'make', 'made', 'want', 'mean', 'said', 'tell', 'told', 'because', 'about', 'every', 'never', 'always', 'fuck', 'fucking', 'shit', 'nigga', 'bitch']);
const clean = (w) => String(w || '').toLowerCase().replace(/[^a-z]/g, '');

/** Noun-ish words (content words of 4+ letters) at least `every` seconds apart. */
function pickSlots(words, { every = 4, length = 1.4, first = 1.5, duration = 0 } = {}) {
  const out = [];
  for (const w of words || []) {
    const c = clean(w.w);
    if (c.length < 4 || STOP.has(c) || /ing$|ly$/.test(c)) continue;
    if (w.s < first || (duration && w.s + length > duration - 0.5)) continue;
    if (out.length && w.s - out[out.length - 1].t < every) continue;
    out.push({ t: Math.round(w.s * 1000) / 1000, word: c, length });
  }
  return out;
}

/** Media files from folders (images and short videos), newest first. */
function listMedia(dirs, limit = 200) {
  const out = [];
  for (const d of dirs || []) {
    try {
      for (const n of fs.readdirSync(d)) if (/\.(png|jpe?g|webp|mp4|mov)$/i.test(n)) { const f = path.join(d, n); out.push({ file: f, at: fs.statSync(f).mtimeMs }); }
    } catch { /* missing folder */ }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit).map(x => x.file);
}

/** Assign media to slots; prefers a file whose name contains the slot word, else round robin. */
function assign(slots, media) {
  if (!media.length) return [];
  let k = 0;
  return slots.map(s => {
    const hit = media.find(m => path.basename(m).toLowerCase().includes(s.word));
    return { ...s, file: hit || media[k++ % media.length] };
  });
}

/** Overlay lines: each B-roll fills the frame for its slot with a slow push-in and short fades. */
function brollFilter(vIn, items, firstInput, { W = 1080, H = 1920, fade = 0.12 } = {}) {
  const lines = []; let v = vIn;
  items.forEach((it, i) => {
    const idx = firstInput + i; const a = it.t, b = it.t + it.length;
    lines.push(`[${idx}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=rgba,`
      + `scale=w='trunc(${W}*(1+0.06*t/${it.length})/2)*2':h=-2:eval=frame,crop=${W}:${H},`
      + `fade=t=in:st=0:d=${fade}:alpha=1,fade=t=out:st=${Math.max(0, it.length - fade)}:d=${fade}:alpha=1,setpts=PTS-STARTPTS+${a}/TB[br${i}]`);
    lines.push(`${v}[br${i}]overlay=0:0:enable='between(t,${a},${b})':eof_action=pass[vb${i}]`);
    v = `[vb${i}]`;
  });
  return { lines, out: v };
}

/** Input args for B-roll items: stills loop for their length, clips are trimmed. */
function brollInputs(items) {
  const args = [];
  for (const it of items) {
    if (/\.(mp4|mov)$/i.test(it.file)) args.push('-t', String(it.length), '-i', it.file);
    else args.push('-loop', '1', '-t', String(it.length), '-i', it.file);
  }
  return args;
}

/** Thin progress bar along the top safe edge. */
function progressBar(vIn, duration, { W = 1080, H = 1920, color = 'white', y = 0.085, h = 8 } = {}) {
  return { lines: [`color=c=${color}:s=${W}x${h}:r=30:d=${duration}[pbar]`, `${vIn}[pbar]overlay=x='-W+W*t/${duration}':y=${Math.round(H * y)}:shortest=1[vpb]`], out: '[vpb]' };
}

module.exports = { pickSlots, listMedia, assign, brollFilter, brollInputs, progressBar };
