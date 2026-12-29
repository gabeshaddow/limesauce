'use strict';
// Clips extras for one account: an intro sting before the clip, a lower third over its first seconds, and an
// outro card after it, in one Hyperframes render over the finished clip (its own sound kept).
// data: { width, height, clip, clipSeconds, account: { name, handle, cta, accent, ink, bg }, intro, lowerThird,
//         outro, variant: 'bold' | 'clean' }
const { page, esc, fitSize, hexA, r2 } = require('./_lib.cjs');

const STING = 1.4, OUTRO = 2.6;

function build(d, ctx) {
  const W = d.width || 1080, H = d.height || 1920, k = Math.min(W, H) / 1080;
  const px = (n) => Math.round(n * k);
  const a = d.account || {};
  const acc = a.accent || '#FFD23F', ink = a.ink || '#FFFFFF', bg = a.bg || '#0B0B12';
  const bold = d.variant !== 'clean';
  const clipSec = r2(Math.max(1, Number(d.clipSeconds) || 10));
  const s0 = d.intro ? STING : 0;
  const total = r2(s0 + clipSec + (d.outro ? OUTRO : 0));
  const clip = d.clip ? ctx.asset(d.clip, 'clip.mp4') : null;
  const handle = a.handle ? '@' + String(a.handle).replace(/^@/, '') : '';
  let body = '', js = '';
  if (clip) body += `
      <video id="cx-clip" class="cx-video" src="${clip}" data-start="${s0}" data-duration="${clipSec}" data-track-index="0" data-has-audio="true" playsinline></video>`;
  if (d.intro) {
    const size = fitSize(a.name, { max: px(bold ? 150 : 120), min: px(70), chars: 10 });
    body += `
      <div id="cx-sting" class="clip" data-start="0" data-duration="${r2(STING + 0.25)}" data-track-index="2">
        <div id="cx-sting-bg" class="sting-bg"></div>
        <div id="cx-sting-bar" class="sting-bar"></div>
        <div class="sting-txt"><div id="cx-sting-name" class="sting-name" style="font-size:${size}px">${esc(a.name || '')}</div>${handle ? `<div id="cx-sting-h" class="sting-h">${esc(handle)}</div>` : ''}</div>
      </div>`;
    js += bold
      ? `tl.fromTo("#cx-sting-bar", { scaleX: 0 }, { scaleX: 1, duration: 0.35, ease: "power3.out" }, 0);
      tl.fromTo("#cx-sting-name", { opacity: 0, scale: 1.4 }, { opacity: 1, scale: 1, duration: 0.4, ease: "back.out(1.8)" }, 0.12);\n`
      : `tl.fromTo("#cx-sting-bar", { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power2.inOut" }, 0);
      tl.fromTo("#cx-sting-name", { opacity: 0, y: ${px(30)} }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 0.15);\n`;
    if (handle) js += `tl.fromTo("#cx-sting-h", { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0.45);\n`;
    js += `tl.to("#cx-sting .sting-txt, #cx-sting-bar", { opacity: 0, duration: 0.2 }, ${r2(STING - 0.15)});
      tl.to("#cx-sting-bg", { opacity: 0, duration: 0.3, ease: "power2.in" }, ${r2(STING - 0.05)});\n`;
  }
  if (d.lowerThird && clipSec > 3) {
    const st = r2(s0 + 0.8), du = r2(Math.min(4.2, clipSec - 1.2));
    body += `
      <div id="cx-lt" class="clip" data-start="${st}" data-duration="${du}" data-track-index="3">
        <div id="cx-lt-box" class="lt"><span id="cx-lt-bar" class="lt-bar"></span><div class="lt-txt"><div class="lt-name">${esc(a.name || '')}</div>${handle ? `<div class="lt-h">${esc(handle)}</div>` : ''}</div></div>
      </div>`;
    js += `tl.fromTo("#cx-lt-bar", { scaleY: 0 }, { scaleY: 1, duration: 0.3, ease: "power3.out" }, ${st});
      tl.fromTo("#cx-lt-box .lt-txt", { opacity: 0, x: ${px(-40)} }, { opacity: 1, x: 0, duration: 0.4, ease: "power3.out" }, ${r2(st + 0.1)});
      tl.to("#cx-lt-box", { opacity: 0, x: ${px(-30)}, duration: 0.3, ease: "power2.in" }, ${r2(st + du - 0.35)});\n`;
  }
  if (d.outro) {
    const st = r2(s0 + clipSec);
    body += `
      <div id="cx-out" class="clip" data-start="${st}" data-duration="${OUTRO}" data-track-index="4">
        <div class="out-bg"></div>
        <div class="out-txt">
          <div id="cx-out-name" class="out-name">${esc(a.name || '')}</div>
          ${handle ? `<div id="cx-out-h" class="out-h">${esc(handle)}</div>` : ''}
          ${a.cta ? `<div id="cx-out-cta" class="out-cta">${esc(a.cta)}</div>` : ''}
        </div>
      </div>`;
    js += `tl.fromTo("#cx-out .out-bg", { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${st});
      tl.fromTo("#cx-out-name", { opacity: 0, y: ${px(30)} }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, ${r2(st + 0.15)});
      ${handle ? `tl.fromTo("#cx-out-h", { opacity: 0 }, { opacity: 1, duration: 0.35 }, ${r2(st + 0.4)});` : ''}
      ${a.cta ? `tl.fromTo("#cx-out-cta", { opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1, duration: 0.4, ease: "back.out(1.6)" }, ${r2(st + 0.6)});` : ''}\n`;
  }
  const css = `
      #root { background: ${bg}; color: ${ink}; font-family: "Inter", sans-serif; }
      .cx-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .sting-bg { position: absolute; inset: 0; background: ${bg}; }
      .sting-bar { position: absolute; left: 0; right: 0; top: 50%; height: ${px(bold ? 300 : 8)}px; margin-top: ${px(bold ? -150 : 110)}px; background: ${acc}; transform-origin: 0 50%; }
      .sting-txt { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: ${px(18)}px; text-align: center; padding: 0 ${px(60)}px; }
      .sting-name { font-weight: 900; letter-spacing: -0.02em; line-height: 1; text-transform: uppercase; color: ${bold ? bg : ink}; }
      .sting-h { font-size: ${px(40)}px; font-weight: 700; color: ${bold ? ink : acc}; ${bold ? `position: absolute; top: calc(50% + ${px(180)}px);` : ''} }
      .lt { position: absolute; left: ${px(56)}px; top: ${Math.round(H * 0.72)}px; display: flex; align-items: stretch; gap: ${px(16)}px; padding: ${px(16)}px ${px(26)}px ${px(16)}px ${px(16)}px; border-radius: ${px(16)}px; background: ${hexA(bg, 0.82)}; }
      .lt-bar { display: block; width: ${px(10)}px; border-radius: ${px(5)}px; background: ${acc}; transform-origin: 50% 0; }
      .lt-name { font-size: ${px(40)}px; font-weight: 900; line-height: 1.05; text-transform: uppercase; }
      .lt-h { font-size: ${px(30)}px; font-weight: 600; color: ${acc}; margin-top: ${px(4)}px; }
      .out-bg { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 45%, ${hexA(acc, 0.22)}, ${bg} 70%); }
      .out-txt { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: ${px(22)}px; text-align: center; padding: 0 ${px(70)}px; }
      .out-name { font-size: ${fitSize(a.name, { max: px(112), min: px(64), chars: 12 })}px; font-weight: 900; text-transform: uppercase; letter-spacing: -0.02em; line-height: 1; }
      .out-h { font-size: ${px(46)}px; font-weight: 700; color: ${acc}; }
      .out-cta { margin-top: ${px(18)}px; padding: ${px(20)}px ${px(40)}px; border-radius: 999px; background: ${acc}; color: ${bg}; font-size: ${px(40)}px; font-weight: 900; }`;
  return { width: W, height: H, fps: 30, duration: total, html: page({ id: 'clip-extras', width: W, height: H, duration: total, fontCss: ctx.font('inter'), css, body, script: js, title: `${a.name || ''} clip extras` }) };
}

function sample() { return { width: 1080, height: 1920, clipSeconds: 6, account: { name: 'Your Name', handle: 'yourname', cta: 'Follow for the next one', accent: '#FFD23F' }, intro: true, lowerThird: true, outro: true }; }

module.exports = { id: 'clip-extras', build, sample, STING, OUTRO };
