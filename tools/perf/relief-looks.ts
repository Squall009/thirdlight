/**
 * The walls and paving of the carving trial (relief-game.ts) as texture sets: old brick, rock-faced coursed stone,
 * rubble and setts, each with the heights its walls are carved to. Engine-owned test data, not art: made from fixed
 * numbers, the same at every size, every map seamless left–right and top–bottom.
 *
 * They lie on the build grid (a 4 m tile), and no joint lies on a line of it: where a wall ends, half a joint would
 * stand on its corner. The rows of a set are the same on every wall, so they meet round one.
 */
import type { SetLook } from '../voxel-bench/texture-sets';

export const RELIEF_SETS = ['brick', 'ashlar', 'rubble', 'setts'] as const;
export type ReliefSet = (typeof RELIEF_SETS)[number];

/** Metres a tile covers: the construction grid's, every set's. */
const TILE_M = 4;

type Rgb = readonly [number, number, number];

/** A number in [0, 1) for a place on a lattice, the same on every run. */
function hash(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 15), 668265263);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const wrap = (a: number, n: number): number => ((a % n) + n) % n;
const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const scale3 = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k];

/** Value noise (0–1) with `period` cells a tile at a point of it (metres). */
function noise(x: number, y: number, period: number, seed: number): number {
  const px = (x / TILE_M) * period;
  const py = (y / TILE_M) * period;
  const [ix, iy] = [Math.floor(px), Math.floor(py)];
  const [fx, fy] = [px - ix, py - iy];
  const [sx, sy] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)];
  const at = (cx: number, cy: number): number => hash(wrap(cx, period), wrap(cy, period), seed);
  return mix(mix(at(ix, iy), at(ix + 1, iy), sx), mix(at(ix, iy + 1), at(ix + 1, iy + 1), sx), sy);
}

/** Octaves of {@link noise}, each twice as fine and half as strong (0–1). */
function fbm(x: number, y: number, period: number, octaves: number, seed: number): number {
  let sum = 0;
  let norm = 0;
  for (let o = 0, amp = 1; o < octaves; o++, amp /= 2) {
    sum += amp * noise(x, y, period << o, seed + o * 31);
    norm += amp;
  }
  return sum / norm;
}

/** How far inside a block (metres) a point lies, its corners round by `round`; below 0 outside. */
function inside(dx0: number, dx1: number, dy0: number, dy1: number, round: number): number {
  const [x, y] = [Math.min(dx0, dx1), Math.min(dy0, dy1)];
  if (x >= round || y >= round) return Math.min(x, y);
  return round - Math.hypot(round - x, round - y);
}

/** Old brick: rows of a twelfth of a metre, half a brick over each other, some set deeper, their edges worn. */
const BRICK: SetLook = {
  tileMetres: TILE_M,
  depthMetres: 0.035,
  roughness: 0.92,
  shade(u, v) {
    const [x, y] = [u * TILE_M, v * TILE_M];
    const [LONG, HIGH] = [1 / 4, 1 / 12];
    const row = Math.floor(y / HIGH);
    // A quarter of a brick off the grid: a corner shows a long and a short one in turn.
    const along = x + (row & 1 ? 3 : 1) * (LONG / 4);
    const nth = Math.floor(along / LONG);
    const id: [number, number] = [wrap(nth, TILE_M / LONG), wrap(row, TILE_M / HIGH)];
    const [lx, ly] = [along - nth * LONG, y - row * HIGH];
    const wear = 0.0035 * (fbm(x, y, 128, 3, 5) - 0.5) + 0.0045 * smooth(0.62, 0.85, noise(x, y, 80, 9));
    const d = inside(lx, LONG - lx, ly, HIGH - ly, 0.012) - 0.0055 - wear;
    const [own, turn, tip] = [hash(...id, 1), hash(...id, 2) - 0.5, hash(...id, 3) - 0.5];
    const grain = fbm(x, y, 256, 3, 17);
    const pits = smooth(0.7, 0.86, noise(x, y, 300, 23));
    const face = 0.9 - 0.2 * own * own + 0.08 * turn * (lx / LONG - 0.5) * 2 + 0.06 * tip * (ly / HIGH - 0.5) * 2 + 0.05 * (grain - 0.5) - 0.1 * pits;
    const mortar = 0.3 + 0.12 * fbm(x, y, 200, 3, 29);
    const h = clamp01(mix(mortar, face, smooth(-0.001, 0.0065, d)));
    const kind = hash(...id, 4);
    const base = mix3(mix3([0.47, 0.22, 0.15], [0.62, 0.33, 0.22], kind), [0.3, 0.19, 0.17], smooth(0.82, 0.9, hash(...id, 5)));
    const brick = scale3(mix3(base, [0.7, 0.5, 0.4], 0.25 * smooth(0.55, 0.8, fbm(x, y, 16, 4, 37))), 0.8 + 0.4 * grain - 0.15 * pits);
    const joint = scale3([0.66, 0.62, 0.54], 0.75 + 0.35 * fbm(x, y, 220, 2, 41));
    return { h, rgb: [...mix3(joint, brick, smooth(0, 0.004, d))] };
  },
};

