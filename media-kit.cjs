// Shared ComfyUI and ffmpeg toolkit: the ComfyUI client and process runner, workflow builders
// (stills, vision, Wan, VACE loop repair, RIFE), ffmpeg argument builders, loop seam measurement and
// the fire-region mask Perfect Loop uses. Used by the Editor, Upscaler, Perfect Loop, Style copy,
// Character reel, Video tune and the Prompt Enhancer. These pieces were born in the Fireplace one-shot,
// which was removed on 2026-12-07; they live here now so nothing depends on it.
'use strict';
const { runProc, createComfyClient } = require('./media-kit/clients.cjs');
const { COMFY_CLIENT_ID, WAN22_FILES, WF, rifeNode, checkWorkflow, loopEngines } = require('./media-kit/comfy-workflows.cjs');
const { FROZEN_LADDER, pickFloorEncode, encodeWithFloor, loopReadyChain, A, parseLoudnormJson, parseSilences } = require('./media-kit/ffmpeg-args.cjs');
const { seamScore, bestLoopWindow, EXTRA_SEAM_MAX, measureSeam, seamForAudit } = require('./media-kit/seam.cjs');
const { FIRE_LEVELS, extraFlames, fireMask, secondaryLightBoxes, MIN_FIRE_SHARE, fireFocus } = require('./media-kit/fire-mask.cjs');
const { visionVerdict, VISION_QUESTION, visionQuestion, lightQuestion, lightVerdict } = require('./media-kit/vision.cjs');
const C = require('./media-kit/constants.cjs');

module.exports = {
  runProc, createComfyClient,
  COMFY_CLIENT_ID, WAN22_FILES, WF, rifeNode, checkWorkflow, loopEngines,
  FROZEN_LADDER, pickFloorEncode, encodeWithFloor, loopReadyChain, A, parseLoudnormJson, parseSilences,
  seamScore, bestLoopWindow, EXTRA_SEAM_MAX, measureSeam, seamForAudit,
  FIRE_LEVELS, extraFlames, fireMask, secondaryLightBoxes, MIN_FIRE_SHARE, fireFocus,
  visionVerdict, VISION_QUESTION, visionQuestion, lightQuestion, lightVerdict,
  ...C,
};
