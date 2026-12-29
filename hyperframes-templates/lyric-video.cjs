'use strict';
// Lyric video / music promo (9:16 or 16:9): artist + title card, lyric lines timed to Whisper word timestamps
// (each word lights up on its own timestamp), a beat-synced background pulse and bar meter from the librosa beat
// grid (stronger on downbeats), a corner lockup, and an 'Out now' end card. Instrumental tracks (no words) get
// the title card, the lockup and the beat visuals only.
// data: { width, height, audio, mediaStart, duration, artist, title, lines:[{s,e,words:[{w,s,e}]}], beats:[t],
//         downbeats:[t], tempo, accent?, bg?, ink?, image?, label? }  (all times relative to the clip start)
const { page, esc, fitSize, hexA, r2 } = require('./_lib.cjs');

function prng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 10000) / 10000; }; }

function build(d, ctx) {
  const W = d.width || 1080, H = d.height || 1920, vertical = H > W;
  const dur = r2(Math.max(4, Number(d.duration) || 20));
  const acc = d.accent || '#ff7a59', bg = d.bg || '#0a0a12', ink = d.ink || '#f6f3ee';
  const audio = d.audio ? ctx.asset(d.audio, 'music' + require('node:path').extname(d.audio)) : null;
  const img = d.image ? ctx.asset(d.image) : null;
  const beats = (d.beats || []).filter((t) => t >= 0 && t < dur);
  const down = new Set((d.downbeats || []).map((t) => r2(t)));
  const lines = (d.lines || []).filter((l) => l.s < dur && l.e > 0);
  const titleEnd = 2.6;
  const outroAt = r2(dur - 2.4);
  const lastWord = lines.length ? Math.max(...lines.map((l) => l.e)) : 0;
  const fullOutro = lastWord < outroAt - 0.1;
  const NB = vertical ? 24 : 40;
  const rnd = prng(beats.length * 7919 + Math.round(dur * 100));
  const lyricSize = (txt) => fitSize(txt, vertical ? { max: 92, min: 54, chars: 22 } : { max: 84, min: 52, chars: 34 });
  const titleSize = fitSize(d.title, vertical ? { max: 150, min: 76, chars: 12 } : { max: 150, min: 80, chars: 16 });
  let body = `
      <div id="lv-bg" class="clip" data-start="0" data-duration="${dur}" data-track-index="0">
        ${img ? `<img id="lv-img" class="lv-img" src="${img}" alt="" />` : ''}
        <div id="lv-orb" class="orb"></div>
        <div id="lv-orb2" class="orb orb2"></div>
        <div id="lv-flash" class="flash"></div>
        <div class="grain"></div>
        <div class="meter">${Array.from({ length: NB }, (_, i) => `<span id="lv-b${i}" class="mb"></span>`).join('')}</div>
      </div>
      <div id="lv-title" class="clip" data-start="0" data-duration="${titleEnd}" data-track-index="1">
        <div class="tcard">
          <div id="lv-artist" class="artist">${esc(d.artist || '')}</div>
          <h1 id="lv-ttl" class="ttl" style="font-size:${titleSize}px">${esc(d.title || '')}</h1>
          <div id="lv-tline" class="tline"></div>
          ${d.label ? `<div id="lv-label" class="label">${esc(d.label)}</div>` : ''}
        </div>
      </div>
      <div id="lv-lock" class="clip" data-start="${r2(titleEnd - 0.2)}" data-duration="${r2(dur - titleEnd + 0.2)}" data-track-index="2">
        <div id="lv-lockin" class="lock"><span class="ldot"></span><span class="lart">${esc(d.artist || '')}</span><span class="lsep"></span><span class="lttl">${esc(d.title || '')}</span></div>
      </div>`;
  let js = '';
  // title card
  js += `tl.fromTo("#lv-artist", { opacity: 0, letterSpacing: "0.6em" }, { opacity: 1, letterSpacing: "0.32em", duration: 0.9, ease: "power3.out" }, 0.1);\n`;
  js += `tl.fromTo("#lv-ttl", { opacity: 0, y: 40, scale: 0.94 }, { opacity: 1, y: 0, scale: 1, duration: 0.7, ease: "power3.out" }, 0.35);\n`;
  js += `tl.fromTo("#lv-tline", { scaleX: 0 }, { scaleX: 1, duration: 0.8, ease: "power2.inOut" }, 0.6);\n`;
  if (d.label) js += `tl.fromTo("#lv-label", { opacity: 0 }, { opacity: 1, duration: 0.5 }, 0.9);\n`;
  js += `tl.to("#lv-title .tcard", { opacity: 0, y: -30, duration: 0.35, ease: "power2.in" }, ${r2(titleEnd - 0.4)});\n`;
  js += `tl.fromTo("#lv-lockin", { opacity: 0, x: -20 }, { opacity: 1, x: 0, duration: 0.5, ease: "power2.out" }, ${r2(titleEnd - 0.1)});\n`;
  if (img) js += `tl.fromTo("#lv-img", { scale: 1.12 }, { scale: 1.0, duration: ${dur}, ease: "none" }, 0);\n`;
  js += `tl.fromTo("#lv-orb", { xPercent: -8, yPercent: -4 }, { xPercent: 8, yPercent: 6, duration: ${dur}, ease: "sine.inOut" }, 0);\n`;
  js += `tl.fromTo("#lv-orb2", { xPercent: 10, yPercent: 6 }, { xPercent: -6, yPercent: -8, duration: ${dur}, ease: "sine.inOut" }, 0);\n`;
  // beat grid: pulse + meter (downbeats stronger)
  const gap = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0.5;
  beats.forEach((t, k) => {
    const strong = down.has(r2(t));
    const decay = r2(Math.max(0.18, Math.min(0.6, gap * 0.9)));
    js += `tl.fromTo("#lv-orb", { scale: ${strong ? 1.12 : 1.05} }, { scale: 1, duration: ${decay}, ease: "power2.out", immediateRender: false }, ${r2(t)});\n`;
    if (strong) js += `tl.fromTo("#lv-flash", { opacity: 0.22 }, { opacity: 0, duration: ${decay}, ease: "power2.out", immediateRender: false }, ${r2(t)});\n`;
    const hs = Array.from({ length: NB }, (_, i) => { const centre = 1 - Math.abs(i - (NB - 1) / 2) / (NB / 2); return r2((strong ? 0.55 : 0.3) + rnd() * 0.45 * (0.5 + centre)); });
    js += `tl.fromTo("#lv-bg .mb", { scaleY: (i) => ${JSON.stringify(hs)}[i] }, { scaleY: 0.08, duration: ${decay}, ease: "power2.out", immediateRender: false }, ${r2(t)});\n`;
    if (k === 0) js += `tl.set(".mb", { scaleY: 0.08 }, 0);\n`;
  });
  // lyric lines
  lines.forEach((l, i) => {
    const id = 'lv-l' + i;
    const next = lines[i + 1];
    const s0 = r2(Math.max(0, l.s - 0.18));
    const e0 = r2(Math.min(dur, next ? Math.min(next.s - 0.05, l.e + 0.6) : l.e + 0.8));
    if (e0 - s0 < 0.2) return;
    const txt = l.words.map((w) => w.w).join(' ');
    body += `
      <div id="${id}" class="clip lyric" data-start="${s0}" data-duration="${r2(e0 - s0)}" data-track-index="${10 + (i % 2)}">
        <p id="${id}-p" class="line" style="font-size:${lyricSize(txt)}px">${l.words.map((w, k) => `<span id="${id}-w${k}" class="lw">${esc(w.w)}</span>`).join(' ')}</p>
      </div>`;
    js += `tl.fromTo("#${id}-p", { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.22, ease: "power2.out" }, ${s0});\n`;
    l.words.forEach((w, k) => {
      js += `tl.fromTo("#${id}-w${k}", { opacity: 0.32, color: "${ink}" }, { opacity: 1, color: "${acc}", duration: 0.12, ease: "none", immediateRender: false }, ${r2(Math.max(s0, w.s))});\n`;
      js += `tl.to("#${id}-w${k}", { color: "${ink}", duration: 0.3, ease: "none" }, ${r2(Math.max(s0 + 0.1, w.e))});\n`;
    });
    js += `tl.to("#${id}-p", { opacity: 0, y: -18, duration: 0.2, ease: "power2.in" }, ${r2(Math.max(s0 + 0.25, e0 - 0.2))});\n`;
  });
  // end card
  body += `
      <div id="lv-end" class="clip" data-start="${outroAt}" data-duration="${r2(dur - outroAt)}" data-track-index="3">
        <div class="${fullOutro ? 'ecard' : 'echip'}"><div id="lv-now" class="now">Out now</div>${fullOutro ? `<div class="eart">${esc(d.artist || '')}</div><div class="ettl">${esc(d.title || '')}</div>` : ''}</div>
      </div>`;
  js += `tl.fromTo("#lv-end > div", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, ${r2(outroAt + 0.05)});\n`;
  if (fullOutro) js += `tl.to("#lv-lockin", { opacity: 0, duration: 0.3 }, ${outroAt});\n`;
  if (audio) body += `\n      <audio id="music" src="${audio}" data-start="0" data-duration="${dur}" data-media-start="${r2(d.mediaStart || 0)}" data-track-index="90" data-volume="1" data-automation='{"version":1,"lanes":[{"target":"volume","points":[{"t":0,"v":0},{"t":0.6,"v":1},{"t":${r2(dur - 1.4)},"v":1},{"t":${dur},"v":0}]}]}'></audio>`;
  const css = `
      #root { background: ${bg}; color: ${ink}; font-family: "Inter", sans-serif; }
      #lv-bg { overflow: hidden; background: radial-gradient(ellipse at 50% 120%, ${hexA(acc, 0.18)}, ${bg} 60%); }
      .lv-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: .38; }
      .orb { position: absolute; left: ${vertical ? -10 : 18}%; top: ${vertical ? 16 : -10}%; width: ${vertical ? 120 : 64}%; aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, ${hexA(acc, 0.55)}, ${hexA(acc, 0)} 65%); }
      .orb2 { left: ${vertical ? 20 : 48}%; top: ${vertical ? 48 : 30}%; width: ${vertical ? 90 : 50}%; background: radial-gradient(circle, ${hexA(ink, 0.12)}, ${hexA(ink, 0)} 65%); }
      .flash { position: absolute; inset: 0; background: ${acc}; opacity: 0; mix-blend-mode: screen; }
      .grain { position: absolute; inset: 0; background: linear-gradient(180deg, ${hexA(bg, 0.2)}, ${hexA(bg, 0.75)}); }
      .meter { position: absolute; left: ${vertical ? 80 : 160}px; right: ${vertical ? 80 : 160}px; bottom: ${vertical ? 230 : 90}px; height: ${vertical ? 150 : 110}px; display: flex; align-items: flex-end; gap: ${vertical ? 10 : 12}px; }
      .mb { display: block; flex: 1; height: 100%; border-radius: 6px; background: linear-gradient(180deg, ${acc}, ${hexA(acc, 0.25)}); transform-origin: 50% 100%; }
      .tcard { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 28px; padding: 0 ${vertical ? 70 : 180}px; text-align: center; }
      .artist { font-size: ${vertical ? 40 : 36}px; font-weight: 800; text-transform: uppercase; color: ${acc}; }
      .ttl { margin: 0; font-weight: 900; line-height: 1.0; letter-spacing: -0.035em; }
      .tline { width: 200px; height: 6px; border-radius: 3px; background: ${acc}; }
      .label { font-size: ${vertical ? 30 : 26}px; font-weight: 600; letter-spacing: .18em; text-transform: uppercase; color: ${hexA(ink, 0.65)}; }
      .lock { position: absolute; left: ${vertical ? 64 : 80}px; top: ${vertical ? 120 : 64}px; display: flex; align-items: center; gap: 16px; font-size: ${vertical ? 30 : 26}px; }
      .ldot { display: block; width: 14px; height: 14px; border-radius: 50%; background: ${acc}; }
      .lart { font-weight: 800; letter-spacing: .16em; text-transform: uppercase; }
      .lsep { display: block; width: 26px; height: 2px; background: ${hexA(ink, 0.5)}; }
      .lttl { font-weight: 500; color: ${hexA(ink, 0.8)}; }
      .lyric { display: flex; align-items: center; justify-content: center; }
      .line { margin: 0; position: absolute; left: ${vertical ? 70 : 200}px; right: ${vertical ? 70 : 200}px; top: ${vertical ? 40 : 38}%; text-align: center; font-weight: 800; line-height: 1.12; letter-spacing: -0.015em; text-shadow: 0 6px 30px rgba(0,0,0,.5); }
      .lw { display: inline-block; }
      .ecard { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; text-align: center; padding: 0 80px; }
      .echip { position: absolute; right: ${vertical ? 64 : 80}px; top: ${vertical ? 112 : 56}px; }
      .now { display: inline-block; padding: 14px 26px; border-radius: 999px; background: ${acc}; color: ${bg}; font-size: ${vertical ? 34 : 28}px; font-weight: 900; letter-spacing: .14em; text-transform: uppercase; }
      .eart { font-size: ${vertical ? 44 : 38}px; font-weight: 800; letter-spacing: .24em; text-transform: uppercase; color: ${acc}; }
      .ettl { font-size: ${vertical ? 96 : 104}px; font-weight: 900; letter-spacing: -0.03em; line-height: 1; }`;
  return { width: W, height: H, fps: 30, duration: dur, html: page({ id: 'lyric-video', width: W, height: H, duration: dur, fontCss: ctx.font('inter'), css, body, script: js, title: `${d.artist || ''} - ${d.title || ''}` }) };
}

function sample() {
  const beats = Array.from({ length: 12 }, (_, i) => r2(0.4 + i * 0.5));
  return { width: 1080, height: 1920, duration: 6, artist: 'Artist Name', title: 'Night Lights', beats, downbeats: beats.filter((_, i) => i % 4 === 0), lines: [{ s: 2.8, e: 4.2, words: [{ w: 'Every', s: 2.8, e: 3.1 }, { w: 'night', s: 3.1, e: 3.5 }, { w: 'we', s: 3.6, e: 3.8 }, { w: 'glow', s: 3.8, e: 4.2 }] }] };
}

module.exports = { id: 'lyric-video', build, sample };
