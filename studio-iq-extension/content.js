// Studio IQ overlay on youtube.com: a panel under the player on watch pages and a
// small badge on search results. Data comes from Mission Control via background.js.
(() => {
  const ask = (name, args) => new Promise(res => chrome.runtime.sendMessage({ name, args }, (r) => res(r || { ok: false, error: chrome.runtime.lastError && chrome.runtime.lastError.message })));
  const fmt = (n) => n == null ? 'n/a' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'K' : String(Math.round(n));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const tone = (s) => s == null ? '' : s >= 60 ? 'siq-ok' : s >= 40 ? 'siq-warn' : 'siq-bad';

  function panel(card, id) {
    const box = el('div', 'siq-panel'); box.id = 'siq-panel';
    const head = el('div', 'siq-head'); head.append(el('b', '', 'LimeSauce'), el('span', 'siq-faint', ' local index, ' + (card.snapAt ? new Date(card.snapAt).toLocaleString() : 'not in the index')));
    box.append(head);
    if (!card.ok) { box.append(el('div', 'siq-bad', card.error || 'No answer.')); return box; }
    if (!card.inIndex) {
      const b = el('button', 'siq-btn', 'Add this video to the index');
      b.onclick = async () => { b.disabled = true; b.textContent = 'Reading with yt-dlp...'; const r = await ask('indexVideo', { id }); if (r && r.id) { for (let i = 0; i < 60; i++) { await new Promise(x => setTimeout(x, 2000)); const j = await ask('jobs'); const job = j.jobs && j.jobs.find(x => x.id === r.id); if (job && job.status !== 'running') break; } } render(true); };
      box.append(el('div', 'siq-faint', 'Not in your YouTube index yet.'), b); return box;
    }
    const grid = el('div', 'siq-grid');
    const stat = (label, value, cls, title) => { const s = el('div', 'siq-stat'); if (title) s.title = title; s.append(el('div', 'siq-label', label), el('div', 'siq-value ' + (cls || ''), value)); grid.append(s); };
    stat('Outlier', card.multiple == null ? 'n/a' : card.multiple + 'x', card.multiple >= 3 ? 'siq-ok' : '', 'Views vs the channel median in your index');
    stat('VPH', card.vph == null ? 'needs 2 snapshots' : fmt(card.vph) + '/h', '', 'Views per hour between your last two snapshots');
    stat('VPH pct', card.vphPct == null ? 'n/a' : card.vphPct + '%', '', 'VPH percentile in the niche');
    stat('Views', fmt(card.views));
    stat('Keyword', card.keyword ? card.keyword + ' ' + (card.keywordScore ?? '') : 'none', tone(card.keywordScore));
    stat('SEO score', card.seoScore == null ? 'n/a' : String(card.seoScore), tone(card.seoScore));
    stat('Title score', String(card.titleScore), tone(card.titleScore));
    stat('Channel median', fmt(card.channelMedian));
    box.append(grid);
    if (card.breakout) box.append(el('div', 'siq-ok', 'Breakout: new and rising fast'));
    if (card.tags && card.tags.length) {
      const t = el('div', 'siq-tags'); t.append(el('span', 'siq-label', 'Tags: '));
      for (const x of card.tags.slice(0, 25)) t.append(el('span', 'siq-tag', x));
      const c = el('button', 'siq-btn', 'Copy tags'); c.onclick = () => navigator.clipboard.writeText(card.tags.join(', '));
      t.append(c); box.append(t);
    }
    return box;
  }

  let lastId = null;
  async function render(force) {
    const id = new URLSearchParams(location.search).get('v');
    if (location.pathname !== '/watch' || !id) { const p = document.getElementById('siq-panel'); if (p) p.remove(); lastId = null; return; }
    if (id === lastId && !force && document.getElementById('siq-panel')) return;
    lastId = id;
    const anchor = document.querySelector('#below') || document.querySelector('#meta') || document.querySelector('ytd-watch-metadata');
    if (!anchor) return;
    const r = await ask('videoCard', { id });
    const old = document.getElementById('siq-panel'); if (old) old.remove();
    anchor.prepend(panel(r && r.ok ? { ...r, ok: true } : (r || { ok: false }), id));
  }

  async function badges() {
    if (location.pathname !== '/results') return;
    const items = [...document.querySelectorAll('ytd-video-renderer:not([data-siq])')].slice(0, 40);
    const ids = items.map(it => { const a = it.querySelector('a#thumbnail'); const m = a && /[?&]v=([\w-]{11})/.exec(a.href); return m ? m[1] : null; });
    if (!ids.some(Boolean)) return;
    items.forEach(it => it.setAttribute('data-siq', '1'));
    const r = await ask('videoCards', { ids: ids.filter(Boolean) });
    if (!r || !r.ok) return;
    const byId = new Map(r.cards.filter(c => c.inIndex).map(c => [c.id, c]));
    items.forEach((it, i) => {
      const c = byId.get(ids[i]); if (!c) return;
      const b = el('span', 'siq-badge', `LimeSauce ${c.multiple == null ? '' : c.multiple + 'x '}${c.vph == null ? '' : fmt(c.vph) + '/h '}${c.seoScore == null ? '' : 'SEO ' + c.seoScore}`.trim());
      const t = it.querySelector('#video-title') || it.querySelector('#meta'); if (t && t.parentElement) t.parentElement.append(b);
    });
  }

  const tick = () => { render(false); badges(); };
  document.addEventListener('yt-navigate-finish', () => setTimeout(tick, 600));
  setInterval(tick, 2500);
  tick();
})();
