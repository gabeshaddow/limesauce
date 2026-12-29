// Writes the LimeSauce wordmark (brand/wordmark/). Run: node brand/build-wordmark.cjs
// Geist (SIL OFL 1.1) at weight 800 with tight tracking: "Lime" in lime, "Sauce" in ink. The Latin subset is
// embedded so the SVG looks the same on any machine; PNGs are rendered by rasterize.cjs.
const fs = require('node:fs');
const path = require('node:path');
const font = fs.readFileSync(path.join(__dirname, '..', 'renderer2', 'node_modules', '@fontsource-variable', 'geist', 'files', 'geist-latin-wght-normal.woff2')).toString('base64');
const OUT = path.join(__dirname, 'wordmark');
fs.mkdirSync(OUT, { recursive: true });
const variants = {
  'wordmark-on-dark': { lime: '#b4fe02', ink: '#f8faee' },
  'wordmark-on-light': { lime: '#437600', ink: '#141810' },
};
for (const [id, c] of Object.entries(variants)) {
  fs.writeFileSync(path.join(OUT, `${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 160" width="720" height="160">
  <style>@font-face { font-family: 'LS Geist'; font-weight: 100 900; src: url(data:font/woff2;base64,${font}) format('woff2'); }
  text { font-family: 'LS Geist', 'Geist', 'Inter', system-ui, sans-serif; font-weight: 800; font-size: 128px; letter-spacing: -4.5px; }</style>
  <text x="8" y="122"><tspan fill="${c.lime}">Lime</tspan><tspan fill="${c.ink}">Sauce</tspan></text>
</svg>
`);
}
console.log('wrote', Object.keys(variants).length, 'wordmarks to', OUT);
