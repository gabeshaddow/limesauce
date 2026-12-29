'use strict';
// Is another ComfyUI on this PC making something right now?
//
// LimeSauce's engine has its own port (comfy-address.cjs), so its queue says nothing about Comfy Desktop or any
// other ComfyUI on the default port. They share the one graphics card with us. This only reads that program's
// queue: nothing is ever sent to it, and it is never started or stopped.
const { PORT } = require('./comfy-address.cjs');

const OTHER_PORT = 8188;
const lengthOf = (v) => (Array.isArray(v) ? v.length : 0);

/** { count, silent }: jobs the other ComfyUI is making or has waiting; silent = it is open but too busy to answer. */
async function outsideJobs({ fetchImpl = globalThis.fetch, ownPort = PORT, ms = 2000 } = {}) {
  if (ownPort === OTHER_PORT) return { count: 0, silent: false }; // our own engine sits there
  try {
    const q = await (await fetchImpl(`http://127.0.0.1:${OTHER_PORT}/queue`, { signal: AbortSignal.timeout(ms) })).json();
    return { count: lengthOf(q && q.queue_running) + lengthOf(q && q.queue_pending), silent: false };
  } catch (e) { return { count: 0, silent: !!e && (e.name === 'TimeoutError' || e.name === 'AbortError') }; }
}
/** True while the other ComfyUI makes something or has work waiting. */
const outsideBusy = async (o) => (await outsideJobs(o)).count > 0;

module.exports = { outsideJobs, outsideBusy, OTHER_PORT };
