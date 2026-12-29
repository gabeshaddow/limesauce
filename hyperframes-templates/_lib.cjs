'use strict';
// Shared helpers for the Hyperframes templates (not a template itself: ids with '_' are rejected by the loader).
// Every page is a standalone composition: root #root with data-composition-id, one paused GSAP timeline at
// window.__timelines[id], GSAP vendored at vendor/gsap.min.js, fonts embedded from local files.

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const r2 = (n) => Math.round(Number(n) * 100) / 100;

/** page({ id, width, height, duration, fps, fontCss, css, body, script }) -> html */
function page({ id = 'main', width, height, duration, fps = 30, fontCss = '', css = '', body = '', script = '', title = 'LimeSauce render' }) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${width}, height=${height}" />
    <title>${esc(title)}</title>
    <script src="vendor/gsap.min.js"></script>
    <style>
      ${fontCss}
      html, body { margin: 0; padding: 0; background: #000; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; }
      .clip { position: absolute; inset: 0; }
      ${css}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${esc(id)}" data-start="0" data-width="${width}" data-height="${height}" data-duration="${r2(duration)}" data-fps="${fps}">
${body}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
${script}
      window.__timelines["${esc(id)}"] = tl;
    </script>
  </body>
</html>
`;
}

/** Split a string into word spans (for staggered kinetic text). */
function wordSpans(text, cls = 'w') { return String(text || '').split(/\s+/).filter(Boolean).map((w) => `<span class="${cls}">${esc(w)}</span>`).join(' '); }

/** Fit a font size to a line budget: longer text gets smaller, clamped. */
function fitSize(text, { max, min, chars }) { const n = String(text || '').length; return Math.round(Math.max(min, Math.min(max, max * Math.sqrt(chars / Math.max(chars, n))))); }

/** Hex colour helpers (no invented palettes: callers pass the colours). */
function hexA(hex, a) { const h = String(hex || '#ffffff').replace('#', ''); const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6); return '#' + full + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0'); }

module.exports = { esc, r2, page, wordSpans, fitSize, hexA };
