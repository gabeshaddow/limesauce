'use strict';
// settings-core.cjs: the one read/write surface for the Control > Settings sheet (redesign slice 12).
// It does not invent a new store. It reads and writes the stores that already exist:
//   - model-preview-preference.json (preview-preference.cjs) beside the model preview cache;
//   - notify.json (notify-core.cjs) is edited through its own cc:notify bridge, only listed here;
//   - security.json (security.cjs) is reported as status only. No hash, salt or password ever leaves
//     the main process, and this module offers no password change or reset.
//   - Backup (settings-backup.cjs): save a backup, check a picked one, set it ready for the next start, or call that off.
// Appearance (theme, reduced motion, sounds) stays in the renderer's existing lib/theme.tsx store.
const fs = require('node:fs');
const path = require('node:path');
const pref = require('./preview-preference.cjs');

const PREVIEW_LEVELS = Object.freeze(Object.keys(pref.RANK));

function fileInfo(file) {
  try {
    const st = fs.lstatSync(file);
    return { file, exists: st.isFile() && !st.isSymbolicLink(), updatedAt: st.mtime.toISOString() };
  } catch { return { file, exists: false, updatedAt: null }; }
}

/**
 * @param {{ dataDir: string, previewDir: string, securityStatus?: () => { setupRequired: boolean, locked: boolean }, backup?: object }} o
 */
function createSettings({ dataDir, previewDir, securityStatus = null, backup = null }) {
  if (!dataDir || !previewDir) throw Error('createSettings needs dataDir and previewDir');
  // A backup that was just put back brings its preview choice along.
  const waiting = backup ? backup.previewWaiting() : null;
  if (PREVIEW_LEVELS.includes(waiting)) { try { pref.writePreference(previewDir, waiting); } catch (e) { console.error('[settings]', e.message); } }
  function security() {
    let s = null;
    try { s = securityStatus ? securityStatus() : null; } catch { s = null; }
    // Only the two booleans are forwarded; never the record itself.
    return s ? { known: true, setupRequired: !!s.setupRequired, locked: !!s.locked } : { known: false, setupRequired: null, locked: null };
  }
  function read() {
    const p = pref.readPreference(previewDir);
    return {
      ok: true,
      preview: { maxLevel: p.maxLevel, levels: [...PREVIEW_LEVELS], defaultLevel: pref.DEFAULT_LEVEL },
      security: security(),
      ...(backup ? { backup: { ...backup.status(), prefKeys: [...backup.prefKeys] } } : {}),
      stores: [
        { id: 'preview', label: 'Model preview preference', ...fileInfo(p.file) },
        { id: 'notify', label: 'Phone updates', ...fileInfo(path.join(dataDir, 'notify.json')) },
        { id: 'security', label: 'App password (status only)', ...fileInfo(path.join(dataDir, 'security.json')) },
      ],
    };
  }
  function setPreview(level) {
    if (!PREVIEW_LEVELS.includes(level)) return { ok: false, error: 'Only ' + PREVIEW_LEVELS.join(' or ') + ' can be saved.' };
    try { pref.writePreference(previewDir, level); } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
    // Read back from disk so the renderer shows what is actually persisted, not what it asked for.
    const back = read();
    if (back.preview.maxLevel !== level) return { ok: false, error: 'The preference did not read back as saved.', ...back };
    return back;
  }
  const saveBackup = (dest, prefs) => backup.save(dest, { prefs, preview: pref.readPreference(previewDir).maxLevel });
  return { read, setPreview, backup, saveBackup };
}

const OPS = ['read', 'setPreview', 'saveBackup', 'pickBackup', 'putBack', 'cancelBack'];

/** cc:settings. Reads are allowed while locked (no secrets in the reply); writes need the app unlocked. */
function registerSettingsIpc({ ipcMain, isLocked, lockedReply, settings, pickFolder = async () => null }) {
  ipcMain.handle('cc:settings', async (_e, op, arg) => {
    if (!OPS.includes(op)) return { ok: false, error: 'Unknown settings action.' };
    if (op === 'read') return settings.read();
    if (isLocked()) return lockedReply();
    if (op === 'setPreview') return settings.setPreview(arg);
    if (!settings.backup) return { ok: false, error: 'Backups are not ready in this window.' };
    try {
      if (op === 'putBack') return settings.backup.putBack({ prefs: arg });
      if (op === 'cancelBack') return settings.backup.cancelBack();
      const dir = await pickFolder(op === 'saveBackup' ? 'Pick where the backup goes' : 'Pick the backup folder');
      if (!dir) return { ok: false, cancelled: true };
      return op === 'saveBackup' ? await settings.saveBackup(dir, arg) : await settings.backup.check(dir);
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });
  return settings;
}

module.exports = { PREVIEW_LEVELS, OPS, createSettings, registerSettingsIpc };
