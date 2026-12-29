'use strict';
// v3 Phase 2: the one event stream from main to the renderer. Every job, progress and health push goes out on a
// single IPC channel, 'cc:bus', as { topic, payload }; preload.js fans it out to per-topic listeners, so views
// subscribe to the topics they show instead of polling.
//
// Topics ending in ':changed' carry a whole list (latest wins), so bursts are coalesced to one send per 100 ms.
// Progress topics carry per-job steps and are sent as they come.
const CHANNEL = 'cc:bus';
const COALESCE_MS = 100;

function createEventStream({ coalesceMs = COALESCE_MS, setTimer = setTimeout } = {}) {
  let win = null;
  const pending = new Map(); // topic -> latest payload waiting for its flush
  let sent = 0, coalesced = 0;

  const deliver = (topic, payload) => {
    try {
      if (win && !win.isDestroyed()) { win.webContents.send(CHANNEL, { topic, payload }); sent++; }
    } catch { /* window going away */ }
  };

  function emit(topic, payload) {
    if (!/:changed$/.test(topic) || coalesceMs <= 0) return deliver(topic, payload);
    if (pending.has(topic)) { pending.set(topic, payload); coalesced++; return; }
    pending.set(topic, payload);
    setTimer(() => { const p = pending.get(topic); pending.delete(topic); deliver(topic, p); }, coalesceMs);
  }

  return {
    emit,
    attach(w) { win = w; },
    stats: () => ({ sent, coalesced, pending: pending.size }),
  };
}

// One stream per app; modules emit through it without needing the window.
const shared = createEventStream();
module.exports = { CHANNEL, createEventStream, emit: shared.emit, attach: shared.attach, stats: shared.stats };
