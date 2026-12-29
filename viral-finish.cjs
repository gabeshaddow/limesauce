'use strict';
// Endings and finish. Endings: loop-friendly (last frame dissolves into the first, line ends on a full
// sentence), a CTA card, or a hard cut on the last word. Finish: looks per preset (clean, warm, gritty),
// sharpen and denoise, 9:16 framing around the face, platform export settings.

const r3 = (x) => Math.round(x * 1000) / 1000;

/** Where the clip should end (output time) for the ending type. words: output-timed. */
function endPoint(words, duration, type = 'hard', { tail = 0.25, minKeep = 0.6 } = {}) {
  const ws = words || [];
  if (!ws.length) return duration;
  if (type === 'loop') {
    // end on the last full sentence so the last line flows into the first
    for (let i = ws.length - 1; i >= 0; i--) if (/[.?!]["']?$/.test(ws[i].w) && ws[i].e >= duration * minKeep) return r3(Math.min(duration, ws[i].e + tail));
  }
  return r3(Math.min(duration, ws[ws.length - 1].e + tail));
}

/** Loop dissolve: overlay the opening still over the last `seconds` (input index of the still). */
function loopFilter(vIn, stillInput, end, { seconds = 0.35, W = 1080, H = 1920 } = {}) {
  const st = Math.max(0, r3(end - seconds));
  return {
    lines: [`[${stillInput}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},format=rgba,fade=t=in:st=${st}:d=${seconds}:alpha=1[loopst]`, `${vIn}[loopst]overlay=0:0:shortest=1[vloop]`],
    out: '[vloop]',
  };
}

/** CTA card as an ASS event (drawn with the captions file). */
function ctaAss(text, end, { seconds = 1.8, H = 1920 } = {}) {
  if (!text) return '';
  const a = Math.max(0, end - seconds);
  const f = (t) => { const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`; };
  return `Dialogue: 2,${f(a)},${f(end)},Hook,,0,0,${Math.round(H * 0.42)},,{\\fad(150,0)}${String(text).replace(/[{}\\]/g, '').toUpperCase()}`;
}

/**
 * A colour look from a few plain choices. contrast, colour (saturation) and mid (gamma) work around 1; warm runs from -1
 * (blue) to 1 (orange) on the middle tones and shade does the same for the dark parts; pink adds red and blue
 * together; lift raises black and lowers white by that share, like a faded print; grain is ffmpeg noise strength;
 * edge darkens the corners (0 to 1). One step of warm or shade moves a colour channel by a tenth at most, so skin stays
 * skin.
 */
function grade({ contrast = 1, colour = 1, mid = 1, warm = 0, shade = 0, pink = 0, lift = 0, grain = 0, edge = 0 }) {
  const f = [`eq=contrast=${contrast}:saturation=${colour}:gamma=${mid}`];
  const b = { rs: shade / 10, bs: -shade / 10, rm: warm / 10 + pink / 12, gm: -pink / 24, bm: -warm / 10 + pink / 16 };
  const tone = Object.entries(b).map(([k, v]) => [k, r3(v)]).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`);
  if (tone.length) f.push('colorbalance=' + tone.join(':'));
  if (lift) f.push(`curves=all='0/${r3(lift)} 1/${r3(1 - lift / 2)}'`);
  if (grain) f.push(`noise=alls=${grain}:allf=t`);
  if (edge) f.push(`vignette=angle=${r3(0.35 + 0.45 * edge)}`);
  return f.join(',');
}

const LOOKS = {
  none: null,
  clean: 'eq=contrast=1.04:saturation=1.06',
  warm: 'colorbalance=rs=0.05:gs=0.01:bs=-0.05:rm=0.03:bm=-0.03,eq=contrast=1.05:saturation=1.1',
  gritty: 'eq=contrast=1.2:saturation=0.8:gamma=0.95,noise=alls=9:allf=t,vignette=PI/5',
  cool: 'colorbalance=bs=0.05:rs=-0.03,eq=contrast=1.05:saturation=0.95',
  'film': grade({ contrast: 1.07, colour: 0.88, mid: 0.98, warm: 0.2, shade: -0.25 }), // orange faces, slightly blue shadows
  'old-photo': grade({ contrast: 0.97, colour: 0.65, warm: 0.5, shade: 0.3, lift: 0.05, grain: 5, edge: 0.5 }),
  'mono': 'format=gray,format=yuv420p,' + grade({ contrast: 1.14 }), // real grey: eq with no colour leaves a faint green tint
  'tape': 'rgbashift=rh=2:bh=-2:edge=smear,' + grade({ contrast: 1.05, colour: 1.2, mid: 1.06, grain: 10, edge: 0.2 }), // colours that miss each other by two pixels, like a worn tape
  'brown': grade({ contrast: 1.08, colour: 0.7, mid: 0.93, warm: 0.45, shade: 0.35, edge: 0.45 }),
  'golden': grade({ contrast: 1.03, colour: 1.14, mid: 1.04, warm: 0.65 }),
  'party-cam': grade({ contrast: 1.22, colour: 1.12, mid: 1.05, warm: 0.3, shade: 0.4, grain: 8, edge: 0.7 }), // a flash close by: bright middle, dark corners
  'haze': grade({ contrast: 0.9, colour: 1.1, mid: 1.08, warm: 0.15, lift: 0.07 }),
  'dusk': grade({ contrast: 1.05, colour: 1.05, mid: 0.93, pink: 0.35, shade: -0.55 }),
  'rough': grade({ contrast: 1.3, colour: 0.6, mid: 0.94, grain: 12, edge: 0.8 }),
  'washed': grade({ contrast: 0.92, colour: 0.6, mid: 1.05, lift: 0.12 }),
  'blue-gold': grade({ contrast: 1.06, colour: 1.12, warm: 0.6, shade: -0.6 }),
  'rose': grade({ contrast: 0.98, colour: 1.02, mid: 1.07, pink: 0.8 }),
  'bright-pink': grade({ contrast: 1.08, colour: 1.35, pink: 0.7, shade: 0.2 }),
  'bloom': grade({ contrast: 0.93, colour: 1.06, mid: 1.14, warm: 0.25, lift: 0.04 }),
  'home-movie': grade({ contrast: 1.01, colour: 0.8, mid: 1.03, warm: 0.35, lift: 0.06, grain: 6 }),
  'frost': grade({ contrast: 0.97, colour: 0.85, mid: 1.09, warm: -0.45, shade: -0.3 }),
  'slate': grade({ contrast: 0.99, colour: 0.6, mid: 1.02, warm: -0.35, shade: -0.35 }),
  'midnight': grade({ contrast: 1.13, colour: 0.82, mid: 0.9, warm: -0.4, shade: -0.7, edge: 0.4 }),
};

// Names saved styles and settings may still hold for these looks. They keep working.
const OLD_LOOK_NAMES = { cinematic: 'film', vintage: 'old-photo', bw: 'mono', vhs: 'tape', espresso: 'brown', valencia: 'golden', disposable: 'party-cam', dreamglow: 'haze', twilight: 'dusk', deepgrunge: 'rough', faded: 'washed', tealorange: 'blue-gold', pinkmist: 'rose', neonpink: 'bright-pink', softglow: 'bloom', retrofilm: 'home-movie', coolmist: 'frost', mutedblue: 'slate', deepblue: 'midnight' };
/** The ffmpeg filters of a look, by its name or an older name; null for none or an unknown one. */
const lookFilter = (id) => { const k = Object.hasOwn(OLD_LOOK_NAMES, id) ? OLD_LOOK_NAMES[id] : id; return (Object.hasOwn(LOOKS, k) && LOOKS[k]) || null; };
/**
 * Extra grain, 0 to 30, as ffmpeg noise strength 1 to 18. The low half is stretched, because that is where a small
 * step shows; past 18 the noise eats the bitrate that faces need at our 12 to 20 Mb/s export.
 */
const grainStrength = (n) => { const k = Math.max(0, Math.min(30, Number(n) || 0)) / 30; return k > 0 ? Math.max(1, Math.round(18 * k ** 1.4)) : 0; };

/** Frame the source into W x H (cover, centred on cx) + look + sharpen/denoise. */
function frameFilter({ srcW, srcH, W = 1080, H = 1920, cx = 0.5, fps = 30, look = 'clean', sharpen = true, denoise = false, slowmo = 1, content = null, cxPath = null, ease = 0.3, grain = 0 } = {}) {
  const f = [];
  if (content && content.w > 16 && content.h > 16) { f.push(`crop=${content.w}:${content.h}:${content.x}:${content.y}`); srcW = content.w; srcH = content.h; }
  if (denoise) f.push('hqdn3d=1.5:1.5:6:6');
  const k = Math.max(W / srcW, H / srcH);
  const sw = Math.round(srcW * k / 2) * 2, sh = Math.round(srcH * k / 2) * 2;
  f.push(`scale=${sw}:${sh}:flags=lanczos`);
  // speaker tracking (viral-speakers): a time-varying crop x in output seconds, eased between speakers
  const xExpr = cxPath && cxPath.length ? require('./viral-speakers.cjs').cropXExpr(cxPath, sw, W, { ease }) : null;
  f.push(`crop=${W}:${H}:${xExpr && !/^\d+$/.test(xExpr) ? `'${xExpr}'` : xExpr || Math.round(Math.max(0, Math.min(sw - W, sw * cx - W / 2)))}:${Math.round((sh - H) / 2)}`);
  if (slowmo && slowmo !== 1) f.push(`setpts=${(1 / slowmo).toFixed(3)}*PTS`);
  f.push(`fps=${fps}`, 'setsar=1');
  if (lookFilter(look)) f.push(lookFilter(look));
  const g = grainStrength(grain); // on top of the look's own
  if (g > 0) f.push(`noise=alls=${g}:allf=t`);
  if (sharpen) f.push('unsharp=5:5:0.55:5:5:0');
  return f.join(',');
}

/** Encoder arguments: high bitrate to avoid banding on gradients. */
function exportArgs({ encoder = 'x264', fps = 30, crf = 17 } = {}) {
  const g = String(fps * 2);
  return encoder === 'nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p6', '-rc', 'vbr', '-cq', String(crf + 2), '-b:v', '12M', '-maxrate', '20M', '-bufsize', '24M', '-g', g, '-pix_fmt', 'yuv420p', '-profile:v', 'high']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-maxrate', '20M', '-bufsize', '24M', '-g', g, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-tune', 'film'];
}

module.exports = { endPoint, loopFilter, ctaAss, frameFilter, exportArgs, LOOKS, OLD_LOOK_NAMES, lookFilter, grainStrength };
