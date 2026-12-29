'use strict';
// Clips studio settings: the full set of free, local knobs, their defaults, validation,
// and how they map to OpenShorts (/api/process fields, per-clip finishing calls) and to the
// LimeSauce ffmpeg post-step. Pure module, unit-tested in tests/clips-settings.test.cjs.

const LAYOUTS = ['auto', 'face', 'blur', 'split', 'screencast', 'speaker_cut', 'panel'];
const ASPECTS = ['9:16', '1:1', '4:5', '16:9'];
const TONES = ['any', 'funny', 'emotional', 'educational', 'inspiring', 'hype', 'music', 'calm', 'controversial', 'story'];
const CAPTION_PRESETS = ['default', 'hormozi', 'pill', 'lime', 'oneword', 'clean'];
const CAPTION_FONTS = ['Anton', 'Montserrat ExtraBold', 'Impact', 'Verdana', 'Arial'];
const CAPTION_POSITIONS = ['top', 'middle', 'bottom'];
// Caption effect options (2026-10-19). Looks come from viral-finish.cjs so the list never drifts.
// Short font names from viral-captions.cjs, then the older names saved settings may hold.
const FX_FONTS = ['', ...Object.keys(require('./viral-captions.cjs').FONTS), 'brat', 'serif', 'script'];
const FX_BUILDS = ['off', 'word', 'line', 'showall'];
const FX_ANIMS = ['off', 'fade', 'blur', 'scale', 'upscale', 'downscale'];
// Effects that run while a word is on screen (2026-10-19). ripple/distort are accepted and ignored by the
// renderer (libass cannot do per-frame turbulence); they stay in the list so presets parse.
const FX_SUSTAINS = ['off', 'flicker', 'fontcycle', 'float', 'sinuous', 'ripple', 'distort'];
const VIRAL_LOOKS = ['LOOKS', 'OLD_LOOK_NAMES'].flatMap((k) => Object.keys(require('./viral-finish.cjs')[k]));
const HOOK_STYLES = ['pill', 'classic', 'dark', 'yellow', 'red', 'outline', 'outline_yellow'];
const HOOK_POSITIONS = ['auto', 'top', 'center', 'bottom'];
const HOOK_SIZES = ['S', 'M', 'L'];
const HOOK_FONTS = ['style', 'montserrat', 'anton', 'serif'];
const LOGO_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const RESOLUTIONS = ['1080', '720'];
const QUALITIES = ['high', 'balanced', 'small'];
const ENCODERS = ['auto', 'nvenc', 'x264'];
const LANG_RE = /^[a-z]{2,3}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const DEFAULTS = Object.freeze({
  // Moments
  clips: 6, minSeconds: 15, maxSeconds: 60, focus: '', tone: 'any', language: 'auto', skipIntro: false,
  // Framing
  aspect: '9:16', layout: 'auto', punchIn: false, punchZoom: 1.12, smoothness: 3,
  // Captions
  captions: true, captionPreset: 'default', captionCustom: false, font: 'Anton', fontSize: 44,
  textColor: '#FFFFFF', highlightColor: '#FFE500', captionPosition: 'bottom', wordsPerLine: 0, uppercase: true,
  profanityFilter: false,
  // Hook
  hook: true, hookStyle: 'pill', hookPosition: 'auto', hookSize: 'M', hookFont: 'style', hookSeconds: 5, hookText: '',
  // Audio and polish
  normalizeAudio: true, trimSilence: false, silenceGap: 0.6, removeFillers: false,
  musicPath: '', musicVolume: 0.12, logoPath: '', logoCorner: 'top-right', logoSize: 0.16, logoOpacity: 0.85,
  outroText: '', outroSeconds: 2, outroColor: '#0B0B12', thumbnails: false,
  // Output
  resolution: '1080', quality: 'high', encoder: 'auto', naming: '{rank} ({score}) {title}',
  // Viral edit style (config/viral-styles) applied after the polish step; '' = off
  viralStyle: '',
  // Caption effects (2026-10-19): overrides applied on top of the viral edit style's captions and finish.
  // '' / 0 / 'off' / 100 = keep the style's own value.
  fxFont: '', fxGlow: 0, fxGlowColor: '', fxShadowColor: '', fxLetterSpacing: 0,
  fxScaleX: 100, fxScaleY: 100, fxOpacity: 100, fxOffsetY: 0,
  fxBuild: 'off', fxAnimIn: 'off', fxAnimOut: 'off', fxAnimMs: 160, // about five frames at 30 a second: seen as a move, over before the word is read
  fxSoften: 0, fxGooey: 0,
  // More caption effects (2026-10-19). Same '' / 0 / 'off' / 100 = keep-the-style rule.
  fxShadowX: 0, fxShadowY: 0, fxGlowOpacity: 100, fxItalics: false,
  fxLineWords: 0, fxWrapWidth: 0, fxEcho: 0, fxEchoColor: '', fxSustain: 'off', fxSustainIntensity: 50,
  fxStretch: false, fxInvert: false,
  viralLook: '', viralGrain: 0,
  // Clips extras (Hyperframes, clips-extras.cjs): per-account intro sting, lower third, outro card; '' = off
  extrasAccount: '', extrasIntro: true, extrasLowerThird: true, extrasOutro: true, extrasVariant: 'bold',
});

