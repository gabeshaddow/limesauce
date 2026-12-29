// Writes the LimeSauce lime mark as clean vector art (brand/final/*.svg). Run: node brand/build-lime.cjs
// Traced from the LimeSauce logo (assets/brand/limesauce-logo-source.webp, 2000 x 1116). Every number below was measured
// on that image in its own pixels, so the SVGs use the source pixel grid as their coordinate system:
//   - the arc is a circle, centre (380.5, 521.5), radius 244 (least-squares fit to the outline, mean error 1.3 px)
//   - the cut edge is the 45 degree line x + y = 884.5, so the wedge is a little more than half the lime
//   - rings from the outside in: light glossy lip (237-244), dark peel (215-237), pale rind (196-215)
//   - four segments split by pale pith lines at 0, 45 and 90 degrees from the centre, with a pale band along the cut
//   - one thick drip off the lower right of the peel, a drop of radius 25.5 at (565.5, 750)
// Outputs: limesauce-mark.svg (full detail), limesauce-mark-small.svg (24 px: no drip, thicker pith),
// limesauce-mark-tiny.svg (16 px: flat colours, two pith lines, no drip), and icon-*.svg wrappers with the
// icon framing. No gradients reference anything outside the file; nothing raster is embedded.
const fs = require('node:fs');
const path = require('node:path');

const C = [380.5, 521.5];
const R = 244;
const CUT = 884.5; // x + y = CUT is the straight edge
const rad = (d) => (d * Math.PI) / 180;
const f = (n) => Math.round(n * 10) / 10;

// A dense polygon for the circle, then clipped by half-planes (Sutherland-Hodgman).
function circlePoly(r, n = 240) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([C[0] + r * Math.cos(a), C[1] + r * Math.sin(a)]); }
  return pts;
}
// Keep the side where fn(p) >= 0. fn must be affine.
function clip(poly, fn) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const fa = fn(a), fb = fn(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
  }
  return out;
}
const beyondCut = (inset) => (p) => p[0] + p[1] - (CUT + inset * Math.SQRT2);
// Points p turned clockwise (screen) from the ray at angle a, at least g away from it.
const cwOf = (a, g) => (p) => Math.cos(rad(a)) * (p[1] - C[1]) - Math.sin(rad(a)) * (p[0] - C[0]) - g;
const ccwOf = (a, g) => (p) => -(Math.cos(rad(a)) * (p[1] - C[1]) - Math.sin(rad(a)) * (p[0] - C[0])) - g;

// Round every sharp corner (turn > 25 degrees) with radius r, using a quadratic curve through the corner.
function roundedPath(poly, r, rTip) {
  const n = poly.length;
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const turn = (i) => {
    const p = poly[(i - 1 + n) % n], c = poly[i], q = poly[(i + 1) % n];
    const a1 = Math.atan2(c[1] - p[1], c[0] - p[0]), a2 = Math.atan2(q[1] - c[1], q[0] - c[0]);
    let d = Math.abs(a2 - a1); if (d > Math.PI) d = 2 * Math.PI - d; return d;
  };
  const corners = [];
  for (let i = 0; i < n; i++) if (turn(i) > rad(25)) corners.push(i);
  if (!corners.length) return 'M' + poly.map((p) => f(p[0]) + ' ' + f(p[1])).join('L') + 'Z';
  // Walk from a corner along the outline by distance d (dir +1 forward, -1 back) and return the point and index.
  const walk = (i, d, dir) => {
    let cur = poly[i], j = i;
    for (let k = 0; k < n; k++) {
      const nj = (j + dir + n) % n, nx = poly[nj], l = len(cur, nx);
      if (l >= d) { const t = d / l; return { p: [cur[0] + t * (nx[0] - cur[0]), cur[1] + t * (nx[1] - cur[1])], j }; }
      d -= l; cur = nx; j = nj;
    }
    return { p: cur, j };
  };
  let d = '';
  const ends = corners.map((i) => {
    const rr = typeof rTip === 'function' ? rTip(poly[i], r) : r;
    return { i, a: walk(i, rr, -1), b: walk(i, rr, 1) };
  });
  ends.forEach((e, k) => {
    const next = ends[(k + 1) % ends.length];
    if (k === 0) d += `M${f(e.a.p[0])} ${f(e.a.p[1])}`;
    d += `Q${f(poly[e.i][0])} ${f(poly[e.i][1])} ${f(e.b.p[0])} ${f(e.b.p[1])}`;
    // straight run (or arc samples) from after this corner to before the next one
    let j = (e.b.j + 1) % n; const stop = next.a.j;
    let guard = 0;
    while (j !== (stop + 1) % n && guard++ < n) { if (j !== next.i) d += `L${f(poly[j][0])} ${f(poly[j][1])}`; j = (j + 1) % n; }
    d += `L${f(next.a.p[0])} ${f(next.a.p[1])}`;
  });
  return d + 'Z';
}

