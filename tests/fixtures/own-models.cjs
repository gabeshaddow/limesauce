'use strict';
// A made-up personal model-presets.json (the optional file in the app's data folder), laid over the shipped
// files the way the app does it. Tests that need community models use these and never a real one.
const path = require('node:path');
const presets = require('../../model-presets.cjs');
const { fitEffects, loadPresetsFile } = require('../../studio-cards.cjs');

const FILE = path.join(__dirname, 'sample-own-models.json');
const CONFIG = path.join(__dirname, '..', '..', 'config');
const mine = () => presets.cleanPersonal(presets.load(FILE)).doc;
/** config/model-presets.json with the made-up models on top. */
const mergedDoc = () => presets.mergePersonal(presets.load(presets.DEFAULT_FILE), mine());
/** config/studio-presets.json with the made-up add-ons picked for the effects that name one. */
const effects = (catalog = [], engineFor = () => null) => fitEffects(loadPresetsFile(path.join(CONFIG, 'studio-presets.json')), catalog, engineFor, mine().effects);

module.exports = { FILE, mine, mergedDoc, effects };