const clamp = (v, lo, hi, fb) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb; };
const pick = (v, list, fb) => (list.includes(v) ? v : fb);
const bool = (v, fb) => (typeof v === 'boolean' ? v : fb);
const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const hex = (v, fb) => (HEX_RE.test(String(v || '')) ? String(v).toUpperCase() : fb);
const filePath = (v) => { const s = String(v || '').trim(); return s && s.length < 400 && !/[\0\n]/.test(s) ? s.replace(/\\/g, '/') : ''; };

/** Every setting, validated. Unknown keys dropped; bad values fall back to the default. */
function normalizeSettings(s = {}) {
  const d = DEFAULTS;
  const o = { ...d };
  o.clips = Math.round(clamp(s.clips, 1, 15, d.clips));
  let mn = Math.round(clamp(s.minSeconds, 5, 175, d.minSeconds));
  let mx = Math.round(clamp(s.maxSeconds, 10, 180, d.maxSeconds));
  if (mx < mn + 5) mx = Math.min(180, mn + 5);
  if (mx < mn + 5) mn = mx - 5;
  o.minSeconds = mn; o.maxSeconds = mx;
  o.focus = text(s.focus, 300);
  o.tone = pick(s.tone, TONES, d.tone);
  const lang = String(s.language || '').toLowerCase();
  o.language = LANG_RE.test(lang) ? lang : 'auto';
  o.skipIntro = bool(s.skipIntro, d.skipIntro);

  o.aspect = pick(s.aspect, ASPECTS, d.aspect);
  o.layout = pick(s.layout, LAYOUTS, d.layout);
  o.punchIn = bool(s.punchIn, d.punchIn);
  o.punchZoom = Math.round(clamp(s.punchZoom, 1.04, 1.3, d.punchZoom) * 100) / 100;
  o.smoothness = Math.round(clamp(s.smoothness, 1, 10, d.smoothness));

  o.captions = s.captions !== false;
  o.captionPreset = pick(s.captionPreset, CAPTION_PRESETS, d.captionPreset);
  o.captionCustom = bool(s.captionCustom, d.captionCustom);
  o.font = pick(s.font, CAPTION_FONTS, d.font);
  o.fontSize = Math.round(clamp(s.fontSize, 20, 90, d.fontSize));
  o.textColor = hex(s.textColor, d.textColor);
  o.highlightColor = hex(s.highlightColor, d.highlightColor);
  o.captionPosition = pick(s.captionPosition, CAPTION_POSITIONS, d.captionPosition);
  o.wordsPerLine = Math.round(clamp(s.wordsPerLine, 0, 6, d.wordsPerLine));
  o.uppercase = bool(s.uppercase, d.uppercase);
  o.profanityFilter = bool(s.profanityFilter, d.profanityFilter);

  o.hook = s.hook !== false;
  o.hookStyle = pick(s.hookStyle, HOOK_STYLES, d.hookStyle);
  o.hookPosition = pick(s.hookPosition, HOOK_POSITIONS, d.hookPosition);
  o.hookSize = pick(s.hookSize, HOOK_SIZES, d.hookSize);
  o.hookFont = pick(s.hookFont, HOOK_FONTS, d.hookFont);
  o.hookSeconds = Math.round(clamp(s.hookSeconds, 1, 60, d.hookSeconds));
  o.hookText = text(s.hookText, 120);

  o.normalizeAudio = bool(s.normalizeAudio, d.normalizeAudio);
  o.trimSilence = bool(s.trimSilence, d.trimSilence);
  o.silenceGap = Math.round(clamp(s.silenceGap, 0.3, 3, d.silenceGap) * 10) / 10;
  o.removeFillers = bool(s.removeFillers, d.removeFillers);
  o.musicPath = filePath(s.musicPath);
  o.musicVolume = Math.round(clamp(s.musicVolume, 0.02, 0.6, d.musicVolume) * 100) / 100;
  o.logoPath = filePath(s.logoPath);
  o.logoCorner = pick(s.logoCorner, LOGO_CORNERS, d.logoCorner);
  o.logoSize = Math.round(clamp(s.logoSize, 0.05, 0.5, d.logoSize) * 100) / 100;
  o.logoOpacity = Math.round(clamp(s.logoOpacity, 0.1, 1, d.logoOpacity) * 100) / 100;
  o.outroText = text(s.outroText, 80);
  o.outroSeconds = Math.round(clamp(s.outroSeconds, 1, 6, d.outroSeconds) * 10) / 10;
  o.outroColor = hex(s.outroColor, d.outroColor);
  o.thumbnails = bool(s.thumbnails, d.thumbnails);

  o.extrasAccount = /^[a-z0-9_-]{1,60}$/i.test(String(s.extrasAccount || '')) ? String(s.extrasAccount) : '';
  o.extrasIntro = bool(s.extrasIntro, d.extrasIntro); o.extrasLowerThird = bool(s.extrasLowerThird, d.extrasLowerThird); o.extrasOutro = bool(s.extrasOutro, d.extrasOutro);
  o.extrasVariant = pick(s.extrasVariant, ['bold', 'clean'], d.extrasVariant);
  o.viralStyle = /^[a-z0-9-]{1,40}$/.test(String(s.viralStyle || '')) ? String(s.viralStyle) : '';
  o.fxFont = pick(s.fxFont, FX_FONTS, d.fxFont);
  o.fxGlow = Math.round(clamp(s.fxGlow, 0, 30, d.fxGlow));
  o.fxGlowColor = hex(s.fxGlowColor, d.fxGlowColor);
  o.fxShadowColor = hex(s.fxShadowColor, d.fxShadowColor);
  o.fxLetterSpacing = Math.round(clamp(s.fxLetterSpacing, -10, 30, d.fxLetterSpacing));
  o.fxScaleX = Math.round(clamp(s.fxScaleX, 20, 200, d.fxScaleX));
  o.fxScaleY = Math.round(clamp(s.fxScaleY, 20, 200, d.fxScaleY));
  o.fxOpacity = Math.round(clamp(s.fxOpacity, 10, 100, d.fxOpacity));
  o.fxOffsetY = Math.round(clamp(s.fxOffsetY, -400, 400, d.fxOffsetY));
  o.fxBuild = pick(s.fxBuild, FX_BUILDS, d.fxBuild);
  o.fxAnimIn = pick(s.fxAnimIn, FX_ANIMS, d.fxAnimIn);
  o.fxAnimOut = pick(s.fxAnimOut, FX_ANIMS, d.fxAnimOut);
  o.fxAnimMs = Math.round(clamp(s.fxAnimMs, 40, 1000, d.fxAnimMs));
  o.fxSoften = Math.round(clamp(s.fxSoften, 0, 10, d.fxSoften));
  o.fxGooey = Math.round(clamp(s.fxGooey, 0, 10, d.fxGooey));
  o.fxShadowX = Math.round(clamp(s.fxShadowX, -1000, 1000, d.fxShadowX));
  o.fxShadowY = Math.round(clamp(s.fxShadowY, -1000, 1000, d.fxShadowY));
  o.fxGlowOpacity = Math.round(clamp(s.fxGlowOpacity, 0, 100, d.fxGlowOpacity));
  o.fxItalics = bool(s.fxItalics, d.fxItalics);
  o.fxLineWords = Math.round(clamp(s.fxLineWords, 0, 8, d.fxLineWords));
  o.fxWrapWidth = Math.round(clamp(s.fxWrapWidth, 0, 200, d.fxWrapWidth));
  o.fxEcho = Math.round(clamp(s.fxEcho, 0, 100, d.fxEcho));
  o.fxEchoColor = hex(s.fxEchoColor, d.fxEchoColor);
  o.fxSustain = pick(s.fxSustain, FX_SUSTAINS, d.fxSustain);
  o.fxSustainIntensity = Math.round(clamp(s.fxSustainIntensity, 0, 100, d.fxSustainIntensity));
  o.fxStretch = bool(s.fxStretch, d.fxStretch);
  o.fxInvert = bool(s.fxInvert, d.fxInvert);
  o.viralLook = pick(String(s.viralLook || ''), VIRAL_LOOKS, d.viralLook);
  o.viralGrain = Math.round(clamp(s.viralGrain, 0, 30, d.viralGrain));
  o.resolution = pick(String(s.resolution || ''), RESOLUTIONS, d.resolution);
  o.quality = pick(s.quality, QUALITIES, d.quality);
  o.encoder = pick(s.encoder, ENCODERS, d.encoder);
  const nm = text(s.naming, 80);
  o.naming = nm && /\{(rank|score|title|index|source)\}/.test(nm) ? nm : d.naming;
  if (s.maxMinutes != null && Number(s.maxMinutes) > 0) o.maxMinutes = Math.round(Number(s.maxMinutes));
  return o;
}

