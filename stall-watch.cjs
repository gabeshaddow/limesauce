'use strict';
// Progress-based stall detection for child processes (Leftovers a). Replaces fixed kill deadlines
// ("kill ffmpeg after 6 hours", "inpaint timed out after 2 hours"): a child is stopped only when it shows
// no sign of life for idleMs. Signs of life: any stdout or stderr bytes, any growth of a watched output
// file, or an explicit beat() from the caller (a parsed progress line). A long run that keeps moving is
// never killed, and a hung one is named as stalled with how long it was silent.
const fs = require('node:fs');

const mins = (ms) => {
  const m = ms / 60000;
  return m >= 1 ? `${Math.round(m)} minute${Math.round(m) === 1 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`;
};

/**
 * watchChild(child, { idleMs, files, checkMs, now, onStall, label }) -> { beat(), stop(), stalled(), message() }
 *   files: paths (or a function returning paths) whose size growth counts as progress.
 *   onStall(message): called once, after the child was killed.
 */
function watchChild(child, { idleMs = 20 * 60000, files = [], checkMs = 15000, now = () => Date.now(), onStall = () => {}, label = 'The process' } = {}) {
  let last = now();
  let stalled = false, stopped = false;
  const sizes = new Map();
  const beat = () => { last = now(); };
  if (child && child.stdout && child.stdout.on) child.stdout.on('data', beat);
  if (child && child.stderr && child.stderr.on) child.stderr.on('data', beat);
  const message = () => `${label} stalled: no output and no progress for ${mins(idleMs)}, so it was stopped.`;
  const tick = () => {
    if (stopped) return;
    let list = [];
    try { list = [].concat(typeof files === 'function' ? files() : files).filter(Boolean); } catch { list = []; }
    for (const f of list) {
      let size = null; try { size = fs.statSync(f).size; } catch { size = null; }
      if (size != null && sizes.get(f) !== size) { sizes.set(f, size); beat(); }
    }
    if (now() - last > idleMs) {
      stalled = true; stopped = true; clearInterval(timer);
      try { child.kill(); } catch { /* already gone */ }
      try { onStall(message()); } catch { /* ignore */ }
    }
  };
  const timer = setInterval(tick, Math.max(50, Math.min(checkMs, idleMs)));
  if (timer.unref) timer.unref();
  return { beat, stop() { stopped = true; clearInterval(timer); }, stalled: () => stalled, message, tick };
}

module.exports = { watchChild, mins };
