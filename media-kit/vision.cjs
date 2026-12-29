'use strict';
// media-kit: questions for the local vision model and the verdicts read from its JSON answers.
const { firstJson } = require('./constants.cjs');

/** Vision verdict from the local VL model's JSON answer. `cue` = the scene's season cue (frost, rain, snow...):
 * when given, the answer must confirm it is actually visible. */
function visionVerdict(answer, { cue = '' } = {}) {
  const j = firstJson(answer) || {};
  const yes = (v) => v === true || /^(yes|true)$/i.test(String(v || '').trim());
  const reasons = [];
  if (yes(j.people)) reasons.push('a person is visible');
  if (yes(j.animals)) reasons.push('an animal is visible');
  if (yes(j.text)) reasons.push('text or a logo is visible');
  if (yes(j.screen) || yes(j.tv)) reasons.push('a TV, screen or monitor is visible' + (j.screen_where ? ` (${String(j.screen_where).slice(0, 80)})` : ''));
  if (yes(j.dark_rectangle)) reasons.push('a dark wall-mounted rectangle (looks like a TV or screen)');
  if (yes(j.framed_art_with_text)) reasons.push('a picture or sign with text');
  if (!yes(j.fireplace)) reasons.push('no real fireplace');
  if (j.logs !== undefined && !yes(j.logs)) reasons.push('no logs in the fire');
  const count = Number(j.fireplaces);
  if (Number.isFinite(count) && count > 1) reasons.push(`${count} fireplaces or stoves (the scene needs exactly one)`);
  if (yes(j.unlit_fireplace)) reasons.push('an extra unlit fireplace or stove');
  if (j.fire_is_focus !== undefined && !yes(j.fire_is_focus)) reasons.push('the fire is not the focus of the picture');
  // The owner's rule: a built-in wall fireplace (hearth, mantel or firebox), not a floor fire pit, and a fire big enough
  // to be the focal point. Only judged when the model answered the field (older answers lack them).
  const setting = String(j.fire_setting || '').toLowerCase();
  // A stove counts when it sits in a hearth or under a mantel (the 4B calls a stove in a stone alcove free-standing).
  if (/pit|bowl/.test(setting)) reasons.push('the fire is a floor fire pit or fire bowl, not a built-in wall fireplace');
  else if (/none/.test(setting) || (/free/.test(setting) && !yes(j.hearth_or_mantel))) reasons.push('no built-in wall fireplace (hearth, mantel or firebox)');
  if (j.hearth_or_mantel !== undefined && !yes(j.hearth_or_mantel)) reasons.push('no hearth, mantel or firebox around the fire');
  if (/small|tiny/.test(String(j.fire_size || '').toLowerCase())) reasons.push('the fire is too small to be the focal point');
  if (cue && j.season_cue_visible !== undefined && !yes(j.season_cue_visible)) reasons.push(`the season cue is not visible (${cue})`);
  if (cue && j.season_cue_visible === undefined) reasons.push('the vision model did not confirm the season cue');
  const rating = Math.max(0, Math.min(10, Number(j.rating) || 0));
  if (rating && rating < 5) reasons.push(`weak match to the brief (${rating}/10)`);
  return { pass: reasons.length === 0 && Object.keys(j).length > 0, rating, reasons: Object.keys(j).length ? reasons : ['the vision model gave no readable answer'], description: String(j.description || '').slice(0, 300), cueSeen: String(j.season_cue_seen || '').slice(0, 160), raw: String(answer || '').slice(0, 900) };
}
const VISION_QUESTION = 'Look at this image carefully. Reply with JSON only: {"description": one sentence, "people": true/false (any person, hand or face), "animals": true/false (any cat, dog or animal), "text": true/false (any readable text, letters, logo or watermark), "fireplace": true/false (a real fireplace with fire), "logs": true/false (burning wood logs visible), "fireplaces": number of fireplaces, wood stoves or fire openings in the image, "fire_is_focus": true/false (the burning fire is large, central and clearly the main subject), "rating": 1-10 (how well it matches: a cozy realistic room photo with a real wood-burning fireplace as the focus, calm, no clutter)}';
/** The stricter still check: explicit counts, screens, dark rectangles, and the scene's season cue. */
function visionQuestion({ cue = '', crop = 'full' } = {}) {
  const view = crop === 'full' ? 'This is the whole picture.' : 'This is a zoomed crop of the middle of the picture (the fireplace wall).';
  return `${view} Inspect it like a strict photo editor. Reply with JSON only, no other words:
{"description": one sentence,
"people": true/false (any person, hand, face or silhouette),
"animals": true/false (any cat, dog or other animal),
"text": true/false (any readable text, letters, numbers, logo, sign or watermark),
"screen": true/false (any television, TV, monitor, computer, tablet or screen anywhere, switched on or off),
"screen_where": where the screen is, or "",
"dark_rectangle": true/false (a flat dark or black rectangle on a wall or above the mantel, like a switched-off TV),
"framed_art_with_text": true/false (a picture, poster or sign that shows writing),
"fireplace": true/false (a real fireplace or wood stove with a burning fire),
"logs": true/false (burning wood logs are visible),
"fireplaces": count every fireplace, wood stove, fire opening or hearth in the image, lit or unlit,
"unlit_fireplace": true/false (any second fireplace, stove or hearth without fire),
"fire_is_focus": true/false (the burning fire is clearly the main subject),
"fire_setting": one of "wall fireplace" (a firebox built into a wall, with a hearth or mantel; a stove set inside one counts), "fire pit" (an open fire pit or fire bowl on the floor or a table), "free-standing stove" (a stove standing in the open room, away from any hearth), "none",
"hearth_or_mantel": true/false (a hearth, mantel or fireplace surround is visible around the fire),
"fire_size": one of "large", "medium", "small" (how much of the picture the fire and its firebox take; small = a tiny fire, far away or easy to miss),${cue ? `
"season_cue_visible": true/false (can you actually SEE ${cue}? answer false if you only guess it from the season or the light),
"season_cue_seen": what you see on or through the windows,` : ''}
"rating": 1-10 (a cozy realistic room photo with one real wood-burning fireplace as the focus, calm, no clutter)}`;
}

