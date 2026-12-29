// comfy-progress-bridge.cjs — live ComfyUI generation progress, owned by the
// main process.
//
// Why here and not the renderer: the renderer loads from file:// with a CSP that
// allows only http:// to localhost (no ws:) AND ComfyUI ships no CORS header by
// default, so a renderer WebSocket is blocked twice over. The main process has
// neither restriction. ComfyUI also routes `executing` / `progress` /
// `execution_*` to the SUBMITTING client only (server.client_id, see
// execution.py:496 and main.py:448). The studio submits with a fixed client id
// ('commandcenter-studio', see local-models.cjs), so this module connects with
// that same id and is the only client that receives those events.
//
// Event shapes (verified against D:/ComfyUI.../main.py:445 + execution.py:496):
//   { type:'executing', data:{ node, display_node, prompt_id } }  // node==null -> prompt done
//   { type:'progress',  data:{ value, max, prompt_id, node } }    // KSampler step
//   { type:'execution_success', data:{ prompt_id } }
//   { type:'execution_error',   data:{ prompt_id, ... } }
'use strict';
const WebSocket = require('ws');

const CLIENT_ID = 'commandcenter-studio';
const WS_URL = require('./comfy-address.cjs').WS_BASE + '/ws?clientId=' + encodeURIComponent(CLIENT_ID);
const RECONNECT_MS = 2500;

let ws = null;
let started = false;
let reconnectTimer = null;
const listeners = new Set();

const state = {
  active: false,
  phase: 'idle', // idle | queued | running | sampling | finishing
  step: null,
  max: null,
  pct: null,
  etaSec: null,
  promptId: null,
  updatedAt: null,
};

// Recent sampler steps, for a rolling ETA.
let stepSamples = [];
// A prompt can have more than one node that reports progress (e.g. a music
// model with its own step counter, then the KSampler's). Step scales differ
// per node, so the ETA accumulator must reset when the emitting node changes.
let progressNode = null;

function emit() {
  for (const l of listeners) {
    try { l(state); } catch { /* a broken subscriber must not take the stream down */ }
  }
}

function patch(p) {
  Object.assign(state, p, { updatedAt: Date.now() });
  emit();
}

function estimateEta(max, value) {
  const now = Date.now();
  stepSamples.push({ at: now, value });
  if (stepSamples.length > 24) stepSamples = stepSamples.slice(-24);
  if (stepSamples.length < 2 || max <= value) return null;
  const first = stepSamples[0];
  const last = stepSamples[stepSamples.length - 1];
  const dt = (last.at - first.at) / 1000;
  const dstep = last.value - first.value;
  if (dstep <= 0 || dt <= 0) return null;
  return Math.max(0, Math.round((max - value) * (dt / dstep)));
}

function handleMessage(msg) {
  if (!msg || !msg.type) return;
  const data = msg.data || {};
  switch (msg.type) {
    case 'executing': {
      const pid = data.prompt_id;
      if (!pid) return;
      if (data.node == null) {
        patch({ active: false, phase: 'finishing', promptId: pid, step: null, max: null, pct: null, etaSec: null });
        stepSamples = [];
        progressNode = null;
      } else {
        patch({ active: true, phase: 'running', promptId: pid, node: data.node, step: null, max: null, pct: null, etaSec: null });
        stepSamples = [];
        progressNode = null;
      }
      break;
    }
    case 'progress': {
      const pid = data.prompt_id;
      if (!pid) return;
      const value = Number(data.value);
      const max = Number(data.max);
      if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return;
      if (progressNode !== data.node) {
        // A different node started reporting — its step scale is unrelated to
        // the previous one, so drop the old samples before mixing scales.
        progressNode = data.node;
        stepSamples = [];
      }
      patch({
        active: true,
        phase: 'sampling',
        promptId: pid,
        node: data.node != null ? data.node : state.node,
        step: value,
        max,
        pct: Math.max(0, Math.min(100, Math.round((value / max) * 100))),
        etaSec: estimateEta(max, value),
      });
      break;
    }
    case 'execution_success': {
      if (data.prompt_id && data.prompt_id === state.promptId) {
        patch({ active: false, phase: 'finishing', step: null, max: null, pct: null, etaSec: null });
        stepSamples = [];
        progressNode = null;
      }
      break;
    }
    case 'execution_error': {
      if (data.prompt_id && data.prompt_id === state.promptId) {
        patch({ active: false, phase: 'idle', step: null, max: null, pct: null, etaSec: null });
        stepSamples = [];
        progressNode = null;
      }
      break;
    }
    default:
      break;
  }
}

function connect() {
  if (ws) return;
  let sock;
  try { sock = new WebSocket(WS_URL); } catch { scheduleReconnect(); return; }
  ws = sock;
  sock.on('open', () => { /* fresh connection; keep any in-flight state */ });
  sock.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    handleMessage(msg);
  });
  sock.on('close', () => { ws = null; scheduleReconnect(); });
  sock.on('error', () => { /* 'close' follows */ });
  sock.on('unexpected-response', (req, res) => { try { sock.terminate(); } catch { /* already gone */ } });
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, RECONNECT_MS);
}

function start() {
  if (started) return;
  started = true;
  connect();
}

/** Subscribe to live progress. `cb` is called immediately with the current
 *  state, then on every change. Returns an unsubscribe function. */
function subscribeProgress(cb) {
  if (typeof cb !== 'function') return () => {};
  listeners.add(cb);
  start();
  cb(state);
  return () => { listeners.delete(cb); };
}

function getProgress() { return state; }

module.exports = { subscribeProgress, getProgress };
