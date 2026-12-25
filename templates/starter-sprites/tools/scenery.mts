/**
 * What stands and lies about the starter's square: the ground's and the walls' textures, and the plants, the door and
 * the window as pictures of one sheet. Drawn by rule from a fixed row of random numbers, so the same bytes come out
 * each time.
 */
import { hex, type Rgba } from './drawing.mts';

/** Random numbers from a seed (mulberry32), the same on every machine. */
export function randoms(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A square picture that repeats: what is drawn past an edge comes in at the other. */
export class Tile {
  readonly rgba: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
    ground: Rgba,
  ) {
    this.rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i += 1) this.rgba.set(ground, i * 4);
  }
  private place(x: number, y: number): number {
    return ((((y % this.h) + this.h) % this.h) * this.w + (((x % this.w) + this.w) % this.w)) * 4;
  }
  set(x: number, y: number, c: Rgba): void {
    this.rgba.set(c, this.place(x, y));
  }
  box(x: number, y: number, w: number, h: number, c: Rgba): void {
    for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) this.set(x + i, y + j, c);
  }
}

const shade = (c: Rgba, by: number): Rgba => [Math.max(0, Math.min(255, Math.round(c[0] * by))), Math.max(0, Math.min(255, Math.round(c[1] * by))), Math.max(0, Math.min(255, Math.round(c[2] * by))), c[3]];

/** Short grass: tufts of light and dark blades on an even green. */
export function grass(): Tile {
  const t = new Tile(32, 32, hex('#6f8a48'));
  const r = randoms(11);
  const [dark, darker, light, lighter] = ['#5e7a42', '#4f6a3e', '#82994f', '#98a95a'].map(hex) as [Rgba, Rgba, Rgba, Rgba];
  // Soft patches first, so the green is not one flat colour.
  for (let i = 0; i < 9; i += 1) {
    const [x, y, w] = [Math.floor(r() * 32), Math.floor(r() * 32), 3 + Math.floor(r() * 4)];
    for (let j = 0; j < 3; j += 1) t.box(x + (j === 1 ? 0 : 1), y + j, w - (j === 1 ? 0 : 2), 1, i % 2 === 0 ? hex('#678344') : hex('#768f4b'));
  }
  for (let i = 0; i < 34; i += 1) {
    const [x, y] = [Math.floor(r() * 32), Math.floor(r() * 32)];
    if (r() < 0.55) {
      // A tuft: two blades leaning apart over their shade.
      t.set(x, y, light);
      t.set(x + 2, y, light);
      t.set(x, y + 1, dark);
      t.set(x + 1, y + 1, r() < 0.4 ? lighter : light);
      t.set(x + 2, y + 1, dark);
      t.set(x + 1, y + 2, darker);
    } else {
      t.set(x, y, dark);
      t.set(x + 1, y + 1, darker);
    }
  }
  return t;
}

/** One stone of a wall or a pavement, its light and its dark edge, and a chip or two. */
function stone(t: Tile, r: () => number, x: number, y: number, w: number, h: number, base: Rgba): void {
  const c = shade(base, 0.9 + r() * 0.2);
  t.box(x, y, w, h, c);
  t.box(x, y, w, 1, shade(c, 1.14));
  t.box(x, y, 1, h, shade(c, 1.08));
  t.box(x, y + h - 1, w, 1, shade(c, 0.84));
  t.box(x + w - 1, y, 1, h, shade(c, 0.88));
  // Its corners are worn round.
  for (let i = 0; i < 2; i += 1) {
    if (w < 5 || h < 5) break;
    const [px, py] = [x + 1 + Math.floor(r() * (w - 3)), y + 1 + Math.floor(r() * (h - 3))];
    t.box(px, py, 1 + Math.floor(r() * 2), 1, shade(c, r() < 0.5 ? 0.92 : 1.07));
  }
}

