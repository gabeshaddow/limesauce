'use strict';
// A PC without a graphics card ComfyUI can use. ComfyUI quits there unless it is told to use the processor, so
// comfy-start.cjs asks its own Python first. On the processor a small picture model works, slowly. Video and the big
// picture models would run for hours or fill the memory, so they are refused before the wait starts.
const { execFile } = require('node:child_process');

const ASK = "import torch; x = getattr(torch, 'xpu', None); print('card' if torch.cuda.is_available() or (x is not None and x.is_available()) else 'processor')";
const hasNvidia = (run = execFile) => new Promise((res) => run('nvidia-smi', ['-L'], { windowsHide: true, timeout: 8000 }, (e, out) => res(!e && /GPU \d+:/.test(String(out)))));
/** True only when ComfyUI's Python says there is no card it can use. No clear answer: start it the normal way. */
async function processorOnly({ python, run = execFile, failed = false } = {}) {
  if (!failed && await hasNvidia(run)) return false; // failed: ComfyUI quit, so a card is there that it cannot use, or something else is wrong
  return new Promise((res) => run(python, ['-s', '-c', ASK], { windowsHide: true, timeout: 90000 }, (e, out) => res(!e && /^processor\s*$/m.test(String(out)))));
}
/** Does the running engine work on the processor? From what it reports about itself (/system_stats). */
const onProcessor = (stats) => { const d = (stats && stats.devices) || []; return d.length > 0 && d.every((x) => x && x.type === 'cpu'); };

/** The same question to the running engine. It can be slow to answer while it works, so it is asked again, and the last answer counts. */
let last = false;
async function engineOnProcessor({ see = (o) => require('../comfy-start.cjs').look(o), tries = 4 } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await see({ ms: 5000 });
    if (r.state === 'ours') { last = onProcessor(r.stats); break; }
    if (r.state !== 'busy') break;
  }
  return last;
}

const NO_SOUND = 'Songs and sound effects need an NVIDIA graphics card, and this PC has none that works.';
const NO_VIDEO = 'Videos need an NVIDIA graphics card, and this PC has none that works. Pictures work here with a small model, slowly.';
const TOO_BIG = 'This model needs an NVIDIA graphics card, and this PC has none that works. Pick an SD 1.5 model: it runs here, slowly.';
/** Why this cannot run on the processor, or '' when it can. */
const slowBlocker = ({ video = false, edit = false, loader = '' }) => (video ? NO_VIDEO : edit || loader !== 'CheckpointLoaderSimple' ? TOO_BIG : '');
module.exports = { processorOnly, onProcessor, engineOnProcessor, slowBlocker, NO_VIDEO, NO_SOUND, TOO_BIG };
