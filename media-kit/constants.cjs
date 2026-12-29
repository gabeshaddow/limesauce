// Shared constants for the ComfyUI and ffmpeg helpers in media-kit/ (moved out of the removed Fireplace
// one-shot, 2026-12-07). Defaults only; every caller can pass its own.
'use strict';

/** Default negative prompt for photographic stills (Editor B-roll and similar). */
const STILL_NEGATIVE = 'people, person, man, woman, child, hands, face, cat, dog, animal, pet, text, letters, words, watermark, logo, signature, caption, blurry, lowres, cartoon, illustration, painting, 3d render, deformed, television, tv, flat screen, monitor, picture frame';
/** Default negative prompt for locked-camera animation and loop repair. */
const ANIMATE_NEGATIVE = 'camera movement, pan, zoom, tilt, shake, people, person, cat, animal, text, logo, watermark, morphing, warping logs, flicker, strobe, fast fire, explosion, smoke, blur, jitter';
const SCENE_CROSSFADE_SEC = 1;
const LUFS_TARGET = -14;

/** First JSON object in a model reply (drops <think> blocks); null when there is none. */
function firstJson(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

module.exports = { STILL_NEGATIVE, ANIMATE_NEGATIVE, SCENE_CROSSFADE_SEC, LUFS_TARGET, firstJson };
