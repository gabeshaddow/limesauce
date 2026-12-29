'use strict';
// Clips made by the older link maker: what the page still needs of it (cc:clipsjobs:*) and the caption styles
// the Editor and the caption window offer (cc:viralstyles:list). New clips are made by clipper.cjs.

/** IPC wiring kept out of main.js. Every handler is security-gated. */
function registerClipsJobsIpc({ ipcMain, shell, isLocked, lockedReply, clipsJobs }) {
  const gate = (fn) => async (_e, ...a) => { if (isLocked()) return lockedReply(); try { return await fn(...a); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } };
  ipcMain.handle('cc:clipsjobs:list', gate(() => ({ ok: true, jobs: clipsJobs.list() })));
  ipcMain.handle('cc:clipsjobs:reveal', gate((id, clipIndex) => {
    const loc = clipsJobs.locate(String(id), clipIndex == null ? null : Number(clipIndex));
    if (!loc) return { ok: false, error: 'The files for this job are not on disk.' };
    if (loc.file) shell.showItemInFolder(loc.file); else shell.openPath(loc.dir);
    return { ok: true };
  }));
  if (clipsJobs.styles) ipcMain.handle('cc:viralstyles:list', gate(() => ({ ok: true, styles: clipsJobs.styles.list(), accounts: clipsJobs.styles.accounts() })));
  return clipsJobs.resume();
}

module.exports = { registerClipsJobsIpc };
