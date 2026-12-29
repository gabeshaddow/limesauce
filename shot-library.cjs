'use strict';
// Shot library (upgrade 14). Drop screenshots or pick frames from a video; local vision (Qwen3-VL 4B through
// ComfyUI's TextGenerate node) describes the camera angle, lens, framing, lighting, setting and wardrobe; the
// local 27B writes about 20 matching shot prompts for a chosen kit or a plain subject that keep the framing,
// lens and light and vary the setting and outfit. Each prompt goes into the Creative Studio prompt box with
// one click (renderer side). Store: %APPDATA%/CommandCenter/shot-library.json + shot-library/refs/.
// GPU rule: every vision or model step first waits for an empty ComfyUI queue (never cancels), up to 45 min.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { firstJsonObject, waitForGpu, kitText } = require('./script-library.cjs');

const FILE = 'shot-library.json';
const FIELDS = ['angle', 'lens', 'framing', 'lighting', 'setting', 'wardrobe', 'subject', 'pose', 'colors', 'mood'];
const QUESTION = 'Look at this picture like a cinematographer. Reply with JSON only, no other words: {"angle":"camera angle and height","lens":"lens feel (wide, normal or telephoto) and depth of field","framing":"shot size and where the subject sits in the frame","lighting":"light direction, softness and colour","setting":"where it is","wardrobe":"what the person wears, or none","subject":"who or what is shown, no names","pose":"pose and expression","colors":"main colours","mood":"one or two words"}';
const noDash = (s) => String(s == null ? '' : s).replace(/\s*[\u2014\u2013]\s*/g, ', ');
const clip = (s, n) => noDash(s).replace(/\s+/g, ' ').trim().slice(0, n);
const cleanVision = (t) => String(t || '').replace(/^\s*(assistant|<\|im_start\|>assistant)[:\s]*/i, '').replace(/```(json)?/g, '').trim();

function visionGraph(image, question = QUESTION, maxLength = 320) {
  return {
    '1': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_4b_fp8_scaled.safetensors', type: 'krea2', device: 'default' } },
    '2': { class_type: 'LoadImage', inputs: { image } },
    '3': { class_type: 'TextGenerate', inputs: { clip: ['1', 0], prompt: question, max_length: maxLength, sampling_mode: 'off', image: ['2', 0] } },
    '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
  };
}

/** Four different ways to put one picture into words, so the same picture (or close) comes back from each. */
const RECREATE_RULES = ' Write only what you can see. Name the medium (photo, 3D render, anime, painting), and be exact about colours, clothes, pose, objects and where things sit in the frame. No introduction, no quotation marks, no line breaks, nothing about being an image or a prompt.';
const RECREATE = [
  'Write one prompt that would make an image model draw this exact picture again. Start with the main subject and what it looks like, then the action or pose, the place, the light, the colours and the camera view. One paragraph of 60 to 90 words.',
  'Write one prompt that would make an image model draw this exact picture again. Start with the shot size, camera angle and lens feel, then the light and its direction, then the subject and the background from front to back. One paragraph of 60 to 90 words.',
  'Write one prompt that would make an image model draw this exact picture again. Start with the art style or type of photo and the mood, then the colour palette, then the subject, the textures and the setting. One paragraph of 60 to 90 words.',
  'Write one short prompt that would make an image model draw this exact picture again, as a comma separated list of 15 to 25 short phrases: subject, details, setting, light, colours, camera, style.',
].map((q) => q + RECREATE_RULES);
/** One of the four looks. Each is its own ComfyUI job, so its prompt can be shown the moment it is written. */
const recreateGraph = (image, i = 0) => visionGraph(image, RECREATE[i], 260);
/** One answer as a clean prompt: no label or quotes, and never cut off mid-sentence. */
function cleanPrompt(raw) {
  let t = clip(cleanVision(raw).replace(/<think>[\s\S]*?<\/think>/gi, ''), 1200).replace(/^(here('s| is)[^:]{0,60}:|prompt\s*:)\s*/i, '').replace(/^["'“]+|["'”]+$/g, '').trim();
  if (!/[.!?]$/.test(t)) { const end = Math.max(t.lastIndexOf('. '), t.lastIndexOf('! ')); if (end > t.length * 0.5) t = t.slice(0, end + 1); else t = t.replace(/,[^,]*$/, (m) => (t.length > 500 ? '' : m)); }
  return t.split(/\s+/).length >= 8 ? t : '';
}

/** Vision text -> {fields..., text}. JSON first, then "label: value" lines. null when empty. */
function parseDescription(raw) {
  const t = cleanVision(raw); if (!t) return null;
  const o = firstJsonObject(t);
  const d = {};
  if (o) for (const f of FIELDS) d[f] = clip(o[f], 200) || null;
  else for (const f of FIELDS) { const m = new RegExp('"?' + f + '"?\\s*[:=]\\s*"?([^"\\n]+)', 'i').exec(t); d[f] = m ? clip(m[1], 200) : null; }
  const have = FIELDS.filter((f) => d[f]).length;
  if (!have && t.length < 20) return null;
  return { ...d, text: clip(t, 900), fields: have };
}

/** Words that pin the framing (kept across all prompts). */
const FRAME_WORDS = /\b(extreme close-up|close-up|closeup|medium close-up|medium shot|medium|full body|full-length|wide shot|wide[- ]angle|wide|long shot|establishing|head and shoulders|waist[- ]up|knee[- ]up|low[- ]angle|high[- ]angle|eye[- ]level|overhead|top[- ]down|bird'?s[- ]eye|worm'?s[- ]eye|dutch|three[- ]quarter|profile|side view|frontal|over[- ]the[- ]shoulder|\d{2,3} ?mm|telephoto|fisheye|shallow depth|deep focus|bokeh|centered|rule of thirds|backlit|rim light|soft light|hard light|golden hour|window light|neon|high[- ]key|low[- ]key|silhouette)\b/gi;
function frameTokens(desc) {
  const s = [desc.angle, desc.lens, desc.framing, desc.lighting].filter(Boolean).join(' ').toLowerCase();
  return [...new Set((s.match(FRAME_WORDS) || []).map((w) => w.replace(/\s+/g, ' ').replace(/closeup/, 'close-up')))];
}

function promptMessages({ desc, kit = null, subject = '', count = 20 }) {
  const who = kit ? kitText(kit) + (kit.files && kit.files.faces && kit.files.faces.length ? '\nThe kit face photo is used as the reference picture, so describe the person by look, not by name.' : '') : `Subject: ${clip(subject, 200) || 'the same kind of subject as the reference'}` + (clip(subject, 200) ? '\nUse these subject words as written in every prompt, so the same person shows up across the set.' : '');
  return [
    { role: 'system', content: 'You write image prompts for a local photo model. Plain words, no em dashes, no names of real people, no brands, logos or written text in the picture. Reply with one JSON object only.' },
    { role: 'user', content: [
      'Reference shot (described by a local vision model):', ...FIELDS.filter((f) => desc[f]).map((f) => `- ${f}: ${desc[f]}`), desc.fields ? '' : 'Raw description: ' + desc.text,
      who,
      `Write ${count} shot prompts that copy the reference camera: keep the same angle, lens, shot size and framing, and the same kind of light in every prompt. Change the setting and the outfit in every prompt so no two are alike. Each prompt is one paragraph of 35 to 70 words, starts with the shot size and angle, then the subject, outfit, setting, light and lens.`,
      `Return {"prompts":[{"setting":"short","outfit":"short","prompt":"..."}]} with ${count} items.`,
    ].filter(Boolean).join('\n') },
  ];
}

function parsePrompts(text) {
  const o = firstJsonObject(text);
  let arr = null;
  if (o) arr = Array.isArray(o.prompts) ? o.prompts : Object.values(o).filter((x) => x && (typeof x === 'string' || x.prompt));
  if (!arr) { const t = String(text || ''); const i = t.indexOf('['), j = t.lastIndexOf(']'); try { arr = JSON.parse(t.slice(i, j + 1)); } catch { arr = null; } }
  if (!Array.isArray(arr)) return null;
  const out = arr.map((p) => (typeof p === 'string' ? { setting: '', outfit: '', prompt: clip(p, 700) } : { setting: clip(p.setting, 80), outfit: clip(p.outfit, 80), prompt: clip(p.prompt, 700) })).filter((p) => p.prompt.split(/\s+/).length >= 12);
  return out.length ? out : null;
}

/** Rules check: framing kept (shares a framing word with the reference), settings and outfits varied. */
const SUBJECT_STOP = new Set(['with', 'from', 'that', 'this', 'their', 'into', 'about', 'some', 'very']);
function checkPrompts(prompts, desc, subject = '') {
  const toks = frameTokens(desc);
  const keeps = prompts.filter((p) => !toks.length || toks.some((t) => p.prompt.toLowerCase().includes(t))).length;
  // A plain subject must survive in each prompt: at least half of its look words (4+ letters).
  const sw = [...new Set(String(subject || '').toLowerCase().match(/[a-z&]{4,}/g) || [])].filter((w) => !SUBJECT_STOP.has(w));
  const keepsSubject = sw.length ? prompts.filter((p) => sw.filter((w) => p.prompt.toLowerCase().includes(w)).length >= Math.ceil(sw.length / 2)).length : prompts.length;
  const settings = new Set(prompts.map((p) => p.setting.toLowerCase()).filter(Boolean)).size;
  const outfits = new Set(prompts.map((p) => p.outfit.toLowerCase()).filter(Boolean)).size;
  return {
    count: prompts.length, frameWords: toks, keepsFraming: keeps, keepsSubject, settings, outfits,
    ok: prompts.length >= 15 && keeps >= prompts.length * 0.8 && keepsSubject >= prompts.length * 0.8 && settings >= prompts.length * 0.7 && outfits >= prompts.length * 0.5,
    detail: `${prompts.length} prompts; ${keeps} keep a framing word (${toks.join(', ') || 'none found in the description'}); ${sw.length ? `${keepsSubject} keep the subject (${sw.join(', ')}); ` : ''}${settings} different settings; ${outfits} different outfits`,
  };
}

/** ffmpeg args: one frame at second t, scaled to at most 1280 wide. */
function frameArgs(video, t, out) { return ['-y', '-ss', String(Math.max(0, t)), '-i', video, '-frames:v', '1', '-vf', 'scale=min(1280\\,iw):-2', '-q:v', '3', out]; }

function createShotLibrary({ dataDir, chat = null, fetchImpl = require('./comfy-start.cjs').comfyFetch, comfy = require('./comfy-address.cjs').BASE, gate = (o) => waitForGpu(o), ffmpeg = 'ffmpeg', ffprobe = 'ffprobe', run = null, kits = null, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 2000, lookMs = 400 }) {
  // Describe starts ComfyUI itself when it is closed; a test's own fetch is only asked whether it answers.
  const CS = require('./comfy-start.cjs');
  const ready = async (onStep) => {
    if (fetchImpl !== CS.comfyFetch) { await (await fetchImpl(comfy + '/queue', { signal: AbortSignal.timeout(5000) })).json(); return; }
    if (!(await CS.isUp())) { onStep('Starting ComfyUI, about a minute'); await CS.ensureComfy(); }
  };
  const file = path.join(dataDir, FILE);
  const refsDir = path.join(dataDir, 'shot-library', 'refs');
  const framesDir = path.join(dataDir, 'shot-library', 'frames');
  const load = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return { refs: j.refs || [], sets: j.sets || [] }; } catch { return { refs: [], sets: [] }; } };
  let lib = load();
  const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(lib, null, 1)); fs.renameSync(tmp, file); };
  const ref = (id) => lib.refs.find((r) => r.id === id) || null;
  const exec = run || ((exe, args) => new Promise((resolve, reject) => require('node:child_process').execFile(exe, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120000 }, (e, out, err) => (e ? reject(new Error(String(err || e.message).trim().split(/\r?\n/).slice(-1)[0])) : resolve(String(out || err))))));

  /** Copy an image in (path or data URL). Files are copied, never moved. */
  function addImage(src, { source = { kind: 'screenshot' }, name = '' } = {}) {
    fs.mkdirSync(refsDir, { recursive: true });
    let buf, ext;
    if (/^data:image\/(png|jpe?g|webp);base64,/i.test(String(src))) { ext = /png/i.test(src.slice(0, 20)) ? '.png' : /webp/i.test(src.slice(0, 20)) ? '.webp' : '.jpg'; buf = Buffer.from(String(src).split(',')[1], 'base64'); }
    else { const f = path.resolve(String(src || '')); if (!/\.(png|jpe?g|webp)$/i.test(f) || !fs.existsSync(f)) return { ok: false, error: 'Pick a PNG, JPG or WEBP picture.' }; ext = path.extname(f).toLowerCase(); buf = fs.readFileSync(f); name = name || path.basename(f); }
    if (buf.length > 25 * 1024 * 1024) return { ok: false, error: 'That picture is over 25 MB.' };
    const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
    const have = lib.refs.find((r) => r.hash === hash); if (have) return { ok: true, ref: have, existed: true };
    const out = path.join(refsDir, hash + ext); fs.writeFileSync(out, buf);
    const r = { id: 'shot-' + hash, hash, file: out, name: clip(name, 120) || hash + ext, source, description: null, at: new Date(now()).toISOString() };
    lib.refs.push(r); save();
    return { ok: true, ref: r };
  }

  /** Frames from a video: `count` evenly spaced (or the given seconds), saved for picking; not added yet. */
  async function frames(video, { count = 6, times = null } = {}) {
    const v = path.resolve(String(video || ''));
    if (!fs.existsSync(v)) return { ok: false, error: 'The video is not on disk.' };
    let dur = 0;
    try { dur = Number(String(await exec(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', v])).trim()) || 0; } catch { dur = 0; }
    const ts = Array.isArray(times) && times.length ? times.map(Number).filter((t) => t >= 0).slice(0, 24) : Array.from({ length: Math.max(1, Math.min(24, count)) }, (_, i) => Math.round(((i + 0.5) * (dur || count * 5) / count) * 10) / 10);
    const dir = path.join(framesDir, crypto.createHash('sha1').update(v).digest('hex').slice(0, 10)); fs.mkdirSync(dir, { recursive: true });
    const out = [];
    for (const t of ts) { const f = path.join(dir, `t${String(t).replace('.', '_')}.jpg`); try { await exec(ffmpeg, frameArgs(v, t, f)); if (fs.existsSync(f)) out.push({ t, file: f }); } catch { /* skip that time */ } }
    return out.length ? { ok: true, video: v, duration: dur, frames: out } : { ok: false, error: 'No frames could be read from that video.' };
  }

  async function upload(fileAbs) {
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(fileAbs)], { type: 'image/png' }), 'shotlib-' + path.basename(fileAbs));
    form.append('overwrite', 'true');
    return (await (await fetchImpl(comfy + '/upload/image', { method: 'POST', body: form, signal: AbortSignal.timeout(30000) })).json()).name;
  }
  async function submit(graph, front = false) {
    const sub = await (await fetchImpl(comfy + '/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'commandcenter-shotlib', ...(front ? { front: true } : {}) }), signal: AbortSignal.timeout(30000) })).json();
    if (!sub.prompt_id) throw new Error('ComfyUI did not take the vision job' + (sub.error ? ': ' + (sub.error.message || JSON.stringify(sub.error)) : '.'));
    return sub.prompt_id;
  }
  async function visionOnce(fileAbs, onStep) {
    const pid = await submit(visionGraph(await upload(fileAbs)));
    const t0 = Date.now();
    while (Date.now() - t0 < 10 * 60000) {
      await sleep(pollMs);
      const h = await (await fetchImpl(comfy + '/history/' + pid, { signal: AbortSignal.timeout(15000) })).json();
      const rec = h[pid]; if (!rec) { onStep('Local vision is reading the picture'); continue; }
      if (rec.status && rec.status.status_str === 'error') throw new Error('The vision model failed in ComfyUI.');
      const texts = []; for (const o of Object.values(rec.outputs || {})) for (const x of [].concat(o.text || [])) texts.push(String(x));
      return texts.join(' ');
    }
    throw new Error('The vision model took over 10 minutes.');
  }

  /** Describe one reference with local vision. Empty answers are retried once and never stored. */
  async function describe(id, { onStep = () => {} } = {}) {
    const r = ref(id); if (!r) return { ok: false, error: 'No such reference.' };
    try { await ready(onStep); } catch (e) { return { ok: false, error: 'The picture was not described. ' + String((e && e.message) || e) }; }
    onStep('Checking the GPU before local vision');
    const g = await gate({ onWait: onStep }); if (!g.ok) return { ok: false, error: g.error, busy: g.busy };
    let d = null;
    for (let i = 0; i < 2 && !d; i++) { onStep(i ? 'The first look came back empty: one more try' : 'Local vision (Qwen3-VL 4B) is describing the shot'); d = parseDescription(await visionOnce(r.file, onStep)); }
    if (!d) return { ok: false, error: 'Local vision returned nothing twice, so nothing was stored. Try again.' };
    r.description = d; r.describedBy = 'local vision, Qwen3-VL 4B in ComfyUI (TextGenerate)'; r.describedAt = new Date(now()).toISOString();
    save();
    return { ok: true, ref: r };
  }

  /**
   * Four prompts that describe the picture so using one makes it again, or close. Each is saved the moment it is
   * written. With a render on the graphics card the looks go next in line, right after it; nothing is stopped.
   * The last good answer is kept when nothing comes back.
   */
  async function recreate(id, { onStep = () => {}, signal = null } = {}) {
    const r = ref(id); if (!r) return { ok: false, error: 'That picture is no longer here.' };
    try { await ready(onStep); } catch (e) { return { ok: false, error: 'The picture was not described. ' + String((e && e.message) || e) }; }
    onStep('Looking at your picture');
    const get = async (p) => (await fetchImpl(comfy + p, { signal: AbortSignal.timeout(15000) })).json();
    const image = await upload(r.file);
    const q = await get('/queue').catch(() => ({}));
    const busy = (q.queue_running || []).length > 0;
    // ComfyUI runs the newest front job first, so behind a render they are sent last to first.
    const order = RECREATE.map((_, i) => i); if (busy) order.reverse();
    const jobs = [];
    const drop = async () => { const left = jobs.filter((j) => !j.done).map((j) => j.pid); if (left.length) await fetchImpl(comfy + '/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ delete: left }), signal: AbortSignal.timeout(5000) }).catch(() => {}); };
    try {
      for (const i of order) jobs.push({ i, pid: await submit(recreateGraph(image, i), busy), done: false, text: '' });
      if (busy) onStep('Next in line, right after the render that is running now');
      const t0 = now(); let misses = 0, started = 0;
      while (jobs.some((j) => !j.done)) {
        if (signal && signal.aborted) { await drop(); return { ok: false, error: 'Stopped.' }; }
        await sleep(lookMs);
        for (const j of jobs.filter((x) => !x.done)) {
          let rec;
          try { rec = (await get('/history/' + j.pid))[j.pid]; misses = 0; } catch (e) { if (++misses > 20) throw e; continue; }
          if (!rec) continue;
          j.done = true; started = now();
          if (rec.status && rec.status.status_str === 'error') continue;
          j.text = cleanPrompt([].concat((rec.outputs && rec.outputs['4'] && rec.outputs['4'].text) || []).join(' '));
          const ps = [...new Set(jobs.slice().sort((a, b) => a.i - b.i).map((x) => x.text).filter(Boolean))];
          if (j.text) { r.recreate = { prompts: ps, at: new Date(now()).toISOString() }; save(); }
          if (jobs.some((x) => !x.done)) onStep(`${ps.length} of ${RECREATE.length} written`);
        }
        // Behind a long video the wait can be long; once the looks have started they take seconds.
        if (now() - (started || t0) > (started || !busy ? 10 : 90) * 60000) { await drop(); if (!started) return { ok: false, error: busy ? 'The render before this one is still running. Try again when it finishes.' : 'The vision model took over 10 minutes.' }; break; }
      }
    } catch (e) { await drop(); throw e; }
    if (!jobs.some((j) => j.text)) return { ok: false, error: 'The vision model gave no answer. Try again.' };
    return { ok: true, ref: r };
  }

  /** About 20 shot prompts for a kit or a plain subject from one described reference. */
  async function prompts(id, { kitId = null, subject = '', count = 20 } = {}, { onStep = () => {} } = {}) {
    const r = ref(id); if (!r) return { ok: false, error: 'No such reference.' };
    if (!r.description) return { ok: false, error: 'Describe the picture first.' };
    if (!chat) return { ok: false, error: 'The local model is not set up here.' };
    const kit = kitId && kits ? kits.get(String(kitId)) : null;
    if (kitId && !kit) return { ok: false, error: 'That person is not there any more. Pick another one.' };
    const n = Math.max(5, Math.min(30, Number(count) || 20));
    onStep('Checking the GPU before asking the local chat model');
    const g = await gate({ onWait: onStep }); if (!g.ok) return { ok: false, error: g.error, busy: g.busy };
    onStep(`The local chat model is writing ${n} shot prompts`);
    const msgs = promptMessages({ desc: r.description, kit, subject, count: n });
    let res = await chat(msgs, { maxTokens: 4000, temperature: 0.8 });
    let ps = parsePrompts(res.text);
    if (!ps) { onStep('Asking again (the first answer was not clean JSON)'); res = await chat(msgs, { maxTokens: 4000, temperature: 0.5 }); ps = parsePrompts(res.text); }
    if (!ps) return { ok: false, error: 'The local model did not return usable prompts. Try again.' };
    const set = { id: 'set-' + now().toString(36), refId: r.id, kitId: kit ? kit.id : null, kitName: kit ? kit.name : null, subject: kit ? '' : clip(subject, 200), prompts: ps, check: checkPrompts(ps, r.description, kit ? '' : subject), model: res.model || 'local', at: new Date(now()).toISOString() };
    lib.sets.push(set); lib.sets = lib.sets.slice(-80); save();
    return { ok: true, set };
  }

  return {
    file, addImage, frames, describe, recreate, prompts,
    // The Describe page opens ComfyUI ahead of time, so the first picture does not wait a minute for it.
    warm: () => { if (fetchImpl === CS.comfyFetch) Promise.resolve(CS.ensureComfy()).catch(() => {}); return { ok: true }; },
    list: () => ({ ok: true, refs: lib.refs.slice().reverse(), sets: lib.sets.slice().reverse(), folder: refsDir }),
    remove: (id) => { const n = lib.refs.length; lib.refs = lib.refs.filter((r) => r.id !== id); if (n !== lib.refs.length) save(); return { ok: true, removed: n - lib.refs.length }; },
    image: (id) => { const r = ref(id); if (!r || !fs.existsSync(r.file)) return { ok: false, error: 'Not on disk.' }; const mime = /\.png$/i.test(r.file) ? 'image/png' : /\.webp$/i.test(r.file) ? 'image/webp' : 'image/jpeg'; return { ok: true, url: 'data:' + mime + ';base64,' + fs.readFileSync(r.file).toString('base64') }; },
    reload: () => { lib = load(); return lib; },
  };
}

module.exports = { createShotLibrary, visionGraph, recreateGraph, cleanPrompt, RECREATE, parseDescription, frameTokens, promptMessages, parsePrompts, checkPrompts, frameArgs, QUESTION, FIELDS, FILE };
