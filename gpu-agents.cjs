'use strict';
// Control > Agents: GPU minutes per agent. Hermes does not record GPU use, so this is worked out here:
// gpu-hours.cjs keeps every busy minute of the card (utilization x time), and each minute is shared out
// among whoever was running on this PC's GPU in it:
// - a Hermes agent whose model runs on this PC, while it wrote a reply (from the message before the reply
//   to the reply, in state.db; a session left open and idle counts nothing),
// - jobs an agent started in LimeSauce (the GPU steps' start and end times),
// - your own GPU jobs in LimeSauce (so a minute you shared with an agent is split, not all given to it).
// A minute with several of them is split evenly. A minute with none is not given to any agent.
// It only counts while LimeSauce was open, from the day sampling began.

/** spans: [{who, start, end}] in ms. samples: [{end, gap, busyMs}]. Returns {who: busyMs} plus '_none'. */
function attribute(samples, spans) {
  const out = {};
  const list = (spans || []).filter((s) => s && s.who && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end >= s.start).sort((a, b) => a.start - b.start);
  for (const x of samples || []) {
    const from = x.end - x.gap, to = x.end;
    const who = new Set();
    for (const s of list) {
      if (s.start >= to) break;
      if (s.end > from) who.add(s.who);
    }
    if (!who.size) { out._none = (out._none || 0) + x.busyMs; continue; }
    const share = x.busyMs / who.size;
    for (const w of who) out[w] = (out[w] || 0) + share;
  }
  return out;
}

/** Reply-writing windows from state.db ([startSec, endSec] pairs) to spans in ms. */
function turnSpans(who, pairs) {
  return (pairs || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] >= p[0]).map(([a, b]) => ({ who, start: a * 1000, end: b * 1000 }));
}

/** GPU step spans of LimeSauce jobs: agent-started ones go to '_agentJobs', the rest to '_you'. */
function jobSpans(jobs, agentIds, { now = Date.now() } = {}) {
  const out = [];
  for (const j of jobs || []) {
    const who = agentIds.has(j.id) ? '_agentJobs' : '_you';
    for (const s of j.steps || []) {
      if (!s.gpu || !s.startedAt) continue;
      const start = Date.parse(s.startedAt);
      const end = s.endedAt ? Date.parse(s.endedAt) : s.state === 'running' ? now : start;
      if (Number.isFinite(start) && Number.isFinite(end)) out.push({ who, start, end: Math.max(start, end) });
    }
  }
  return out;
}

const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Minutes per who for today and the last 7 days (today included), like the token numbers. */
function gpuMinutes(samples, spans, { now = Date.now() } = {}) {
  const mid = startOfDay(now);
  const weekFrom = mid - 6 * 86400000;
  const toMin = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v / 6000) / 10]));
  return {
    today: toMin(attribute(samples.filter((x) => x.end > mid), spans)),
    week: toMin(attribute(samples.filter((x) => x.end > weekFrom), spans)),
  };
}

module.exports = { attribute, turnSpans, jobSpans, gpuMinutes, startOfDay };
