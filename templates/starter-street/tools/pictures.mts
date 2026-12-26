/**
 * The street's pictures, drawn from numbers: the hides of the animals (one
 * picture for all of them, in fields), the wood of the crates and barrels, the
 * ball's panels and the paving.
 */
import type { Paint } from './mesh.mts';
import { drawn, hash, lit, mixed, noise, wood, type Rgb } from './paint.mts';

// ---- hides -------------------------------------------------------------------------------

const HIDES = 512;
/** A field of the hides' picture in its pixels, a little inside its borders so that nothing of the next one shows. */
const field = (x: number, y: number, wide: number, high: number): Paint => ({ from: [(x + 3) / HIDES, (y + 3) / HIDES], to: [(x + wide - 3) / HIDES, (y + high - 3) / HIDES] });

const PLAIN: Readonly<Record<'pink' | 'ivory' | 'dark' | 'red' | 'yellow' | 'nose', Rgb>> = { pink: [226, 168, 156], ivory: [232, 222, 196], dark: [46, 40, 38], red: [196, 48, 40], yellow: [226, 170, 60], nose: [58, 48, 46] };
const PLAIN_AT = Object.keys(PLAIN) as (keyof typeof PLAIN)[];

/** Round it (from its left side over the back, the right side and the belly) and along it, from tail to head or from top to bottom. */
export const HIDE = {
  cow: field(0, 0, 256, 256),
  cowHead: field(256, 0, 128, 128),
  cowLeg: field(256, 128, 128, 128),
  dog: field(0, 256, 256, 128),
  dogHead: field(256, 256, 128, 128),
  hen: field(0, 384, 256, 128),
  ...Object.fromEntries(PLAIN_AT.map((name, i) => [name, field(384 + 64 * (i % 2), 64 * Math.floor(i / 2), 64, 64)])),
} as Readonly<Record<'cow' | 'cowHead' | 'cowLeg' | 'dog' | 'dogHead' | 'hen' | keyof typeof PLAIN, Paint>>;

/** The cow's patches: where round and along it, and how wide and long (all in shares of the hide). */
const PATCHES: readonly (readonly [u: number, v: number, wide: number, long: number])[] = [
  [0.12, 0.2, 0.15, 0.15], [0.3, 0.52, 0.13, 0.17], [0.05, 0.74, 0.12, 0.13], [0.42, 0.24, 0.12, 0.11], [0.5, 0.66, 0.12, 0.18], [0.62, 0.36, 0.1, 0.1], [0.24, 0.9, 0.2, 0.1], [0.92, 0.46, 0.08, 0.09],
];
const WHITE: Rgb = [236, 232, 224];
const BLACK: Rgb = [44, 40, 40];
const round = (d: number): number => d - Math.round(d);

function cowHide(u: number, v: number): Rgb {
  const edge = 0.7 * (noise(u * 6, v * 6, 6) - 0.5) + 0.34 * (noise(u * 14, v * 14, 14) - 0.5) + 0.12 * (noise(u * 36, v * 36, 36) - 0.5);
  const inside = PATCHES.some(([pu, pv, w, l]) => Math.hypot(round(u - pu) / w, (v - pv) / l) + edge < 1);
  return lit(inside ? BLACK : WHITE, 0.94 + 0.1 * noise(u * 40, v * 60, 40));
}

