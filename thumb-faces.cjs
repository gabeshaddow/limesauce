'use strict';
// "Thumbnail: with your face": samples frames from a video with ffmpeg, scores every face in them with
// the face model in agent-apps/youtube_thumbnail_generator_with_AIs (InsightFace on the CPU, no ComfyUI,
// no GPU render, no API key), keeps the sharpest frontal frames (smiles first) and puts 1 to 3 words
// on the best one with the shared Pillow compositor (thumb-compose.py, same as thumb-service).
// Output: Downloads/Mission Control/Thumbnails/<date> <title>.png plus the top face frames next to it.
const { safeStem } = require('./safe-stem.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const REPO = path.join(require('./paths.cjs').AGENT_APPS, 'youtube_thumbnail_generator_with_AIs');
const FFMPEG = path.join(require('./paths.cjs').FFMPEG_DIR, 'ffmpeg.exe');
const SCORE_PY = [
  'import sys, json, os',
  'os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")',
  'sys.path.insert(0, os.getcwd())',
  'from pathlib import Path',
  'from face_extraction import analyze_frame',
  'out = []',
  'for f in json.loads(sys.stdin.read()):',
  '    faces = analyze_frame(Path(f))',
  '    best = max(faces, key=lambda x: x.quality_score) if faces else None',
  '    out.append({"frame": f, "faces": len(faces), "quality": round(best.quality_score, 4) if best else 0, "expression": best.expression if best else None, "bbox": [round(v) for v in best.bbox] if best else None})',
  'print("@@json " + json.dumps(out))',
].join('\n');

const run = (exe, args, opts = {}) => new Promise((resolve) => {
  const p = execFile(exe, args, { windowsHide: true, timeout: opts.timeoutMs || 300000, maxBuffer: 32 * 1024 * 1024, cwd: opts.cwd, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || ''), error: err ? String(err.message || err) : null }));
  if (opts.input != null) { p.stdin.end(opts.input); }
});
const slug = (s) => safeStem(s, 'thumbnail', 50);

