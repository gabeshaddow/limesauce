'use strict';
// Generic kinetic title card: a kicker, a title whose words rise in one by one, and an optional line under it.
// data: { title, kicker?, sub?, seconds? (default 3), width?, height?, bg?, ink?, accent?, image? (background file) }
const { page, esc, wordSpans, fitSize, hexA } = require('./_lib.cjs');

function build(d, ctx) {
  const W = d.width || 1920, H = d.height || 1080, sec = Math.max(1.5, Number(d.seconds) || 3);
  const bg = d.bg || '#08080d', ink = d.ink || '#f2f2f7', acc = d.accent || '#8b7cf6';
  const img = d.image ? ctx.asset(d.image) : null;
  const vertical = H > W;
  const size = fitSize(d.title, { max: vertical ? 132 : 150, min: 64, chars: 18 });
  const body = `
      <div id="tc" class="clip" data-start="0" data-duration="${sec}" data-track-index="0">
        <div class="bg">${img ? `<img id="tc-img" src="${img}" alt="" />` : ''}<div class="shade"></div></div>
        <div class="stack">
          ${d.kicker ? `<div id="tc-kicker" class="kicker">${esc(d.kicker)}</div>` : ''}
          <h1 id="tc-title" class="title">${wordSpans(d.title)}</h1>
          ${d.sub ? `<div id="tc-sub" class="sub">${esc(d.sub)}</div>` : ''}
          <div id="tc-bar" class="bar"></div>
        </div>
      </div>`;
  const css = `
      #root { background: ${bg}; color: ${ink}; font-family: "Inter", sans-serif; }
      .bg { position: absolute; inset: 0; overflow: hidden; }
      .bg img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .shade { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 45%, ${hexA(bg, 0.35)}, ${hexA(bg, 0.9)} 75%); }
      .stack { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: ${vertical ? 34 : 28}px; padding: 0 ${vertical ? 80 : 160}px; text-align: center; }
      .kicker { font-size: ${vertical ? 34 : 30}px; font-weight: 700; letter-spacing: .24em; text-transform: uppercase; color: ${acc}; }
      .title { margin: 0; font-size: ${size}px; line-height: 1.02; font-weight: 900; letter-spacing: -0.03em; }
      .title .w { display: inline-block; }
      .sub { font-size: ${vertical ? 40 : 36}px; font-weight: 500; color: ${hexA(ink, 0.75)}; }
      .bar { width: 160px; height: 8px; border-radius: 8px; background: ${acc}; }`;
  const script = `
      ${img ? `tl.fromTo("#tc-img", { scale: 1.12 }, { scale: 1.0, duration: ${sec}, ease: "none" }, 0);` : ''}
      ${d.kicker ? `tl.fromTo("#tc-kicker", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 0.1);` : ''}
      tl.fromTo("#tc-title .w", { opacity: 0, y: 70, scale: 0.92 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "back.out(1.6)", stagger: 0.09 }, 0.2);
      ${d.sub ? `tl.fromTo("#tc-sub", { opacity: 0 }, { opacity: 1, duration: 0.5 }, 0.75);` : ''}
      tl.fromTo("#tc-bar", { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power2.inOut" }, 0.55);
      tl.to("#tc .stack", { opacity: 0, duration: 0.35 }, ${sec - 0.4});`;
  return { width: W, height: H, fps: 30, duration: sec, html: page({ id: 'title-card', width: W, height: H, duration: sec, fontCss: ctx.font('inter'), css, body, script, title: d.title }) };
}

function sample() { return { title: 'How songs were made', kicker: 'Mission Control', sub: 'A local render', seconds: 3 }; }

module.exports = { id: 'title-card', build, sample };