/** What lies at a point of the hides' picture. */
function hide(x: number, y: number): Rgb {
  const inField = (x0: number, y0: number, w: number, h: number): [number, number] | null => (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h ? [(x - x0) / w, (y - y0) / h] : null);
  const grain = 0.92 + 0.14 * noise(x / 3, y / 5, 512);
  let at = inField(0, 0, 256, 256);
  if (at !== null) return cowHide(...at);
  // The cow's head is black with a white blaze down its face (u = 0.25 is its upper side); its legs are white below the knee.
  if ((at = inField(256, 0, 128, 128)) !== null) return lit(Math.abs(round(at[0] - 0.25)) < 0.06 + 0.04 * at[1] + 0.02 * noise(at[1] * 9, 3, 9) ? WHITE : BLACK, grain);
  if ((at = inField(256, 128, 128, 128)) !== null) return lit(at[1] < 0.3 + 0.16 * noise(at[0] * 6, 1, 6) ? BLACK : WHITE, grain);
  // The dog is brown, darker along its back and light below.
  const brown = (u: number): Rgb => mixed(mixed([170, 120, 72], [98, 64, 40], Math.max(0, Math.cos(2 * Math.PI * (u - 0.25))) ** 2), [232, 214, 184], Math.max(0, -Math.cos(2 * Math.PI * (u - 0.25)) - 0.35) * 1.4);
  if ((at = inField(0, 256, 256, 128)) !== null) return lit(brown(at[0]), grain);
  if ((at = inField(256, 256, 128, 128)) !== null) return lit(brown(at[0]), grain);
  // The hen's feathers: rows of scales, darker toward the tail.
  if ((at = inField(0, 384, 256, 128)) !== null) {
    const row = Math.floor(at[1] * 16);
    const across = at[0] * 20 + (row % 2) * 0.5;
    const edge = Math.hypot((across - Math.floor(across) - 0.5) * 1.6, at[1] * 16 - row) > 0.82;
    return lit(mixed([186, 104, 52], [120, 60, 34], Math.max(0, 0.7 - at[1] * 1.6)), (edge ? 0.76 : 1) * grain);
  }
  const plain = PLAIN_AT[2 * Math.floor(y / 64) + (x >= 448 ? 1 : 0)];
  return lit(plain === undefined ? WHITE : PLAIN[plain], 0.97 + 0.05 * noise(x / 4, y / 4, 512));
}
export const hides = (): Promise<Uint8Array> => drawn(HIDES, hide);

// ---- wood --------------------------------------------------------------------------------

/** A crate's side: a frame of boards round upright planks, a brace across, nails. */
export const crate = (): Promise<Uint8Array> => {
  const n = 256;
  const frame = n * 0.13;
  const base: Rgb = [182, 134, 84];
  return drawn(n, (x, y) => {
    const edge = Math.min(x, y, n - 1 - x, n - 1 - y);
    const brace = Math.abs(x - y) / Math.SQRT2;
    const corners = [frame / 2, n - 1 - frame / 2];
    if (corners.some((a) => corners.some((b) => Math.hypot(x - a, y - b) < n * 0.014))) return [62, 58, 54];
    if (edge < frame) {
      const c = Math.min(y, n - 1 - y) < frame ? wood(x, y, base, 3) : wood(y, x, base, 5);
      return edge < 2 ? lit(c, 0.7) : edge > frame - 2 ? lit(c, 0.55) : c;
    }
    if (brace < frame * 0.5) return lit(wood(x + y, Math.round((x - y) / 1.4) + 200, base, 9), brace > frame * 0.5 - 2 ? 0.55 : 1);
    const plank = (n - 2 * frame) / 5;
    return lit(wood(y, x, base, 11 + Math.floor((x - frame) / plank)), (x - frame) % plank < 2 ? 0.35 : 0.72);
  });
};

/** Six boards side by side, their ends nailed down. */
export const boards = (): Promise<Uint8Array> => {
  const n = 256;
  const wide = n / 6;
  return drawn(n, (x, y) => {
    const board = Math.floor(x / wide);
    const across = x - board * wide;
    if (across < 2) return [52, 38, 28];
    const nail = [14, n - 15].some((ny) => [wide * 0.3, wide * 0.72].some((nx) => Math.hypot(across - nx, y - ny) < 2.6));
    return nail ? [70, 66, 62] : lit(wood(y, x, [158, 118, 78], 50 + board), 0.86 + 0.2 * hash(board, 9));
  });
};

