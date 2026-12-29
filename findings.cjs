'use strict';
// FINDINGS (upgrade 1, "learns from every video"): one note per workflow in the
// agent area (Findings/). Every finished recipe or module run appends a
// dated line (what was made, settings, style); feedback-core appends how it
// performed once Studio IQ has readings. Every next run of that workflow loads the
// newest findings (trimmed to a budget) into its local 27B prompt.
//
// Writes go through vault-guard.cjs (agent actor), so findings can never land in
// The owner's own notes.
const fs = require('node:fs');
const path = require('node:path');

const DIR = require('./vault-layout.cjs').names().findings;
const WORKFLOWS = {
  clips: { name: 'Clips', about: 'Clips (long video to Shorts: moments, hooks, titles, captions, viral edit style).' },
  faceless: { name: 'Faceless', about: 'Faceless Shorts (idea, script, voice, scenes, titles).' },
  fireplace: { name: 'Fireplace', about: 'Fireplace jazz videos (scene, loop, music, titles, thumbnail).' },
  post: { name: 'Post', about: 'Post Studio captions and drafts per account and platform.' },
  music: { name: 'Music', about: 'Songs and release-song recipes (YuE music, lyric video clips, titles).' },
  character: { name: 'Character reel', about: 'Talking AI character reels (later, upgrade 7). Characters are labelled as AI.' },
};
const DEFAULT_BUDGET = 1400; // characters of findings per prompt (about 350 tokens)

const noteRel = (wf) => `${DIR}/${WORKFLOWS[wf].name} Findings.md`;
const oneLine = (s, max = 240) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\|/g, '/').replace(/\s+/g, ' ').trim().slice(0, max);
const stamp = (d) => { const x = new Date(d); const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`; };

function header(wf) {
  const w = WORKFLOWS[wf];
  return [
    '---', `title: "${w.name} Findings"`, 'type: findings', `workflow: ${wf}`, 'tags: [findings, agent-log, ' + wf + ']', '---', '',
    `# ${w.name} Findings`, '',
    `Findings for ${w.about} Written by LimeSauce (findings.cjs) in the agent area. Every finished run adds a dated line under Runs; readings from Studio IQ and the results check (feedback-core) add how it performed. The next ${w.name} run reads the newest lines first, inside its local chat model prompt. Sources are marked on every line.`, '',
    '## What worked', '',
    '## Runs', '',
  ].join('\n');
}

function createFindings({ vaultRoot = null, now = () => Date.now() } = {}) {
  const root = vaultRoot || require('./vault-config.cjs').VAULT;
  const guard = require('./vault-guard.cjs').createVaultGuard({ vaultRoot: root });
  const full = (wf) => path.join(root, ...noteRel(wf).split('/'));
  const valid = (wf) => { if (!WORKFLOWS[wf]) throw new Error('Unknown findings workflow: ' + wf); };

  function read(wf) { valid(wf); try { return fs.readFileSync(full(wf), 'utf8'); } catch { return ''; } }
  function ensure(wf) {
    valid(wf);
    if (!fs.existsSync(full(wf))) guard.writeFileSync(noteRel(wf), header(wf), { actor: 'agent', flag: 'wx' });
    return noteRel(wf);
  }
  const hasKey = (text, key) => !!key && text.includes(`%%k:${key}%%`);

  /**
   * append(wf, { made, settings, style, result, source, key, section, at })
   * section 'runs' (default) adds a dated run line; 'worked' adds a lesson under What worked.
   * key: dedupe (a job id, video id + day). Returns { ok, rel, line, skipped? }.
   */
  function append(wf, e = {}) {
    valid(wf);
    ensure(wf);
    const text = read(wf);
    if (hasKey(text, e.key)) return { ok: true, skipped: true, rel: noteRel(wf) };
    const parts = [stamp(e.at || now())];
    if (e.made) parts.push('made: ' + oneLine(e.made, 200));
    if (e.settings) parts.push('settings: ' + oneLine(e.settings, 220));
    if (e.style) parts.push('style: ' + oneLine(e.style, 120));
    if (e.result) parts.push('result: ' + oneLine(e.result, 260));
    if (e.lesson) parts.push(oneLine(e.lesson, 520));
    parts.push('source: ' + oneLine(e.source || 'mission-control', 120));
    const line = '- ' + parts.join(' | ') + (e.key ? ` %%k:${oneLine(e.key, 80)}%%` : '');
    const heading = e.section === 'worked' ? '## What worked' : '## Runs';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let next;
    const hi = text.indexOf(heading);
    if (hi < 0) next = text.replace(/\s*$/, eol + eol) + heading + eol + eol + line + eol;
    else {
      // Insert at the end of that section (before the next ## heading), keeping every other byte.
      const after = text.indexOf(eol + '## ', hi + heading.length);
      const end = after < 0 ? text.length : after;
      const body = text.slice(0, end).replace(/\s*$/, '');
      next = body + eol + line + eol + (after < 0 ? '' : eol + text.slice(after + eol.length));
      if (!next.startsWith(text.slice(0, hi))) return { ok: false, error: 'Refused: append would alter the note.' };
    }
    guard.writeFileSync(noteRel(wf), next, { actor: 'agent' });
    return { ok: true, rel: noteRel(wf), line };
  }

  /** Newest findings for a prompt: every What worked line (newest first), then the newest runs, within budget chars. */
  function latest(wf, { budget = DEFAULT_BUDGET } = {}) {
    const text = read(wf).replace(/\r/g, '');
    if (!text) return { lines: [], text: '' };
    const section = (h) => { const i = text.indexOf(h); if (i < 0) return []; const j = text.indexOf('\n## ', i + h.length); return text.slice(i + h.length, j < 0 ? undefined : j).split('\n').filter((l) => /^- /.test(l)).map((l) => l.replace(/\s*%%k:[^%]*%%\s*$/, '')); };
    const worked = section('## What worked').reverse();
    const runs = section('## Runs').reverse();
    const out = []; let used = 0;
    for (const l of [...worked, ...runs]) { if (used + l.length + 1 > budget) { if (out.length) break; out.push(l.slice(0, budget)); break; } out.push(l); used += l.length + 1; }
    return { lines: out, text: out.join('\n') };
  }

  /** The block a prompt includes. Empty string when there are no findings yet. */
  function promptBlock(wf, opts = {}) {
    try {
      const l = latest(wf, opts);
      if (!l.lines.length) return '';
      return `FINDINGS from past ${WORKFLOWS[wf].name} runs (newest first; from the vault note "${noteRel(wf)}"). Follow what worked, avoid what did not, never copy an old output word for word:\n${l.text}`;
    } catch { return ''; }
  }

  return { append, latest, promptBlock, ensure, read, noteRel, root };
}