// The wedge outline at radius r: the disc clipped by the cut edge (inset moves the cut inwards).
const wedge = (r, inset = 0) => clip(circlePoly(r), beyondCut(inset));

// Segments between the pith lines. g = half the pith width, band = pale band along the cut.
function segments({ g, band, rSeg, angles }) {
  const out = [];
  for (let k = 0; k < angles.length - 1; k++) {
    let poly = circlePoly(rSeg);
    const a0 = angles[k], a1 = angles[k + 1];
    poly = k === 0 ? clip(poly, beyondCut(band)) : clip(poly, cwOf(a0, g));
    poly = k === angles.length - 2 ? clip(poly, beyondCut(band)) : clip(poly, ccwOf(a1, g));
    out.push(poly);
  }
  return out;
}
// Tips near the centre get a bigger round than the outer corners, like the source.
const tipAware = (tipR) => (p, r) => (Math.hypot(p[0] - C[0], p[1] - C[1]) < 60 ? tipR : r);

const DRIP = 'M587 640C579 662 575 688 577 712C579 724 591 733 591 750A25.5 25.5 0 0 1 540 750C540 738 546 728 547 719C547 712 541 707 528 706Z';
const DRIP_SMALL = ''; // the 16 and 24 px marks leave the drip out

function markSvg({ id, viewBox, size, detail }) {
  const outer = roundedPath(wedge(R - 0.5), 9);
  const peel = roundedPath(wedge(237), 8);
  const ring = roundedPath(wedge(detail === 'full' ? 215 : 211), 7);
  const segOpts = detail === 'full' ? { g: 5.2, band: 16, rSeg: 196.5, angles: [-45, 0, 45, 90, 135] }
    : detail === 'small' ? { g: 9, band: 22, rSeg: 188, angles: [-45, 0, 45, 90, 135] }
      : { g: 13, band: 30, rSeg: 178, angles: [-45, 45, 135] };
  const segs = segments(segOpts).map((p) => roundedPath(p, detail === 'tiny' ? 16 : 12, tipAware(detail === 'tiny' ? 24 : 17)));
  const P = `ls-${id}`;
  const drip = detail === 'full' ? DRIP : DRIP_SMALL;
  const defs = detail === 'tiny' ? '' : `
  <defs>
    <linearGradient id="${P}-lip" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop offset="0" stop-color="#7cc52a"/><stop offset="1" stop-color="#55a611"/></linearGradient>
    <linearGradient id="${P}-peel" x1="560" y1="360" x2="330" y2="760" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#5aae10"/><stop offset=".55" stop-color="#3f9806"/><stop offset="1" stop-color="#338f02"/></linearGradient>
    <linearGradient id="${P}-rind" x1="0" y1="340" x2="0" y2="770" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#f4ffdc"/><stop offset=".55" stop-color="#e2fca6"/><stop offset="1" stop-color="#d6fb7c"/></linearGradient>
    <radialGradient id="${P}-flesh" cx="380.5" cy="521.5" r="200" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#d0f548"/><stop offset=".5" stop-color="#bbed1c"/><stop offset="1" stop-color="#9adc0e"/></radialGradient>
    <linearGradient id="${P}-gloss" x1="0" y1="340" x2="0" y2="640" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".62"/><stop offset=".4" stop-color="#fff" stop-opacity=".22"/><stop offset=".75" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="${P}-drip" x1="0" y1="640" x2="0" y2="776" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4ea40c"/><stop offset=".5" stop-color="#66b51b"/><stop offset="1" stop-color="#5aad14"/></linearGradient>
    <clipPath id="${P}-segs">${segs.map((d) => `<path d="${d}"/>`).join('')}</clipPath>
    <clipPath id="${P}-all"><path d="${outer}"/>${drip ? `<path d="${drip}"/>` : ''}</clipPath>
  </defs>`;
  const flat = detail === 'tiny';
  const body = [
    drip && `<path d="${drip}" fill="url(#${P}-drip)"/>`,
    `<path d="${outer}" fill="${flat ? '#3f9806' : `url(#${P}-lip)`}"/>`,
    !flat && `<path d="${peel}" fill="url(#${P}-peel)"/>`,
    `<path d="${ring}" fill="${flat ? '#eafcc0' : `url(#${P}-rind)`}"/>`,
    `<g fill="${flat ? '#b5ec1e' : `url(#${P}-flesh)`}">${segs.map((d) => `<path d="${d}"/>`).join('')}</g>`,
    !flat && `<g clip-path="url(#${P}-segs)" fill="none" stroke="#4f9a00" stroke-opacity=".4" stroke-width="7">${segs.map((d) => `<path d="${d}"/>`).join('')}</g>`,
    !flat && `<rect x="150" y="300" width="520" height="520" fill="url(#${P}-gloss)" clip-path="url(#${P}-all)"/>`,
    drip && `<path d="M583 742c3 4 4 10 2 15" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="4.5" stroke-linecap="round"/>`,
    drip && `<path d="M547 724c-3 8-6 14-6 26" fill="none" stroke="#2f8a00" stroke-opacity=".35" stroke-width="4" stroke-linecap="round"/>`,
  ].filter(Boolean).join('\n  ');
  const wh = size ? ` width="${size}" height="${size}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${wh}>${defs}
  ${body}
</svg>
`;
}

// Framing. MARK: the whole lime with even room around it (UI, favicon and the comparison). The icon views are
// tight boxes around the lime, used inside the app icon tile.
const VIEW = {
  mark: '157 303 512 512',
  icon: '188 330 450 450', // lime + drip: x 199..625, y 340..776
  iconSmall: '190 331 444 444', // no drip: x 199..625, y 340..765
};

// The app icon: the lime on a near-black rounded square, like the logo on black. The lime's cut edge and rind
// are near white, so without a dark plate they vanish on a light taskbar, Explorer or Start menu. The tile fills
// the canvas with a small margin (Windows 11 taskbar icons have no extra padding) and has a hairline light edge so
// it still separates from a dark taskbar. Small sizes use a bigger lime and the simplified marks.
function tileSvg({ id, detail, lime, margin, radius }) {
  const inner = markSvg({ id, viewBox: detail === 'full' ? VIEW.icon : VIEW.iconSmall, detail })
    .replace(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="([^"]+)">/, (m, vb) => {
      const o = (512 - lime) / 2;
      return `<svg x="${o}" y="${o}" width="${lime}" height="${lime}" viewBox="${vb}">`;
    }).trim();
  const w = 512 - margin * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs><linearGradient id="tile-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a2016"/><stop offset="1" stop-color="#07090a"/></linearGradient>
  <radialGradient id="glow-${id}" cx=".5" cy=".55" r=".5"><stop offset="0" stop-color="#a3ff12" stop-opacity=".16"/><stop offset="1" stop-color="#a3ff12" stop-opacity="0"/></radialGradient></defs>
  <rect x="${margin}" y="${margin}" width="${w}" height="${w}" rx="${radius}" fill="url(#tile-${id})"/>
  <rect x="${margin}" y="${margin}" width="${w}" height="${w}" rx="${radius}" fill="url(#glow-${id})"/>
  <rect x="${margin + 3}" y="${margin + 3}" width="${w - 6}" height="${w - 6}" rx="${radius - 3}" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="6"/>
  ${inner}
</svg>
`;
}

function build(outDir) {
  const files = {
    'limesauce-mark.svg': markSvg({ id: 'm', viewBox: VIEW.mark, detail: 'full' }),
    'limesauce-mark-small.svg': markSvg({ id: 's', viewBox: VIEW.iconSmall, detail: 'small' }),
    'limesauce-mark-tiny.svg': markSvg({ id: 't', viewBox: VIEW.iconSmall, detail: 'tiny' }),
    // app icon tiles: 32 px and up, 24 px, 16 px
    'icon.svg': tileSvg({ id: 'i', detail: 'full', lime: 404, margin: 16, radius: 112 }),
    'icon-small.svg': tileSvg({ id: 'is', detail: 'small', lime: 432, margin: 8, radius: 104 }),
    'icon-tiny.svg': tileSvg({ id: 'it', detail: 'tiny', lime: 456, margin: 0, radius: 96 }),
  };
  if (outDir) { fs.mkdirSync(outDir, { recursive: true }); for (const [n, s] of Object.entries(files)) fs.writeFileSync(path.join(outDir, n), s); }
  return files;
}

// The app's copies, framed tight so the lime fills the box it is given: the logo component imports the two in
// src/brand/limesauce, and public/limesauce-mark.svg is the boot splash and the page icon in index.html.
function buildApp(rendererDir) {
  const files = {
    'src/brand/limesauce/mark.svg': markSvg({ id: 'ui', viewBox: VIEW.icon, detail: 'full' }),
    'src/brand/limesauce/mark-small.svg': markSvg({ id: 'uis', viewBox: VIEW.iconSmall, detail: 'small' }),
    'public/limesauce-mark.svg': markSvg({ id: 'boot', viewBox: VIEW.icon, detail: 'full' }),
  };
  for (const [n, s] of Object.entries(files)) { const f = path.join(rendererDir, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); }
  return files;
}
module.exports = { build, buildApp, markSvg, tileSvg, VIEW, C, R, CUT };

if (require.main === module) {
  const files = { ...build(path.join(__dirname, 'final')), ...buildApp(path.join(__dirname, '..', 'renderer2')) };
  console.log('wrote', Object.keys(files).join(', '));
}
