'use strict';
// Scorers for prompt evolution. Each one turns (candidate prompt, examples) into
// per-example scores in 0..1 plus feedback text GEPA reflects on. They reuse the
// app's existing scoring code:
//   yt-title:        yt-pack title prompt shape + yt-score titleScore
//   caption:         viral-hook heuristicScore (scroll-stopping first line)
//   judge:           the local 27B with a written rubric (scripts)
const fs = require('node:fs');
const path = require('node:path');

/** GEPA reflection prompts per scorer (placeholders <curr_param> and <side_info>). */
const REFLECTION = {
  'yt-title': 'I gave a YouTube title writer these rules:\n```\n<curr_param>\n```\n\nVideo briefs, the titles it wrote, their scores and feedback:\n```\n<side_info>\n```\n\nWrite improved rules for the title writer: short rule lines, under 900 characters in total, no examples copied from the briefs, keep the honesty rules (no 4K unless verified, no em dashes, no all caps, no clickbait). Provide only the new rules within ``` blocks.',
  caption: 'I gave a short-form copywriter this instruction:\n```\n<curr_param>\n```\n\nTranscripts, the hooks and captions it wrote, scores and feedback:\n```\n<side_info>\n```\n\nWrite an improved instruction under 900 characters. Keep: never invent facts not in the transcript, no em dashes. Provide only the new instruction within ``` blocks.',
  judge: 'I gave a script writer this instruction:\n```\n<curr_param>\n```\n\nIdeas, the scripts, judge scores and feedback:\n```\n<side_info>\n```\n\nWrite an improved instruction under 1200 characters. Keep the word limit, no text, logos or real faces in visuals, no em dashes. Provide only the new instruction within ``` blocks.',
};

function titleMessages(rules, ex, n = 3) {
  return [
    { role: 'system', content: 'You write YouTube titles. Reply with a JSON array of strings only.' },
    { role: 'user', content: [
      `Write ${n} titles for this video.`,
      'Brief: ' + String(ex.brief || '').slice(0, 800),
      ex.keywords && ex.keywords.length ? 'Keywords people search (use the strongest naturally): ' + ex.keywords.slice(0, 12).join(', ') : '',
      ex.recent && ex.recent.length ? 'Recent releases (do not repeat their pattern):\n- ' + ex.recent.slice(0, 10).join('\n- ') : '',
      'The export is NOT verified 4K.',
      'Rules:\n' + rules,
    ].filter(Boolean).join('\n\n') },
  ];
}

const JUDGE_RUBRIC = 'Score this YouTube Shorts script from 0 to 10 with this rubric: hook in the first sentence makes a cold viewer stay (0-3); every beat has a concrete visual with no text, logos or real faces (0-2); under the word limit and tight, no filler (0-2); a clear payoff and one line ending (0-2); plain words, no em dashes, no hype (0-1). Reply JSON only: {"score": n, "why": "one sentence"}.';

function firstJson(s) {
  const t = String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/g, '');
  for (const [a, b] of [['{', '}'], ['[', ']']]) {
    const i = t.indexOf(a), j = t.lastIndexOf(b);
    if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch {} }
  }
  return null;
}

/**
 * deps: { chat(messages,{maxTokens,temperature,system}) -> {ok, content},
 *         comfy (createComfyClient), stillModel?, outDir, waitGpu?(label) }
 */