/** Rank: frontal sharp faces first, a smile is worth 15% more, no face = out. */
function rankFrames(rows) {
  const w = (r) => r.quality * (r.expression === 'smiling' ? 1.15 : 1);
  return rows.filter((r) => r.faces > 0 && r.quality > 0).sort((a, b) => w(b) - w(a));
}
/** 1 to 3 calm words from a title (thumb-service scores more than 3 words down). */
function thumbWords(title) {
  const words = String(title || '').replace(/["'|:]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 3) return [words.join(' ')].filter(Boolean);
  return [words.slice(0, Math.ceil(Math.min(words.length, 6) / 2)).join(' '), words.slice(Math.ceil(Math.min(words.length, 6) / 2), 6).join(' ')];
}

function createFaceThumbs({ repo = REPO, ffmpeg = FFMPEG, python = require('./paths.cjs').resolvePython('pillow') || 'python', outRoot = path.join(os.homedir(), 'Downloads', require('./app-folder.cjs').APP_FOLDER, 'Thumbnails'), dataDir = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CommandCenter'), samples = 16, runImpl = run, now = () => Date.now() } = {}) {
  const venvPy = path.join(repo, '.venv', 'Scripts', 'python.exe');
  /** Face, sharpness and expression for each picture. */
  async function scoreFrames(files) {
    if (!fs.existsSync(venvPy)) return { ok: false, error: 'The face model venv is missing (agent-apps/youtube_thumbnail_generator_with_AIs/.venv).' };
    const sc = await runImpl(venvPy, ['-c', SCORE_PY], { cwd: repo, input: JSON.stringify(files), timeoutMs: 600000 });
    const line = (sc.out.split(/\r?\n/).find((l) => l.startsWith('@@json ')) || '').slice(7);
    return line ? { ok: true, rows: JSON.parse(line) } : { ok: false, error: 'Face model failed: ' + (sc.err || sc.error || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 300) };
  }
  async function faceFrames(video, { work } = {}) {
    if (!fs.existsSync(video)) return { ok: false, error: 'Video not found: ' + video };
    if (!fs.existsSync(venvPy)) return { ok: false, error: 'The face model venv is missing (agent-apps/youtube_thumbnail_generator_with_AIs/.venv).' };
    const dir = work || fs.mkdtempSync(path.join(os.tmpdir(), 'faces-'));
    // one frame every few seconds across the whole video, at its own size up to 1920 wide
    const probe = await runImpl(ffmpeg, ['-hide_banner', '-nostdin', '-i', video], { timeoutMs: 30000 });
    const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(probe.err + probe.out);
    const dur = m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 60;
    const fps = Math.max(0.02, samples / Math.max(dur, 1));
    const ex = await runImpl(ffmpeg, ['-y', '-hide_banner', '-nostdin', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps.toFixed(4)},scale='min(1920,iw)':-2`, '-frames:v', String(samples), path.join(dir, 'f%03d.png')], { timeoutMs: 180000 });
    if (!ex.ok) return { ok: false, error: 'ffmpeg could not read frames: ' + (ex.err || ex.error).split(/\r?\n/).slice(-2).join(' ') };
    const frames = fs.readdirSync(dir).filter((f) => /^f\d+\.png$/.test(f)).map((f) => path.join(dir, f));
    const sc = await scoreFrames(frames); if (!sc.ok) return sc;
    const rows = sc.rows;
    return { ok: true, frames: rows, ranked: rankFrames(rows), work: dir };
  }
  /** { video, title } -> { ok, file, faces: [top frames], best } */
  async function faceThumb({ video, title }) {
    const t = String(title || '').trim();
    if (!t) return { ok: false, error: 'Type the words for the thumbnail first.' };
    const t0 = now();
    const ff = await faceFrames(video);
    if (!ff.ok) return ff;
    if (!ff.ranked.length) return { ok: false, error: 'No clear face was found in this video. Try one where you face the camera.' };
    const day = new Date(t0).toISOString().slice(0, 10);
    const dir = path.join(outRoot, `${day} ${slug(t)}`);
    fs.mkdirSync(dir, { recursive: true });
    const top = ff.ranked.slice(0, 3).map((r, i) => { const f = path.join(dir, `face-${i + 1}.png`); fs.copyFileSync(r.frame, f); return { ...r, frame: f }; });
    const out = path.join(dir, 'thumbnail.png');
    const args = [path.join(__dirname, 'thumb-compose.py'), '--out', out, '--bg', top[0].frame, '--color', '#FFFFFF'];
    if (top[0].bbox) args.push('--face=' + top[0].bbox.join(','));
    // One or two words a line, so they stay big beside the face.
    for (const l of require('./thumb-service.cjs').titleLines(t)) args.push('--line=' + l);
    const comp = await runImpl(python, args, { timeoutMs: 120000 });
    if (!comp.ok || !fs.existsSync(out)) return { ok: false, error: 'Compositor failed: ' + (comp.err || comp.error || '').split(/\r?\n/).slice(-2).join(' ').slice(0, 300), faces: top };
    const rec = { at: new Date(t0).toISOString(), video, title: t, file: out, faces: top, scanned: ff.frames.length, withFace: ff.ranked.length, seconds: Math.round((now() - t0) / 1000) };
    try { const lf = path.join(dataDir, 'thumb-face-runs.json'); let log = []; try { log = JSON.parse(fs.readFileSync(lf, 'utf8')); } catch { /* new */ } log.push(rec); fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(lf, JSON.stringify(log.slice(-100), null, 1)); } catch { /* best effort */ }
    return { ok: true, ...rec };
  }
  return { faceFrames, scoreFrames, faceThumb };
}

module.exports = { createFaceThumbs, rankFrames, thumbWords, SCORE_PY };
