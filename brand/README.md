# LimeSauce brand

LimeSauce is a glassy, local-first creative app: lime green, playful, with the feeling that you can make
anything here.

**Trademark guardrail.** The name, wordmark and icon are LimeSauce's own. Never put another company's name, logo or
screens in brand art. The lime mark is the LimeSauce logo (source image: `assets/brand/limesauce-logo-source.webp`),
redrawn as vector in code.

## Logo

The LimeSauce logo: a glossy lime wedge with a light rind, four segments and a drip, then **Lime** in bright lime and
**Sauce** in off-white, on black. It replaced the earlier play-wedge mark on 2026-12-20.

The mark is traced by `build-lime.cjs` from numbers measured on the source image, in its own pixel grid:
the arc is a circle at (380.5, 521.5) with radius 244 (fitted to the outline, mean error 1.3 px), the cut is the
45 degree line x + y = 884.5, then the rings from the outside in (glossy lip, dark peel, pale rind), four
segments split by pith lines at 0, 45 and 90 degrees from the centre, and one drip. Silhouette overlap with the
source is 98.8%; `sheets/lime-vs-source.png` shows the two side by side with a difference image.

| File | What |
|---|---|
| `final/limesauce-mark.svg` | The lime, full detail, with room around it (viewBox on the source pixel grid) |
| `final/limesauce-mark-small.svg` | 24 px: no drip, thicker pith |
| `final/limesauce-mark-tiny.svg` | 16 px: flat colours, two pith lines |
| `final/limesauce-mark-512.png`, `-1024.png` | The lime on transparency |
| `final/icon.svg`, `icon-small.svg`, `icon-tiny.svg` | The app icon tiles (32 px and up, 24 px, 16 px) |
| `final/icon-{16,24,32,48,64,128,256,512,1024}.png`, `final/icon.ico` | The app icon; the ICO holds 16 to 256 |
| `../assets/brand/limesauce-lime-cutout.png` | The raster lime cut off the black, no dark halo (reference only) |
| `../renderer2/src/brand/limesauce/`, `../renderer2/public/limesauce-mark.svg` | The app's copies (logo component, boot splash, page icon) |

**App icon.** The lime on a near-black rounded square, like the logo on black. The rind and cut edge are near
white, so the lime alone disappears on a light taskbar, Explorer or Start menu; the tile keeps it the same
everywhere. Windows 11 shows taskbar icons edge to edge, so the tile fills the canvas with a small margin and a
hairline light edge for dark taskbars. `sheets/icon-sizes.png` shows every size on dark and light and on a
simulated taskbar. Windows only: the app has no Mac build, so there is no .icns, and it has no tray icon.

**In the app** every brand spot reads `renderer2/src/components/brand/LimeSauceLogo.tsx`: `LimeMark` (the lime) and
`LimeSauceLogo` (lime and wordmark). The rail, Welcome (also About LimeSauce), Settings > Credits, the boot
splash and the page icon use it.

## Wordmark

`wordmark/wordmark-on-dark.svg` and `wordmark-on-light.svg`, each with a PNG. On dark: **Lime** #b4fe02 (sampled
from the logo) and **Sauce** #f8faee. On light: **Lime** #437600 (5.0:1 on the light page, 5.5:1 on white, so it passes WCAG AA at the rail's 15 px) and **Sauce**
#141810. Set in Geist at weight 800 with about -0.035em tracking, the closest heavy geometric face the app ships;
the logo's letters are a little narrower in a, c and e. The Latin subset is embedded, so the SVG looks the same on
any machine. In the app the colours are the tokens `--color-brand-lime` and `--color-brand-sauce`.

## Color

This table is generated from `renderer2/src/design/tokens.css`, the single source of truth (see `tokens.json`).
Lime is the only accent. The status colors (ok, warn, bad, live) are never used as decoration.

| Token | Dark | Light |
|---|---|---|
| lime-300 | #c8ff6e | #c8ff6e |
| lime-400 | #b6ff3b | #b6ff3b |
| lime-500 | #a3ff12 | #a3ff12 |
| lime-700 | #4d7c0f | #4d7c0f |
| lime-900 | #1d3006 | #1d3006 |
| bg | #07090a | #f3f5f0 |
| surface | #101315 | #ffffff |
| elevated | #1a1e20 | #e8ece4 |
| line | #262b2e | #d9ded4 |
| ink | #f1f4ef | #141810 |
| ok | #5ee6b0 | #17704a |
| warn | #f6bd57 | #8a5a00 |
| bad | #ff7a6b | #b3261e |
| live | #ff3b30 | #d92d20 |
| action-fill | #a3ff12 | #4d7c0f |
| action-ink | #0b1400 | #ffffff |
| glass-bg | #15191b at 72% | #ffffff at 78% |
| glass-border | white at 7% | #141810 at 8% |

## Type

Geist is used for everything, and Geist Mono for code and logs. Spacing sits on a 4/8 px grid.

| Step | Size | Use |
|---|---|---|
| micro | 11px | Tiny labels, chart ticks |
| caption | 12px | Captions, meta lines, chips |
| body | 13px | Body text, list rows |
| lead | 15px | Lead lines, card titles |
| section | 16px | Section headers |
| title | 24px | Page titles, card numbers |
| stat | 34px | Big stat numbers |
| display | 40px | Greeting, hero |

## Voice

Short, cheeky, plain English. Never cringe, never emoji, and no em dashes in the UI. Examples from the app:

| Where | Copy |
|---|---|
| Boot | "Cooking the sauce..." |
| A job finished | "Sauce ready." |
| Download | "Saved a copy. Original untouched." |
| Home | "What do you want to make?" |

## Motion and sound

Motion runs 150 to 250 ms with ease-out. A finished download or job flashes lime once. A short two-note pop
plays only when UI sounds are on, and they are off by default. Every animation has a reduced-motion fallback.

## Other deliverables

| File | What |
|---|---|
| `splash/splash.html`, `splash-snippet.html` | Boot splash: the lime, the wordmark and "Cooking the sauce...", with a gentle bob (none under reduced motion). The same snippet is the app's boot screen in `renderer2/index.html`. |
| `installer/sidebar.bmp`, `header.bmp` | NSIS installer art: 164 x 314 and 150 x 57, 24-bit, with PNG copies beside them (the BMPs are the PNGs saved by Pillow). |
| `banner/readme-banner.png` | README hero banner, 1280 x 640. |

## Rebuild

```
node brand/build-lime.cjs
npx electron brand/rasterize.cjs brand/jobs-icon.json
node brand/ico.cjs
py -I brand/cutout-source.py
node brand/build-wordmark.cjs
npx electron brand/rasterize.cjs brand/jobs-wordmark.json
npx electron brand/rasterize.cjs brand/jobs-art.json
py -I -c "from PIL import Image; [Image.open(f'brand/installer/{n}.png').convert('RGB').save(f'brand/installer/{n}.bmp') for n in ('sidebar','header')]"
node brand/build-tokens.cjs
```

## Licenses

- Geist and Geist Mono: SIL Open Font License 1.1 (Vercel).
- The lime mark and wordmark design: the LimeSauce logo. The vector redraw, art and code in this folder: original to this repo.
