'use strict';
// The local photoreal image model for a plain still. The owner's own list comes first (`stills` in their model-presets.json,
// see model-presets.cjs), then general rules: a realistic SD or SDXL model is fastest, then any Krea 2 model.
const PHOTO = /realis|realvis|photo|juggernaut/i;
/** SD and SDXL files carry their own text encoder and VAE. A file named after another kind of model does not. */
const OTHER_KIND = /krea|anima|minimax|h3|wan|ltx|qwen|yue|flux|moss|z[-_ ]?image|hunyuan|sheetsage|ace[-_ ]?step/i;
const ownList = () => require('./model-presets.cjs').load().stills || [];
const baseName = (n) => String(n || '').split(/[\\/]/).pop();

/** The model the chat's pictures use, from the catalog, or null. */
function pickStillModel(catalog, order = ownList()) {
  const list = (catalog || []).filter(m => m && m.id && m.compatible !== false && (!m.modelFamily || m.modelFamily === 'image') && (!m.action || m.action === 'generate'));
  for (const file of order) { const m = list.find(x => x.name === file); if (m) return m; }
  const fam = (m) => (m.preset && m.preset.family) || require('./model-presets.cjs').familyOf(m.name, m.base);
  return list.find(m => ['sd15', 'sdxl'].includes(fam(m)) && ((m.preset && m.preset.style === 'photo') || PHOTO.test(`${m.name} ${m.title || ''}`)))
    || list.find(m => fam(m) === 'krea2') || null;
}
/** The same choice from ComfyUI's own checkpoint list (file names), or null. */
function pickStillFile(names, order = ownList()) {
  const list = (names || []).filter(Boolean).map(String);
  for (const file of order) { const n = list.find(x => baseName(x) === file); if (n && !OTHER_KIND.test(baseName(n))) return n; }
  return list.find(n => PHOTO.test(baseName(n)) && !OTHER_KIND.test(baseName(n))) || null;
}
module.exports = { pickStillModel, pickStillFile };
