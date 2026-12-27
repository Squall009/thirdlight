/**
 * Fields a tiling texture is made of: numbers over a square tile that meet at
 * its edges (noise, cells, facets of broken stone), and the maps made of a
 * height field (its normals, the light its hollows lose).
 *
 * A field is `size` × `size` numbers, row 0 the tile's top. Positions are in
 * tiles: `u` 0–1 left to right, `v` 0–1 bottom to top, wrapping. Every random
 * number comes from a seed, so a run gives the same bytes on any machine.
 */

/** `size` × `size` numbers, row 0 the tile's top. */
export type Field = Float32Array;

/** A number for each position of the tile. */
export type Sample = (u: number, v: number) => number;

const wrap = (i: number, n: number): number => ((i % n) + n) % n;
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
/** 0 below `a`, 1 above `b`, smooth between. */
export function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** A 32-bit hash of a lattice point. */
export function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The hash as 0–1. */
export const chance = (x: number, y: number, seed: number): number => hash(x, y, seed) / 4294967296;

/** Gradient noise (about −0.7 to 0.7) of `cellsU` × `cellsV` lattice cells a tile. */
export function noise(cellsU: number, seed: number, cellsV = cellsU): Sample {
  const gx = new Float32Array(cellsU * cellsV);
  const gy = new Float32Array(cellsU * cellsV);
  for (let j = 0; j < cellsV; j++) for (let i = 0; i < cellsU; i++) {
    const a = chance(i, j, seed) * 2 * Math.PI;
    gx[j * cellsU + i] = Math.cos(a);
    gy[j * cellsU + i] = Math.sin(a);
  }
  return (u, v) => {
    const x = u * cellsU;
    const y = v * cellsV;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i0 = wrap(x0, cellsU);
    const j0 = wrap(y0, cellsV) * cellsU;
    const i1 = i0 + 1 === cellsU ? 0 : i0 + 1;
    const j1 = j0 + cellsU === cellsU * cellsV ? 0 : j0 + cellsU;
    const wx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const wy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = gx[j0 + i0]! * fx + gy[j0 + i0]! * fy;
    const b = gx[j0 + i1]! * (fx - 1) + gy[j0 + i1]! * fy;
    const c = gx[j1 + i0]! * fx + gy[j1 + i0]! * (fy - 1);
    const d = gx[j1 + i1]! * (fx - 1) + gy[j1 + i1]! * (fy - 1);
    return a + (b - a) * wx + (c - a) * wy + (a - b - c + d) * wx * wy;
  };
}

/** Octaves of noise from `cells` up, each twice as fine and `gain` times as strong, scaled to about −1 to 1. */
export function layered(cells: number, octaves: number, seed: number, gain = 0.5): Sample {
  const parts = Array.from({ length: octaves }, (_, k) => ({ at: noise(cells * 2 ** k, seed + k * 101), a: gain ** k }));
  const total = parts.reduce((s, p) => s + p.a, 0) * 0.6;
  return (u, v) => {
    let sum = 0;
    for (const p of parts) sum += p.a * p.at(u, v);
    return sum / total;
  };
}

/** What a point reads of the scattered points round it. */
export interface CellsAt {
  /** Distance to the nearest point and to the second nearest, in lattice cells. */
  near: number;
  second: number;
  /** The nearest point's hash: its own random numbers come from it. */
  id: number;
  /** From the nearest point to here, in lattice cells. */
  dx: number;
  dy: number;
}

/** One jittered point a lattice cell of `cells` × `cells` (Worley's cells); `out` is filled and returned. */
export function scattered(cells: number, seed: number, jitter = 0.9): (u: number, v: number, out: CellsAt) => CellsAt {
  const px = new Float32Array(cells * cells);
  const py = new Float32Array(cells * cells);
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    px[j * cells + i] = 0.5 + (chance(i, j, seed) - 0.5) * jitter;
    py[j * cells + i] = 0.5 + (chance(i, j, seed + 7) - 0.5) * jitter;
  }
  return (u, v, out) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    let near = 1e9;
    let second = 1e9;
    let at = 0;
    for (let dj = -1; dj <= 1; dj++) {
      const j = wrap(y0 + dj, cells) * cells;
      for (let di = -1; di <= 1; di++) {
        const k = j + wrap(x0 + di, cells);
        const dx = x - (x0 + di + px[k]!);
        const dy = y - (y0 + dj + py[k]!);
        const d = dx * dx + dy * dy;
        if (d < near) {
          second = near;
          near = d;
          at = k;
          out.dx = dx;
          out.dy = dy;
        } else if (d < second) second = d;
      }
    }
    out.near = Math.sqrt(near);
    out.second = Math.sqrt(second);
    out.id = hash(at, 0, seed + 13);
    return out;
  };
}

/**
 * The surface of broken stone: chunks of `cells` a tile side, each a tilted
 * plane cut off by straight sides, the highest showing. About 0 (deepest) to
 * 1; `tilt` is how far a chunk's face leans, `fall` how steep its sides are.
 */
