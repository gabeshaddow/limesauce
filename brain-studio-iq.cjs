'use strict';
// Studio IQ data for the Brain chat 'Studio IQ Coach' mode. Reads the local Studio IQ index through the existing
// studio-iq-ipc client (call(name, args), the same allowlisted API the Studio IQ page uses) and turns it into one
// context-pack chunk. Each section starts with a tag the answer cites, e.g. [Studio IQ: Niche outliers].
// Read-only calls only; one failing call never blocks the rest; nothing here starts a crawl or an LLM job.

const SECTIONS = ['Your channel', 'Niche outliers', 'Latest ideas', 'Competitors', 'Keyword scores', 'Best time to post', 'Index'];
const tag = (name) => `[Studio IQ: ${name}]`;
const n = (v) => (v == null || !Number.isFinite(Number(v)) ? '?' : Number(v) >= 1e6 ? (Number(v) / 1e6).toFixed(1) + 'M' : Number(v) >= 1e4 ? Math.round(Number(v) / 1e3) + 'K' : String(Math.round(Number(v) * 10) / 10));
const clean = (s, max = 140) => String(s || '').replace(/\s+/g, ' ').replace(/[\u2014\u2013]/g, ', ').trim().slice(0, max);
const mins = (sec) => (Number(sec) > 0 ? Math.round(Number(sec) / 60) + ' min' : '?');

/** Pure: Studio IQ API results -> { text, paths, sections }. Missing results are skipped. */
function formatStudioIq({ myChannel, outliers, ideas, competitors, keywords, bestTime, stats } = {}) {
  const out = [];
  const add = (name, lines) => { const body = (lines || []).filter(Boolean); if (body.length) out.push({ name, text: `${tag(name)}\n${body.join('\n')}` }); };
  const ch = myChannel && myChannel.ok && myChannel.channel;
  if (ch) {
    add('Your channel', [
      `${clean(ch.name, 80)}: ${n(ch.subscribers)} subscribers, ${ch.videos ?? '?'} videos in the index, median ${n(ch.medianViews)} views, ${ch.uploadsLast30 ?? '?'} uploads in 30 days, posts every ${ch.cadenceDays ?? '?'} days.`,
      ...(ch.best || []).slice(0, 4).map((b) => `- best: "${clean(b.title)}" ${n(b.views)} views, ${b.multiple ?? '?'}x channel median`),
    ]);
  } else if (myChannel) add('Your channel', [myChannel.ok ? 'Your channel is not in the Studio IQ index yet.' : `Your channel data could not be read (${clean(myChannel.error, 80)}).`]);
  if (outliers && outliers.ok) {
    add('Niche outliers', (outliers.rows || []).slice(0, 10).map((o) => `- "${clean(o.title)}" by ${clean(o.channel, 40)} (${o.niche || 'niche ?'}): ${n(o.views)} views, ${o.multiple ?? '?'}x channel median, ${mins(o.duration)}, ${o.ageDays != null ? Math.round(o.ageDays) + ' days old' : 'age ?'}`));
  }
  if (ideas && ideas.ok && (ideas.ideas || []).length) {
    add('Latest ideas', [`Generated ${ideas.day} from index outliers:`, ...ideas.ideas.slice(0, 6).map((i) => `- "${clean(i.title)}"${i.keyword ? ` (keyword: ${clean(i.keyword, 50)})` : ''}: ${clean(i.angle, 160)}${(i.sources || [])[0] ? ` Based on "${clean(i.sources[0].title, 80)}" ${i.sources[0].multiple ?? '?'}x.` : ''}`)]);
  }
  if (competitors && competitors.ok) {
    add('Competitors', (competitors.channels || []).slice(0, 6).map((c) => `- ${clean(c.name, 40)}: ${n(c.subscribers)} subs, median ${n(c.medianViews)} views, posts every ${c.cadenceDays ?? '?'} days, typical length ${mins(c.medianLengthSec)}${(c.best || [])[0] ? `, best "${clean(c.best[0].title, 80)}" ${c.best[0].multiple ?? '?'}x` : ''}`));
  }
  if (keywords && keywords.ok) {
    // Niche keywords first: rank-tracked one-offs (song names) are not channel topics.
    const list = (keywords.keywords || []).filter((k) => k && k.keyword && k.score != null);
    const niche = list.filter((k) => k.niche).sort((a, b) => b.score - a.score);
    add('Keyword scores', [niche.concat(list.filter((k) => !k.niche).sort((a, b) => b.score - a.score)).slice(0, 12).map((k) => `${clean(k.keyword, 60)} ${k.score}`).join(', ')]);
  }
  if (bestTime && bestTime.ok && (bestTime.bestHours || []).length) {
    add('Best time to post', [`Top-quartile videos (${bestTime.niche || 'all niches'}, ${bestTime.sample ?? '?'} with exact publish times) went out most at ${bestTime.bestHours.slice(0, 3).map((h) => h.hour + ':00').join(', ')} on ${(bestTime.bestDays || []).slice(0, 3).map((d) => d.day).join(', ')} (${bestTime.tz || 'Pacific time'}).`]);
  }
  if (stats && stats.ok) add('Index', [`${n(stats.videos)} videos from ${n(stats.channels)} channels, newest data ${String(stats.newest || '?').slice(0, 16).replace('T', ' ')} UTC. Source: ${clean(stats.source, 60) || 'Studio IQ index'}.`]);
  out.sort((a, b) => SECTIONS.indexOf(a.name) - SECTIONS.indexOf(b.name));
  return { text: out.map((s) => s.text).join('\n\n'), paths: out.map((s) => 'Studio IQ: ' + s.name), sections: out.map((s) => s.name) };
}

/** Read the Studio IQ index through the client. `call` = createSiqClient(...).call. */
async function studioIqContext(call, { timeoutMs = 15000 } = {}) {
  const get = async (name, args = {}) => {
    try { return await Promise.race([call(name, args), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), timeoutMs))]); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  };
  const [myChannel, outliers, ideas, competitors, keywords, bestTime, stats] = await Promise.all([
    get('myChannel'), get('outliers', { type: 'long', minMultiple: 3, maxAgeDays: 180, sort: 'multiple', limit: 10 }), get('ideas'),
    get('competitors'), get('keywords'), get('bestTime', {}), get('stats'),
  ]);
  const r = formatStudioIq({ myChannel, outliers, ideas, competitors, keywords, bestTime, stats });
  if (!r.text || ![myChannel, outliers, ideas, competitors, keywords, bestTime, stats].some((x) => x && x.ok)) {
    const why = [myChannel, stats].map((x) => x && x.error).filter(Boolean)[0];
    return { text: `${tag('Index')}\nStudio IQ returned no data${why ? ` (${clean(why, 120)})` : ''}. Open Studio IQ and run a crawl first.`, paths: ['Studio IQ: Index'], sections: ['Index'], empty: true };
  }
  return r;
}

module.exports = { formatStudioIq, studioIqContext, SECTIONS };