/** Flags of different lengths in rows, with moss in some of the joints. */
export function paving(): Tile {
  const joint = hex('#6d6460');
  const t = new Tile(32, 32, joint);
  const r = randoms(5);
  const rows: [number, number, number[]][] = [
    [0, 8, [9, 13, 10]],
    [8, 7, [12, 8, 12]],
    [15, 9, [8, 11, 13]],
    [24, 8, [13, 9, 10]],
  ];
  rows.forEach(([y, h, widths], row) => {
    let x = [0, 5, 2, 8][row]!;
    for (const w of widths) {
      stone(t, r, x, y, w - 1, h - 1, hex(r() < 0.3 ? '#a39584' : r() < 0.5 ? '#9a8f86' : '#ada08c'));
      // Worn corners: the joint shows.
      for (const [cx, cy] of [[x, y], [x + w - 2, y], [x, y + h - 2], [x + w - 2, y + h - 2]] as const) if (r() < 0.6) t.set(cx, cy, joint);
      x += w;
    }
  });
  for (let i = 0; i < 10; i += 1) {
    const y = [7, 14, 23, 31][Math.floor(r() * 4)]!;
    t.box(Math.floor(r() * 32), y, 1 + Math.floor(r() * 3), 1, hex(r() < 0.5 ? '#6f7d4c' : '#5f6b46'));
  }
  return t;
}

/** Cut stone in courses of half a metre, each course set half a stone along. */
export function stoneWall(): Tile {
  const t = new Tile(32, 32, hex('#554d57'));
  const r = randoms(21);
  for (let row = 0; row < 4; row += 1) {
    const widths = row % 2 === 0 ? [16, 16] : [11, 12, 9];
    let x = row % 2 === 0 ? 0 : 6;
    for (const w of widths) {
      stone(t, r, x, row * 8, w - 1, 7, hex(r() < 0.35 ? '#8a7f83' : r() < 0.5 ? '#958983' : '#82787f'));
      x += w;
    }
  }
  return t;
}

/** Plaster in a timber frame. A tile is 4 m: beams at the foot, at 1.5 m and under the eaves, posts every 2 m. */
export function framed(): Tile {
  const [w, h] = [64, 64];
  const t = new Tile(w, h, hex('#dcc9a2'));
  const r = randoms(31);
  for (let i = 0; i < 90; i += 1) t.box(Math.floor(r() * w), Math.floor(r() * h), 2 + Math.floor(r() * 4), 1, hex(r() < 0.5 ? '#d3bd94' : '#e4d3ae'));
  const wood = (x: number, y: number, bw: number, bh: number): void => {
    const base = hex('#74503e');
    t.box(x, y, bw, bh, base);
    const along = bw > bh;
    // Its grain runs along it; light above and at the left, dark below and at the right.
    for (let i = 0; i < (bw * bh) / 9; i += 1) {
      const [gx, gy] = [x + Math.floor(r() * bw), y + Math.floor(r() * bh)];
      t.box(gx, gy, along ? Math.min(3, x + bw - gx) : 1, along ? 1 : Math.min(3, y + bh - gy), shade(base, r() < 0.5 ? 0.88 : 1.1));
    }
    if (along) {
      t.box(x, y, bw, 1, shade(base, 1.22));
      t.box(x, y + bh - 1, bw, 1, shade(base, 0.72));
      t.box(x, y + bh, bw, 1, hex('#bfa67e'));
    } else {
      t.box(x, y, 1, bh, shade(base, 1.18));
      t.box(x + bw - 1, y, 1, bh, shade(base, 0.72));
      t.box(x + bw, y, 1, bh, hex('#c5ad84'));
    }
  };
  // Rows are counted from the top of the tile: the ground is at its bottom edge.
  for (const x of [0, 32]) wood(x, 0, 4, h);
  for (const [y, bh] of [[16, 4], [38, 3], [60, 4]] as const) wood(0, y, w, bh);
  return t;
}

/** Roof tiles in rows, each row half a tile along. */
export function roofTiles(): Tile {
  const t = new Tile(32, 32, hex('#5a3038'));
  const r = randoms(41);
  for (let row = 0; row < 8; row += 1) {
    const y = row * 4;
    for (let i = 0; i < 4; i += 1) {
      const x = i * 8 + (row % 2) * 4;
      const c = shade(hex(r() < 0.25 ? '#a8584a' : r() < 0.5 ? '#96483f' : '#9f5044'), 0.92 + r() * 0.16);
      t.box(x, y, 7, 4, c);
      t.box(x, y, 7, 1, shade(c, 0.74));
      t.box(x, y + 1, 1, 3, shade(c, 1.12));
      t.box(x + 1, y + 3, 5, 1, shade(c, 1.2));
      t.set(x, y + 3, hex('#5a3038'));
      t.set(x + 6, y + 3, shade(c, 0.8));
    }
  }
  return t;
}