/** Where the courses of the stone wall meet (metres up the tile): uneven, and none on a line of the grid. */
const COURSES = [0.18, 0.6, 0.88, 1.32, 1.62, 1.9, 2.35, 2.68, 3.12, 3.42, 3.8] as const;
/** Where the blocks of each course meet (metres along it): between the grid's lines, some left out for a longer block. */
const BLOCKS: readonly (readonly number[])[] = COURSES.map((_, row) => {
  const at: number[] = [];
  for (let k = 0; k < TILE_M * 2; k++) {
    if (k > 0 && hash(k, row, 51) < 0.42 && at[at.length - 1]! > k * 0.5 - 0.5) continue;
    at.push(0.25 + 0.5 * k + 0.26 * (hash(k, row, 52) - 0.5));
  }
  return at;
});

/** The stretch of a wrapped list of borders that holds `x`: its number, and how far the borders are. */
function stretch(at: readonly number[], x: number): { n: number; low: number; high: number } {
  let n = at.length - 1;
  while (n >= 0 && at[n]! > x) n--;
  const [from, to] = [n < 0 ? at[at.length - 1]! - TILE_M : at[n]!, n === at.length - 1 ? at[0]! + TILE_M : at[n + 1]!];
  return { n: n < 0 ? at.length - 1 : n, low: x - from, high: to - x };
}

/** Rock-faced stone in courses: every block split rough and proud of its joints. */
const ASHLAR: SetLook = {
  tileMetres: TILE_M,
  depthMetres: 0.08,
  roughness: 0.88,
  shade(u, v) {
    const [x, y] = [u * TILE_M, v * TILE_M];
    const course = stretch(COURSES, y);
    const block = stretch(BLOCKS[course.n]!, x);
    const id: [number, number] = [block.n, course.n];
    const wear = 0.006 * (fbm(x, y, 64, 3, 61) - 0.5);
    const d = inside(block.low, block.high, course.low, course.high, 0.03) - 0.009 - wear;
    let ridges = 0;
    for (let o = 0, amp = 0.55; o < 4; o++, amp /= 2) ridges += amp * (1 - Math.abs(2 * noise(x + 0.7 * hash(...id, 63), y, 14 << o, 64 + o) - 1));
    const grain = fbm(x, y, 220, 3, 71);
    const proud = 0.62 + 0.3 * hash(...id, 66);
    const face = proud * mix(0.62, 1, smooth(0, 0.07, d)) * mix(0.72, 1.12, ridges) + 0.05 * (grain - 0.5);
    const mortar = 0.12 + 0.08 * fbm(x, y, 160, 3, 73);
    const h = clamp01(mix(mortar, face, smooth(-0.002, 0.012, d)));
    const base = mix3(mix3([0.5, 0.47, 0.41], [0.64, 0.58, 0.48], hash(...id, 67)), [0.47, 0.49, 0.5], 0.7 * smooth(0.6, 0.9, hash(...id, 68)));
    const stain = smooth(0.5, 0.8, fbm(x, y, 12, 4, 75));
    const stone = scale3(mix3(base, [0.4, 0.38, 0.33], 0.45 * stain), 0.74 + 0.28 * ridges + 0.18 * (grain - 0.5));
    const joint = scale3([0.55, 0.52, 0.45], 0.7 + 0.35 * fbm(x, y, 180, 2, 77));
    return { h, rgb: [...mix3(joint, stone, smooth(0, 0.007, d))] };
  },
};

/** The nearest of a jittered lattice's points and half the gap to the next (metres): a cell of stones packed together. */
function packed(x: number, y: number, cells: number, jitter: number, seed: number): { id: [number, number]; d: number; dx: number; dy: number } {
  const size = TILE_M / cells;
  const [cx, cy] = [Math.floor(x / size), Math.floor(y / size)];
  let near = Infinity;
  let next = Infinity;
  const best = { id: [0, 0] as [number, number], d: 0, dx: 0, dy: 0 };
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const [ax, ay] = [cx + i, cy + j];
    const id: [number, number] = [wrap(ax, cells), wrap(ay, cells)];
    const px = (ax + 0.5 + jitter * (hash(...id, seed) - 0.5) + (ay & 1 ? 0.25 : -0.25)) * size;
    const py = (ay + 0.5 + jitter * (hash(...id, seed + 1) - 0.5)) * size;
    const r = Math.hypot(x - px, (y - py) * 1.25);
    if (r < near) {
      next = near;
      near = r;
      Object.assign(best, { id, dx: (x - px) / size, dy: (y - py) / size });
    } else if (r < next) next = r;
  }
  best.d = (next - near) / 2;
  return best;
}

