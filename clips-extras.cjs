'use strict';
// Clips extras: per-account intro sting, lower third and outro card (Hyperframes template 'clip-extras'),
// chosen in the Clips Style settings (extrasAccount + extrasIntro / extrasLowerThird / extrasOutro + variant).
// Every value comes from real records: the account name and handle from Post Studio's post-accounts.json
// ('Needs the owner' handles are skipped), the accent from the account's viral style caption colours, the outro
// line from its link-in-bio when set. Nothing is invented.
const fs = require('node:fs');
const path = require('node:path');

const NEEDS = /^needs \S+|needs you|^todo/i;
const real = (v) => (v && !NEEDS.test(String(v)) ? String(v) : '');

function readJson(f, fb) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } }

/** Accounts as extras templates: [{ id, name, handle, cta, accent, ink, bg, viralStyle }]. */
function accountTemplates({ dataDir, stylesDir = path.join(__dirname, 'config', 'viral-styles') } = {}) {
  const raw = readJson(path.join(dataDir, 'post-accounts.json'), {});
  const list = Array.isArray(raw) ? raw : (raw.accounts || []);
  return list.filter((a) => a && a.id && a.name).map((a) => {
    const handle = ['instagram', 'tiktok', 'youtube', 'facebook', 'x', 'threads'].map((p) => real(a.handles && a.handles[p])).find(Boolean) || '';
    const st = a.viralStyle ? readJson(path.join(stylesDir, a.viralStyle + '.json'), null) : null;
    const cap = (st && st.render && st.render.captions) || {};
    const accent = [cap.emphasisColor, cap.highlight].find((c) => /^#[0-9a-f]{6}$/i.test(String(c || '')) && String(c).toUpperCase() !== '#FFFFFF') || '#FFD23F';
    const bio = real(a.linkInBio);
    return { id: a.id, name: a.name, handle: handle.replace(/^@/, ''), cta: bio ? bio.replace(/^https?:\/\//, '') : (handle ? `Follow @${handle.replace(/^@/, '')}` : 'Follow for more'), accent, ink: '#FFFFFF', bg: '#0B0B12', viralStyle: a.viralStyle || '', active: a.active !== false };
  });
}

function wanted(s) { return !!(s && s.extrasAccount && (s.extrasIntro || s.extrasLowerThird || s.extrasOutro)); }

/** Render the extras around one finished clip. Returns { file, seconds, account, pieces }. */
async function extrasPass({ renderer, probe, input, output, s, dataDir, accounts = null }) {
  const list = accounts || accountTemplates({ dataDir });
  const account = list.find((a) => a.id === s.extrasAccount);
  if (!account) throw new Error('That account is gone from Schedule post. Pick another one in the Style settings.');
  const p = await probe(input);
  const w = p.w || p.width, h = p.h || p.height, dur = p.duration;
  const data = { width: w - (w % 2), height: h - (h % 2), clip: input, clipSeconds: dur, account, intro: !!s.extrasIntro, lowerThird: !!s.extrasLowerThird, outro: !!s.extrasOutro, variant: s.extrasVariant === 'clean' ? 'clean' : 'bold' };
  const job = await renderer.render({ template: 'clip-extras', data, out: output, owner: 'clips', label: `Clip extras (${account.name}): ${path.basename(input)}` });
  return { file: job.out, seconds: job.probe ? job.probe.duration : null, account: account.id, pieces: ['intro', 'lowerThird', 'outro'].filter((k) => data[k]) };
}

module.exports = { accountTemplates, extrasPass, wanted };