let _shared = null;
const shared = () => (_shared || (_shared = createFindings()));
/** Prompt block from the real vault; '' when findings are off (CC_FINDINGS=off, used by unit tests) or unreadable. */
function promptBlock(wf, opts) { if (process.env.CC_FINDINGS === 'off') return ''; try { return shared().promptBlock(wf, opts); } catch { return ''; } }

// ---- finished runs on jobs-core -> one Runs line each ----
const KIND_TO_WF = {
  'recipe:long-to-shorts': 'clips', 'recipe:release-song': 'music', 'recipe:fireplace-video': 'fireplace', 'recipe:faceless-breakout': 'faceless',
  faceless: 'faceless', post: 'post', clips: 'clips', fireplace: 'fireplace', oneshot: 'fireplace', 'fireplace-oneshot': 'fireplace', music: 'music',
};
const settingsOf = (input = {}) => Object.entries(input || {}).filter(([k, v]) => v != null && v !== '' && typeof v !== 'object' && !/token|key|secret|password/i.test(k)).slice(0, 10).map(([k, v]) => `${k} ${oneLine(v, 60)}`).join(', ');

/** Turn one finished jobs-core job into a findings entry (null when it is not a workflow run). */
function entryForJob(j) {
  const wf = KIND_TO_WF[j.kind] || KIND_TO_WF[String(j.kind || '').split(':')[0]];
  if (!wf || j.status !== 'done') return null;
  const rv = (j.result && j.result.review) || null;
  const items = (rv && rv.items) || [];
  const titles = (rv && rv.package && rv.package.titles) || [];
  const made = rv ? `${rv.title || j.title}: ${items.length} ${items.length === 1 ? 'file' : 'files'}${items.length ? ' (' + items.slice(0, 4).map((x) => oneLine(x.title || x.hook || path.basename(String(x.file || '')), 50)).join('; ') + ')' : ''}` : (j.title || j.kind);
  const scores = items.map((x) => x.styleScore != null ? x.styleScore : x.score).filter((x) => x != null);
  const style = (rv && (rv.style || rv.account)) ? [rv.style && 'style ' + rv.style, rv.account && 'account ' + rv.account].filter(Boolean).join(', ') : '';
  const result = [titles.length ? 'titles: ' + titles.slice(0, 3).map((t) => '"' + oneLine(t, 80) + '"').join(', ') : '', scores.length ? 'scores ' + scores.join(', ') : '', 'not measured yet (Studio IQ adds views once published)'].filter(Boolean).join('; ');
  return { wf, entry: { made, settings: settingsOf(j.input), style, result, source: `jobs-core ${j.kind} ${j.id}`, key: 'job:' + j.id, at: Date.parse(j.updatedAt) || undefined } };
}

/** Watch jobs-core: every job that turns done appends its line once (dedupe by job id in the note). */
function watch(core, { findings = null, backfill = false } = {}) {
  if (!core || !core.onChange) return () => {};
  const f = findings || shared();
  const seen = new Set();
  let first = true;
  const tick = () => {
    let jobs = []; try { jobs = core.list({ limit: 200 }); } catch { return; }
    for (const j of jobs) {
      if (j.status !== 'done' || seen.has(j.id)) continue;
      seen.add(j.id);
      // Runs already finished before this start were seeded (scripts/findings-seed.cjs); only new finishes append.
      if (first && !backfill) continue;
      try { const e = entryForJob(j); if (e) f.append(e.wf, e.entry); } catch { /* findings never break the job engine */ }
    }
    first = false;
  };
  tick();
  return core.onChange(tick);
}

module.exports = { createFindings, promptBlock, watch, entryForJob, WORKFLOWS, KIND_TO_WF, DIR, noteRel, DEFAULT_BUDGET };
