'use strict';
// Home > GPU hours: how long the graphics card was busy, per day. The main process reads nvidia-smi's
// utilization once a minute and adds (utilization% x elapsed time) to today's total in DATA_DIR/gpu-hours.json.
// So 30 minutes at 100% and an hour at 50% both count as 30 minutes. It measures the whole card (LimeSauce,
// Hermes' local brain, anything else), and only while LimeSauce is open: the card says so.
const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 60;
const MAX_GAP_MS = 5 * 60 * 1000; // a sleep or suspend in between is not counted as busy time
const KEEP_SAMPLE_MS = 8 * 86400000; // per-minute samples (Control > Agents GPU minutes) are kept 8 days

const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function createGpuHours({ file, readUtil, now = () => Date.now(), intervalMs = 60000 } = {}) {
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } };
  let data = read();
  if (!data.days || typeof data.days !== 'object') data.days = {};
  // [endMs, gapMs, busyMs] for every sample with busy time, so busy minutes can be matched to who was running.
  if (!Array.isArray(data.samples)) data.samples = [];
  let last = null; // ms of the previous sample
  let timer = null;

  const save = () => {
    const keys = Object.keys(data.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete data.days[k];
    const cut = now() - KEEP_SAMPLE_MS;
    if (data.samples.length && data.samples[0][0] < cut) data.samples = data.samples.filter((x) => x[0] >= cut);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  };

  async function sample() {
    const t = now();
    const util = await readUtil();
    const prev = last; last = t;
    if (prev == null || util == null || !Number.isFinite(util)) return null;
    const gap = t - prev;
    if (gap <= 0 || gap > MAX_GAP_MS) return null;
    const busyMs = gap * Math.max(0, Math.min(100, util)) / 100;
    const k = dayKey(t);
    data.days[k] = Math.round(((data.days[k] || 0) + busyMs));
    if (!data.since) data.since = new Date(t).toISOString();
    if (!data.samplesSince) data.samplesSince = new Date(t).toISOString();
    if (busyMs >= 1000) data.samples.push([t, gap, Math.round(busyMs)]);
    save();
    return busyMs;
  }

  /** Busy hours per day for the last n days (oldest first), this week and the week before. */
  function summary(n = 14) {
    const t = now();
    const days = [];
    for (let i = n - 1; i >= 0; i--) { const k = dayKey(t - i * 86400000); days.push({ date: k, hours: data.days[k] != null ? Math.round(data.days[k] / 36000) / 100 : null }); }
    const sum = (arr) => Math.round(arr.reduce((s, d) => s + (d.hours || 0), 0) * 100) / 100;
    return { ok: true, days, week: sum(days.slice(-7)), weekBefore: n >= 14 ? sum(days.slice(-14, -7)) : null, since: data.since || null };
  }

  /** Busy samples ending after sinceMs: [{end, gap, busyMs}], and when per-minute samples began. */
  function samples(sinceMs = 0) {
    return { since: data.samplesSince || null, list: data.samples.filter((x) => x[0] > sinceMs).map(([end, gap, busyMs]) => ({ end, gap, busyMs })) };
  }

  return {
    sample, summary, samples,
    start() { if (!timer) { void sample(); timer = setInterval(() => { void sample(); }, intervalMs); if (timer.unref) timer.unref(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { createGpuHours, dayKey };