function createEvaluators(deps) {
  const { chat } = deps;


  async function ytTitle(candidate, examples) {
    const { parseTitles, scrub4k } = require('./yt-pack.cjs');
    const { titleScore } = require('./yt-score.cjs');
    const outs = [], scores = [], feedback = [];
    for (const ex of examples) {
      const r = await chat(titleMessages(candidate, ex), { maxTokens: 400, temperature: 0.7 });
      const titles = r.ok ? parseTitles(r.content).map(t => scrub4k(t, false).text).filter(Boolean) : [];
      const scored = titles.map(t => titleScore(t, { keywords: ex.keywords || [], recent: ex.recent || [] })).sort((a, b) => b.score - a.score);
      if (!scored.length) { outs.push({ titles: [] }); scores.push(0); feedback.push('No usable titles came back (the answer was not a JSON array of 8 to 100 character strings).'); continue; }
      const mean = scored.reduce((a, s) => a + s.score, 0) / scored.length;
      outs.push({ titles: scored.map(s => ({ title: s.title, score: s.score })) });
      scores.push(Math.round(mean) / 100);
      const b = scored[0], w = scored[scored.length - 1];
      feedback.push(`Average title score ${Math.round(mean)}/100. Best "${b.title}" ${b.score} (keyword coverage ${b.parts.coverage}/30, length ${b.parts.length}/20, place+time+instrument ${b.parts.specificity}/30, novelty ${b.parts.novelty}/20${b.flags.length ? ', flags: ' + b.flags.join(' ') : ''}). Weakest "${w.title}" ${w.score} (coverage ${w.parts.coverage}, length ${w.parts.length}, specificity ${w.parts.specificity}${w.flags.length ? ', flags: ' + w.flags.join(' ') : ''}). Keywords: ${(ex.keywords || []).join(', ')}.`);
    }
    return { scores, outputs: outs, feedback };
  }

  async function caption(candidate, examples) {
    const { heuristicScore } = require('./viral-hook.cjs');
    const outs = [], scores = [], feedback = [];
    for (const ex of examples) {
      const r = await chat([{ role: 'user', content: candidate + '\n\nTranscript:\n' + String(ex.transcript || '').slice(0, 3000) + '\n\nReturn JSON: {"hook": "...", "caption": "..."}' }], { maxTokens: 300, temperature: 0.7 });
      const j = r.ok ? firstJson(r.content) : null;
      const hook = j && typeof j.hook === 'string' ? j.hook.trim() : '';
      if (!hook) { outs.push(null); scores.push(0); feedback.push('No JSON hook came back.'); continue; }
      const s = heuristicScore({ text: hook, s: 0, e: 3 });
      outs.push({ hook, caption: j.caption || '' });
      scores.push(s / 100);
      feedback.push(`Hook "${hook}" scored ${s}/100 on the viral first-line score (4 to 16 words, a number or strong word, a question, a hooky start; no filler start or curse).`);
    }
    return { scores, outputs: outs, feedback };
  }

  async function judge(candidate, examples) {
    const outs = [], scores = [], feedback = [];
    for (const ex of examples) {
      const r = await chat([{ role: 'user', content: candidate + '\n\nIdea: ' + (ex.idea || '') + (ex.niche ? '\nNiche: ' + ex.niche : '') }], { maxTokens: 900, temperature: 0.7 });
      const script = r.ok ? r.content : '';
      const jr = script ? await chat([{ role: 'user', content: JUDGE_RUBRIC + '\n\nScript:\n' + script.slice(0, 5000) }], { maxTokens: 200, temperature: 0 }) : null;
      const j = jr && jr.ok ? firstJson(jr.content) : null;
      const sc = j && Number.isFinite(Number(j.score)) ? Math.max(0, Math.min(10, Number(j.score))) : 0;
      outs.push({ script: script.slice(0, 1500) });
      scores.push(sc / 10);
      feedback.push(j ? `Judge score ${sc}/10: ${j.why || ''}` : 'The judge gave no readable score.');
    }
    return { scores, outputs: outs, feedback };
  }

  return { 'yt-title': ytTitle, caption, judge };
}

/** Default examples per evaluator (small on purpose: each eval costs GPU time). */
const DEFAULT_EXAMPLES = {
  'yt-title': [
    { brief: 'A stone cottage living room in November, first frost on the windows, logs settling in the grate. Slow jazz piano and upright bass. 3 hours for reading and studying.', keywords: ['fireplace jazz', 'jazz for studying', 'cozy jazz'], recent: ['Settle by the Hearth: Small Cottage Fireplace & Gentle Piano to Unwind'] },
    { brief: 'A log cabin with a decorated Christmas tree, snow falling outside, soft crackle of pine logs. Warm jazz trio. 2 hours for a quiet holiday evening.', keywords: ['christmas jazz', 'christmas fireplace', 'cozy cabin'], recent: ['Snowy Harbor Evening Jazz | Warm Loft, Frosted Windows & Fireplace'] },
    { brief: 'A quiet old library reading room, autumn rain on tall windows, pages and a crackling fire. Saxophone and piano ballads. 4 hours for studying.', keywords: ['library ambience', 'rainy jazz', 'study music'], recent: [] },
  ],
  caption: [
    { transcript: 'So I spent three years making beats in my bedroom and nobody listened. Then I changed one thing about how I posted and my next song got two hundred thousand plays in a week.' },
    { transcript: 'Most people think you need expensive gear to record vocals. Honestly the room matters more than the mic. Here is the cheapest way to treat a closet.' },
  ],
  judge: [{ idea: 'Why vinyl records crackle', niche: 'music facts' }, { idea: 'The hidden math in jazz chords', niche: 'music theory' }],
};

module.exports = { createEvaluators, REFLECTION, titleMessages, firstJson, DEFAULT_EXAMPLES, JUDGE_RUBRIC };
