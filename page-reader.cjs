'use strict';
// Reads the words of a public web page with nothing extra installed. Used by Web page to text and by Chat when
// the Scrapling reader is not on this PC. Every address, each redirect included, must be on the public web.
const { webUrl, isPublic } = require('./net-safe.cjs');

const MAX_BYTES = 6e6, MAX_TEXT = 20000;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026', middot: '\u00b7', bull: '\u2022', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', ndash: '\u2013', mdash: '\u2014', euro: '\u20ac', pound: '\u00a3', laquo: '\u00ab', raquo: '\u00bb', eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0', ccedil: '\u00e7', uuml: '\u00fc', ouml: '\u00f6', auml: '\u00e4', szlig: '\u00df', ntilde: '\u00f1' };
const letter = (n) => { try { return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; } };
const entities = (t) => t.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, d, x, n) => (d ? letter(Number(d)) : x ? letter(parseInt(x, 16)) : NAMED[n] || NAMED[n.toLowerCase()] || all));

/** The words of a page: scripts, styles and other hidden parts out, a new line for every block. */
function htmlToText(html) {
  const all = String(html || '');
  // A '<' after the last '>' starts no tag. Cut off there, a broken page cannot make the searches below run for ever.
  const cut = all.lastIndexOf('>') + 1, s = all.slice(0, cut);
  const title = /<title[^<>]*>([\s\S]{0,2000}?)<\/title/i.exec(s);
  let t = s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|object|select)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<title[^<>]*>[\s\S]{0,2000}?<\/title\s*>/i, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/?(?:p|div|br|h[1-6]|ul|ol|tr|table|section|article|header|footer|main|nav|aside|blockquote|pre|figure|figcaption|form|hr|dl|dt|dd)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<\/?[a-z!?][^>]*>/gi, '') + all.slice(cut).replace(/[\r\n\t]+/g, ' ');
  t = entities(t).split('\n').map((l) => l.replace(/[ \u00a0]+/g, ' ').trim()).filter((l) => l && l !== '-').join('\n');
  const head = title ? entities(title[1]).replace(/\s+/g, ' ').trim() : '';
  return (head && !t.startsWith(head) ? head + '\n\n' : '') + t;
}

/** { ok, output } or { ok:false, error } with words a person can act on. */
async function readPage(link, { fetchFn = globalThis.fetch, publicOnly = isPublic, timeoutMs = 60000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let u = webUrl(link);
  try {
    for (let hop = 0; hop < 8; hop++) {
      if (!u || !(await publicOnly(u.href))) return { ok: false, error: 'That page was not found on the web, or it leads to this PC or your home network.' };
      const r = await fetchFn(u.href, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en,*;q=0.5' } });
      const next = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (next) { if (r.body) r.body.cancel().catch(() => {}); let to = null; try { to = new URL(next, u).href; } catch { /* a broken address */ } u = to && webUrl(to); continue; }
      if (!r.ok) return { ok: false, error: `That page did not open (the site answered ${r.status}).` };
      const type = String(r.headers.get('content-type') || '').toLowerCase();
      if (type && !/html|text\/|xml|json/.test(type)) return { ok: false, error: 'That link is a file, not a page with words.' };
      const bits = []; let n = 0;
      for await (const c of r.body) { bits.push(Buffer.from(c)); n += c.length; if (n > MAX_BYTES) break; }
      const raw = Buffer.concat(bits);
      const set = (/charset=["']?([\w-]+)/.exec(type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(raw.toString('latin1', 0, 3000)) || [])[1] || 'utf-8';
      let text; try { text = new TextDecoder(set).decode(raw); } catch { text = raw.toString('utf8'); }
      const out = (/html|xml/.test(type) || /<(html|body|!doctype)/i.test(text.slice(0, 2000)) ? htmlToText(text) : text.trim()).slice(0, MAX_TEXT);
      return out.trim() ? { ok: true, output: out } : { ok: false, error: 'That page has no words to read. Some pages only fill in once a browser runs them.' };
    }
    return { ok: false, error: 'That link keeps sending us to another page, so it was stopped.' };
  } catch (e) {
    return { ok: false, error: signal.aborted || (e && e.name === 'TimeoutError') ? 'The page took longer than a minute to answer, so it was stopped.' : 'That page could not be opened. Check the link and your internet.' };
  }
}

module.exports = { readPage, htmlToText };