const TONE_TEXT = {
  funny: 'funny, laugh-out-loud moments', emotional: 'emotional, heartfelt moments', educational: 'clear teaching moments with a takeaway',
  inspiring: 'motivating, inspiring moments', hype: 'high-energy hype moments', music: 'music performance moments: singing, rapping, playing, beat drops',
  calm: 'calm, cozy, atmospheric moments', controversial: 'bold opinions and hot takes', story: 'complete short stories with a payoff',
};

/** The focus brief sent to the moment picker (OpenShorts CLIP_FOCUS, local patch). */
function focusText(s) {
  const parts = [];
  if (s.focus) parts.push(`Only pick moments about: ${s.focus}.`);
  if (s.tone && s.tone !== 'any') parts.push(`Prefer ${TONE_TEXT[s.tone]}.`);
  if (s.skipIntro) parts.push('Skip the intro and the outro: no greetings, channel plugs, sponsor reads or sign-offs.');
  return parts.join(' ');
}

const FORMAT_OF = { '9:16': 'vertical', '4:5': 'vertical', '1:1': 'square', '16:9': 'horizontal' };

function layoutsFor(s) {
  const out = [];
  if (s.layout === 'face' || s.layout === 'blur') out.push('none');
  else if (s.layout === 'auto') out.push('auto');
  else out.push(s.layout);
  if (s.punchIn) out.push('punch_in');
  return out;
}