/** The barrel's and the stall's picture: staves and hoops in the upper half, below it a lid, striped cloth and plain wood. */
export const STAVES: Paint = { from: [0, 0.004], to: [1, 0.496] };
export const LID: Paint = { from: [0.02, 0.52], to: [0.48, 0.98] };
export const CLOTH: Paint = { from: [0.51, 0.51], to: [0.99, 0.74] };
export const TIMBER: Paint = { from: [0.51, 0.76], to: [0.99, 0.99] };
const HOOPS = [0.07, 0.31, 0.69, 0.93];
export const things = (): Promise<Uint8Array> => {
  const n = 512;
  const oak: Rgb = [150, 100, 60];
  return drawn(n, (x, y) => {
    if (y < n / 2) {
      const v = y / (n / 2);
      const hoop = Math.min(...HOOPS.map((h) => Math.abs(v - h)));
      if (hoop < 0.03) return lit([96, 98, 104], (0.82 + 0.36 * hash(x >> 2, y)) * (hoop > 0.023 ? 0.6 : 1));
      const stave = n / 16;
      return lit(wood(y, x, oak, Math.floor(x / stave)), x % stave < 3 ? 0.42 : 1);
    }
    if (x >= n / 2) return y < n * 0.75 ? lit(Math.floor(x / 16) % 2 === 0 ? [214, 72, 56] : [244, 236, 220], 0.96 + 0.06 * noise(x / 2, y / 2, 4096)) : wood(x, y, [168, 122, 78], 40);
    // The ends of the staves round a lid of planks, which lies deeper than they stand.
    const from = Math.hypot(x / n - (LID.from[0] + LID.to[0]) / 2, y / n - (LID.from[1] + LID.to[1]) / 2) / ((LID.to[0] - LID.from[0]) / 2);
    if (from > 0.9) return lit(oak, 1.2 - 0.2 * hash(x, y));
    const plank = n / 14;
    return lit(wood(y, x, lit(oak, 1.12), 20 + Math.floor(x / plank)), x % plank < 3 ? 0.45 : Math.min(1, 0.4 + (0.9 - from) * 6));
  });
};

/** The ball: six panels in two colours, and its poles. */
export const ball = (): Promise<Uint8Array> => {
  const n = 256;
  return drawn(n, (x, y) => (y < n * 0.07 || y > n * 0.93 || Math.floor((x / n) * 6) % 2 === 1 ? [246, 240, 228] : [214, 62, 48]));
};

// ---- the ground --------------------------------------------------------------------------

/** Setts in rows, each a little lighter or darker than the next, half a sett over from row to row. */
export const setts = (): Promise<Uint8Array> => {
  const n = 512;
  const rows = 8;
  const across = 6;
  return drawn(n, (x, y) => {
    const row = Math.floor((y / n) * rows);
    const along = (x / n) * across + (row % 2) * 0.5;
    const stone = Math.floor(along) % across;
    const [u, v] = [Math.abs(along - Math.floor(along) - 0.5) * 2, Math.abs((y / n) * rows - row - 0.5) * 2];
    // Rounded corners, and joints of sand.
    const outside = Math.max(0, u - 0.8) ** 3 * 60 + Math.max(0, v - 0.74) ** 3 * 34;
    if (outside > 0.24) return lit([128, 122, 112], 0.9 + 0.2 * hash(x, y));
    const tone = 0.84 + 0.26 * hash(stone + 7, row + 3);
    return lit(mixed([150, 150, 152], [156, 146, 134], hash(stone, row)), tone * (0.94 + 0.12 * noise(x / 6, y / 6, 4096)) * (1 - 0.35 * outside));
  });
};

/** Slabs of a pavement, two metres of it: rows of half a metre, each slab a little lighter or darker than the next. */
export const slabs = (): Promise<Uint8Array> => {
  const n = 512;
  const rows = 4;
  return drawn(n, (x, y) => {
    const row = Math.floor((y / n) * rows);
    const along = (x / n) * 3 + [0, 0.5, 0.2, 0.7][row]!;
    const slab = Math.floor(along) % 3;
    const [u, v] = [(along - Math.floor(along)) * (n / 3), y % (n / rows)];
    if (u < 3 || v < 3) return lit([128, 126, 122], 0.9 + 0.2 * hash(x, y));
    const tone = 0.88 + 0.14 * hash(slab + 3, row + 11);
    return lit([176, 173, 166], tone * (0.95 + 0.07 * noise(x / 16, y / 16, 32, 32) + 0.05 * hash(x >> 1, y >> 1)) * (u < 5 || v < 5 ? 1.07 : 1));
  });
};
