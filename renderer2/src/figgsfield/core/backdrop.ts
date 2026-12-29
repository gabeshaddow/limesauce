// The soft coloured light behind a tile that loads or failed, and the swatch of a model without a picture.
import type { MakeKind } from "./kinds.ts";

/** Numbers from 0 to 1, always the same row of them for the same text. */
function drawFrom(text: string): (from: number, to: number) => number {
  let state = 5381;
  for (const char of text) state = Math.imul(state ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return (from, to) => {
    state = (state + 0x9e3779b9) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d);
    mixed = Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39);
    return Math.round(from + ((mixed ^ (mixed >>> 15)) >>> 0) / 0x100000000 * (to - from));
  };
}

const tint = (light: number, strength: number, hue: number, solid = 100) => `oklch(${light} ${strength} ${hue} / ${solid}%)`;

/** Background of a tile, always the same for the same id. Rows keep it, so an old tile keeps the one it has.
    Two wide lamps, one from the side and one from below, over a dark wall. A video also gets darker sides, like a cinema. */
export function tileArt(kind: MakeKind, id: string): string {
  const draw = drawFrom(`${kind} ${id}`);
  const wall = draw(0, 359), lamp = (wall + draw(290, 430)) % 360;
  const side = draw(0, 1) * 100, edge = tint(0.12, 0.02, wall, 55);
  const layers = [
    `radial-gradient(72% 110% at ${side}% ${draw(0, 60)}%, ${tint(0.62, 0.13, lamp, 75)}, transparent 74%)`,
    `radial-gradient(96% 64% at ${draw(20, 80)}% 100%, ${tint(0.44, 0.11, wall, 70)}, transparent 78%)`,
    `linear-gradient(${draw(100, 260)}deg, ${tint(0.31, 0.07, lamp)}, ${tint(0.2, 0.05, wall)})`,
  ];
  if (kind === "video") layers.unshift(`linear-gradient(90deg, ${edge}, transparent 22% 78%, ${edge})`);
  return layers.join(", ");
}

/** Swatch of a model that has no picture. */
export const modelArt = (kind: MakeKind, modelId: string): string => tileArt(kind, modelId);

/* Grey specks from one channel of the noise, half see-through. */
const speck = "0.8 0 0 0 0.1 ".repeat(3) + "0 0 0 0 0.45";
const noise = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='specks'><feTurbulence type='fractalNoise' baseFrequency='0.75' numOctaves='3' stitchTiles='stitch'/>`
  + `<feColorMatrix values='${speck}'/></filter><path d='M0 0h160v160H0z' filter='url(#specks)'/></svg>`;
/** CSS url(...) of the fine grain laid over drawn backgrounds. */
export const GRAIN: string = `url("data:image/svg+xml,${encodeURIComponent(noise)}")`;
