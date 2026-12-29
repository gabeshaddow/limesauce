// The drawn people, room and game behind the Clips page's examples. Everything is canvas code written for
// LimeSauce: no photo, no footage, no model and nobody real. build.cjs runs this in a hidden window, frame by
// frame, and hands the frames to ffmpeg. Time in, picture out: the same t always draws the same frame.
/* global window */
(function () {
  const TAU = Math.PI * 2
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n))
  const mix = (a, b, k) => a + (b - a) * k
  const ease = (k) => { k = clamp(k, 0, 1); return k * k * (3 - 2 * k) }
  const rnd = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
  /** Smooth, never-repeating wobble from -1 to 1. */
  const drift = (t, seed) => (Math.sin(t * 0.9 + seed * 5.1) + Math.sin(t * 1.7 + seed * 2.3) * 0.6 + Math.sin(t * 2.9 + seed * 7.7) * 0.25) / 1.85
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const shade = (h, k) => { const c = hex(h).map((v) => Math.round(clamp(k < 0 ? v * (1 + k) : v + (255 - v) * k, 0, 255))); return `rgb(${c.join(',')})` }
  const alpha = (h, a) => `rgba(${hex(h).join(',')},${a})`

  function rr(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r) }
  function lin(c, x0, y0, x1, y1, ...stops) { const g = c.createLinearGradient(x0, y0, x1, y1); stops.forEach((s, i) => g.addColorStop(Array.isArray(s) ? s[0] : i / (stops.length - 1), Array.isArray(s) ? s[1] : s)); return g }
  function rad(c, x, y, r, ...stops) { const g = c.createRadialGradient(x, y, 0, x, y, r); stops.forEach((s, i) => g.addColorStop(Array.isArray(s) ? s[0] : i / (stops.length - 1), Array.isArray(s) ? s[1] : s)); return g }
  function glow(c, x, y, r, col, a) { c.save(); c.globalCompositeOperation = 'screen'; c.fillStyle = rad(c, x, y, r, alpha(col, a), alpha(col, a * 0.35), alpha(col, 0)); c.fillRect(x - r, y - r, r * 2, r * 2); c.restore() }

  // ---------- speech ----------
  /** How open the mouth is while these words are said: a few syllable beats per word, closed in the gaps. */
  function mouthAt(words, t) {
    const w = words.find((x) => t >= x.s && t < x.e)
    if (!w) return { open: 0, wide: 0.4 }
    const k = (t - w.s) / (w.e - w.s), beats = Math.max(1, Math.round(w.w.replace(/[^aeiouy]/gi, '').length * 0.8)), seed = w.w.length + w.w.charCodeAt(0)
    const env = Math.pow(Math.abs(Math.sin(k * Math.PI * beats)), 0.7)
    return { open: env * (0.45 + 0.55 * rnd(seed + Math.floor(k * beats))), wide: 0.25 + 0.75 * rnd(seed * 3 + Math.floor(k * beats)) }
  }
  function blinkAt(t, seed) { const p = 3.1 + rnd(seed) * 1.3, k = (t + seed * 1.7) % p; return k < 0.16 ? Math.sin((k / 0.16) * Math.PI) : 0 }

  // ---------- people ----------
  const PEOPLE = {
    maya: { skin: '#b9744a', hair: '#2a1714', hairLight: '#5b3127', top: '#f2b233', topDark: '#c77f12', iris: '#4a2a17', lip: '#8f3a34', phones: '#f7f3ea', phonesDark: '#c9c2b2', style: 'curls', rim: '#ff7ac8', seed: 1 },
    theo: { skin: '#f0bd98', hair: '#6d3a20', hairLight: '#a5633a', top: '#2f6f73', topDark: '#1c4649', iris: '#3f7f8f', lip: '#b5594c', phones: '#23262b', phonesDark: '#0f1114', style: 'beard', rim: '#5bd1ff', seed: 4 },
    kit: { skin: '#dc9f74', hair: '#1a2030', hairLight: '#41507a', top: '#6b4df0', topDark: '#4129ad', iris: '#2f3a55', lip: '#a34b45', phones: '#b6f23a', phonesDark: '#6f9c18', style: 'fringe', rim: '#7dffb0', seed: 9 },
  }

  /**
   * One person, chest up. (x, y) is the middle of the face, s = 1 makes the head about 260 px tall.
   * o: { t, words, look: -1..1 (where the head turns), mood: 0..1 (brows up), hands, listen }
   */
  function person(c, who, x, y, s, o) {
    const P = PEOPLE[who], t = o.t, m = mouthAt(o.words || [], t), seed = P.seed
    const talk = (o.words || []).some((w) => t >= w.s - 0.15 && t < w.e + 0.25) ? 1 : 0
    const nod = o.nod ? Math.sin(t * 5) * 0.5 * ease((Math.sin(t * 0.9) + 0.2) * 2) : 0
    const look = clamp((o.look || 0) + drift(t * 0.8, seed) * 0.18, -1, 1), hx = drift(t, seed + 2) * 7 + look * 10, hy = drift(t * 1.3, seed + 3) * 5 + m.open * -5 + nod * 7, tilt = drift(t * 0.7, seed + 5) * 0.045 + (o.tilt || 0)
    const breathe = Math.sin(t * 1.5 + seed) * 2.5, brow = clamp((o.mood || 0) + talk * 0.18 + m.open * 0.15, 0, 1), blink = blinkAt(t, seed)
    c.save(); c.translate(x, y); c.scale(s, s); c.lineCap = 'round'; c.lineJoin = 'round'

    // ----- body -----
    c.save(); c.translate(hx * 0.18, breathe)
    c.beginPath(); c.moveTo(-300, 640); c.bezierCurveTo(-300, 330, -250, 236, -120, 200); c.bezierCurveTo(-60, 184, -52, 170, -50, 150); c.lineTo(50, 150); c.bezierCurveTo(52, 170, 60, 184, 120, 200); c.bezierCurveTo(250, 236, 300, 330, 300, 640); c.closePath()
    c.fillStyle = lin(c, -260, 180, 260, 600, shade(P.top, 0.1), P.top, P.topDark); c.fill()
    c.save(); c.clip()
    c.fillStyle = rad(c, -190, 250, 260, alpha(P.rim, 0.5), alpha(P.rim, 0)); c.globalCompositeOperation = 'screen'; c.fillRect(-460, -20, 540, 540)
    c.globalCompositeOperation = 'source-over'
    c.strokeStyle = alpha('#000000', 0.16); c.lineWidth = 7
    c.beginPath(); c.moveTo(-196, 420); c.bezierCurveTo(-186, 500, -190, 560, -196, 640); c.moveTo(196, 420); c.bezierCurveTo(186, 500, 190, 560, 196, 640); c.stroke()
    c.restore()
    // neck
    c.beginPath(); c.moveTo(-54, 60); c.lineTo(-54, 176); c.bezierCurveTo(-46, 214, 46, 214, 54, 176); c.lineTo(54, 60); c.closePath()
    c.fillStyle = lin(c, 0, 70, 0, 200, shade(P.skin, -0.34), shade(P.skin, -0.12)); c.fill()
    // collar of the jumper
    c.beginPath(); c.moveTo(-72, 168); c.bezierCurveTo(-60, 236, 60, 236, 72, 168); c.bezierCurveTo(92, 180, 98, 196, 96, 208); c.bezierCurveTo(60, 270, -60, 270, -96, 208); c.bezierCurveTo(-98, 196, -92, 180, -72, 168); c.closePath()
    c.fillStyle = lin(c, 0, 170, 0, 262, shade(P.top, 0.2), P.topDark); c.fill()
    if (P.style !== 'beard') { c.strokeStyle = shade(P.top, 0.55); c.lineWidth = 6; c.beginPath(); c.moveTo(-34, 246); c.quadraticCurveTo(-40, 300, -34, 344); c.moveTo(34, 246); c.quadraticCurveTo(42, 292, 36, 330); c.stroke() }
    c.restore()

    // ----- head -----
    c.save(); c.translate(hx, hy); c.translate(0, 110); c.rotate(tilt); c.translate(0, -110)
    const fx = look * 15
    if (P.style === 'curls') {
      c.fillStyle = lin(c, 0, -190, 0, 170, P.hairLight, P.hair, P.hair)
      const curls = [[-96, -96, 62], [-122, -30, 58], [-126, 40, 52], [-112, 100, 44], [96, -96, 62], [122, -30, 58], [126, 40, 52], [112, 100, 44], [-44, -142, 62], [22, -152, 64], [70, -132, 56], [-118, 138, 32], [118, 138, 32]]
      for (const [a, b, r] of curls) { c.beginPath(); c.arc(a + Math.sin(t * 1.6 + a) * 1.5, b, r, 0, TAU); c.fill() }
    } else if (P.style === 'fringe') {
      c.fillStyle = P.hair; c.beginPath(); c.ellipse(0, -40, 132, 138, 0, 0, TAU); c.fill()
    }
    // ears
    for (const d of [-1, 1]) { c.fillStyle = shade(P.skin, d * look > 0 ? -0.2 : -0.06); c.beginPath(); c.ellipse(d * 112 - look * 5, 8, 20, 30, d * 0.12, 0, TAU); c.fill() }
    // face
    c.beginPath(); c.moveTo(-108, -30); c.bezierCurveTo(-110, 40, -96, 86, -58, 118); c.bezierCurveTo(-26, 142, 26, 142, 58, 118); c.bezierCurveTo(96, 86, 110, 40, 108, -30); c.bezierCurveTo(106, -112, 60, -138, 0, -138); c.bezierCurveTo(-60, -138, -106, -112, -108, -30); c.closePath()
    c.fillStyle = lin(c, -100, -100, 110, 120, shade(P.skin, 0.16), P.skin, shade(P.skin, -0.16)); c.fill()
    c.save(); c.clip()
    c.globalCompositeOperation = 'screen'; c.fillStyle = lin(c, -118, 0, -58, 0, alpha(P.rim, 0.5), alpha(P.rim, 0)); c.fillRect(-120, -140, 80, 290)
    c.globalCompositeOperation = 'multiply'; c.fillStyle = lin(c, 40, 0, 118, 0, alpha('#7a3a48', 0), alpha('#7a3a48', 0.34)); c.fillRect(40, -140, 90, 290)
    c.fillStyle = rad(c, 0, 150, 110, alpha('#7a3a48', 0.3), alpha('#7a3a48', 0)); c.fillRect(-120, 60, 240, 110)
    c.globalCompositeOperation = 'source-over'
    for (const d of [-1, 1]) { c.fillStyle = rad(c, d * 60 + fx, 44, 34, 'rgba(232,84,80,.26)', 'rgba(232,84,80,0)'); c.fillRect(d * 60 + fx - 36, 8, 72, 72) }
    if (P.style === 'beard') {
      c.fillStyle = lin(c, 0, 20, 0, 140, alpha(P.hair, 0), [0.3, P.hair], shade(P.hair, -0.2))
      c.beginPath(); c.moveTo(-112, -8); c.bezierCurveTo(-96, 40, -84, 52, -52, 48); c.bezierCurveTo(-30, 30, 30, 30, 52, 48); c.bezierCurveTo(84, 52, 96, 40, 112, -8); c.lineTo(120, 160); c.lineTo(-120, 160); c.closePath(); c.fill()
    }
    c.restore()

    // eyes
    for (const d of [-1, 1]) {
      const ex = d * 43 + fx, ey = -14, sq = d * look > 0 ? 1 - Math.abs(look) * 0.12 : 1, op = 1 - blink
      c.save(); c.translate(ex, ey); c.scale(sq, 1)
      c.fillStyle = alpha('#5a2a30', 0.16); c.beginPath(); c.ellipse(0, -2, 29, 23, 0, 0, TAU); c.fill()
      c.beginPath(); c.ellipse(0, 0, 24, Math.max(1.6, 18 * op), 0, 0, TAU); c.fillStyle = '#fffaf4'; c.fill()
      if (op > 0.12) {
        c.save(); c.clip()
        const ix = look * 7 + drift(t * 0.6, seed + 8) * 2.5
        c.fillStyle = rad(c, ix, 2, 13.5, shade(P.iris, 0.35), P.iris, shade(P.iris, -0.35)); c.beginPath(); c.arc(ix, 1, 13.5, 0, TAU); c.fill()
        c.fillStyle = '#120b0a'; c.beginPath(); c.arc(ix, 1, 6.6, 0, TAU); c.fill()
        c.fillStyle = '#ffffff'; c.beginPath(); c.arc(ix + 5, -5, 4, 0, TAU); c.fill(); c.globalAlpha = 0.6; c.beginPath(); c.arc(ix - 5, 6, 2, 0, TAU); c.fill(); c.globalAlpha = 1
        c.fillStyle = alpha('#4a2030', 0.2); c.fillRect(-30, -22, 60, 9)
        c.restore()
      }
      c.strokeStyle = shade(P.hair, -0.25); c.lineWidth = 5.5; c.beginPath(); c.ellipse(0, 1, 25, Math.max(2, 18.5 * op), 0, Math.PI * 1.06, Math.PI * 1.94); c.stroke()
      if (P.style === 'curls') { c.lineWidth = 4; c.beginPath(); c.moveTo(d * 23, -7 * op); c.lineTo(d * 32, -14 * op); c.stroke() }
      c.strokeStyle = P.hair; c.lineWidth = P.style === 'curls' ? 8 : 10; const by = -36 - brow * 11
      c.beginPath(); c.moveTo(-d * 20, by + 5 - brow * 2); c.quadraticCurveTo(d * 4, by - 9, d * 27, by + 4); c.stroke()
      c.restore()
    }
    if (P.style === 'beard') { // round glasses
      c.strokeStyle = '#1f2024'; c.lineWidth = 5
      for (const d of [-1, 1]) { rr(c, d * 43 + fx - 34, -42, 68, 58, 24); c.stroke(); c.fillStyle = 'rgba(255,255,255,.07)'; c.fill() }
      c.beginPath(); c.moveTo(fx - 9, -20); c.quadraticCurveTo(fx, -26, fx + 9, -20); c.moveTo(fx - 77, -20); c.lineTo(-106, -14); c.moveTo(fx + 77, -20); c.lineTo(106, -14); c.stroke()
    }
    // nose
    c.strokeStyle = alpha('#6a2a28', 0.42); c.lineWidth = 5; c.beginPath(); c.moveTo(fx * 1.35 + 8, 6); c.quadraticCurveTo(fx * 1.4 + 19, 34, fx * 1.35 - 1, 37); c.stroke()
    c.fillStyle = 'rgba(255,255,255,.2)'; c.beginPath(); c.ellipse(fx * 1.35 + 3, 22, 5, 8, 0, 0, TAU); c.fill()
    // mouth
    const mw = 24 + m.wide * 10, mh = m.open * 25, my = 74, mx = fx * 1.1
    if (P.style === 'beard') { c.fillStyle = shade(P.hair, 0.06); c.beginPath(); c.moveTo(mx, 48); c.bezierCurveTo(mx - 30, 42, mx - 48, 58, mx - 50, 76); c.quadraticCurveTo(mx, 54, mx + 50, 76); c.bezierCurveTo(mx + 48, 58, mx + 30, 42, mx, 48); c.fill() }
    if (mh < 3) { c.strokeStyle = P.lip; c.lineWidth = 7; c.beginPath(); c.moveTo(mx - mw, my - 2); c.quadraticCurveTo(mx, my + (o.listen ? 13 : 11), mx + mw, my - 2); c.stroke() } else {
      const lips = () => { c.beginPath(); c.moveTo(mx - mw, my); c.bezierCurveTo(mx - mw * 0.5, my - 9, mx + mw * 0.5, my - 9, mx + mw, my); c.bezierCurveTo(mx + mw * 0.8, my + mh * 1.25, mx - mw * 0.8, my + mh * 1.25, mx - mw, my); c.closePath() }
      lips(); c.fillStyle = '#4a1218'; c.fill(); c.save(); c.clip(); c.fillStyle = '#fff6ee'; rr(c, mx - mw * 0.72, my - 12, mw * 1.44, 14, 4); c.fill(); c.fillStyle = '#d8606a'; c.beginPath(); c.ellipse(mx, my + mh * 1.05, mw * 0.55, mh * 0.42, 0, 0, TAU); c.fill(); c.restore()
      lips(); c.strokeStyle = P.lip; c.lineWidth = 6; c.stroke()
    }
    // hair in front
    if (P.style === 'curls') {
      c.fillStyle = lin(c, 0, -170, 0, -60, P.hairLight, P.hair)
      for (const [a, b, r] of [[-92, -78, 34], [-60, -112, 40], [-14, -126, 42], [34, -122, 42], [76, -98, 38], [100, -64, 26]]) { c.beginPath(); c.arc(a, b, r, 0, TAU); c.fill() }
      c.strokeStyle = alpha(P.hairLight, 0.85); c.lineWidth = 5; for (const [a, b, r] of [[-60, -116, 24], [-10, -130, 26], [40, -126, 25]]) { c.beginPath(); c.arc(a, b, r, Math.PI * 1.1, Math.PI * 1.75); c.stroke() }
    } else if (P.style === 'beard') {
      c.fillStyle = lin(c, -80, -190, 90, -60, P.hairLight, P.hair)
      c.beginPath(); c.moveTo(-112, -30); c.bezierCurveTo(-130, -120, -84, -186, 6, -186); c.bezierCurveTo(98, -190, 134, -116, 112, -28); c.bezierCurveTo(104, -66, 92, -84, 74, -92); c.bezierCurveTo(30, -84, -34, -88, -66, -112); c.bezierCurveTo(-84, -96, -104, -72, -112, -30); c.closePath(); c.fill()
      c.strokeStyle = alpha(P.hairLight, 0.7); c.lineWidth = 5; c.beginPath(); c.moveTo(-60, -138); c.bezierCurveTo(-20, -166, 40, -166, 78, -134); c.moveTo(-46, -122); c.bezierCurveTo(-6, -142, 44, -142, 82, -114); c.stroke()
    } else {
      c.fillStyle = lin(c, -60, -180, 60, -40, P.hairLight, P.hair)
      c.beginPath(); c.moveTo(-122, 10); c.bezierCurveTo(-142, -110, -88, -182, 4, -182); c.bezierCurveTo(98, -182, 140, -104, 122, 10); c.bezierCurveTo(112, -20, 108, -42, 98, -64); c.bezierCurveTo(74, -52, 50, -52, 40, -78); c.bezierCurveTo(24, -52, -8, -46, -26, -76); c.bezierCurveTo(-44, -46, -74, -46, -96, -62); c.bezierCurveTo(-106, -40, -112, -18, -122, 10); c.closePath(); c.fill()
      c.strokeStyle = alpha(P.hairLight, 0.8); c.lineWidth = 5; c.beginPath(); c.moveTo(-70, -136); c.bezierCurveTo(-30, -164, 34, -164, 74, -134); c.stroke()
    }
    // headphones
    c.strokeStyle = P.phonesDark; c.lineWidth = 24; c.beginPath(); c.arc(0, -22, 137, Math.PI * 1.06, Math.PI * 1.94); c.stroke()
    c.strokeStyle = P.phones; c.lineWidth = 15; c.beginPath(); c.arc(0, -24, 138, Math.PI * 1.06, Math.PI * 1.94); c.stroke()
    for (const d of [-1, 1]) { c.fillStyle = P.phonesDark; rr(c, d * 128 - 23 - look * 4, -34, 46, 88, 22); c.fill(); c.fillStyle = lin(c, d * 128 - 20, -34, d * 128 + 20, 54, shade(P.phones, 0.2), P.phones, P.phonesDark); rr(c, d * 132 - 18 - look * 4, -28, 36, 76, 18); c.fill() }
    c.restore()

    // ----- hands that talk -----
    if (o.hands) {
      const g = ease(clamp((Math.sin(t * 1.15 + seed) + 0.35) * 1.6, 0, 1)) * (0.35 + 0.65 * talk)
      for (const d of [-1, 1]) {
        const ax = d * (196 - g * 26 + Math.sin(t * 2.1 + d) * 8), ay = 470 - g * (150 + d * 18) + Math.sin(t * 2.6 + d * 2) * 9
        const arm = () => { c.beginPath(); c.moveTo(d * 250, 690); c.quadraticCurveTo(d * 256, ay + 170, ax + d * 6, ay + 88) }
        c.save(); c.lineCap = 'round'; c.strokeStyle = alpha('#2a1024', 0.28); c.lineWidth = 98; arm(); c.stroke(); c.strokeStyle = lin(c, d * 150, 0, d * 300, 0, shade(P.top, 0.12), P.top, P.topDark); c.lineWidth = 86; arm(); c.stroke(); c.restore()
        c.save(); c.translate(ax + d * 3, ay + 58); c.rotate(d * (0.24 - g * 0.3)); c.fillStyle = P.topDark; rr(c, -40, -16, 80, 34, 15); c.fill(); c.fillStyle = shade(P.top, 0.16); rr(c, -40, -18, 80, 26, 13); c.fill(); c.restore()
        c.save(); c.translate(ax, ay); c.rotate(d * (0.24 - g * 0.3)); c.fillStyle = lin(c, -30, -40, 30, 50, shade(P.skin, 0.12), shade(P.skin, -0.1))
        rr(c, -31, -28, 62, 74, 26); c.fill()
        for (let i = 0; i < 4; i++) { c.save(); c.translate(-23 + i * 15.4, -20); c.rotate((i - 1.5) * 0.1); rr(c, -8, -42 + Math.abs(i - 1.4) * 6, 16, 52, 8); c.fill(); c.restore() }
        c.save(); c.translate(-d * 28, 4); c.rotate(-d * 0.85); rr(c, -9, -36, 18, 48, 9); c.fill(); c.restore()
        c.strokeStyle = alpha('#6a2a28', 0.2); c.lineWidth = 3; for (let i = 1; i < 4; i++) { c.beginPath(); c.moveTo(-31 + i * 15.4, -44); c.lineTo(-31 + i * 15.4, -12); c.stroke() }
        c.restore()
      }
    }
    c.restore()
    return { x: x + hx * s, y: y + hy * s, r: 140 * s }
  }

  /** A studio microphone on an arm that comes in from below. */
  function mic(c, x, y, s, side) {
    c.save(); c.translate(x, y); c.scale(s * (side || 1), s); c.lineCap = 'round'
    c.strokeStyle = '#15171a'; c.lineWidth = 20; c.beginPath(); c.moveTo(12, 66); c.lineTo(128, 214); c.lineTo(96, 460); c.stroke()
    c.strokeStyle = '#3a3e44'; c.lineWidth = 7; c.beginPath(); c.moveTo(8, 62); c.lineTo(122, 210); c.lineTo(90, 460); c.stroke()
    c.rotate(-0.5); c.fillStyle = lin(c, -40, 0, 40, 0, '#53585f', '#24272b', '#0f1113'); rr(c, -30, 6, 60, 96, 18); c.fill(); c.fillStyle = '#b6f23a'; rr(c, -30, 30, 60, 8, 2); c.fill()
    c.fillStyle = lin(c, -44, -80, 44, 20, '#4a4f56', '#22252a', '#101214'); rr(c, -42, -86, 84, 108, 42); c.fill()
    c.fillStyle = 'rgba(255,255,255,.06)'; for (let i = 0; i < 40; i++) { c.beginPath(); c.arc(-34 + rnd(i) * 68, -76 + rnd(i + 50) * 88, 2.4, 0, TAU); c.fill() }
    c.restore()
  }

  // ---------- the podcast room ----------
  function room(c, W, H, t, o = {}) {
    const a = o.a || '#ff5fb0', b = o.b || '#36b7ff'
    c.fillStyle = lin(c, 0, 0, W, H, '#2a1838', '#1a1730', '#0e1a2c'); c.fillRect(0, 0, W, H)
    // wooden slats
    const n = 34, sw = W / n
    for (let i = 0; i < n; i++) { c.fillStyle = lin(c, i * sw, 0, (i + 1) * sw, 0, 'rgba(255,190,150,.10)', 'rgba(0,0,0,.28)'); c.fillRect(i * sw, 0, sw * 0.8, H) }
    glow(c, W * 0.06, H * 0.2, W * 0.42, a, 0.62); glow(c, W * 0.95, H * 0.24, W * 0.42, b, 0.58); glow(c, W * 0.5, H * 0.1, W * 0.26, '#ffb35c', 0.3)
    // a lime ring light sign on the wall
    c.save(); c.translate(W * 0.5, H * 0.26); const r = H * 0.105
    c.shadowColor = '#b6f23a'; c.shadowBlur = H * 0.05; c.strokeStyle = '#d8ff86'; c.lineWidth = H * 0.011; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.stroke()
    for (let i = 0; i < 8; i++) { const q = i * TAU / 8 + 0.2; c.beginPath(); c.moveTo(Math.cos(q) * r * 0.22, Math.sin(q) * r * 0.22); c.lineTo(Math.cos(q) * r * 0.78, Math.sin(q) * r * 0.78); c.stroke() }
    c.restore()
    // shelves with books and a plant
    const shelf = (x, y, w, seed) => {
      c.fillStyle = '#0a0a12'; c.globalAlpha = 0.35; c.fillRect(x, y + H * 0.012, w, H * 0.02); c.globalAlpha = 1
      c.fillStyle = lin(c, 0, y, 0, y + H * 0.014, '#a9704a', '#5a3524'); c.fillRect(x, y, w, H * 0.014)
      let at = x + W * 0.006; const cols = ['#e2574c', '#f2b233', '#3f9fb5', '#efe6d6', '#6b4df0', '#4fae72']
      for (let i = 0; at < x + w * 0.62; i++) { const bw = W * (0.006 + rnd(seed + i) * 0.007), bh = H * (0.06 + rnd(seed * 2 + i) * 0.04); c.fillStyle = lin(c, at, 0, at + bw, 0, cols[Math.floor(rnd(seed * 5 + i) * 6)], '#241826'); c.fillRect(at, y - bh, bw, bh); at += bw + W * 0.0012 }
      const px = x + w * 0.82, py = y; c.fillStyle = lin(c, px - W * 0.012, 0, px + W * 0.012, 0, '#e9dccb', '#8d7a6a'); rr(c, px - W * 0.013, py - H * 0.04, W * 0.026, H * 0.04, 5); c.fill()
      for (let i = 0; i < 9; i++) { const q = -Math.PI / 2 + (i - 4) * 0.33 + drift(t * 0.5, i) * 0.03, l = H * (0.07 + rnd(i + seed) * 0.04); c.save(); c.translate(px, py - H * 0.038); c.rotate(q); c.fillStyle = i % 2 ? '#3f9d62' : '#2c7550'; c.beginPath(); c.ellipse(l * 0.55, 0, l * 0.55, H * 0.009, 0, 0, TAU); c.fill(); c.restore() }
    }
    shelf(W * 0.02, H * 0.2, W * 0.17, 3); shelf(W * 0.81, H * 0.2, W * 0.17, 8)
    // dust in the light
    for (let i = 0; i < 26; i++) { const x = (rnd(i) * W + t * (6 + rnd(i + 9) * 8)) % W, y = (rnd(i + 3) * H * 0.8 + Math.sin(t * 0.6 + i) * 10); c.fillStyle = `rgba(255,235,210,${0.05 + 0.12 * rnd(i + 5)})`; c.beginPath(); c.arc(x, y, H * (0.0012 + rnd(i + 7) * 0.002), 0, TAU); c.fill() }
  }
  function table(c, W, H) {
    c.fillStyle = lin(c, 0, H * 0.86, 0, H, '#8a5638', '#3c2219'); c.beginPath(); c.moveTo(0, H * 0.885); c.quadraticCurveTo(W / 2, H * 0.85, W, H * 0.885); c.lineTo(W, H); c.lineTo(0, H); c.closePath(); c.fill()
    c.strokeStyle = 'rgba(255,220,180,.35)'; c.lineWidth = H * 0.004; c.beginPath(); c.moveTo(0, H * 0.885); c.quadraticCurveTo(W / 2, H * 0.85, W, H * 0.885); c.stroke()
  }
  function vignette(c, W, H, k = 0.5) { c.fillStyle = c.createRadialGradient(W / 2, H * 0.45, H * 0.35, W / 2, H / 2, W * 0.66); c.fillStyle.addColorStop(0, 'rgba(0,0,0,0)'); c.fillStyle.addColorStop(1, `rgba(4,2,10,${k})`); c.fillRect(0, 0, W, H) }

  /** The whole wide shot: two people talking. words = who says what: { maya: [...], theo: [...] }. */
  function talkShow(c, W, H, t, words, o = {}) {
    const k = H / 1080
    room(c, W, H, t)
    const says = (n) => (words[n] || []).some((w) => t >= w.s - 0.3 && t < w.e + 0.4)
    person(c, 'maya', W * 0.255, H * 0.43, 1.18 * k, { t, words: words.maya, look: 0.42, hands: true, mood: o.mood || 0.1, listen: !says('maya'), nod: !says('maya') })
    person(c, 'theo', W * 0.745, H * 0.43, 1.18 * k, { t, words: words.theo, look: -0.42, hands: true, mood: 0.1, listen: !says('theo'), nod: !says('theo') })
    table(c, W, H)
    mic(c, W * 0.355, H * 0.655, 0.86 * k, 1); mic(c, W * 0.645, H * 0.655, 0.86 * k, -1)
    vignette(c, W, H)
  }
  /** One person in the middle, close: the shot the caption looks are drawn on. */
  function solo(c, W, H, t, who, words, o = {}) {
    const k = H / 1080
    room(c, W, H, t, o)
    const at = person(c, who, W * (o.x == null ? 0.5 : o.x), H * (o.y || 0.43), (o.s || 1.35) * k, { t, words, look: o.look || 0, hands: o.hands !== false, mood: o.mood || 0.15 })
    mic(c, W * (o.x == null ? 0.5 : o.x) + 250 * k, H * 0.8, 0.95 * k, 1)
    vignette(c, W, H, 0.42)
    return at
  }

  // ---------- a little game ----------
  function game(c, W, H, t) {
    const sp = 330 * (H / 1080), k = H / 1080
    c.fillStyle = lin(c, 0, 0, 0, H, '#3b2a8c', '#b2478f', '#ff9a5a', '#ffd27a'); c.fillRect(0, 0, W, H)
    glow(c, W * 0.7, H * 0.52, H * 0.7, '#ffe08a', 0.7); c.fillStyle = '#fff0bd'; c.beginPath(); c.arc(W * 0.7, H * 0.52, H * 0.12, 0, TAU); c.fill()
    for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(255,255,255,${0.3 + 0.5 * Math.abs(Math.sin(t * 2 + i))})`; c.beginPath(); c.arc(rnd(i) * W, rnd(i + 70) * H * 0.36, 2.4 * k, 0, TAU); c.fill() }
    const hills = (base, amp, par, col, col2, seed) => { c.fillStyle = lin(c, 0, H * (base - amp), 0, H, col, col2); c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W; x += 12) { const q = (x + t * sp * par) / (H * 0.6); c.lineTo(x, H * (base - amp * (0.5 + 0.3 * Math.sin(q + seed) + 0.2 * Math.sin(q * 2.3 + seed * 3)))) } c.lineTo(W, H); c.closePath(); c.fill() }
    hills(0.68, 0.24, 0.12, '#8d3f92', '#5a2b7d', 1); hills(0.76, 0.2, 0.28, '#5b2c84', '#3a1f63', 4); hills(0.84, 0.14, 0.5, '#2f6b74', '#1d3e54', 7)
    // ground tiles
    const gy = H * 0.8; c.fillStyle = '#4a2a2c'; c.fillRect(0, gy, W, H - gy); const tw = 120 * k, off = (t * sp) % tw
    for (let x = -off, i = Math.floor(t * sp / tw); x < W; x += tw, i++) { c.fillStyle = lin(c, 0, gy, 0, H, '#7a4a35', '#3b2030'); rr(c, x + 1, gy, tw - 2, H - gy + 20, 8 * k); c.fill(); c.fillStyle = lin(c, 0, gy, 0, gy + 28 * k, '#b6f23a', '#4f9d2f'); rr(c, x, gy - 6 * k, tw, 30 * k, 10 * k); c.fill(); if (i % 3 === 0) { c.fillStyle = 'rgba(0,0,0,.18)'; rr(c, x + 24 * k, gy + 60 * k, 44 * k, 26 * k, 8 * k); c.fill() } }
    // coins and blocks that pass by; the runner jumps the blocks
    const hx = W * 0.4, period = 2.1, beat = (t + 0.55) % period, jump = beat < 0.95 ? Math.sin((beat / 0.95) * Math.PI) : 0
    for (let j = -1; j < 4; j++) {
      const bx = hx + (j * period - ((t + 0.08) % period) + 0.0) * sp + W * 0.0
      c.save(); c.translate(bx, gy - 6 * k); c.fillStyle = lin(c, 0, -110 * k, 0, 0, '#ff6b5e', '#a82a4c'); c.beginPath(); for (let q = 0; q < 3; q++) { c.moveTo((q * 36 - 54) * k, 0); c.lineTo((q * 36 - 36) * k, -74 * k); c.lineTo((q * 36 - 18) * k, 0) } c.closePath(); c.fill(); c.restore()
      for (let q = 0; q < 5; q++) { const cx = bx + (q - 2) * 66 * k, cy = gy - (190 + 110 * Math.sin((q + 0.5) / 5 * Math.PI)) * k; if (cx < hx + 20 * k) continue; const wob = Math.abs(Math.cos(t * 5 + q)); c.fillStyle = '#c97b12'; c.beginPath(); c.ellipse(cx, cy + 3 * k, 21 * k * wob + 3, 23 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#ffd84a'; c.beginPath(); c.ellipse(cx, cy, 20 * k * wob + 2, 22 * k, 0, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.65)'; c.beginPath(); c.ellipse(cx - 6 * k * wob, cy - 7 * k, 5 * k * wob + 1, 7 * k, 0, 0, TAU); c.fill() }
    }
    // the runner: a lime with legs
    const y = gy - 92 * k - jump * 260 * k, run = t * 15
    c.fillStyle = `rgba(20,8,30,${0.35 - jump * 0.2})`; c.beginPath(); c.ellipse(hx, gy, (62 - jump * 20) * k, 10 * k, 0, 0, TAU); c.fill()
    for (let q = 1; q < 5; q++) { c.fillStyle = `rgba(216,255,134,${0.14 - q * 0.028})`; c.beginPath(); c.arc(hx - q * 34 * k, y + Math.sin(run - q) * 3 * k, (62 - q * 7) * k, 0, TAU); c.fill() }
    c.save(); c.translate(hx, y); c.strokeStyle = '#2c4a10'; c.lineWidth = 15 * k; c.lineCap = 'round'
    for (const d of [0, Math.PI]) { const l = jump > 0 ? 0.9 * Math.cos(d) : Math.sin(run + d); c.beginPath(); c.moveTo(0, 48 * k); c.lineTo(l * 30 * k, 74 * k); c.lineTo((l * 40 + 12) * k, (92 - Math.max(0, -Math.cos(run + d)) * 14) * k); c.stroke() }
    c.rotate(jump > 0 ? jump * -0.24 : Math.sin(run * 2) * 0.03)
    c.fillStyle = rad(c, -18 * k, -22 * k, 96 * k, '#e6ff9a', '#b6f23a', '#5f9a16'); c.beginPath(); c.arc(0, 0, 64 * k, 0, TAU); c.fill(); c.strokeStyle = '#3f6d10'; c.lineWidth = 5 * k; c.stroke()
    c.fillStyle = '#ff5b4e'; c.beginPath(); c.moveTo(-62 * k, -22 * k); c.quadraticCurveTo(0, -44 * k, 62 * k, -22 * k); c.lineTo(62 * k, -4 * k); c.quadraticCurveTo(0, -26 * k, -62 * k, -4 * k); c.closePath(); c.fill()
    c.beginPath(); c.moveTo(-58 * k, -16 * k); c.lineTo(-110 * k, (-26 + Math.sin(t * 18) * 12) * k); c.lineTo(-100 * k, (2 + Math.sin(t * 18 + 1) * 12) * k); c.closePath(); c.fill()
    for (const d of [12, 40]) { c.fillStyle = '#fff'; c.beginPath(); c.ellipse(d * k, 8 * k, 11 * k, 15 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#17240a'; c.beginPath(); c.ellipse((d + 4) * k, 9 * k, 5.5 * k, 8.5 * k, 0, 0, TAU); c.fill() }
    c.strokeStyle = '#23380b'; c.lineWidth = 5 * k; c.beginPath(); c.arc(28 * k, 28 * k, 13 * k, 0.2, Math.PI - 0.4); c.stroke(); c.restore()
    // score
    c.fillStyle = 'rgba(20,10,40,.55)'; rr(c, W * 0.5 - 150 * k, 34 * k, 300 * k, 74 * k, 37 * k); c.fill()
    c.fillStyle = '#ffd84a'; c.beginPath(); c.arc(W * 0.5 - 98 * k, 71 * k, 20 * k, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.font = `800 ${46 * k}px "Poppins ExtraBold", sans-serif`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillText(String(1240 + Math.floor(t * 9) * 10), W * 0.5 - 60 * k, 75 * k)
  }
  /** A stream: the game full screen with the player in a corner box. */
  const CAM = { x: 0.025, y: 0.6, w: 0.27, h: 0.36 }
  function stream(c, W, H, t, words) {
    game(c, W, H, t)
    const x = CAM.x * W, y = CAM.y * H, w = CAM.w * W, h = CAM.h * H, k = H / 1080
    c.save(); c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 30 * k; c.fillStyle = '#000'; rr(c, x, y, w, h, 4 * k); c.fill(); c.restore()
    c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); c.translate(x, y)
    c.fillStyle = lin(c, 0, 0, w, h, '#1c1440', '#101a33'); c.fillRect(0, 0, w, h); glow(c, w * 0.08, h * 0.2, w * 0.6, '#7d4dff', 0.8); glow(c, w * 0.95, h * 0.3, w * 0.55, '#3dffa2', 0.5)
    c.fillStyle = 'rgba(255,255,255,.05)'; for (let i = 0; i < 6; i++) { rr(c, w * (0.04 + i * 0.165), h * 0.06, w * 0.13, h * 0.2, 6 * k); c.fill() }
    person(c, 'kit', w * 0.5, h * 0.47, 0.98 * k, { t, words, look: 0.25, mood: 0.35, hands: false }); mic(c, w * 0.79, h * 0.86, 0.5 * k, 1)
    c.restore()
  }

  /** The seconds a line of speech takes, word by word: longer words take longer, a comma or a stop is a breath. */
  function speak(text, start = 0, pace = 1, breath = 1) {
    let t = start; const out = []
    for (const w of text.split(/\s+/).filter(Boolean)) { const n = w.replace(/[^a-z0-9]/gi, '').length, d = (0.13 + n * 0.042) * pace; out.push({ w, s: Math.round(t * 100) / 100, e: Math.round((t + d) * 100) / 100 }); t += d + 0.03 + (/[.?!]$/.test(w) ? 0.26 * breath : /,$/.test(w) ? 0.12 * breath : 0) }
    return out
  }
  window.ART = { PEOPLE, CAM, person, mic, room, table, talkShow, solo, game, stream, speak, mouthAt, vignette, glow, rr, lin, rad, ease, clamp, mix, drift, rnd, alpha, shade }
})()