/** Rubble: field stones of every size laid as they came, deep gaps between them. */
const RUBBLE: SetLook = {
  tileMetres: TILE_M,
  depthMetres: 0.12,
  roughness: 0.94,
  shade(u, v) {
    const [x, y] = [u * TILE_M, v * TILE_M];
    const bend = 0.05;
    const s = packed(x + bend * (fbm(x, y, 16, 3, 81) - 0.5), y + bend * (fbm(x, y, 16, 3, 82) - 0.5), 12, 0.85, 83);
    const d = s.d - 0.012 - 0.008 * (fbm(x, y, 48, 3, 84) - 0.5);
    const grain = fbm(x, y, 200, 3, 85);
    let ridges = 0;
    for (let o = 0, amp = 0.55; o < 3; o++, amp /= 2) ridges += amp * (1 - Math.abs(2 * noise(x, y, 24 << o, 86 + o) - 1));
    const tilt = 0.24 * ((hash(...s.id, 91) - 0.5) * s.dx + (hash(...s.id, 92) - 0.5) * s.dy) * 2;
    const face = (0.6 + 0.3 * hash(...s.id, 93)) * mix(0.45, 1, Math.sqrt(smooth(0, 0.085, d))) + tilt * 0.5 + 0.14 * (ridges - 0.5) + 0.03 * (grain - 0.5);
    const gap = 0.06 + 0.06 * fbm(x, y, 128, 3, 94);
    const h = clamp01(mix(gap, face, smooth(-0.003, 0.014, d)));
    const base = mix3(mix3([0.4, 0.39, 0.37], [0.58, 0.54, 0.47], hash(...s.id, 95)), [0.42, 0.36, 0.3], smooth(0.7, 0.9, hash(...s.id, 96)));
    const moss = smooth(0.56, 0.74, fbm(x, y, 10, 4, 97)) * smooth(0.3, 0.7, 1 - h);
    const stone = scale3(mix3(base, [0.62, 0.62, 0.56], 0.35 * smooth(0.6, 0.8, fbm(x, y, 40, 3, 98))), 0.72 + 0.3 * ridges + 0.16 * (grain - 0.5));
    const rgb = mix3([0.3, 0.27, 0.22], stone, smooth(0, 0.01, d));
    return { h, rgb: [...mix3(rgb, [0.3, 0.35, 0.18], 0.55 * moss)] };
  },
};

/** Setts: small worn paving stones in rows. */
const SETTS: SetLook = {
  tileMetres: TILE_M,
  depthMetres: 0.05,
  roughness: 0.8,
  shade(u, v) {
    const [x, y] = [u * TILE_M, v * TILE_M];
    const SIDE = 1 / 8;
    const row = Math.floor(y / SIDE + 0.5);
    const along = x + (hash(wrap(row, TILE_M / SIDE), 0, 101) * 0.8 + 0.1) * SIDE;
    const nth = Math.floor(along / SIDE);
    const id: [number, number] = [wrap(nth, TILE_M / SIDE), wrap(row, TILE_M / SIDE)];
    const [lx, ly] = [along - nth * SIDE, y / SIDE + 0.5 - row];
    const d = inside(lx, SIDE - lx, ly * SIDE, (1 - ly) * SIDE, 0.03) - 0.006 - 0.005 * (fbm(x, y, 90, 3, 103) - 0.5);
    const grain = fbm(x, y, 220, 3, 105);
    // Worn round: flat across the middle, falling off toward every side.
    const bulge = (t: number): number => 1 - (2 * t - 1) ** 4;
    const dome = bulge(lx / SIDE) * bulge(ly);
    const face = (0.72 + 0.2 * hash(...id, 106)) * mix(0.55, 1, dome) + 0.08 * (hash(...id, 107) - 0.5) * (lx / SIDE - 0.5) * 2 + 0.05 * (grain - 0.5);
    const h = clamp01(mix(0.12 + 0.1 * fbm(x, y, 200, 2, 108), face, smooth(-0.001, 0.009, d)));
    const base = mix3(mix3([0.36, 0.36, 0.38], [0.52, 0.5, 0.47], hash(...id, 109)), [0.46, 0.36, 0.32], 0.8 * smooth(0.8, 0.95, hash(...id, 110)));
    return { h, rgb: [...mix3([0.27, 0.24, 0.19], scale3(base, 0.78 + 0.2 * dome + 0.25 * (grain - 0.5)), smooth(0, 0.006, d))] };
  },
};

const LOOKS: Record<ReliefSet, SetLook> = { brick: BRICK, ashlar: ASHLAR, rubble: RUBBLE, setts: SETTS };

export const reliefLook = (set: ReliefSet): SetLook => LOOKS[set];
