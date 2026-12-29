'use strict';
// The template document the tests exercise: the shipped config/templates.json (no bundled entries
// since ship pass stage 3) plus the entries that used to ship, kept as fixtures. The preset
// overlays read their preview id from the made-up personal file (own-models.cjs).
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const fixtures = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'task-templates.json'), 'utf8'));
const shippedDoc = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'templates.json'), 'utf8'));
const presets = () => require('./own-models.cjs').effects();

/** The four studio-preset overlays, each with its preset's own previewRecordId. */
function presetOverlays() {
  const byId = new Map(presets().map(p => [p.id, p]));
  return fixtures().presetOverlays.map(t => {
    if (!t.preview || !t.preview.fromPreset) return t;
    const p = byId.get(t.extends.slice('preset:'.length));
    if (!p || !p.previewRecordId) throw new Error(`${t.extends}: the preset has no previewRecordId`);
    return { ...t, preview: { recordId: p.previewRecordId } };
  });
}

/** Preset overlays first (the order the shipped file had), then the shipped entries, then the task fixtures. */
function fullDocument() {
  const doc = shippedDoc();
  return { ...doc, templates: [...presetOverlays(), ...doc.templates, ...fixtures().templates] };
}

module.exports = { fixtures, shippedDoc, presetOverlays, fullDocument };
