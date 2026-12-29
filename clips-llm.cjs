'use strict';
// New title, hook line and social captions for one clip, written by the local 27B
// (llama.cpp router; base_url + key from Hermes runtimes/llamacpp/server.json, main process only).
const fs = require('node:fs');

// `instructions`: the approved 'clips-caption' prompt library version; it replaces the built-in instruction and
// rules lines. Account, tone, language, the current copy, the transcript and the JSON shape stay.
// findings: the newest Clips FINDINGS block (findings.cjs, upgrade 1); '' when there are none.
// hooks: hook types that worked on real outliers (script-library.cjs hookBlock, upgrade 3); '' when none.
function buildMessages({ transcript, title, hook, tone, account, language, instructions = null, findings = '', hooks = '' }) {
  const sys = 'You write short-form video copy. Answer with one JSON object only, no prose, no code fence.';
  const lib = instructions && String(instructions).trim();
  const user = [
    lib ? String(instructions).trim() : `Write fresh copy for this vertical clip${account ? ` posted by ${account}` : ''}.`,
    lib && account ? `Posted by ${account}.` : '',
    tone && tone !== 'any' ? `Tone: ${tone}.` : '',
    language && language !== 'auto' ? `Write in language code: ${language}.` : 'Write in the language of the transcript.',
    lib ? '' : 'Rules: the hook is at most 9 words and makes a cold viewer keep watching; the title is at most 70 characters for YouTube Shorts;',
    lib ? '' : 'tiktok is one or two sentences plus 3 to 5 hashtags; instagram is two or three sentences plus 5 to 8 hashtags. Do not invent facts that are not in the transcript. Do not use em dashes.',
    title ? `Current title (write a different, better one): ${title}` : '',
    hook ? `Current hook (write a different, better one): ${hook}` : '',
    findings ? String(findings).trim() : '',
    hooks ? String(hooks).trim() : '',
    // Title safety (hardening Phase 5): always on, also with a prompt library version. Lyrics stay in the clip.
    'Never put slurs or swear words in the title or the hook, even when the transcript or lyrics have them.',
    'Transcript:', String(transcript || '').slice(0, 6000),
    'Return: {"title": "...", "hook": "...", "tiktok": "...", "instagram": "...", "alt_titles": ["...", "..."], "alt_hooks": ["...", "..."]}',
  ].filter(Boolean).join('\n');
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

const clean = (s, max) => String(s || '').replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\s+\n/g, '\n').trim().slice(0, max);

function parseCopy(text) {
  const t = String(text || '');
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The local model did not return JSON.');
  let j;
  try { j = JSON.parse(m[0]); } catch { throw new Error('The local model returned broken JSON.'); }
  const out = { title: clean(j.title, 100), hook: clean(j.hook, 120), tiktok: clean(j.tiktok, 600), instagram: clean(j.instagram, 1200) };
  // Next-best candidates for the title safety fallback (title-safety.cjs); optional in the answer.
  const alts = (v, max) => (Array.isArray(v) ? v : []).map((x) => clean(x, max)).filter(Boolean).slice(0, 3);
  out.altTitles = alts(j.alt_titles, 100); out.altHooks = alts(j.alt_hooks, 120);
  if (!out.title && !out.hook) throw new Error('The local model returned empty copy.');
  return out;
}

// dataDir: read the approved 'clips-caption' prompt from the prompt library (built-in text when there is none).
function createClipsLlm({ serverJson, fetchImpl = globalThis.fetch, timeoutMs = 240000, dataDir = null }) {
  // The one local connection every writing tool uses: it follows the chat model picked in the top bar.
  const ask = require('./yt-pack.cjs').createLocalLlm({ serverJson, fetchImpl, timeoutMs });
  async function rewrite(input) {
    const lib = input.instructions ? null : require('./prompt-library.cjs').approvedText(dataDir, 'clips-caption');
    if (lib) input = { ...input, instructions: lib.text };
    const r = await ask(buildMessages({ ...input, findings: input.findings != null ? input.findings : require('./findings.cjs').promptBlock('clips'), hooks: input.hooks != null ? input.hooks : (dataDir ? require('./script-library.cjs').hookBlock(dataDir) : '') }), { maxTokens: 700, temperature: 0.8, model: input.model || null });
    const copy = parseCopy(r.text);
    return lib ? { ...copy, promptVersion: lib.v } : copy;
  }
  /** Plain completion for the viral edit engine (hook and emphasis scoring). Short and cool. */
  async function complete(prompt, { maxTokens = 400 } = {}) {
    return String((await ask([{ role: 'user', content: String(prompt) }], { maxTokens, temperature: 0.2 })).text || '');
  }
  return { rewrite, complete };
}

module.exports = { createClipsLlm, buildMessages, parseCopy };