export function facets(cells: number, seed: number, tilt = 0.5, fall = 0.9): Sample {
  const SIDES = 5;
  const n = cells * cells;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  const top = new Float32Array(n);
  const tx = new Float32Array(n);
  const ty = new Float32Array(n);
  const sx = new Float32Array(n * SIDES);
  const sy = new Float32Array(n * SIDES);
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const k = j * cells + i;
    px[k] = 0.5 + (chance(i, j, seed) - 0.5) * 0.9;
    py[k] = 0.5 + (chance(i, j, seed + 1) - 0.5) * 0.9;
    top[k] = 0.55 + 0.45 * chance(i, j, seed + 2);
    const lean = 2 * Math.PI * chance(i, j, seed + 3);
    const by = tilt * Math.sqrt(chance(i, j, seed + 4));
    tx[k] = Math.cos(lean) * by;
    ty[k] = Math.sin(lean) * by;
    const turn = chance(i, j, seed + 5);
    for (let s = 0; s < SIDES; s++) {
      const a = (2 * Math.PI * (s + turn + 0.35 * (chance(k, s, seed + 6) - 0.5))) / SIDES;
      sx[k * SIDES + s] = Math.cos(a);
      sy[k * SIDES + s] = Math.sin(a);
    }
  }
  return (u, v) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    let best = -1e9;
    for (let dj = -1; dj <= 1; dj++) {
      const j = wrap(y0 + dj, cells) * cells;
      for (let di = -1; di <= 1; di++) {
        const k = j + wrap(x0 + di, cells);
        const dx = x - (x0 + di + px[k]!);
        const dy = y - (y0 + dj + py[k]!);
        let out = 0;
        for (let s = k * SIDES; s < k * SIDES + SIDES; s++) {
          const d = sx[s]! * dx + sy[s]! * dy;
          if (d > out) out = d;
        }
        // Its foot falls away faster: past the points looked at here no chunk may still stand out of the others.
        const foot = Math.max(0, out - 0.55);
        const h = top[k]! + tx[k]! * dx + ty[k]! * dy - fall * Math.max(0, out - 0.28) - 13 * foot * foot;
        if (h > best) best = h;
      }
    }
    return clamp(best, 0, 1);
  };
}

/** The field of a function of the position. */
export function fieldOf(size: number, at: Sample): Field {
  const out = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    const v = 1 - (r + 0.5) / size;
    for (let c = 0; c < size; c++) out[r * size + c] = at((c + 0.5) / size, v);
  }
  return out;
}

/** The value `share` of the field's values lie under. */
export function quantile(f: Field, share: number): number {
  const some = Float32Array.from({ length: Math.ceil(f.length / 37) }, (_, i) => f[i * 37]!).sort();
  return some[clamp(Math.round(share * (some.length - 1)), 0, some.length - 1)]!;
}

/** The field averaged over (2 · radius + 1)² texels, wrapping. */
export function blurred(f: Field, size: number, radius: number): Field {
  const pass = (src: Field, dst: Field, along: number, across: number): void => {
    const w = 2 * radius + 1;
    for (let a = 0; a < size; a++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += src[a * across + wrap(k, size) * along]!;
      for (let i = 0; i < size; i++) {
        dst[a * across + i * along] = sum / w;
        sum += src[a * across + wrap(i + radius + 1, size) * along]! - src[a * across + wrap(i - radius, size) * along]!;
      }
    }
  };
  const mid = new Float32Array(f.length);
  const out = new Float32Array(f.length);
  pass(f, mid, 1, size);
  pass(mid, out, size, 1);
  return out;
}

/**
 * The normals of a surface lying `depth` metres under its plane, as a
 * tangent-space map (green up), three numbers a texel of −1 to 1. `steepest`
 * bounds the slope: the wall of a hole a few texels wide would else be all
 * edge and nothing of its shape.
 */
export function normalsOf(depth: Field, size: number, metres: number, steepest: number): Float32Array {
  const out = new Float32Array(size * size * 3);
  const per = size / metres / 2;
  for (let r = 0; r < size; r++) {
    const up = wrap(r - 1, size) * size;
    const down = wrap(r + 1, size) * size;
    for (let c = 0; c < size; c++) {
      const l = r * size + wrap(c - 1, size);
      const e = r * size + wrap(c + 1, size);
      // A surface rising to the right leans left: its height is minus its depth.
      let x = (depth[e]! - depth[l]!) * per;
      let y = (depth[up + c]! - depth[down + c]!) * per;
      const s = Math.hypot(x, y);
      if (s > steepest) {
        const k = (steepest * (1 + Math.log(s / steepest) * 0.25)) / s;
        x *= k;
        y *= k;
      }
      const len = Math.hypot(x, y, 1);
      const o = (r * size + c) * 3;
      out[o] = x / len;
      out[o + 1] = y / len;
      out[o + 2] = 1 / len;
    }
  }
  return out;
}

/**
 * The share of the open sky each texel sees over the surface round it
 * (0–1), up to `reach` metres away: twelve directions, the horizon in each
 * the highest of eight steps out.
 */
export function openness(depth: Field, size: number, metres: number, reach: number): Field {
  const DIRECTIONS = 12;
  const STEPS = 8;
  const texel = metres / size;
  const steps: { dx: number; dy: number; m: number }[][] = [];
  for (let d = 0; d < DIRECTIONS; d++) {
    const a = (2 * Math.PI * (d + 0.5)) / DIRECTIONS;
    const ray: { dx: number; dy: number; m: number }[] = [];
    for (let s = 1; s <= STEPS; s++) {
      const m = reach * (s / STEPS) ** 1.7;
      const dx = Math.round((Math.cos(a) * m) / texel);
      const dy = Math.round((Math.sin(a) * m) / texel);
      if (dx !== 0 || dy !== 0) ray.push({ dx, dy, m: Math.hypot(dx, dy) * texel });
    }
    steps.push(ray);
  }
  const mask = size - 1;
  const out = new Float32Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    const here = depth[r * size + c]!;
    let open = 0;
    for (const ray of steps) {
      let slope = 0;
      for (const s of ray) {
        const rise = (here - depth[((r + s.dy) & mask) * size + ((c + s.dx) & mask)]!) / s.m;
        if (rise > slope) slope = rise;
      }
      // A horizon at angle a hides sin² a of the light an even sky sends the surface.
      open += 1 / (1 + slope * slope);
    }
    out[r * size + c] = open / DIRECTIONS;
  }
  return out;
}
