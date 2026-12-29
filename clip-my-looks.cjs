'use strict';
// My looks: how somebody likes their clips, saved under a name. A look holds the words, their colour and size, the
// headline, the layout, the shape, and how long and how many clips to find. It lives in the app's one preset file
// (presets-store.cjs, panel clips-look). Presets of the old Clips page (panel clips) show up here too, translated.
// They stay as they were in the file until somebody changes one; then the new look is written next to the old fields.
const core = require('./clip-core.cjs');
const LK = require('./clip-looks.cjs');

const OLD_CAPTIONS = { default: 'pop', hormozi: 'yellow', pill: 'wordbox', lime: 'lime', oneword: 'huge', clean: 'quiet' };
const OLD_LAYOUT = { auto: 'auto', face: 'face', speaker_cut: 'face', blur: 'fit', split: 'stack', screencast: 'cam', panel: 'auto' };
const OLD_HEADLINE = { pill: 'white', classic: 'white', dark: 'black', yellow: 'lime', red: 'black', outline: 'plain', outline_yellow: 'plain' };
const LAYOUTS = ['auto', 'face', 'fit', 'stack', 'cam', 'square'];
/** The parts of a look that every clip can have; a title or a dragged frame belongs to one clip only. */
const FIELDS = ['aspect', 'captions', 'highlight', 'color', 'capSize', 'capY', 'showTitle', 'titleLook', 'titleFor', 'cut'];

function cleanLook(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}, e = core.normalizeEdit(o), out = {};
  for (const k of FIELDS) out[k] = e[k];
  return { ...out, layout: LAYOUTS.includes(o.layout) ? o.layout : 'auto' };
}
/** A preset of the old Clips page, as a look of today. What the old page had and this one does not is left in the file. */
function fromOld(input) {
  const s = input && typeof input === 'object' ? input : {}, size = Number(s.fontSize), hex = /^#[0-9a-f]{6}$/i.test(s.highlightColor || '') && s.highlightColor.toUpperCase() !== '#FFE500' ? s.highlightColor.toUpperCase() : null;
  return {
    look: cleanLook({
      aspect: s.aspect === '4:5' ? '1:1' : s.aspect, layout: OLD_LAYOUT[s.layout] || 'auto', captions: s.captions === false ? 'none' : OLD_CAPTIONS[s.captionPreset] || 'pop', color: hex,
      capSize: size > 0 && size < 36 ? 's' : size > 54 ? 'l' : 'm', capY: s.captionPosition === 'top' ? 0.22 : s.captionPosition === 'middle' ? 0.5 : null,
      showTitle: s.hook !== false, titleLook: OLD_HEADLINE[s.hookStyle] || 'white', titleFor: Number(s.hookSeconds) > 10 ? 'all' : 'start', cut: !!(s.trimSilence || s.removeFillers),
    }),
    find: core.normalizeFind({ minSeconds: s.minSeconds == null ? 15 : s.minSeconds, maxSeconds: s.maxSeconds == null ? 60 : s.maxSeconds, count: s.clips == null ? 6 : s.clips }),
  };
}
/** The look of a clip, with the length and count its video was read with. auto = the layout is the one LimeSauce chose. */
const lookOfClip = (edit, find, auto) => ({ look: cleanLook({ ...edit, layout: auto ? 'auto' : ['manual', 'center'].includes(edit.reframe) ? 'face' : edit.reframe }), find: core.normalizeFind(find) });

function createMyLooks({ store }) {
  const mine = store.view('clips-look'), old = store.view('clips');
  let last = null;
  const show = (p, was) => {
    const made = was && !(p.input && p.input.myLook) ? fromOld(p.input) : (was ? p.input.myLook : p.input), o = made && typeof made === 'object' ? made : {};
    return { id: (was ? 'old:' : 'my:') + p.id, name: p.name, old: was, look: cleanLook(o.look), find: core.normalizeFind(o.find) };
  };
  const list = () => [...mine.list().map((p) => show(p, false)), ...old.list().filter((p) => p && p.id && p.name).map((p) => show(p, true))];
  const at = (id) => { const [kind, ...rest] = String(id || '').split(':'), v = kind === 'old' ? old : kind === 'my' ? mine : null, p = v && v.get(rest.join(':')); return p ? { v, p, was: v === old } : null; };
  const gone = { ok: false, error: 'That look is not there any more.' };
  const safely = (fn) => { try { return fn(); } catch { return { ok: false, error: 'Your looks could not be saved. Check that the disk is not full and try again.' }; } };
  const nameOf = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const taken = (name, but) => list().some((l) => l.id !== but && l.name.toLowerCase() === name.toLowerCase());
  return {
    list: () => safely(() => ({ ok: true, looks: list() })),
    get: (id) => { try { return list().find((l) => l.id === id) || null; } catch { return null; } },
    save: (name, what) => safely(() => {
      const n = nameOf(name); if (!n) return { ok: false, error: 'Give your look a name.' };
      if (taken(n)) return { ok: false, code: 'taken', error: 'You already have a look with that name.' };
      const r = mine.save({ name: n, input: { look: cleanLook(what.look), find: core.normalizeFind(what.find) } });
      return r.ok ? { ok: true, look: show(r.preset, false) } : { ok: false, error: /200/.test(r.error || '') ? 'You have 200 looks. Delete one first.' : r.error };
    }),
    /** The same name, with the look a clip has now. */
    update: (id, what) => safely(() => {
      const x = at(id); if (!x) return gone; const next = { look: cleanLook(what.look), find: core.normalizeFind(what.find) };
      const r = x.v.save({ ...x.p, input: x.was ? { ...x.p.input, myLook: next } : next }); return r.ok ? { ok: true, look: show(r.preset, x.was) } : r;
    }),
    rename: (id, name) => safely(() => {
      const x = at(id), n = nameOf(name); if (!x) return gone; if (!n) return { ok: false, error: 'Give your look a name.' };
      if (taken(n, id)) return { ok: false, code: 'taken', error: 'You already have a look with that name.' };
      const r = x.v.save({ ...x.p, name: n }); return r.ok ? { ok: true, look: show(r.preset, x.was) } : r;
    }),
    remove: (id) => safely(() => { const x = at(id); if (!x) return gone; const all = x.v.list(); const r = x.v.remove(x.p.id); if (r.ok) last = { v: x.v, p: x.p, at: all.findIndex((p) => p.id === x.p.id) }; return r; }),
    /** Bring back the look that was deleted last, exactly as it was and where it was. */
    putBack: () => safely(() => { if (!last) return { ok: false, error: 'There is nothing to bring back.' }; const all = last.v.list(); if (!all.some((p) => p.id === last.p.id)) all.splice(last.at, 0, last.p); last.v.replaceAll(all); last = null; return { ok: true }; }),
  };
}

module.exports = { createMyLooks, cleanLook, fromOld, lookOfClip, FIELDS };
