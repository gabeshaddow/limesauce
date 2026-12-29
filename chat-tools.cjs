'use strict';
// What the chat can do in LimeSauce. This list is the whole list: a model can only ask for what is here, with
// inputs that pass the checks here. Nothing here can post, send, buy, delete, change settings, read keys or
// write to the owner's notes.
//
// A tool: { name, label, says, params, run(args, ctx) }
//   online: it sends words to the internet. After the chat has read notes or someone else's text, the owner has to
//           click OK on the exact words first (a page could otherwise talk the model into sending notes out).
//   ask:    always needs that click. ask(args) -> what the card shows.
//   opens the Figgsfield page by returning open: { kind, setup? } (the page does it once per card).
//   taints: its result holds text the owner did not type. brings: what it makes later does (a title from the web).
// run returns { text, files?, page?, later? }. `text` goes to the model. `later(ctx)` is work for the graphics card
// or a long job: it starts when the model has finished talking, so the two never fight over the card. `hold(cancelled)`
// comes with work for the studio engine: it puts the job on the running list while it waits, and returns the way off it.
const fs = require('node:fs');
const path = require('node:path');
const { webUrl, isPublic } = require('./net-safe.cjs');
const { originLabel } = require('./assets-core.cjs');
const { applyTrigger } = require('./model-presets.cjs');
const STUDIO = require('./config/studio-words.json'); // shapes, lengths and the loop words the Figgsfield page uses too

