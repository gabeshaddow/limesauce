// Renders brand SVG/HTML to PNG (and ICO) with the Electron already in this repo, no extra packages.
// Run: npx electron brand/rasterize.cjs <jobs.json>
// jobs.json: [{ "src": "logo/x.svg" | "x.html", "w": 512, "h": 512, "outs": [{ "file": "png/x-16.png", "w": 16, "h": 16 }], "ico": "x.ico" }]
// Offscreen + transparent keeps the alpha channel. Small sizes are downsampled from the big render ("best").
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { icoFrom } = require('./ico.cjs');

const BRAND = __dirname;
const jobsFile = path.resolve(process.argv.find((a) => a.endsWith('.json')) || path.join(BRAND, 'jobs.json'));
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
app.disableHardwareAcceleration();

async function render(job) {
  const src = path.resolve(BRAND, job.src);
  let page = src;
  if (src.endsWith('.svg')) {
    page = path.join(BRAND, '.tmp-' + path.basename(src) + '.html');
    const svg = fs.readFileSync(src, 'utf8').replace(/<svg([^>]*?)width="\d+" height="\d+"/, '<svg$1width="' + job.w + '" height="' + job.h + '"');
    fs.writeFileSync(page, '<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">' + svg.replace(/<svg /, '<svg style="display:block" ') + '</body></html>');
  }
  const win = new BrowserWindow({ width: job.w, height: job.h, show: false, frame: false, transparent: true, backgroundColor: '#00000000', useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setFrameRate(30);
  await win.loadFile(page);
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
  await new Promise((r) => setTimeout(r, job.wait || 500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: job.w, height: job.h });
  win.destroy();
  if (page !== src) fs.rmSync(page, { force: true });
  const ico = [];
  for (const o of job.outs || []) {
    const sized = img.getSize().width === o.w && img.getSize().height === o.h ? img : img.resize({ width: o.w, height: o.h, quality: 'best' });
    const buf = sized.toPNG();
    const file = path.resolve(BRAND, o.file); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf);
    if (o.ico) ico.push({ size: o.w, buf });
  }
  if (job.ico && ico.length) { const f = path.resolve(BRAND, job.ico); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, icoFrom(ico.sort((a, b) => a.size - b.size))); }
  return (job.outs || []).length;
}

app.whenReady().then(async () => {
  let n = 0;
  for (const j of jobs) { try { n += await render(j); } catch (e) { console.error('failed', j.src, e.message); process.exitCode = 1; } }
  console.log(JSON.stringify({ wrote: n, jobs: jobs.length }));
  app.quit();
});
app.on('window-all-closed', () => {});
void nativeImage;
