'use strict';
// Paths, small file helpers and the generation-record store shared by the model bridge.
const fs = require('node:fs');
const safeJson = require('../safe-json.cjs');
const path = require('node:path');
const P = require('../paths.cjs');
const ROOT = P.MODELS_ROOT;
const COMFY = P.COMFY_ROOT;
const PYTHON = P.COMFY_PYTHON;
const CACHE = path.join(ROOT, '_model_browser/cache.json');
function json(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
// Fixed media server port (falls back to the next free one, see createModelBridge).
const MEDIA_PORT = 37840;
const STUDIO_DIR = P.STUDIO_DIR;
const GENERATIONS = path.join(STUDIO_DIR, 'studio-generations.json');
// A history that cannot be read is never written over (safe-json.cjs). A record that could not be saved is said in the log.
function loadGenerations() { return safeJson.readJson(GENERATIONS, [], Array.isArray); }
function saveGenerations(list) { try { safeJson.writeJson(GENERATIONS, list, { space: 2 }); } catch (e) { console.error('[studio] history not saved: ' + e.message); } }
function findFfmpeg() {
  const base = P.HERMES_TOOLS;
  const candidates = [path.join(P.FFMPEG_DIR, 'ffmpeg.exe')]; // the one the app uses, a fetched one included
  try { for (const d of fs.readdirSync(base)) if (/^ffmpeg/i.test(d)) candidates.push(path.join(base, d, 'bin', 'ffmpeg.exe')); } catch {}
  candidates.push('ffmpeg');
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch {} }
  return 'ffmpeg';
}

module.exports = { ROOT, COMFY, PYTHON, CACHE, json, MEDIA_PORT, STUDIO_DIR, GENERATIONS, loadGenerations, saveGenerations, findFfmpeg };
