'use strict';
// Public read-only Civitai endpoints only. No auth or download/generation API. Media may redirect within Civitai's own hosts.
const sleepDefault = ms => new Promise(r => setTimeout(r, ms));
function retryAfterMs(value, now = Date.now()) {
  if (typeof value !== 'string') return 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value); return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}
// Civitai's image CDN now answers with a redirect to its blob storage hosts.
const MEDIA_HOSTS = /^(image|blobs-b2|image-b2)\.civitai\.com$/;
function allowedUrl(value, media = false) {
  let u; try { u = new URL(value); } catch { throw Error('Invalid Civitai URL'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) throw Error('Invalid Civitai URL');
  const api = u.hostname === 'civitai.com' && (/^\/api\/v1\/model-versions\/by-hash\/[a-f0-9]{64}$/i.test(u.pathname) || /^\/api\/v1\/models\/[1-9]\d*$/.test(u.pathname) || u.pathname === '/api/v1/images');
  if (!(media ? MEDIA_HOSTS.test(u.hostname) && u.pathname !== '/' : api)) throw Error('Disallowed Civitai URL');
  return u.href;
}
async function cappedBody(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw Error('Civitai body size limit'); }
  const chunks = []; let size = 0;
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw Error('Civitai body size limit'); chunks.push(Buffer.from(value)); } }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks);
}
function createCivitaiClient(options = {}) {
  const { fetchImpl = globalThis.fetch, now = Date.now, sleep = sleepDefault } = options;
  const retries = Math.min(3, Math.max(0, options.retries ?? 2));
  const maxWait = Math.min(30000, Math.max(0, options.maxWaitMs ?? 10000));
  const interval = Math.max(0, options.minIntervalMs ?? 600);
  let last = -Infinity, cooldown = 0, tail = Promise.resolve();
  async function request(url, media) {
    url = allowedUrl(url, media);
    for (let a = 0; a <= retries; a++) {
      const wait = Math.max(0, cooldown - now(), last + interval - now());
      if (wait > maxWait) throw Object.assign(Error('Civitai cooldown'), { status: 429, retryAt: cooldown });
      if (wait) await sleep(wait);
      last = now();
      let r;
      try {
        const opts = { redirect: media ? 'manual' : 'error', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'MissionControl-model-browser/2', Accept: media ? 'image/*,video/*' : 'application/json' } };
        let at = url;
        r = await fetchImpl(at, opts);
        // Media only: follow up to 3 redirects, each hop re-checked against the Civitai media hosts.
        for (let hop = 0; media && r.status >= 300 && r.status < 400; hop++) {
          const loc = r.headers.get('location');
          await r.body?.cancel();
          if (!loc || hop >= 3) throw Error('Civitai redirect limit');
          at = allowedUrl(new URL(loc, at).href, true);
          r = await fetchImpl(at, opts);
        }
      }
      catch (e) { if (/Disallowed|Invalid Civitai URL|redirect limit/.test(e.message) || a === retries) throw e; await sleep(Math.min(maxWait, 500 * 2 ** a)); continue; }
      if (!r.ok) {
        const retryMs = retryAfterMs(r.headers.get('retry-after'), now()) || 1000 * 2 ** a;
        if (r.status === 429) cooldown = now() + retryMs;
        await r.body?.cancel();
        const error = Object.assign(Error('Civitai HTTP ' + r.status), { status: r.status, retryAt: r.status === 429 ? cooldown : undefined });
        if (a === retries || (r.status !== 429 && r.status < 500) || retryMs > maxWait) throw error;
        await sleep(retryMs); continue;
      }
      const data = await cappedBody(r, media ? (options.maxMediaBytes ?? 32 * 1024 * 1024) : (options.maxJsonBytes ?? 4 * 1024 * 1024));
      return media ? data : JSON.parse(data.toString('utf8'));
    }
  }
  // Serialize a shared client's calls, including retries, to preserve the rate budget.
  const run = (url, media) => { const p = tail.then(() => request(url, media)); tail = p.catch(() => {}); return p; };
  return { get: url => run(url, false), media: url => run(url, true), now };
}
/** What the model browser says when Civitai could not be asked. */
function civitaiDown(err) {
  const m = String((err && err.message) || err);
  return { ok: false, error: /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|getaddrinfo|timeout|timed out|aborted|network/i.test(m) ? 'Could not reach Civitai. Check your internet, then press Try again.' : 'Civitai did not answer: ' + m };
}
module.exports = { civitaiDown, createCivitaiClient, retryAfterMs, allowedUrl };