function lightQuestion({ blackout = true } = {}) {
  return `This is a zoomed crop around a small bright light in a living room.${blackout ? ' A black filled rectangle is hidden on purpose, ignore it.' : ''} Look at the object that holds the flame. Reply with JSON only, no other words:
{"description": one sentence,
"object": one of "candle", "candle holder", "hand lantern with a top ring or handle", "small wood stove", "fireplace", "lamp", "other",
"chimney_pipe": true/false (a metal pipe rises from the object into the wall or ceiling),
"what_burns": one of "candle wick", "wood logs", "light bulb", "cannot tell",
"people": true/false (any person, hand, face or silhouette),
"text": true/false (any readable text, letters, numbers, logo or watermark),
"screen": true/false (any television, monitor or screen)}`;
}
/** Red flags of a light crop: a second stove or fireplace (the scene needs exactly one), people, text, screens.
 * Measured with the 4B on the saved stills: asked 'light source', it calls the lantern-shaped stove of fo-mvdx9pxt
 * a lantern and a candle in a glass lantern a stove; asked what burns inside, it answers 'wood logs' for the stove
 * and 'candle wick' for the candles, so the burning material decides. */
function lightVerdict(answer) {
  const j = firstJson(answer) || {};
  const yes = (v) => v === true || /^(yes|true)$/i.test(String(v || '').trim());
  const obj = String(j.object || j.light_source || '').toLowerCase().slice(0, 60);
  const burns = String(j.what_burns || '').toLowerCase();
  const reasons = [];
  if (/wood|log/.test(burns) || /stove|fireplace|hearth/.test(obj) || yes(j.chimney_pipe)) reasons.push('a second fireplace or stove');
  if (yes(j.people)) reasons.push('a person is visible');
  if (yes(j.text)) reasons.push('text or a logo is visible');
  if (yes(j.screen)) reasons.push('a TV, screen or monitor is visible');
  const readable = Object.keys(j).length > 0;
  const lightSource = [obj, burns && burns !== 'cannot tell' ? 'burning ' + burns : ''].filter(Boolean).join(', ');
  return { pass: readable && reasons.length === 0, readable, lightSource, reasons, description: String(j.description || '').slice(0, 300), raw: String(answer || '').slice(0, 600) };
}

module.exports = { visionVerdict, VISION_QUESTION, visionQuestion, lightQuestion, lightVerdict };