/** Caption style for /api/subtitle (null = keep the pipeline's own default burn). */
function captionStyle(s) {
  if (!s.captions) return null;
  const custom = s.captionCustom;
  if (!custom && s.captionPreset === 'default' && s.captionPosition === 'bottom' && !s.profanityFilter) return null;
  const body = { preset: s.captionPreset, position: s.captionPosition };
  if (custom) {
    Object.assign(body, { font_name: s.font, font_size: s.fontSize, font_color: s.textColor, highlight_color: s.highlightColor, uppercase: s.uppercase });
    if (s.wordsPerLine > 0) body.max_chars = s.wordsPerLine === 1 ? 1 : s.wordsPerLine * 6;
  }
  return body;
}

/** Hook request fields for /api/hook (text is filled per clip). */
function hookStyle(s) {
  const b = { style: s.hookStyle, position: s.hookPosition, size: s.hookSize, duration_seconds: s.hookSeconds };
  if (s.hookFont !== 'style') b.font = s.hookFont;
  return b;
}

/** True when the hook needs a per-clip /api/hook pass instead of the pipeline's auto hook. */
function needsHookPass(s) {
  return !!(s.hook && (s.hookPosition !== 'auto' || s.hookSize !== 'M' || s.hookFont !== 'style' || s.hookText));
}

