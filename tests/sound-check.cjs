'use strict';
// Can this file be heard? Measures it with the app's ffmpeg. A module (measure) and a command:
//   node tests/sound-check.cjs FILE...      one line per file, exit 1 when any of them is not audible
const path = require('node:path');
const P = require('../paths.cjs');
const { run } = require('../clips-post.cjs');

// The limits: the quietest real effect measured was -24.4 LUFS, digital silence reads -70.
async function measure(file) {
  const r = await run(path.join(P.FFMPEG_DIR, 'ffmpeg.exe'), ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true:framelog=quiet,volumedetect,silencedetect=n=-50dB:d=0.5', '-f', 'null', '-'], { timeoutMs: 300000 });
  const n = (re) => { const m = r.err.match(re); return m ? Number(m[1]) : null; };
  const o = {
    ok: r.code === 0,
    lufs: n(/Integrated loudness:\s*\n\s*I:\s+(-?[\d.]+)\s*LUFS/), peakDb: n(/True peak:\s*\n\s*Peak:\s+(-?[\d.]+)\s*dBFS/),
    meanDb: n(/mean_volume: (-?[\d.]+) dB/), maxDb: n(/max_volume: (-?[\d.]+) dB/),
    silentSec: Math.round([...r.err.matchAll(/silence_duration: ([\d.]+)/g)].reduce((a, m) => a + Number(m[1]), 0) * 100) / 100,
  };
  o.audible = o.ok && o.maxDb != null && o.maxDb > -20 && o.lufs != null && o.lufs > -35;
  o.quiet = o.audible && o.lufs < -28; // a note, not a failure
  return o;
}
module.exports = { measure };

if (require.main === module) (async () => {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: node tests/sound-check.cjs FILE...'); process.exit(2); }
  let bad = 0;
  for (const f of files) { const m = await measure(f); if (!m.audible) bad++; console.log(m.audible ? 'AUDIBLE' : 'NOT AUDIBLE', path.basename(f), JSON.stringify(m)); }
  process.exit(bad ? 1 : 0);
})();
