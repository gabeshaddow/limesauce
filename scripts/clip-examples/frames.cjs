'use strict';
// Runs inside Electron with no visible window: draws a scene from art.js frame by frame and pipes it to ffmpeg.
//   electron frames.cjs job.json      job = { fontsDir, ffmpeg, scenes: [{ js, w, h, fps, seconds, out, still? }] }
// js is a line of drawing code that gets (A, c, W, H, t, P); P = scene.data. The picture comes from the
// processor (no graphics card), so the same job gives the same files anywhere.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const job = JSON.parse(fs.readFileSync(process.argv[process.argv.length - 1], 'utf8'));
app.disableHardwareAcceleration();
app.setPath('userData', path.join(path.dirname(job.scenes[0].out), 'electron-profile'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, webSecurity: false } });
  await win.loadFile(path.join(__dirname, 'blank.html'));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  await run(fs.readFileSync(path.join(__dirname, 'art.js'), 'utf8') + ';1');
  if (job.script) await run(fs.readFileSync(job.script, 'utf8') + ';1');
  for (const [family, file] of job.fonts || []) await run(`new FontFace(${JSON.stringify(family)}, 'url("file:///${path.join(job.fontsDir, file).replace(/\\/g, '/')}")').load().then(f => { document.fonts.add(f); return 1 })`);
  for (const s of job.scenes) {
    const n = Math.round(s.seconds * s.fps);
    await run(`window.cv = new OffscreenCanvas(${s.w}, ${s.h}); window.cx = cv.getContext('2d', { willReadFrequently: true }); window.P = ${JSON.stringify(s.data || {})}; window.draw = (A, c, W, H, t, P) => { ${s.js} }; window.rgba = (i) => { cx.setTransform(1,0,0,1,0,0); cx.globalAlpha = 1; draw(ART, cx, ${s.w}, ${s.h}, i / ${s.fps}, P); return Buffer.from(cx.getImageData(0, 0, ${s.w}, ${s.h}).data.buffer) }; 1`);
    const args = s.still ? ['-frames:v', '1', '-q:v', '2', s.out] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', s.out];
    // The page writes the raw frames straight into ffmpeg, so they never cross between processes.
    const code = await run(`new Promise((done, bad) => { (async () => {
      const p = require('node:child_process').spawn(${JSON.stringify(job.ffmpeg)}, ['-hide_banner','-y','-v','error','-f','rawvideo','-pix_fmt','rgba','-s','${s.w}x${s.h}','-r','${s.fps}','-i','pipe:0'].concat(${JSON.stringify(args)}), { windowsHide: true });
      let err = ''; p.stderr.on('data', d => err += d); p.on('close', c => done(c ? c + ' ' + err : 0)); p.on('error', bad);
      for (let i = 0; i < ${s.still ? 1 : n}; i++) { if (!p.stdin.write(rgba(${s.still ? Math.round((s.at || 0) * s.fps) : 'i'}))) await new Promise(r => p.stdin.once('drain', r)) }
      p.stdin.end() })().catch(bad) })`).catch((e) => String(e));
    console.log((code ? 'FAILED ' + code + ' ' : 'ok ') + s.out);
    if (code) process.exitCode = 1;
  }
  app.quit();
});
void spawn;