/** LimeSauce ffmpeg post-step options (null when nothing to do). */
function postOptions(s) {
  const o = {
    aspect: s.aspect === '4:5' ? '4:5' : null,
    logo: s.logoPath ? { path: s.logoPath, corner: s.logoCorner, size: s.logoSize, opacity: s.logoOpacity } : null,
    outro: s.outroText ? { text: s.outroText, seconds: s.outroSeconds, color: s.outroColor } : null,
    music: s.musicPath ? { path: s.musicPath, volume: s.musicVolume } : null,
    height: s.resolution === '720' ? 720 : null,
    loudnorm: s.normalizeAudio, quality: s.quality, encoder: s.encoder,
  };
  return (o.aspect || o.logo || o.outro || o.music || o.height) ? o : null;
}

/** What the finishing pass does for every clip after OpenShorts returns. */
function finishPlan(s) {
  const recut = s.trimSilence || s.removeFillers || s.layout === 'blur';
  return {
    recut, framing: s.layout === 'blur' ? 'full' : null,
    captions: captionStyle(s),
    hook: s.hook && (needsHookPass(s) || recut) ? hookStyle(s) : null,
    post: postOptions(s), thumbnails: s.thumbnails, viral: s.viralStyle || null,
    extras: s.extrasAccount && (s.extrasIntro || s.extrasLowerThird || s.extrasOutro) ? { account: s.extrasAccount, intro: s.extrasIntro, lowerThird: s.extrasLowerThird, outro: s.extrasOutro, variant: s.extrasVariant } : null,
  };
}
const planIsEmpty = (p) => !p.recut && !p.captions && !p.hook && !p.post && !p.thumbnails && !p.viral && !p.extras;

/**
 * Caption effects as overrides for the viral style's render spec (2026-10-19). Empty object when the
 * user left everything at the defaults, so the style's own values stay untouched.
 */
