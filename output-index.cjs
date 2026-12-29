'use strict';
// Finds the file behind a saved result link (output-<hash of its path>). Results are looked for in ComfyUI's
// output folder and in the cleanup archives next to it (LimeSauce-archive-<date> on the same drive), where
// older results were moved: the link is made from the path a file had before the move. Read only.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const idFor = (p) => crypto.createHash('sha256').update(path.resolve(p).toLowerCase()).digest('hex').slice(0, 20);

/** Archive output folders for this ComfyUI, newest first. */
function archiveOutputs(comfyRoot) {
  const root = path.parse(path.resolve(comfyRoot)).root;
  const rel = path.relative(root, path.resolve(comfyRoot, 'output'));
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && /^LimeSauce-archive-/i.test(e.name)).map((e) => e.name).sort().reverse()
      .map((n) => path.join(root, n, rel)).filter((d) => fs.existsSync(d));
  } catch { return []; }
}

/** Map of '<hash><.ext>' -> { filename, subfolder, file }. A file still in the output folder always wins. */
function buildOutputIndex(comfyRoot, { archives = archiveOutputs(comfyRoot) } = {}) {
  const map = new Map();
  const base = path.resolve(comfyRoot, 'output');
  const scan = (from) => {
    const walk = (dir, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { if (depth < 2) walk(full, depth + 1); continue; }
        const rel = path.relative(from, dir);
        const key = idFor(path.join(base, rel, ent.name)) + path.extname(ent.name).toLowerCase();
        if (!map.has(key)) map.set(key, { filename: ent.name, subfolder: rel.split(path.sep).join('/'), file: full, archived: from !== base });
      }
    };
    walk(from, 0);
  };
  scan(base);
  for (const a of archives) scan(a);
  return map;
}

module.exports = { buildOutputIndex, archiveOutputs, idFor };
