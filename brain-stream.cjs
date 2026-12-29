'use strict';
// Streaming wrapper around brain-chat: deltas and status go to the renderer on
// 'cc:brain:stream' ({id, type:'delta'|'status', ...}); Stop aborts the local
// request. While nothing has come back yet it reports why (the 27B is answering
// someone else, or a ComfyUI render holds the GPU) instead of failing.

function createBrainStream({ brainChat, llm, gpuState, waitAfterMs = 4000 }) {
  const live = new Map();

  async function reasons() {
    const [slots, gpu] = await Promise.all([
      llm && llm.busySlots ? llm.busySlots().catch(() => null) : null,
      gpuState ? gpuState().catch(() => null) : null,
    ]);
    const out = [];
    if (slots != null && slots >= 2) out.push(`the local chat model is answering ${slots} requests`);
    if (gpu && gpu.busy) out.push(`ComfyUI is rendering${gpu.model ? ' with ' + gpu.model : ''}`);
    return out;
  }

  async function chat(sender, payload = {}) {
    const id = payload.streamId ? String(payload.streamId).slice(0, 80) : null;
    if (!id) return brainChat.chat(payload);
    const ac = new AbortController();
    live.set(id, ac);
    const send = (ev) => { try { if (sender && !sender.isDestroyed()) sender.send('cc:brain:stream', { id, ...ev }); } catch {} };
    let first = false;
    const t0 = Date.now();
    const timer = setInterval(async () => {
      if (first || Date.now() - t0 < waitAfterMs) return;
      send({ type: 'status', state: 'waiting', reasons: await reasons(), waitedSec: Math.round((Date.now() - t0) / 1000) });
    }, 2000);
    try {
      return await brainChat.chat(payload, {
        signal: ac.signal,
        onStatus: (s) => send({ type: 'status', ...s }),
        onDelta: (piece) => {
          if (!first) { first = true; send({ type: 'status', state: 'streaming', firstTokenMs: Date.now() - t0 }); }
          send({ type: 'delta', piece });
        },
      });
    } finally {
      clearInterval(timer);
      live.delete(id);
    }
  }

  function stop(id) {
    const ac = live.get(String(id));
    if (!ac) return { ok: false, error: 'Nothing is running with that id.' };
    ac.abort();
    return { ok: true };
  }

  return { chat, stop, running: () => [...live.keys()], reasons };
}

module.exports = { createBrainStream };
