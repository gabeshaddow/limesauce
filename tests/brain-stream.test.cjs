'use strict';
// Streaming Brain chat: deltas, waiting status, Stop. All IO stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrainStream } = require('../brain-stream.cjs');
const { parseSse, stripThink } = require('../local-llm.cjs');

function sender() { const sent = []; return { sent, isDestroyed: () => false, send: (ch, ev) => sent.push({ ch, ...ev }) }; }

test('SSE parser keeps a partial event for the next chunk', () => {
  const [ev, rest] = parseSse('data: {"a":1}\n\ndata: [DONE]\n\ndata: {"b"');
  assert.deepEqual(ev, ['{"a":1}', '[DONE]']);
  assert.equal(rest, 'data: {"b"');
  assert.equal(stripThink('<think>x</think>\nHello'), 'Hello');
});

test('without a streamId the plain chat runs', async () => {
  const bs = createBrainStream({ brainChat: { chat: async (p, h) => ({ ok: true, hooks: !!h }) } });
  assert.deepEqual(await bs.chat(sender(), { messages: [] }), { ok: true, hooks: false });
});

test('deltas and status reach the renderer, Stop aborts the request', async () => {
  const s = sender();
  const brainChat = {
    chat: (payload, hooks) => new Promise((resolve) => {
      hooks.onStatus({ state: 'context', tokens: 900, notes: 4 });
      hooks.onDelta('Hel'); hooks.onDelta('lo');
      hooks.signal.addEventListener('abort', () => resolve({ ok: false, answers: [{ provider: 'qwen', ok: false, stopped: true }] }));
    }),
  };
  const bs = createBrainStream({ brainChat, llm: { busySlots: async () => 0 }, gpuState: async () => ({ busy: false }) });
  const p = bs.chat(s, { streamId: 'x1', messages: [{ role: 'user', content: 'hi' }] });
  assert.deepEqual(bs.running(), ['x1']);
  assert.equal(bs.stop('x1').ok, true);
  const r = await p;
  assert.equal(r.answers[0].stopped, true);
  assert.deepEqual(s.sent.filter(e => e.type === 'delta').map(e => e.piece), ['Hel', 'lo']);
  assert.ok(s.sent.some(e => e.state === 'context' && e.notes === 4));
  assert.ok(s.sent.some(e => e.state === 'streaming'));
  assert.equal(bs.stop('x1').ok, false);
  assert.deepEqual(bs.running(), []);
});

test('says why it is waiting when nothing comes back', async () => {
  const s = sender();
  let release;
  const brainChat = { chat: () => new Promise((r) => { release = r; }) };
  const bs = createBrainStream({ brainChat, waitAfterMs: 0, llm: { busySlots: async () => 3 }, gpuState: async () => ({ busy: true, model: 'wan2.2' }) });
  const p = bs.chat(s, { streamId: 'w', messages: [] });
  await new Promise((r) => setTimeout(r, 2300));
  release({ ok: true });
  await p;
  const w = s.sent.find(e => e.state === 'waiting');
  assert.ok(w, 'a waiting status was sent');
  assert.deepEqual(w.reasons, ['the local chat model is answering 3 requests', 'ComfyUI is rendering with wan2.2']);
});
