'use strict';
// B-roll: search free stock video and photos (Pexels, Pixabay), preview, and download only the
// clip the owner picks. Each download is credited in SOURCES.md next to the file. Written for
// LimeSauce from the public Pexels and Pixabay APIs (the idea comes from the free-b-roll skill,
// which ships no licence, so none of its code is used). Each library needs its own free key.

const fs = require('fs');
const path = require('path');

const SOURCES = Object.freeze({
  pexels: { label: 'Pexels', licence: 'Pexels License (free to use, no attribution required)', licenceUrl: 'https://www.pexels.com/license/', keyUrl: 'https://www.pexels.com/api/new/' },
  pixabay: { label: 'Pixabay', licence: 'Pixabay Content License', licenceUrl: 'https://pixabay.com/service/license-summary/', keyUrl: 'https://pixabay.com/api/docs/' },
});

/** Best file for a 1080p edit: the largest one at or under 1920 wide, else the smallest. */
function pickFile(files) {
  const list = (files || []).filter(f => f && f.url && f.width).sort((a, b) => b.width - a.width);
  return list.find(f => f.width <= 1920) || list[list.length - 1] || null;
}

function fromPexelsVideo(v) {
  const file = pickFile((v.video_files || []).map(f => ({ url: f.link, width: f.width, height: f.height })));
  return { id: 'pexels:v' + v.id, source: 'pexels', type: 'video', thumb: v.image || '', preview: (pickFile((v.video_files || []).filter(f => f.width && f.width <= 960).map(f => ({ url: f.link, width: f.width, height: f.height }))) || file || {}).url || '', file: file ? file.url : '', width: file ? file.width : v.width, height: file ? file.height : v.height, duration: v.duration || 0, author: v.user?.name || '', authorUrl: v.user?.url || '', page: v.url || '' };
}
function fromPexelsPhoto(p) {
  return { id: 'pexels:p' + p.id, source: 'pexels', type: 'photo', thumb: p.src?.medium || '', preview: p.src?.large || '', file: p.src?.large2x || p.src?.original || '', width: p.width, height: p.height, duration: 0, author: p.photographer || '', authorUrl: p.photographer_url || '', page: p.url || '' };
}
function fromPixabayVideo(h) {
  const v = h.videos || {};
  const file = pickFile(['large', 'medium', 'small', 'tiny'].map(k => v[k]).filter(Boolean));
  return { id: 'pixabay:v' + h.id, source: 'pixabay', type: 'video', thumb: (v.medium || v.small || {}).thumbnail || '', preview: (v.small || v.tiny || {}).url || '', file: file ? file.url : '', width: file ? file.width : 0, height: file ? file.height : 0, duration: h.duration || 0, author: h.user || '', authorUrl: h.user_id ? 'https://pixabay.com/users/' + h.user_id + '/' : '', page: h.pageURL || '' };
}
function fromPixabayPhoto(h) {
  return { id: 'pixabay:p' + h.id, source: 'pixabay', type: 'photo', thumb: h.webformatURL || '', preview: h.webformatURL || '', file: h.largeImageURL || h.webformatURL || '', width: h.imageWidth, height: h.imageHeight, duration: 0, author: h.user || '', authorUrl: h.user_id ? 'https://pixabay.com/users/' + h.user_id + '/' : '', page: h.pageURL || '' };
}

function safeName(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'clip'; }
function creditLine(item, file, query) {
  const src = SOURCES[item.source];
  return `- ${path.basename(file)}: "${query || ''}" by ${item.author || 'unknown'}${item.authorUrl ? ' (' + item.authorUrl + ')' : ''} on ${src.label}, ${item.page}. ${src.licence}: ${src.licenceUrl}\n`;
}

function createBroll({ dir, getKey, fetchImpl = fetch }) {
  async function search({ query, type = 'video', n = 12, orientation } = {}) {
    const q = String(query || '').trim();
    if (!q) return { ok: false, error: 'Describe the shot first, for example: drone shot of a city at night.' };
    const per = Math.min(30, Math.max(3, Number(n) || 12));
    const keys = { pexels: getKey('pexels'), pixabay: getKey('pixabay') };
    if (!keys.pexels && !keys.pixabay) return { ok: false, needKey: true, error: 'Add a free Pexels or Pixabay key first.' };
    const jobs = [];
    if (keys.pexels) {
      const base = type === 'photo' ? 'https://api.pexels.com/v1/search' : 'https://api.pexels.com/videos/search';
      const u = base + '?query=' + encodeURIComponent(q) + '&per_page=' + per + (orientation ? '&orientation=' + orientation : '');
      jobs.push(fetchImpl(u, { headers: { Authorization: keys.pexels }, signal: AbortSignal.timeout(20000) }).then(async r => {
        if (!r.ok) throw new Error('Pexels said ' + r.status + (r.status === 401 ? ' (check the key)' : ''));
        const d = await r.json();
        return type === 'photo' ? (d.photos || []).map(fromPexelsPhoto) : (d.videos || []).map(fromPexelsVideo);
      }));
    }
    if (keys.pixabay) {
      const base = type === 'photo' ? 'https://pixabay.com/api/' : 'https://pixabay.com/api/videos/';
      const u = base + '?key=' + encodeURIComponent(keys.pixabay) + '&q=' + encodeURIComponent(q) + '&per_page=' + per + '&safesearch=false';
      jobs.push(fetchImpl(u, { signal: AbortSignal.timeout(20000) }).then(async r => {
        if (!r.ok) throw new Error('Pixabay said ' + r.status + (r.status === 400 || r.status === 401 ? ' (check the key)' : ''));
        const d = await r.json();
        return (d.hits || []).map(type === 'photo' ? fromPixabayPhoto : fromPixabayVideo);
      }));
    }
    const settled = await Promise.allSettled(jobs);
    const items = [], errors = [];
    for (const s of settled) s.status === 'fulfilled' ? items.push(...s.value) : errors.push(String(s.reason?.message || s.reason));
    // Interleave sources so both libraries show near the top.
    const by = { pexels: items.filter(i => i.source === 'pexels'), pixabay: items.filter(i => i.source === 'pixabay') };
    const mixed = [];
    for (let i = 0; i < per; i++) for (const k of ['pexels', 'pixabay']) if (by[k][i] && by[k][i].file) mixed.push(by[k][i]);
    return { ok: mixed.length > 0 || !errors.length, items: mixed, errors, error: !mixed.length && errors.length ? errors.join(' ') : undefined };
  }

  async function get({ item, query } = {}) {
    if (!item || !SOURCES[item.source] || !/^https:\/\//.test(String(item.file || ''))) return { ok: false, error: 'Pick a result first.' };
    fs.mkdirSync(dir, { recursive: true });
    const ext = item.type === 'photo' ? (/\.png(\?|$)/i.test(item.file) ? '.png' : '.jpg') : '.mp4';
    const base = safeName(query) + '-' + item.source + '-' + String(item.id).split(':')[1];
    let file = path.join(dir, base + ext);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, base + '-' + i + ext);
    const r = await fetchImpl(item.file, { signal: AbortSignal.timeout(300000) });
    if (!r.ok) return { ok: false, error: SOURCES[item.source].label + ' download failed: ' + r.status };
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    fs.appendFileSync(path.join(dir, 'SOURCES.md'), creditLine(item, file, query));
    return { ok: true, file: file.split(path.sep).join('/') };
  }

  return { search, get, dir: () => dir };
}

module.exports = { createBroll, SOURCES, pickFile, creditLine, fromPexelsVideo, fromPixabayVideo };