function viralFxOverrides(s) {
  const captions = {};
  const finish = {};
  if (s.fxFont) captions.font = s.fxFont;
  if (s.fxGlow > 0) { captions.glow = s.fxGlow; if (s.fxGlowColor) captions.glowColor = s.fxGlowColor; }
  if (s.fxShadowColor) captions.shadowColor = s.fxShadowColor;
  if (s.fxLetterSpacing) captions.spacing = s.fxLetterSpacing;
  if (s.fxScaleX !== 100) captions.scaleX = s.fxScaleX;
  if (s.fxScaleY !== 100) captions.scaleY = s.fxScaleY;
  if (s.fxOpacity !== 100) captions.opacity = s.fxOpacity;
  if (s.fxOffsetY) captions.offsetY = s.fxOffsetY;
  if (s.fxSoften > 0) captions.soften = s.fxSoften;
  if (s.fxGooey > 0) captions.gooey = s.fxGooey;
  // Round-3 FX (2026-10-19): same keep-the-style rule.
  if (s.fxShadowX) captions.shadowX = s.fxShadowX;
  if (s.fxShadowY) captions.shadowY = s.fxShadowY;
  if (s.fxGlowOpacity < 100) captions.glowOpacity = s.fxGlowOpacity;
  if (s.fxItalics) captions.italics = true;
  if (s.fxLineWords > 0) captions.lineWords = s.fxLineWords;
  if (s.fxWrapWidth > 0) captions.wrapWidth = s.fxWrapWidth;
  if (s.fxEcho > 0) { captions.echo = { opacity: s.fxEcho }; if (s.fxEchoColor) captions.echo.color = s.fxEchoColor; }
  if (s.fxStretch) captions.stretch = true;
  if (s.fxInvert) captions.invert = true;
  if (s.fxBuild !== 'off') captions.build = s.fxBuild;
  if (s.fxAnimIn !== 'off' || s.fxAnimOut !== 'off' || s.fxSustain !== 'off') {
    const adsr = { a: s.fxAnimMs, r: s.fxAnimMs };
    if (s.fxAnimIn !== 'off') adsr.afx = s.fxAnimIn;
    if (s.fxAnimOut !== 'off') adsr.rfx = s.fxAnimOut;
    if (s.fxSustain !== 'off') { adsr.sfx = s.fxSustain; adsr.s = s.fxSustainIntensity; }
    captions.adsr = adsr;
  }
  if (s.viralLook) finish.look = s.viralLook;
  if (s.viralGrain > 0) finish.grain = s.viralGrain;
  const o = {};
  if (Object.keys(captions).length) o.captions = captions;
  if (Object.keys(finish).length) o.finish = finish;
  return o;
}

/** /api/process fields (strings, so the same object works for JSON and multipart). */
function processFields(settings) {
  const s = normalizeSettings(settings);
  const plan = finishPlan(s);
  const f = {
    target_clips: String(s.clips), clip_min_seconds: String(s.minSeconds), clip_max_seconds: String(s.maxSeconds),
    captions: s.captions ? 'true' : 'false',
    // A per-clip hook pass replaces the pipeline hook, so do not burn it twice.
    auto_hook: s.hook && !plan.hook ? 'true' : 'false',
    acknowledged: 'true', layouts: layoutsFor(s).join(','), output_format: FORMAT_OF[s.aspect],
    tracking_smoothness: String(s.smoothness), audio_normalize: s.normalizeAudio ? 'true' : 'false',
    video_encoder: s.encoder,
  };
  if (f.auto_hook === 'true') { f.auto_hook_style = s.hookStyle; f.auto_hook_seconds = String(s.hookSeconds); }
  if (s.punchIn) f.punch_in_zoom = String(s.punchZoom);
  const focus = focusText(s);
  if (focus) f.clip_focus = focus;
  if (s.language !== 'auto') f.transcribe_language = s.language;
  if (s.maxMinutes) f.max_minutes = String(s.maxMinutes);
  return f;
}

function buildBody(url, settings) {
  const f = processFields(settings);
  return { url: String(url).trim(), ...f, layouts: f.layouts.split(',') };
}