const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const S = (description, extra = {}) => ({ type: 'string', description, ...extra });
const N = (description, extra = {}) => ({ type: 'number', description, ...extra });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const mb = (b) => (b > 0 ? (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB' : '');
const need = (r, fallback) => { if (!r || r.ok === false) throw new Error((r && r.error) || fallback); return r; };

/** What the Figgsfield page is set to, as the page sent it with a message. Only known fields of the right kind get through. */
function cleanScreen(o) {
  if (!o || typeof o !== 'object' || (o.kind !== 'image' && o.kind !== 'video') || typeof o.model !== 'string' || !o.model || o.model.length > 300) return null;
  return {
    kind: o.kind, model: o.model, loop: o.kind === 'video' && o.loop === true, prompt: typeof o.prompt === 'string' ? o.prompt.slice(0, 12000) : '',
    shape: STUDIO.shapes[o.kind].includes(o.shape) ? o.shape : null,
    seconds: o.kind === 'video' && Number.isFinite(o.seconds) && o.seconds >= 1 && o.seconds <= 60 ? o.seconds : null,
  };
}
/** The seamless loop words at the end of a prompt, the same way the page adds them (actions.ts). */
function withLoop(prompt) {
  const base = String(prompt || '').trim();
  return base.includes(STUDIO.seamlessLoop) ? base : base ? base + '\n\n' + STUDIO.seamlessLoop : STUDIO.seamlessLoop;
}

/** Errors for args against a tool's params ([] = fine). */
function checkArgs(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return ['inputs must be an object'];
  const errs = [];
  for (const k of Object.keys(args)) if (!schema.properties[k]) errs.push(`${k} is not an input of this tool`);
  for (const k of schema.required || []) if (args[k] == null || args[k] === '') errs.push(`${k} is needed`);
  for (const [k, p] of Object.entries(schema.properties)) {
    const v = args[k]; if (v == null) continue;
    if (p.type === 'number' ? !(typeof v === 'number' && Number.isFinite(v)) : typeof v !== p.type) { errs.push(`${k} should be a ${p.type}`); continue; }
    if (p.enum && !p.enum.includes(v)) errs.push(`${k} should be one of: ${p.enum.join(', ')}`);
    if (p.type === 'string' && v.length > (p.maxLength || 4000)) errs.push(`${k} is too long`);
    if (p.type === 'number' && ((p.minimum != null && v < p.minimum) || (p.maximum != null && v > p.maximum))) errs.push(`${k} should be from ${p.minimum} to ${p.maximum}`);
  }
  return errs;
}

function createChatTools(d) {
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const file = (id, types) => {
    const a = d.assets.get(String(id || ''));
    if (!a || !fs.existsSync(a.file)) throw new Error('There is no file with that id. Use find_files, or ask for a file.');
    if (types && !types.includes(a.type)) throw new Error(`That file is ${a.type === 'image' ? 'a picture' : a.type === 'audio' ? 'audio' : 'a video'}. This needs ${types.map((t) => (t === 'image' ? 'a picture' : t === 'audio' ? 'audio' : 'a video')).join(' or ')}.`);
    return a;
  };
  const card = (f, title, origin = 'Chat') => { const a = d.assets.add(f, { origin, ...(title ? { title } : {}) }) || d.assets.byFile(f); return a ? { id: a.id, title: a.title, type: a.type, url: a.url, size: a.size || 0 } : null; };
  /** Follow a job until it ends. read() -> { done, error, percent, step }. Stop cancels this job only. */
  async function follow(ctx, read, cancel) {
    for (;;) {
      if (ctx.signal.aborted) { try { await cancel(); } catch { /* it had just ended */ } throw Object.assign(new Error('Stopped.'), { stopped: true }); }
      const s = await read();
      if (!s) throw new Error('That job is gone from its list.');
      if (s.error) throw new Error(s.error);
      if (s.done) return s.done;
      ctx.step([s.step, s.percent > 0 ? Math.round(s.percent) + '%' : ''].filter(Boolean).join(' '));
      await sleep(700);
    }
  }
  const ended = (st) => !['queued', 'running', 'waiting', 'paused', 'interrupted'].includes(st);
  /** Work for the studio engine: { hold, later }. The id is made here, so its tile, running_jobs and stop_job know it from the moment it is accepted. */
  function studioWork(info, doing, start) {
    const jobId = 'chat-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), jobs = d.models.studioJobs;
    return {
      hold: (cancelled) => {
        if (!jobs) return () => {};
        jobs.begin(jobId, { ...info, onCancel: () => { cancelled(); jobs.end(jobId); } });
        jobs.update(jobId, { wait: { phase: 'line' } });
        return () => { void jobs.cancel(jobId); };
      },
      later: (ctx) => studioRun(ctx, jobId, info, doing, start),
    };
  }
  /** Pictures and videos from the studio engine -> Library files. */
  async function studioRun(ctx, jobId, info, doing, start) {
    ctx.step(doing);
    const release = d.claimCard ? d.claimCard() : () => {};
    const jobs = d.models.studioJobs, wait = new AbortController(), halted = () => Object.assign(new Error('Stopped.'), { stopped: true });
    // Listed before the wait for the graphics card, so the Figgsfield page shows it at once. Its Cancel ends that wait too.
    if (jobs) { jobs.begin(jobId, { ...info, onCancel: () => wait.abort() }); jobs.update(jobId, { wait: { phase: 'room' } }); }
    // The card's Stop asks here first and only counts when the engine took it. The signal alone is New chat.
    if (ctx.stopWith) ctx.stopWith(() => d.models.cancelJob(jobId));
    const stop = () => { if (jobs && jobs.isCancelled(jobId)) return; wait.abort(); Promise.resolve(d.models.cancelJob(jobId)).catch(() => {}); };
    ctx.signal.addEventListener('abort', stop, { once: true });
    if (ctx.signal.aborted) stop();
    try {
      await d.freeCard({ ...ctx, signal: wait.signal });
      if (wait.signal.aborted) throw halted();
      if (jobs) jobs.update(jobId, { wait: null });
      ctx.step(doing);
      const done = await start(jobId);
      // A run that was finished before the cancel reached it is shown, on the card as on its tile.
      if (done && done.cancelled) throw halted();
      const r = need(done, 'It did not finish.');
      const rec = r.record || r;
      if (rec.status && rec.status !== 'success') throw new Error(rec.error || 'It did not finish.');
      d.assets.refresh();
      const files = (rec.media || []).map((m) => { const f = outFile(m); return (f && card(f)) || { id: null, title: m.filename, type: /\.(mp4|webm|mov)$/i.test(m.filename || '') ? 'video' : m.type, url: m.url, size: 0 }; });
      if (!files.length) throw new Error('It finished but made no file.');
      return { files };
    } finally { ctx.signal.removeEventListener('abort', stop); if (jobs) jobs.end(jobId); release(); }
  }
  /** Where the studio engine put a finished file. Sounds sit in a folder of their own, so the name alone is not enough. */
  function outFile(m) {
    if (!d.outDir || !m.filename) return null;
    let sub = m.subfolder || ''; try { sub = new URL(m.url).searchParams.get('subfolder') || sub; } catch { /* no address */ }
    const root = path.resolve(d.outDir), f = path.resolve(root, sub, m.filename);
    return f.startsWith(root + path.sep) && fs.existsSync(f) ? f : null;
  }
  const engineOf = (m) => (d.models.studioEngineFor ? d.models.studioEngineFor(m) : /^lora$|^generate$/.test(m.action || '') ? 'image' : null);
  const nameOf = (m) => m.title || m.name;
  const kindOf = (m) => { const e = engineOf(m); return e ? (e === 'image' ? 'image' : 'video') : null; };
  /** An add-on (LoRA) pulls everything towards its own subject, so it is never picked while something plainer fits. */
  const isAddon = (m) => /^lora/.test(m.action || '');
  /** A swap model and Wan 2.2 photo to video need a file to work on; words alone are not enough. */
  const fromWords = (m) => kindOf(m) === 'image' || (!/animate|i2v/i.test(engineOf(m) || '') && !/swap/i.test(`${m.name} ${m.title}`));
  /** Words an add-on needs in the prompt to do its work. The page puts them in when the model is picked. */
  const triggerOf = (m) => (m && m.preset && m.preset.promptPrefix) || '';
  const lengths = (m) => STUDIO.seconds[{ h3: 'h3', 'wan22-i2v': 'photo' }[engineOf(m)] || 'wan'];
  const ready = (type) => d.models.catalog().filter((m) => m.compatible !== false && !['workflow', 'dependency'].includes(m.role) && m.modelFamily !== 'music' && (type ? kindOf(m) === type : kindOf(m)));
  const thing = (type) => (type === 'image' ? 'picture' : 'video');
  /** Models of good runs made from words alone, newest first. */
  const used = (type) => {
    const list = ready(type), out = [];
    for (const r of d.models.history()) {
      if (r.status !== 'success' || !r.modelId || !(r.media || []).some((m) => (/\.(mp4|webm|mov)$/i.test(m.filename || '') ? 'video' : m.type) === type)) continue;
      if (Object.entries(r.request || {}).some(([k, v]) => v && /image|video|mask|frame/i.test(k) && typeof v !== 'number' && typeof v !== 'boolean')) continue;
      const m = list.find((x) => x.id === r.modelId);
      if (m && fromWords(m) && !out.includes(m)) out.push(m);
    }
    return out;
  };
  /** A model the chat was told to use, by id (a full name works too, with a space, dash or underscore between its words). */
  function named(id, type) {
    const plain = (s) => String(s || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim(), t = plain(id), list = ready(type);
    const m = list.find((x) => x.id === id) || list.find((x) => t && [x.name, x.title].some((n) => plain(n) === t));
    if (!m) throw new Error(`There is no ready ${type ? thing(type) + ' ' : ''}model with that id. Use list_models.`);
    return m;
  }
  /** Asked for by id, else the one on screen, else the last used one, else one that is ready. Plain models go before add-ons. */
  function pick(type, id, screen) {
    if (id) { const m = named(id, type); if (!fromWords(m)) throw new Error(`${nameOf(m)} needs a file to work on. Set it up on the Figgsfield page, or pick another model.`); return m; }
    const on = screen && screen.kind === type && ready(type).find((m) => m.id === screen.model);
    if (on && fromWords(on)) return on;
    const mine = used(type), plain = mine.find((m) => !isAddon(m)); if (plain) return plain;
    const still = type === 'image' && d.pickStill ? d.pickStill(ready(type)) : null; if (still) return still;
    const rest = ready(type).filter((m) => fromWords(m) && !/fl2v/i.test(m.name || '')), base = rest.filter((m) => !isAddon(m));
    const m = base.find((x) => engineOf(x) === 'h3') || base[0] || mine[0] || rest[0];
    if (!m) throw new Error(`No ${thing(type)} model is set up on this PC yet. Open Library, Models.`);
    return m;
  }
  /** Seconds a model can really make, and a note when that is not what was asked. */
  function fitSeconds(m, asked) {
    const L = lengths(m), s = Math.min(L.max, Math.max(L.min, asked));
    return { seconds: s, note: s === asked ? '' : ` This model makes ${L.min} to ${L.max} seconds, so it is ${s}.` };
  }
  /** make_picture and make_video: explicit inputs win, then what the Figgsfield page is set to, its prompt included. */
  function makeRun(type, { prompt, model, shape, seconds, loop }, screen) {
    const on = screen && screen.kind === type ? screen : null, m = pick(type, model, screen), video = type === 'video';
    const ratio = shape || (on && on.shape) || '16:9', len = video ? fitSeconds(m, seconds || (on && on.seconds) || lengths(m).default) : null;
    const typed = !prompt && on && on.prompt.trim() ? on.prompt : '';
    if (!prompt && !typed) throw new Error(`Say what the ${thing(type)} should show. No prompt for one is typed on the Figgsfield page.`);
    // On the page with its own model the prompt is used as it stands: the owner may have taken the add-on's words out.
    const base = typed && m.id === on.model ? typed : applyTrigger(prompt || typed, typed ? triggerOf(ready(type).find((x) => x.id === on.model)) : '', triggerOf(m));
    const looped = video && (loop == null ? !!(on && on.loop) : loop), words = looped ? withLoop(base) : base;
    const ask = { id: m.id, prompt: words, aspectRatio: ratio, ...(video ? { duration: len.seconds } : {}) };
    return {
      text: `Accepted. It starts after your answer, with ${typed ? 'the prompt typed on the Figgsfield page, ' : ''}${nameOf(m)}, ${ratio}${video ? `, ${len.seconds} seconds${looped ? ', as a seamless loop' : ''}` : ''}.${video ? len.note : ''} It shows on the Figgsfield page and in this chat.`,
      open: { kind: type }, page: 'higgsfield',
      ...studioWork({ modelId: m.id, modelTitle: nameOf(m), kind: type, prompt: words, ratio, duration: video ? len.seconds : null }, `Making the ${thing(type)}`, (jobId) => d.models.generate({ ...ask, jobId })),
    };
  }
  /** Pictures, videos, songs and sounds being made now, whoever started them. Their ids are the ones stop_job takes.
      ours: started from this chat, the Figgsfield page or the song page, so the words in it are the owner's. */
  const making = () => (d.models && d.models.activeJobs ? d.models.activeJobs() : []).map((j) => {
    const w = j.wait || {}, pct = w.phase === 'running' && w.max > 0 && w.step != null ? Math.min(100, Math.round((w.step / w.max) * 100)) : 0;
    const makes = /^music-/.test(j.modelId || '') ? 'audio' : j.kind || kindOf(d.models.catalog().find((m) => m.id === j.modelId) || {}), kind = { audio: 'sound', image: 'picture', video: 'video' }[makes] || 'job';
    return { id: j.jobId, kind, title: clip(j.modelTitle || j.modelId || 'Studio', 60), what: clip(j.prompt, 100), ours: /^(chat|local|music)-/.test(j.jobId), percent: pct, state: j.cancelling ? 'stopping' : w.phase === 'running' ? 'running' : 'waiting' };
  });
  const makingRow = (j, words = true) => [j.id, j.kind, j.title, words && j.what, j.state, j.percent + '%'].filter(Boolean).join(' | ');
  /** Jobs that only ever hold this app's words and the owner's file names. A download or a clip carries a title from the web. */
  const OWN_JOBS = /^(studio-gen|shrink|upscale|easy-video|editor:)/;
  /** The index keeps exact niche names. "jazz" finds "fireplace jazz"; no match gives the model the real names. */
  async function nicheFor(words) {
    const r = need(await d.siq('outliers', { limit: 1 }), 'YouTube research did not answer.'), all = r.niches || [];
    const w = words.toLowerCase(); return { all, hit: all.find((n) => String(n).toLowerCase() === w) || all.find((n) => String(n).toLowerCase().includes(w) || w.includes(String(n).toLowerCase())) };
  }
  const row = (a) => `${a.id} | ${a.type} | ${clip(a.title, 80)} | from ${originLabel(a.origin)} | ${mb(a.size)} | ${new Date(a.mtime).toISOString().slice(0, 10)}`;
  const PRESETS = ['balanced', 'chat', 'gentle', 'fast-1080p', 'web-small', 'discord-20', 'discord-10', 'discord-25', 'discord-50', 'archive-hevc', 'av1-small', 'audio-only', 'same-format', 'photo-web', 'webp-small', 'avif-smallest', 'png-colours'];
  const PAGES = d.pages;
  /** What a clips card says when the video has been handed over. Finding is not saving: the owner picks and saves there. */
  const clipsNote = (r) => ({ note: r.already ? 'This video is already on the Clips page.' : 'Started. Pick and save the clips you like on the Clips page.', page: 'clips' });

  const T = [
    { name: 'open_page', label: 'Open a page', says: 'Show the owner a page of the app. Use it for things no other tool does: editing on the timeline, posting, scheduling, settings.', params: obj({ page: S('Page id', { enum: PAGES }) }, ['page']),
      run: ({ page }) => ({ text: 'The page is open.', page }) },
    { name: 'find_files', label: 'Look in the Library', says: 'Search the owner\'s files (finished videos, pictures, songs, downloads). Newest first. Returns file ids for the other tools.', params: obj({ words: S('Words in the name, or leave out for the newest', { maxLength: 100 }), type: S('Kind', { enum: ['video', 'image', 'audio'] }), count: N('How many', { minimum: 1, maximum: 20 }) }),
      run: ({ words = '', type, count = 8 }) => { const l = d.assets.list({ q: words, types: type || null, limit: count }); return { text: l.length ? 'id | kind | name | from | size | date\n' + l.map(row).join('\n') : 'No files match.', summary: l.length ? `${l.length} found` : 'Nothing found', files: l.slice(0, 4).map((a) => ({ id: a.id, title: a.title, type: a.type, url: a.url, size: a.size || 0 })), taints: l.some((a) => /download|clip/i.test(a.origin)) }; } },
    { name: 'running_jobs', label: 'Check what is running', says: 'What the app is making now, how far it is, and what just finished or failed. Returns the ids stop_job needs.', params: obj({}),
      run: () => {
        const now = making(), rest = d.jobs().filter((j) => !(j.kind === 'studio-gen' && ['running', 'queued'].includes(j.status))).slice(0, 14);
        const pct = (j) => { const s = (j.steps || []).find((x) => x.state === 'running' && x.pct != null); return s ? ` | ${Math.round(s.pct)}%` : ''; };
        const text = [
          now.length ? 'Can be stopped with stop_job (id | kind | model | prompt | state | percent):\n' + now.map((j) => makingRow(j)).join('\n') : '',
          rest.length ? 'Other jobs, stopped on the Activity page (id | what | state):\n' + rest.map((j) => `${j.id || 'no id'} | ${clip(j.title, 90)} | ${j.status}${pct(j)}${j.error ? ' | ' + clip(j.error, 140) : ''}${j.step ? ' | ' + clip(j.step, 80) : ''}`).join('\n') : '',
        ].filter(Boolean).join('\n\n');
        return { text: text || 'Nothing is running.', summary: text ? `${now.length + rest.length} jobs` : 'Nothing running', taints: rest.some((j) => !OWN_JOBS.test(j.kind || '')) || (now.some((j) => j.what && !j.ours) ? 'the words of work started elsewhere in the app' : false) };
      } },
    { name: 'stop_job', label: 'Stop a job', says: 'Stop a picture, video, sound or song that is being made. Only with an id from running_jobs.', params: obj({ id: S('Job id from running_jobs', { maxLength: 200 }) }, ['id']), ask: ({ id }) => { const j = making().find((x) => x.id === id); return j ? { title: `Stop this ${j.kind}?`, lines: [j.title, j.what].filter(Boolean) } : { title: 'Stop this?', lines: ['It is not running any more'] }; },
      run: async ({ id }) => {
        if (!making().some((j) => j.id === id)) throw new Error('Nothing with that id is being made. Use running_jobs.');
        const r = need(await d.models.cancelJob(id), 'It could not be stopped.');
        return r.state === 'not-in-queue' ? { text: 'It had already finished.', summary: 'Already finished' } : { text: 'It is stopped.', summary: 'Stopped' };
      } },
    { name: 'list_models', label: 'Look at your models', says: 'The picture and video models that are ready on this PC: id, name, kind and lengths.', params: obj({ kind: S('Kind', { enum: ['image', 'video'] }) }),
      run: ({ kind }) => { const l = ready(kind).slice(0, 80); return { text: l.length ? 'id | name | kind | notes\n' + l.map((m) => { const video = kindOf(m) === 'video', L = lengths(m); return [m.id, clip(nameOf(m), 80), kindOf(m), [video ? `${L.min} to ${L.max} seconds` : '', isAddon(m) ? 'add-on for one look or subject' : '', fromWords(m) ? '' : 'needs a file, not for make_video'].filter(Boolean).join(', ')].join(' | '); }).join('\n') : 'No model is ready. Open Library, Models.', summary: `${l.length} ready` }; } },
    { name: 'set_up_create', label: 'Set up Figgsfield', says: 'Fill in the Figgsfield page (prompt, model, shape, length, loop) and open it. Use it when the owner wants to change or look at the prompt first; it starts nothing. Only what you give is changed.',
      params: obj({ kind: S('What it is for', { enum: ['image', 'video'] }), prompt: S('The prompt', { maxLength: 4000 }), model: S('Model id from list_models', { maxLength: 300 }), shape: S('Shape', { enum: STUDIO.shapes.image }), seconds: N('Length of a video', { minimum: 3, maximum: 15 }), loop: { type: 'boolean', description: 'Seamless loop, video only' } }),
      run: ({ kind, prompt, model, shape, seconds, loop }, { screen } = {}) => {
        if ([prompt, model, shape, seconds, loop, kind].every((x) => x == null)) throw new Error('Say what to fill in.');
        const asked = model ? named(model, kind) : null, type = asked ? kindOf(asked) : kind || (seconds != null || loop != null ? 'video' : screen ? screen.kind : 'image');
        const on = !asked && screen && screen.kind === type ? ready(type).find((m) => m.id === screen.model) : null, m = asked || on || pick(type, '', null);
        if (shape && !STUDIO.shapes[type].includes(shape)) throw new Error(`A video can be ${STUDIO.shapes.video.join(', ')}.`);
        if (type === 'image' && (seconds != null || loop != null)) throw new Error('Length and loop are for videos.');
        const len = seconds != null ? fitSeconds(m, seconds) : null;
        const setup = { model: m.id, kind: type, ...(prompt ? { prompt: applyTrigger(prompt, '', triggerOf(m)) } : {}), ...(shape ? { shape } : {}), ...(len ? { seconds: len.seconds } : {}), ...(loop != null ? { loop } : {}) };
        const was = on ? screen : { shape: null, seconds: null, loop: false, prompt: '' };
        return { text: `Filled in on the Figgsfield page with ${nameOf(m)}.${len ? len.note : ''} Nothing was started. Ask in one short line if you should make it. When the owner says yes, go or make it, call make_picture or make_video and leave every input out.`, summary: 'Filled in, not started', page: 'higgsfield', open: { kind: type, setup }, screen: cleanScreen({ ...was, ...setup }) };
      } },
    { name: 'read_prompt', label: 'Read the prompt on Figgsfield', says: 'Read the whole prompt typed on the Figgsfield page. Only when the owner asks about it or wants it reworded. To make it as it is, use make_picture or make_video without a prompt.', params: obj({}),
      run: (_a, { screen } = {}) => (screen && screen.prompt.trim() ? { text: `Typed for a ${thing(screen.kind)}:\n${screen.prompt}`, summary: 'Read' } : { text: 'No prompt is typed there.', summary: 'Nothing typed' }) },
    { name: 'find_prompts', label: 'Look in your prompts', says: 'Search the owner\'s saved prompts (Tools, Prompt library). Leave words out for the newest.', params: obj({ words: S('Words to look for', { maxLength: 100 }), count: N('How many', { minimum: 1, maximum: 10 }) }),
      run: ({ words = '', count = 5 }) => {
        const w = words.toLowerCase().split(/\s+/).filter(Boolean), textOf = (p) => ((p.versions || []).find((v) => v.v === p.current) || (p.versions || []).at(-1) || {}).text || '';
        const l = d.prompts().list().filter((p) => p.id !== 'fireplace-room').map((p) => ({ p, text: textOf(p) })).filter((x) => x.text && w.every((k) => `${x.p.title} ${x.text} ${(x.p.tags || []).join(' ')}`.toLowerCase().includes(k))).slice(0, count);
        // A prompt found on a website or brought in from a file is not the owner's own words.
        const outside = l.some(({ p }) => p.source || (p.versions || []).some((v) => v.source === 'import'));
        return { text: l.length ? l.map(({ p, text }) => `${clip(p.title, 90)} (${p.target}):\n${clip2(text, 900)}`).join('\n\n') : 'No saved prompt matches.', summary: l.length ? `${l.length} found` : 'Nothing found', taints: outside };
      } },
    { name: 'save_prompt', label: 'Save a prompt', says: 'Add a prompt to the owner\'s prompt list. Only when they ask to keep one. It never changes the ones already there.', params: obj({ prompt: S('The prompt', { maxLength: 4000 }), title: S('A short name', { maxLength: 80 }), kind: S('What it makes', { enum: ['image', 'video'] }) }, ['prompt', 'kind']),
      run: ({ prompt, title, kind }, { taint } = {}) => {
        // After outside text was read, the words may not be the owner's: 'import' is the mark find_prompts looks for.
        const lib = d.prompts(), had = lib.list().find((p) => (p.versions || []).some((v) => v.text === prompt.trim()));
        if (had) return { text: `That prompt is already in the list as "${clip(had.title, 80)}".`, summary: 'Already there' };
        const r = need(lib.save({ title, text: prompt, target: kind === 'video' ? 'video-h3' : 'image-sdxl', source: taint ? 'import' : 'typed' }), 'It could not be saved.');
        return { text: `Saved as "${clip(r.prompt.title, 80)}" in Tools, Prompt library.`, summary: clip(r.prompt.title, 60) };
      } },
    { name: 'youtube_data', label: 'Read YouTube numbers', says: 'The YouTube research kept on this PC. outliers: videos doing far better than their channel usually does. trends: rising searches. keyword: score for one search phrase (needs words). my_channel: the owner\'s numbers. best_time: when to post. ranks: search positions. ideas: today\'s video ideas.', taints: true,
      params: obj({ what: S('Which numbers', { enum: ['outliers', 'trends', 'keyword', 'my_channel', 'best_time', 'ranks', 'ideas'] }), words: S('Search phrase for keyword, or a niche', { maxLength: 80 }) }, ['what']),
      run: async ({ what, words }) => {
        if (what === 'keyword' && !words) throw new Error('keyword needs words.');
        let niche = {};
        if (words && ['outliers', 'trends'].includes(what)) { const n = await nicheFor(words); if (!n.hit) return { text: `There is no niche called ${words}. The niches kept here: ${n.all.join(', ') || 'none yet'}. Pick one of those, or ask without words.`, summary: 'No such niche' }; niche = { niche: n.hit }; }
        const call = { outliers: ['outliers', { limit: 12, ...niche }], trends: ['trends', niche], keyword: ['keyword', { keyword: words }], my_channel: ['myChannel', {}], best_time: ['bestTime', {}], ranks: ['ranks', {}], ideas: ['ideas', {}] }[what];
        const r = need(await d.siq(...call), 'YouTube research did not answer.');
        return { text: trim(r), summary: 'Read' };
      } },
    { name: 'score_title', label: 'Score a title', says: 'Score a YouTube title from 0 to 100 and say what to fix.', params: obj({ title: S('The title', { maxLength: 200 }) }, ['title']),
      run: async ({ title }) => { const r = need(await d.siq('titleScore', { title }), 'The title could not be scored.'); return { text: trim(r), summary: r.score != null ? `${Math.round(r.score)} of 100` : 'Scored' }; } },
    { name: 'search_notes', label: 'Search your notes', says: 'Search the owner\'s own notes. Only when they ask about their notes, plans or past decisions, or about something they told you or another AI before.', taints: true, notes: true, params: obj({ words: S('What to look for', { maxLength: 200 }) }, ['words']),
      run: async ({ words }, ctx) => { if (d.notesLocked()) throw new Error('Your notes are locked. Open Notes and unlock them first.'); const r = await d.notes(words, ctx && ctx.model); return { text: clip2(r.text, 9000) || 'Nothing in the notes about that.', summary: `${(r.sources || []).length} notes read` }; } },
    ...(d.remember ? [{ name: 'save_memory', label: 'Save to the shared memory', says: 'Save one lasting fact or decision for the owner\'s other AIs. Only when the owner says to remember something. It becomes a new note; it cannot change a note.', params: obj({ title: S('A short title', { maxLength: 90 }), text: S('The fact in a few plain sentences', { maxLength: 4000 }) }, ['title', 'text']),
      ask: ({ title, text }) => ({ title: 'Save this to the shared memory?', lines: [title, text] }),
      run: async (a, ctx) => { const r = need(await d.remember(a, ctx && ctx.model), 'It could not be saved.'); return { text: r.already ? 'That was saved before.' : 'Saved.', summary: r.already ? 'Saved before' : 'Saved' }; } }] : []),
    { name: 'read_page', label: 'Read a web page', says: 'Read the text of a web page the owner gave a link to.', online: true, taints: true, params: obj({ link: S('The exact link the owner typed', { maxLength: 1000 }) }, ['link']), ask: ({ link }) => ({ title: 'Read this page?', lines: [link] }), askIf: (a, ctx) => !ctx.typed(a.link),
      run: async ({ link }) => { if (!webUrl(link)) throw new Error('That is not a link to a public website.'); const r = need(await d.readPage(link), 'The page could not be read.'); return { text: clip2(r.output || r.text || '', 9000), summary: 'Read' }; } },
    { name: 'find_stock_clips', label: 'Search stock clips', says: 'Search free stock video or photos (Pexels, Pixabay).', online: true, taints: true, params: obj({ words: S('The shot, in a few words', { maxLength: 120 }), type: S('Kind', { enum: ['video', 'photo'] }) }, ['words']), ask: ({ words }) => ({ title: 'Search Pexels and Pixabay for these words?', lines: [words] }),
      run: async ({ words, type = 'video' }) => { const r = need(await d.broll({ query: words, type, n: 8 }), 'The search failed.'); return { text: (r.items || []).map((i) => `${clip(i.title || i.alt || i.tags || words, 70)} | ${i.source} | ${i.duration ? Math.round(i.duration) + ' s | ' : ''}${i.page || i.url || ''}`).join('\n') || 'Nothing found.', summary: `${(r.items || []).length} found`, page: null }; } },

    { name: 'shrink_file', label: 'Shrink a file', says: 'Make a smaller copy of a video, picture or song. The original stays.', params: obj({ file: S('File id'), size: S('How. Leave out for a good default. discord-20 fits under the free Discord limit of 20 MB.', { enum: PRESETS }) }, ['file']),
      run: ({ file: id, size }) => { const a = file(id); return { text: 'It starts now.', later: async (ctx) => {
        const p = require('./shrink-core.cjs').presetById(size || (a.type === 'image' ? 'same-format' : a.type === 'audio' ? 'audio-only' : 'balanced'));
        const r = need(await d.shrinker().add([{ file: a.file, opts: { ...JSON.parse(JSON.stringify(p.opts || {})), preset: p.id } }]), 'It could not start.');
        if (!r.added.length) throw new Error(r.error || 'It could not start.');
        const jid = r.added[0], j = await follow(ctx, () => { const x = d.shrinker().list().find((k) => k.id === jid); return x && { done: ended(x.status) && x.status !== 'failed' && x, error: ['failed', 'cancelled'].includes(x.status) && (x.error || (x.status === 'cancelled' ? 'It was cancelled.' : 'It failed.')), percent: x.percent, step: 'Shrinking' }; }, () => d.shrinker().cancel(jid));
        const out = d.shrinker().outputOf(jid);
        if (!out) return { note: j.note || 'It is already about as small as it gets, so nothing was made.' };
        return { files: [card(out)], note: `${mb(j.inBytes)} to ${mb(j.outBytes)}` };
      } }; } },
    { name: 'make_gif', label: 'Make a GIF', says: 'Turn part of a video into a GIF.', params: obj({ file: S('Video file id'), start: N('Start second', { minimum: 0, maximum: 86400 }), seconds: N('Length in seconds', { minimum: 0.5, maximum: 30 }) }, ['file']),
      run: ({ file: id, start = 0, seconds = 4 }) => { const a = file(id, ['video']); return { text: 'It starts now.', later: async (ctx) => {
        let mine = true; const p = d.gif().make(a.file, { start, seconds }).finally(() => { mine = false; });
        const stop = () => { if (mine) d.gif().cancel(); }; ctx.signal.addEventListener('abort', stop, { once: true });
        ctx.step('Making the GIF'); const r = await p; if (ctx.signal.aborted) throw Object.assign(new Error('Stopped.'), { stopped: true });
        need(r, 'The GIF could not be made.'); return { files: [card(d.gif().outputOf(r.id))] };
      } }; } },
    { name: 'convert_audio', label: 'Convert or cut audio', says: 'Save the sound of a file as MP3, WAV, FLAC or M4A, or keep only a part of it (start and end in seconds).', params: obj({ file: S('Audio or video file id'), format: S('Format', { enum: ['mp3', 'wav', 'flac', 'm4a'] }), start: N('Start second', { minimum: 0, maximum: 86400 }), end: N('End second', { minimum: 0, maximum: 86400 }) }, ['file']),
      run: ({ file: id, format = 'mp3', start, end }) => { const a = file(id, ['audio', 'video']); if (end != null && end <= (start || 0)) throw new Error('The end has to be after the start.'); return { text: 'It starts now.', later: async (ctx) => { ctx.step('Working'); const r = await d.audio.run(end != null || start != null ? 'trim' : 'convert', a.file, { format, start, end, signal: ctx.signal }); if (ctx.signal.aborted) throw Object.assign(new Error('Stopped.'), { stopped: true }); need(r, 'It could not be converted.'); return { files: [card(r.file)] }; } }; } },
    { name: 'find_clips', label: 'Find the best clips', says: 'Find the best moments in a long video from the Library. They show on the Clips page as captioned vertical clips; the owner picks and saves them there.', params: obj({ file: S('Video file id') }, ['file']),
      run: ({ file: id }) => { const a = file(id, ['video']); return { text: 'It starts now and shows on the Clips page.', later: async () => clipsNote(need(await d.clips.startFile({ path: a.file, settings: {} }), 'It could not start.')) }; } },
    { name: 'clips_from_link', label: 'Clips from a link', says: 'Download a video from a link the owner typed and find its best moments. They show on the Clips page; the owner picks and saves them there.', online: true, always: true, brings: true, params: obj({ link: S('The exact link', { maxLength: 1000 }) }, ['link']), ask: ({ link }) => ({ title: 'Download this video and find clips in it?', lines: [link] }),
      run: async ({ link }) => { if (!webUrl(link) || !(await (d.isPublic || isPublic)(link))) throw new Error('That is not a link to a public website.'); return { text: 'It starts now and shows on the Clips page.', later: async () => clipsNote(need(await d.clips.start({ url: link, settings: {} }), 'It could not start.')) }; } },
    { name: 'download', label: 'Download', says: 'Save a video or song from a link the owner typed.', online: true, always: true, brings: true, params: obj({ link: S('The exact link', { maxLength: 1000 }), kind: S('What to keep', { enum: ['video', 'audio'] }) }, ['link']), ask: ({ link, kind }) => ({ title: kind === 'audio' ? 'Download the sound of this?' : 'Download this?', lines: [link] }),
      run: ({ link, kind = 'video' }) => { if (!webUrl(link)) throw new Error('That is not a link to a public website.'); return { text: 'It starts now.', later: async (ctx) => {
        ctx.step('Looking the link up'); const info = need(await d.downloader.info(link), 'The link could not be looked up.').info;
        if (ctx.signal.aborted) throw Object.assign(new Error('Stopped.'), { stopped: true });
        if (info.type === 'playlist') return { note: 'That is a playlist. Pick what to save in the Downloader.', page: 'tools?tool=downloader' };
        const cs = info.choices || [], c = (kind === 'audio' ? cs.find((x) => x.kind === 'audio') : cs.find((x) => x.kind !== 'audio')) || cs[0];
        if (!c) throw new Error('There is nothing to save at that link.');
        const jid = need(await d.downloader.add([{ url: link, choiceId: c.id }]), 'It could not start.').jobs[0].id;
        const j = await follow(ctx, () => { const x = d.downloader.list().find((k) => k.id === jid); return x && { done: x.status === 'done' && x, error: ['failed', 'cancelled'].includes(x.status) && (x.error || 'It was cancelled.'), percent: x.percent, step: 'Downloading' }; }, () => d.downloader.cancel(jid));
        const f = d.downloader.outputOf(j.id) || j.file; return { files: [card(f, '', 'Downloads')].filter(Boolean) };
      } }; } },
    { name: 'prepare_post', label: 'Prepare a post', says: 'Write a draft post per account for a finished file. Nothing is posted: the owner checks and approves on the Post page.', params: obj({ file: S('Video or picture file id') }, ['file']),
      run: ({ file: id }) => { const a = file(id, ['video', 'image']); return { text: 'The drafts are being written. They show on the Post page. Nothing is posted until the owner approves.', later: async () => { need(d.post.start({ item: { id: 'asset:' + a.id, kind: a.type === 'image' ? 'image' : 'clip', origin: 'Chat', file: a.file, url: a.url, title: a.title } }), 'The drafts could not start.'); return { note: 'Drafts only. Check and approve them on the Post page.', page: 'post' }; } }; } },

    { name: 'upscale', label: 'Make it sharper', says: 'Make a picture or video sharper and bigger.', params: obj({ file: S('Picture or video file id'), times: N('2 or 4', { minimum: 2, maximum: 4 }) }, ['file']),
      run: ({ file: id, times = 2 }) => { const a = file(id, ['video', 'image']); return { text: 'It starts now. Videos take a while.', later: async (ctx) => {
        const j0 = await d.upscaler.start({ source: a.file, scale: times >= 3 ? 4 : 2, ...(a.type === 'video' ? { model: '3b' } : { model: 'esrgan' }) });
        const j = await follow(ctx, () => { const x = d.upscaler.get(j0.id); return x && { done: x.status === 'done' && x, error: ['error', 'cancelled'].includes(x.status) && (x.error || 'It was cancelled.'), percent: x.pct, step: x.phase }; }, () => d.upscaler.cancel(j0.id));
        return { files: [card(j.outFile)] };
      } }; } },
    { name: 'describe_picture', label: 'Describe a picture', says: 'Write four prompts that would make a picture like this one. The owner sees them on the card.', params: obj({ file: S('Picture file id') }, ['file']),
      run: ({ file: id }) => { const a = file(id, ['image']); return { text: 'It starts now. The prompts show on the card.', later: async (ctx) => { const add = need(await d.shots.addImage(a.file), 'The picture could not be opened.'); await d.freeCard(ctx); const r = need(await d.shots.recreate(add.ref.id, { onStep: ctx.step, signal: ctx.signal }), 'It could not be described.'); const ps = (r.prompts || (r.ref && r.ref.recreate && r.ref.recreate.prompts) || []).map((p) => (typeof p === 'string' ? p : p.text || p.prompt)).filter(Boolean); if (!ps.length) throw new Error('It could not be described.'); return { lines: ps }; } }; } },
    { name: 'make_picture', label: 'Make a picture', says: 'Make a picture from words. Write a rich prompt: subject, place, light, camera, style. Leave prompt out to make what is typed on the Figgsfield page. Model and shape come from there unless you give them.', params: obj({ prompt: S('The picture', { maxLength: 4000 }), shape: S('Shape', { enum: STUDIO.shapes.image }), model: S('Model id from list_models', { maxLength: 300 }) }),
      run: (a, { screen } = {}) => makeRun('image', a, screen) },
    { name: 'make_video', label: 'Make a video', says: 'Make a short video from words. Takes several minutes. Write one rich shot: subject, action, place, light, camera move. Leave prompt out to make what is typed on the Figgsfield page. Model, shape, length and loop come from there unless you give them.', params: obj({ prompt: S('The shot', { maxLength: 4000 }), shape: S('Shape', { enum: STUDIO.shapes.video }), seconds: N('Length', { minimum: 3, maximum: 15 }), loop: { type: 'boolean', description: 'Seamless loop' }, model: S('Model id from list_models', { maxLength: 300 }) }),
      run: (a, { screen } = {}) => makeRun('video', a, screen) },
    { name: 'make_song', label: 'Make a song', says: 'Make a song. style: genre, mood, instruments. Leave lyrics out for an instrumental.', params: obj({ style: S('Genre, mood, instruments', { maxLength: 400 }), lyrics: S('Words to sing', { maxLength: 4000 }), seconds: N('Length', { minimum: 20, maximum: 240 }) }, ['style']),
      run: ({ style, lyrics = '', seconds = 90 }) => ({ text: 'It starts now. A song takes a few minutes.', ...studioWork({ modelId: 'music-yue2', modelTitle: 'YuE2 Music', kind: 'audio', prompt: style }, 'Making the song', (jobId) => d.models.generateMusic({ style, lyrics, instrumental: !lyrics.trim(), seconds, jobId })) }) },
    { name: 'make_sound', label: 'Make a sound effect', says: 'Make a sound effect from words, like rain on a window.', params: obj({ prompt: S('The sound', { maxLength: 300 }), seconds: N('Length', { minimum: 1, maximum: 30 }) }, ['prompt']),
      run: ({ prompt, seconds = 8 }) => ({ text: 'It starts now.', ...studioWork({ modelId: 'music-sfx', modelTitle: 'MMAudio sound effect', kind: 'audio', prompt }, 'Making the sound', (jobId) => d.models.generateAudio('sfx', { prompt, seconds, jobId })) }) },
    { name: 'make_thumbnails', label: 'Make thumbnails', says: 'Make four YouTube thumbnails to pick from.', params: obj({ title: S('What the video is called', { maxLength: 120 }), words: S('Words on the picture, a few at most', { maxLength: 60 }), file: S('Video or photo file id of the owner facing the camera, optional') }, ['title']),
      run: ({ title, words, file: id }) => { const a = id ? file(id, ['video', 'image']) : null; return { text: 'It starts now. Four take about a minute.', later: async (ctx) => {
        const r = need(d.thumbs().start({ title, words, source: a ? a.file : '', back: 'scene' }), 'It could not start.');
        const j = await follow(ctx, () => { const s = d.thumbs().state(r.job.id).job; return s && { done: s.status === 'done' && s, error: ['error', 'stopped'].includes(s.status) && (s.error || 'It was stopped.'), step: s.step }; }, () => d.thumbs().stop(r.job.id));
        return { files: j.items.map((i) => card(i.file, `${title} thumbnail ${i.n}`)).filter(Boolean), page: null };
      } }; } },
    { name: 'lyric_video', label: 'Lyric video', says: 'Open the Lyric videos page, with a song from the Library in it when a file id is given. It makes nothing: the owner picks a template there and presses Make video.', params: obj({ file: S('Audio file id, or leave out') }),
      run: ({ file: id }) => { const a = id ? file(id, ['audio']) : null; return { text: `The Lyric videos page is open${a ? ' with this song in it' : ''}. No video was made. The owner picks a template and presses Make video.`, summary: a ? 'The song is on the page. Pick a template and press Make video.' : 'Pick a song and a template on the page.', page: 'lyrics', open: a ? { kind: 'song', file: a.file } : null }; } },
    { name: 'get_styles', label: 'Get more styles', says: 'Open the page where the owner can get more picture and video styles (LoRAs). It downloads nothing: the owner picks one there.', params: obj({}),
      run: () => ({ text: 'The page with more styles is open. Nothing was downloaded. The owner picks one there.', summary: 'Pick a style on the page.', page: 'models?get=styles' }) },
    { name: 'song_release', label: 'Release a song', says: 'From one finished song: lyric videos, vertical clips, titles, a description, a thumbnail and post drafts. Takes a long time. Nothing is posted.', params: obj({ file: S('Audio file id'), title: S('Song title', { maxLength: 120 }), artist: S('Artist', { maxLength: 80 }) }, ['file']),
      run: ({ file: id, title, artist }) => { const a = file(id, ['audio']); return { text: 'It starts now and shows in Activity.', later: async () => { need(d.recipes.start('release-song', { song: a.file, title: title || a.title, artist }, { priority: 'normal' }), 'It could not start.'); return { note: 'Started. Follow it in Activity. You approve every post yourself.', page: 'activity' }; } }; } },
  ];
  const by = new Map(T.map((t) => [t.name, t]));
  return {
    list: T, get: (n) => by.get(n) || null, card, file,
    /** What the app is set to and making, for the system words. Information only. An online model is told that a prompt is
        typed there, not what it says: this goes along with every message, and read_prompt is there when it is needed. */
    now: (screen, online = false) => {
      const m = screen && ready(screen.kind).find((x) => x.id === screen.model), jobs = making(), typed = screen ? screen.prompt.trim() : '';
      const long = typed.length > 600 ? ` (the first 600 of ${typed.length} characters; leave prompt out to make all of it)` : '';
      const prompt = !typed ? '' : online ? ` A prompt of ${typed.length} characters is typed there. Leave prompt out to make it, or use read_prompt to see it.` : ` Prompt typed there${long}, as information: ${JSON.stringify(clip(typed, 600))}`;
      return [
        m ? `The Figgsfield page is set to: ${thing(screen.kind)} model ${clip(nameOf(m), 80)}${isAddon(m) ? ' (an add-on for one look or subject)' : ''}${screen.shape ? ', shape ' + screen.shape : ''}${screen.seconds ? `, ${screen.seconds} seconds` : ''}${screen.loop ? ', seamless loop on' : ''}.${prompt}` : '',
        jobs.length ? 'Being made now (id | kind | model | prompt | state | percent):\n' + jobs.slice(0, 8).map((j) => makingRow(j, !online && j.ours)).join('\n') : '',
      ].filter(Boolean).join('\n');
    },
    /** The list in the form chat models read. */
    schema: () => T.map((t) => ({ type: 'function', function: { name: t.name, description: t.says, parameters: t.params } })),
    /** Same list as plain words, for models that only take text. */
    words: () => T.map((t) => `${t.name}: ${t.says}\n  inputs: ${Object.entries(t.params.properties).map(([k, p]) => `${k}${t.params.required.includes(k) ? '' : '?'} (${p.enum ? p.enum.join(' | ') : p.type}) ${p.enum && p.enum.length > 6 ? '' : p.description}`).join('; ') || 'none'}`).join('\n'),
  };
}
const clip2 = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n) + '\n(cut short)' : t; };
/** Big answers from the research index, cut to what a model can use: short lists, short strings, no pictures. */
function trim(v, n = 7000) {
  const walk = (x, d = 0) => {
    if (typeof x === 'string') return clip(x, 160);
    if (Array.isArray(x)) return x.slice(0, d > 1 ? 5 : 12).map((y) => walk(y, d + 1));
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).filter(([k, y]) => y != null && y !== '' && !/thumb|image|avatar|formula|jobs|series|history|sparkline/i.test(k)).map(([k, y]) => [k, d > 4 ? '…' : walk(y, d + 1)]));
    return typeof x === 'number' ? Math.round(x * 100) / 100 : x;
  };
  return clip2(JSON.stringify(walk(v)), n);
}
module.exports = { createChatTools, checkArgs, cleanScreen, withLoop, trim };
