// Files the app's own pages save (a picture, a video, a song) go straight to the downloads folder, without a
// save window, and the page hears when each file is really there. Pages shown inside the app are left alone.
const fs = require('node:fs');
const path = require('node:path');

const OURS = /^(blob:file:|data:|https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/)/i;

/** A path in `dir` nobody uses yet: "a.png", then "a (1).png". `taken` holds paths still being written. */
function freePath(dir, name, taken = new Set(), exists = fs.existsSync) {
  const clean = path.basename(String(name || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'file';
  const ending = path.extname(clean), stem = clean.slice(0, clean.length - ending.length);
  for (let n = 0; ; n += 1) {
    const full = path.join(dir, n ? `${stem} (${n})${ending}` : clean);
    if (!taken.has(full.toLowerCase()) && !exists(full)) return full;
  }
}

/** `page`: the window's webContents. `folder()`: where files go. `tell`: told { url, ok, name } when a file is done. */
function attach(page, folder, tell, makeDir = (dir) => fs.mkdirSync(dir, { recursive: true })) {
  const taken = new Set();
  page.session.on('will-download', (_event, item, from) => {
    const url = item.getURL();
    if (from !== page || !OURS.test(url)) return;
    let full;
    try {
      const dir = folder();
      makeDir(dir);
      full = freePath(dir, item.getFilename(), taken);
    } catch { return; } // no such folder: the save window opens, as before
    taken.add(full.toLowerCase());
    item.setSavePath(full);
    item.once('done', (_done, state) => {
      taken.delete(full.toLowerCase());
      tell({ url, ok: state === 'completed', name: path.basename(full) });
    });
  });
}

module.exports = { attach, freePath };