// ---------- word-timeline edits (silence trim, filler words, profanity) ----------
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'erm', 'er', 'ah', 'hmm', 'mm', 'mhm', 'uh-huh']);
const norm = (w) => String(w || '').toLowerCase().replace(/[^a-z'-]/g, '');

/**
 * Keep-segments inside [start,end] (source seconds) from a word list [{w,s,e}]:
 * drops pauses longer than `gap` and (optionally) filler words. Segments shorter
 * than `minSeg` are merged away, at most `maxSegments` are returned.
 */
function keepSegments(words, start, end, { gap = 0.6, fillers = false, pad = 0.08, minSeg = 0.5, maxSegments = 12 } = {}) {
  const inRange = (words || []).filter(w => w.e > start && w.s < end);
  const ws = [];
  let cutBefore = false;
  for (const w of inRange) {
    if (fillers && FILLERS.has(norm(w.w))) { cutBefore = true; continue; }
    ws.push({ ...w, cut: cutBefore }); cutBefore = false;
  }
  if (!ws.length) return [{ start, end }];
  const segs = [];
  let cur = { start: Math.max(start, ws[0].s - pad), end: Math.min(end, ws[0].e + pad) };
  for (let i = 1; i < ws.length; i++) {
    const w = ws[i];
    if (w.cut || w.s - cur.end > gap) { segs.push(cur); cur = { start: Math.max(start, cur.end, w.s - pad), end: Math.min(end, w.e + pad) }; }
    else cur.end = Math.min(end, Math.max(cur.end, w.e + pad));
  }
  segs.push(cur);
  // Removing fillers never needs a gap rule: a filler gap is short. Join tiny pieces.
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && (s.end - s.start < minSeg || s.start - last.end < 0.05)) last.end = s.end; else out.push({ ...s });
  }
  while (out.length > maxSegments) {
    let bi = 0, best = Infinity;
    for (let i = 1; i < out.length; i++) { const g = out[i].start - out[i - 1].end; if (g < best) { best = g; bi = i; } }
    out[bi - 1].end = out[bi].end; out.splice(bi, 1);
  }
  return out.map(s => ({ start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000 }));
}

const segTotal = (segs) => segs.reduce((a, s) => a + (s.end - s.start), 0);

const PROFANITY = ['fuck', 'fucking', 'fucked', 'fucker', 'motherfucker', 'shit', 'shitty', 'bullshit', 'bitch', 'bitches', 'asshole', 'cunt', 'dick', 'pussy', 'nigga', 'nigger', 'damn', 'goddamn', 'bastard', 'hoe', 'hoes', 'slut', 'whore'];
const PROF_SET = new Set(PROFANITY);
/** Mask a word like "f**k" when it is profane; keeps punctuation. */
function maskWord(t) {
  const m = String(t).match(/^(\W*)([A-Za-z']+)(\W*)$/);
  if (!m) return t;
  const core = m[2];
  if (!PROF_SET.has(core.toLowerCase().replace(/'/g, ''))) return t;
  return m[1] + core[0] + '*'.repeat(Math.max(1, core.length - 2)) + (core.length > 1 ? core[core.length - 1] : '') + m[3];
}
/** Caption words from /api/clip/../transcript with profanity masked (for /api/subtitle `words`). */
function maskCaptions(captions) {
  let n = 0;
  const words = (captions || []).map(c => { const t = maskWord(c.text); if (t !== c.text) n++; return { text: t, startMs: c.startMs, endMs: c.endMs }; });
  return { words, masked: n };
}

// ---------- download naming ----------
function safeName(s, max = 80) {
  return String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[. ]+$/, '') || 'clip';
}
function fileNameFor(template, { rank, score, title, index, source }) {
  const t = String(template || DEFAULTS.naming)
    .replace(/\{rank\}/g, String(rank).padStart(2, '0'))
    .replace(/\{score\}/g, score == null ? '' : String(score))
    .replace(/\{title\}/g, title || `clip ${index + 1}`)
    .replace(/\{index\}/g, String(index + 1))
    .replace(/\{source\}/g, source || '')
    .replace(/\(\s*\)/g, '');
  return safeName(t, 110) + '.mp4';
}

module.exports = {
  DEFAULTS, LAYOUTS, ASPECTS, TONES, CAPTION_PRESETS, CAPTION_FONTS, HOOK_STYLES, HOOK_POSITIONS, HOOK_SIZES, HOOK_FONTS,
  FX_FONTS, FX_BUILDS, FX_ANIMS, FX_SUSTAINS, VIRAL_LOOKS,
  normalizeSettings, focusText, layoutsFor, captionStyle, hookStyle, needsHookPass, postOptions, finishPlan, planIsEmpty, viralFxOverrides,
  processFields, buildBody, keepSegments, segTotal, maskWord, maskCaptions, safeName, fileNameFor, FORMAT_OF,
};
