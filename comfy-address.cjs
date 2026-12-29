'use strict';
// Where LimeSauce's own ComfyUI (the picture and video engine) lives.
//
// 8188 is every ComfyUI's default port, so Comfy Desktop, or any other ComfyUI on this PC, takes it first.
// That one has other models and add-ons, and LimeSauce used to mistake it for its own. LimeSauce's engine
// has its own port. CC_COMFY_PORT changes it (a second copy of the app, or tests).
const DEFAULT_PORT = 8288;
const HOST = '127.0.0.1';

function portFrom(value) {
  const n = Number(String(value == null ? '' : value).trim() || NaN);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PORT;
}

const PORT = portFrom(process.env.CC_COMFY_PORT);
const BASE = `http://${HOST}:${PORT}`;
const WS_BASE = `ws://${HOST}:${PORT}`;

/** Results saved before the port moved link to :8188. The files are the same install's, so our engine still serves them. */
const OLD_VIEW = 'http://127.0.0.1:8188/view?';
/** A url on our engine (an old saved result link is moved to it), or '' for anything else. */
function ownUrl(url) {
  const u = String(url || '');
  if (u.startsWith(BASE + '/')) return u;
  return u.startsWith(OLD_VIEW) ? BASE + '/view?' + u.slice(OLD_VIEW.length) : '';
}

module.exports = { HOST, PORT, BASE, WS_BASE, DEFAULT_PORT, portFrom, ownUrl };
