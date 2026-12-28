/**
 * The four surfaces of a concrete wall that breaks: the intact wall, broken
 * (the skin off in places, the reinforcement bare in the deeper ones),
 * shattered (little skin left, the bars standing free) and the rubble it
 * leaves on the ground. Everything is made here, from noise.
 *
 * What makes them one wall:
 * - **One skin.** The three walls share the formwork's joints, tie holes,
 *   pores and tone, so where a broken cell keeps its skin nobody sees where
 *   the intact wall ends.
 * - **One damage.** Broken and shattered are the same craters, the second
 *   wider and deeper: a cell that breaks further grows its hole.
 * - **A hole in every cell.** The tile lies on the build grid, so wherever a
 *   wall is hit, each 0.5 m cell it breaks shows a break. The holes differ in
 *   place, size and turn, and run on into the next cell over half of the
 *   sides: broken cells beside each other read as one break and not as a row
 *   of windows, and the skin between them is where the height blend joins a
 *   broken cell to a whole one.
 * - **One grid of bars**, {@link BARS}: every 0.25 m both ways, 0.125 m and
 *   0.375 m from a cell's corner, in both.
 *
 * Depths are metres under the wall's plane; the height a map holds is that
 * depth over the surface's own `heightDepth`.
 */
import { blurred, chance, clamp, facets, fieldOf, layered, mix, noise, normalsOf, openness, quantile, scattered, smooth, type CellsAt, type Field, type Sample } from './texture-fields.mts';

/** Metres a wall's tile covers, and the ground's (voxel `CONSTRUCTION_TILE_METRES`, `TERRAIN_TILE_METRES`). */
export const WALL_TILE_METRES = 4;
export const GROUND_TILE_METRES = 2;
const CELL_METRES = 0.5;

/** The reinforcement: bars each way every `spacing` metres, the first half a spacing from the grid's line; the upright ones in front. */
export const BARS = Object.freeze({ spacing: 0.25, radius: 0.008, cover: 0.018 });

/** A surface's three maps, 8-bit RGBA, row 0 the tile's top: the engine's channels (docs/manual/features/voxel/make-a-kit.md). */
export interface SurfaceMaps {
  readonly size: number;
  /** sRGB colour, the height in alpha. */
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  /** Occlusion, roughness, metalness. */
  readonly orm: Uint8Array;
  /** Metres between the height's white and black. */
  readonly heightDepth: number;
}

type Rgb = readonly [number, number, number];
/** A colour given as it is seen (sRGB 0–255), held as light. */
const light = (r: number, g: number, b: number): Rgb => [r, g, b].map((v) => (v / 255) ** 2.2) as unknown as Rgb;

const SKIN = light(160, 158, 152);
/** Fresh broken mortar is paler than the skin the weather has had. */
const MORTAR = light(166, 162, 153);
const STONES: readonly Rgb[] = [light(142, 136, 127), light(118, 114, 110), light(176, 167, 152), light(132, 116, 99), light(104, 104, 106), light(158, 151, 142)];
const RUST_DARK = light(54, 37, 30);
const RUST = light(98, 61, 42);
const RUST_PALE = light(142, 96, 64);
const DUST = light(176, 171, 161);

/** The maps being filled: what one texel is made of. */
interface Texels {
  readonly size: number;
  readonly metres: number;
  /** Linear light, three a texel. */
  readonly colour: Float32Array;
  /** Metres under the plane. */
  readonly depth: Field;
  readonly rough: Field;
  readonly metal: Field;
}

function texels(size: number, metres: number): Texels {
  const n = size * size;
  return { size, metres, colour: new Float32Array(n * 3), depth: new Float32Array(n), rough: new Float32Array(n), metal: new Float32Array(n) };
}

const byte = (x: number): number => Math.round(clamp(x, 0, 1) * 255);

/** The finished maps: normals and occlusion from the depths. */
function maps(t: Texels, heightDepth: number, steepest: number, reach: number): SurfaceMaps {
  const n = t.size * t.size;
  const albedo = new Uint8Array(n * 4);
  const normal = new Uint8Array(n * 4);
  const orm = new Uint8Array(n * 4);
  const N = normalsOf(t.depth, t.size, t.metres, steepest);
  const open = openness(t.depth, t.size, t.metres, reach);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      albedo[i * 4 + c] = byte(clamp(t.colour[i * 3 + c]!, 0, 1) ** (1 / 2.2));
      normal[i * 4 + c] = byte(N[i * 3 + c]! * 0.5 + 0.5);
    }
    albedo[i * 4 + 3] = byte(1 - t.depth[i]! / heightDepth);
    orm[i * 4] = byte(open[i]!);
    orm[i * 4 + 1] = byte(t.rough[i]!);
    orm[i * 4 + 2] = byte(t.metal[i]!);
    normal[i * 4 + 3] = 255;
    orm[i * 4 + 3] = 255;
  }
  return { size: t.size, albedo, normal, orm, heightDepth };
}

/** The wall's skin at a point: how deep, how light (a factor), how warm. */
interface SkinAt {
  depth: number;
  tone: number;
  warm: number;
}

/** The skin the three walls share. Formwork panels 2 m wide and 1 m high left their joints, their bolts the tie holes. */
function skin(): (u: number, v: number, out: SkinAt) => SkinAt {
  const broad = layered(4, 4, 11);
  const patch = layered(20, 4, 12);
  const grain = noise(620, 13);
  const speck = noise(260, 14);
  const wave = noise(28, 15);
  const run = noise(70, 16, 3);
  const warm = layered(6, 3, 17);
  const pores = scattered(96, 18);
  const pinholes = scattered(230, 19);
  const cell: CellsAt = { near: 0, second: 0, id: 0, dx: 0, dy: 0 };
  return (u, v, out) => {
    const x = u * WALL_TILE_METRES;
    const y = v * WALL_TILE_METRES;
    const panel = chance(Math.floor(x / 2), Math.floor(y), 20) - 0.5;
    let depth = 0.0007 + 0.0006 * wave(u, v) + 0.0004 * panel;
    let tone = 1 + 0.1 * broad(u, v) + 0.075 * patch(u, v) + 0.05 * speck(u, v) + 0.06 * grain(u, v) + 0.05 * panel + 0.035 * run(u, v);
    // Pores the air left against the form: some of the scattered points, millimetres wide.
    pores(u, v, cell);
    const wide = (0.0018 + 0.0036 * ((cell.id >>> 8) & 255) / 255) * ((cell.id & 255) < 52 ? 1 : 0);
    const off = cell.near * (WALL_TILE_METRES / 96);
    if (off < wide) {
      const round = Math.sqrt(1 - (off / wide) ** 2);
      depth += wide * 0.9 * round;
      tone -= 0.18 * round;
    }
    pinholes(u, v, cell);
    const pin = (cell.id & 255) < 34 ? 0.0016 : 0;
    const far = cell.near * (WALL_TILE_METRES / 230);
    if (far < pin) {
      depth += 0.0012;
      tone -= 0.1;
    }
    // The joints between panels: a fine lip.
    const joint = Math.min(Math.abs(y - Math.round(y)), Math.abs(x - 2 * Math.round(x / 2)));
    const lip = 1 - smooth(0.0012, 0.0042, joint + 0.0008 * speck(u, v));
    depth += 0.0026 * lip;
    tone -= 0.14 * lip + 0.04 * (1 - smooth(0.004, 0.05, joint));
    // The tie holes, filled a little below the face.
    const hx = Math.abs(x - Math.floor(x) - 0.5);
    const hy = Math.abs(y - Math.floor(y) - 0.5);
    const tie = Math.hypot(hx, hy);
    if (tie < 0.03) {
      const inside = 1 - smooth(0.0105, 0.0125, tie);
      depth += 0.0045 * inside;
      tone -= 0.1 * inside + 0.05 * (1 - smooth(0.012, 0.03, tie));
    }
    out.depth = Math.max(0, depth);
    out.tone = tone;
    out.warm = warm(u, v);
    return out;
  };
}

function paintSkin(t: Texels, i: number, s: SkinAt, factor = 1): void {
  t.colour[i * 3] = SKIN[0] * s.tone * factor * (1 + 0.02 * s.warm);
  t.colour[i * 3 + 1] = SKIN[1] * s.tone * factor;
  t.colour[i * 3 + 2] = SKIN[2] * s.tone * factor * (1 - 0.03 * s.warm);
  t.rough[i] = clamp(0.8 - 0.25 * (s.tone - 1), 0.6, 0.95);
}

const eachTexel = (size: number, fn: (i: number, u: number, v: number) => void): void => {
  for (let r = 0; r < size; r++) {
    const v = 1 - (r + 0.5) / size;
    for (let c = 0; c < size; c++) fn(r * size + c, (c + 0.5) / size, v);
  }
};

/** The intact wall. */
export function concrete(size: number): SurfaceMaps {
  const t = texels(size, WALL_TILE_METRES);
  const at = skin();
  const s: SkinAt = { depth: 0, tone: 1, warm: 0 };
  eachTexel(size, (i, u, v) => {
    at(u, v, s);
    t.depth[i] = s.depth;
    paintSkin(t, i, s);
  });
  return maps(t, 0.01, 1.5, 0.03);
}

/**
 * How ready each point of the wall is to break off: high at the middle of its
 * holes, one about the middle of each cell and one across {@link JOINED} of
 * the sides between cells, broken up by noise and by chips whose straight
 * sides give the holes the outline of a brittle stone. Both damaged walls
 * break where it is highest.
 */
function readiness(): Sample {
  const cells = Math.round(WALL_TILE_METRES / CELL_METRES);
  interface Hole { readonly x: number; readonly y: number; readonly wide: number; readonly deep: number; readonly cos: number; readonly sin: number; readonly long: number }
  const hole = (x: number, y: number, wide: number, deep: number, turn: number, long: number): Hole => ({ x, y, wide, deep, cos: Math.cos(turn), sin: Math.sin(turn), long });
  /** The holes about each cell: its own, and those that join it to the cells right of and over it. */
  const holes = Array.from({ length: cells * cells }, (_, k): Hole[] => {
    const [i, j] = [k % cells, Math.floor(k / cells)];
    const r = (seed: number): number => chance(i, j, seed);
    const about = [hole(0.5 + 0.36 * (r(31) - 0.5), 0.5 + 0.36 * (r(32) - 0.5), 0.36 + 0.24 * r(33), 0.86 + 0.34 * r(34), Math.PI * r(35), 1 + 0.75 * r(30) ** 2)];
    if (r(41) < JOINED) about.push(hole(1, 0.3 + 0.4 * r(42), 0.3 + 0.2 * r(43), 0.72 + 0.3 * r(44), 0.9 * (r(45) - 0.5), 1.5));
    if (r(46) < JOINED) about.push(hole(0.3 + 0.4 * r(47), 1, 0.3 + 0.2 * r(48), 0.72 + 0.3 * r(49), Math.PI / 2 + 0.9 * (r(50) - 0.5), 1.5));
    return about;
  });
  const bend = layered(10, 3, 36);
  const bend2 = layered(10, 3, 37);
  const broad = layered(5, 4, 38);
  const big = scattered(44, 39);
  const small = scattered(120, 40);
  const cell: CellsAt = { near: 0, second: 0, id: 0, dx: 0, dy: 0 };
  return (u, v) => {
    const x = (u + 0.012 * bend(u, v)) * cells;
    const y = (v + 0.012 * bend2(u, v)) * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    let ready = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) for (const h of holes[((y0 + dj + cells) % cells) * cells + ((x0 + di + cells) % cells)]!) {
      const dx = x - (x0 + di + h.x);
      const dy = y - (y0 + dj + h.y);
      // Longer one way than the other, turned at random.
      ready = Math.max(ready, h.deep * (1 - Math.hypot((dx * h.cos + dy * h.sin) / h.long, dy * h.cos - dx * h.sin) / h.wide));
    }
    big(u, v, cell);
    const chip = ((cell.id & 1023) / 1023 - 0.5) * smooth(0, 0.12, cell.second - cell.near);
    small(u, v, cell);
    const flake = ((cell.id & 1023) / 1023 - 0.5) * smooth(0, 0.15, cell.second - cell.near);
    return ready + 0.4 * broad(u, v) + 0.3 * chip + 0.1 * flake;
  };
}

/** The share of the sides between cells that a hole lies across. */
const JOINED = 0.5;

/** What a damaged wall differs in. */
interface Break {
  /** The share of the wall that keeps its skin. */
  readonly skinShare: number;
  /** Metres: how deep a hole starts at its rim, how deep it goes, how rough its floor is. */
  readonly rim: number;
  readonly deepest: number;
  readonly rough: number;
  /** The share of the bars in its holes that is bare: stone still clings to the rest. */
  readonly bare: number;
}

/** The nearest bar to a coordinate across it (metres), a little bent along its length. */
const barAcross = (across: number, bend: number): number => across - (Math.floor(across / BARS.spacing) + 0.5) * BARS.spacing + bend;

/** Bars ribbed as rolled steel is: how far a rib stands out (0–1) `along` metres, `across` from the axis. */
function rib(along: number, across: number): number {
  const p = (along + 0.45 * across) / 0.011;
  const f = p - Math.floor(p);
  return smooth(0.08, 0.3, f) * (1 - smooth(0.42, 0.64, f));
}

/** A stone of the mortar at a point: how far it stands out (0–1), how much of its colour shows, its kind. */
interface StoneAt {
  out: number;
  shown: number;
  kind: Rgb;
}

/** The stones a broken face shows: `cells` a tile side at most, `share` of them there, each a rough oval of its own turn, length and kind. */
function aggregate(cells: number, seed: number, share: number): (u: number, v: number, out: StoneAt) => StoneAt {
  const at = scattered(cells, seed);
  const edge = noise(cells * 3, seed + 1);
  const c: CellsAt = { near: 0, second: 0, id: 0, dx: 0, dy: 0 };
  return (u, v, out) => {
    at(u, v, c);
    out.kind = STONES[c.id % STONES.length]!;
    out.out = 0;
    out.shown = 0;
    if (((c.id >>> 16) & 255) / 255 > share) return out;
    const turn = (((c.id >>> 4) & 63) / 64) * Math.PI;
    const long = 1 + 0.7 * (((c.id >>> 10) & 63) / 64);
    const wide = 0.2 + 0.24 * (((c.id >>> 24) & 255) / 255);
    const off = Math.hypot((c.dx * Math.cos(turn) + c.dy * Math.sin(turn)) / long, c.dy * Math.cos(turn) - c.dx * Math.sin(turn)) + 0.13 * edge(u, v);
    if (off >= wide) return out;
    out.out = Math.sqrt(1 - Math.max(0, off / wide) ** 2);
    out.shown = smooth(0.1, 0.4, out.out);
    return out;
  };
}

/** A wall broken as `b` says: skin, holes with a floor of broken stone, bars standing in the deeper ones. */
function brokenWall(size: number, b: Break): SurfaceMaps {
  const heightDepth = 0.1;
  const t = texels(size, WALL_TILE_METRES);
  const at = skin();
  const s: SkinAt = { depth: 0, tone: 1, warm: 0 };
  const ready = fieldOf(size, readiness());
  const start = quantile(ready, b.skinShare);
  const top = quantile(ready, 0.995);
  const bowlAt = (past: number): number => b.rim + (b.deepest - b.rim) * clamp(past / (top - start), 0, 1.15) ** 0.7;
  /** How deep the holes are without the roughness of their floor. */
  const bowl = blurred(ready.map((p) => bowlAt(Math.max(0, p - start))), size, Math.round((0.03 / WALL_TILE_METRES) * size));
  const blocks = facets(20, 51, 0.9, 1.1);
  const lumps = facets(54, 52, 0.8, 1.1);
  const crumbs = facets(150, 53, 0.6, 1);
  const grit = noise(700, 54);
  const stones = aggregate(200, 55, 0.75);
  const stone: StoneAt = { out: 0, shown: 0, kind: MORTAR };
  const cracks = scattered(13, 56);
  const veins = scattered(31, 57);
  const wander = layered(24, 3, 58);
  const wander2 = layered(24, 3, 59);
  const bendX = noise(9, 60);
  const bendY = noise(9, 61);
  const rustAt = layered(40, 4, 62);
  const seep = noise(130, 63, 10);
  const dirt = layered(12, 4, 64);
  const clings = layered(11, 2, 65);
  const clings2 = layered(11, 2, 66);
  const bareTo = quantile(fieldOf(256, clings), b.bare);
  const c: CellsAt = { near: 0, second: 0, id: 0, dx: 0, dy: 0 };
  const M = WALL_TILE_METRES;
  eachTexel(size, (i, u, v) => {
    at(u, v, s);
    const x = u * M;
    const y = v * M;
    const past = ready[i]! - start;
    if (past <= 0) {
      // Skin. Toward a hole it is cracked, and the plates between the cracks have moved a little.
      const near = smooth(-0.42, -0.02, past);
      const wu = u + 0.006 * wander(u, v);
      const wv = v + 0.006 * wander2(u, v);
      cracks(wu, wv, c);
      const wide = 0.0024 * near;
      const line = (c.second - c.near) * (M / 13) * 0.5;
      const plate = ((c.id & 255) / 255) * 0.0022 * near;
      veins(wu, wv, c);
      const vein = (c.second - c.near) * (M / 31) * 0.5;
      const fine = 0.0017 * smooth(-0.2, -0.02, past);
      const split = Math.max(1 - smooth(wide * 0.4, wide + 0.0004, line), 0.8 * (1 - smooth(fine * 0.4, fine + 0.0004, vein))) * (near > 0.02 ? 1 : 0);
      t.depth[i] = s.depth + plate + 0.016 * split;
      paintSkin(t, i, s, (1 - 0.72 * split) * (1 - 0.06 * near));
      return;
    }
    const x01 = clamp(past / (top - start), 0, 1.15);
    // The floor: a bowl under a steep rim, of blocks, lumps and crumbs of stone.
    const inside = smooth(0, 0.3, x01);
    const block = blocks(u, v);
    const lump = lumps(u, v);
    const crumb = crumbs(u, v);
    stones(u, v, stone);
    let depth = bowlAt(past);
    depth += b.rough * inside * ((0.62 - block) * 1.5 + (0.62 - lump) * 0.6) + 0.0034 * (0.62 - crumb);
    // The stone lets go of a bar along its length once the hole has reached it, but for the lumps that cling to it.
    const bx = barAcross(x, 0.005 * bendX(u, v));
    const by = barAcross(y, 0.005 * bendY(u, v));
    const R = BARS.radius;
    // Beside an intact cell a map's high parts come through first: a bar standing far over the floor would be drawn across
    // the skin next to its hole, so it lies nearer to the floor the deeper that is.
    const lie = BARS.cover + 0.5 * Math.max(0, bowl[i]! - BARS.cover - 0.012);
    const cling = smooth(bareTo - 0.04, bareTo + 0.04, clings(u, v));
    const cling2 = smooth(bareTo - 0.04, bareTo + 0.04, clings2(u, v));
    const loose = smooth(BARS.cover - 0.014, BARS.cover + 0.004, depth);
    depth += loose * (0.02 * (1 - cling) * (1 - smooth(R, R + 0.02, Math.abs(bx))) + 0.018 * (1 - cling2) * (1 - smooth(R, R + 0.018, Math.abs(by))));
    const lumped = 0.007 + 0.012 * (lump - 0.5) + 0.004 * (crumb - 0.6);
    depth = mix(depth, Math.min(depth, lie - lumped), cling * (1 - smooth(R + 0.006, R + 0.04, Math.abs(bx))));
    depth = mix(depth, Math.min(depth, lie + 2 * R - lumped), cling2 * (1 - smooth(R + 0.006, R + 0.04, Math.abs(by))));
    depth += 0.0003 * grit(u, v) - 0.0014 * stone.out;
    depth = clamp(depth, b.rim * 0.45, heightDepth * 0.985);
    // Its colour: mortar and stones, paler where it has just broken at the rim, dirtier in the depth.
    const shade = (1 + 0.08 * grit(u, v) + 0.1 * (crumb - 0.6) + 0.12 * (lump - 0.6) + 0.12 * (block - 0.6)) * mix(1.14, 1, smooth(0, 0.08, x01)) * mix(1, 0.58, smooth(0.3, 1, depth / heightDepth)) * (1 + 0.16 * dirt(u, v));
    const col: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) col[k] = mix(MORTAR[k]!, stone.kind[k]!, 0.75 * stone.shown) * shade;
    let rough = 0.93 - 0.16 * stone.shown;
    let metal = 0;
    // The bars: upright ones in front, level ones behind them, each a little bent.
    const front = Math.abs(bx) < R ? lie + R - Math.sqrt(R * R - bx * bx) - 0.0011 * rib(y, bx) : 1;
    const behind = Math.abs(by) < R ? lie + 3 * R - Math.sqrt(R * R - by * by) - 0.0011 * rib(x, by) : 1;
    const bar = Math.min(front, behind);
    const rust = rustAt(u, v);
    if (bar < depth) {
      const upright = front <= behind;
      const r = upright ? rib(y, bx) : rib(x, by);
      const worn = smooth(0.25, 0.75, 0.5 + 0.9 * rust);
      for (let k = 0; k < 3; k++) col[k] = mix(mix(RUST_DARK[k]!, RUST[k]!, clamp(0.55 + 0.7 * rust + 0.25 * r, 0, 1)), RUST_PALE[k]!, 0.55 * worn * (0.4 + 0.6 * r)) * (1 + 0.12 * grit(u, v));
      rough = mix(0.86, 0.62, r * worn);
      metal = 0.35 * r * worn;
      depth = bar;
    } else {
      // Rust has bled into the stone beside a bar, and run down from the level ones.
      const beside = Math.exp(-Math.max(0, Math.min(Math.abs(bx), Math.abs(by)) - R) / 0.011);
      const below = by < 0 ? Math.exp(by / 0.05) * smooth(0.1, 0.5, seep(u, v)) : 0;
      const stain = clamp((0.42 * beside + 0.55 * below) * (0.75 + 0.8 * rust) * smooth(BARS.cover - 0.012, BARS.cover + 0.01, depth), 0, 0.75);
      for (let k = 0; k < 3; k++) col[k] = mix(col[k]!, RUST[k]! * 1.25, stain);
    }
    t.depth[i] = depth;
    for (let k = 0; k < 3; k++) t.colour[i * 3 + k] = col[k]!;
    t.rough[i] = rough;
    t.metal[i] = metal;
  });
  return maps(t, heightDepth, 2.4, 0.09);
}

/** The first look: the skin off in every cell, half of the bars bare where it is deep. */
export const brokenConcrete = (size: number): SurfaceMaps => brokenWall(size, { skinShare: 0.42, rim: 0.009, deepest: 0.056, rough: 0.026, bare: 0.5 });

/** The second: skin only here and there, the bars standing free of the stone. */
export const shatteredConcrete = (size: number): SurfaceMaps => brokenWall(size, { skinShare: 0.1, rim: 0.016, deepest: 0.074, rough: 0.046, bare: 0.9 });

/**
 * What the wall is made of, freshly broken: the faces of a break, seen from any side (a material's `damage.inside`).
 * The floor of the holes without their bowl, on every side alike: no skin and no bars, for the bars that stand out of
 * a break are the engine's own.
 */
export function insideConcrete(size: number): SurfaceMaps {
  const heightDepth = 0.04;
  const M = GROUND_TILE_METRES;
  const t = texels(size, M);
  const blocks = facets(10, 71, 0.9, 1.1);
  const lumps = facets(27, 72, 0.8, 1.1);
  const crumbs = facets(75, 73, 0.6, 1);
  const grit = noise(350, 74);
  const stones = aggregate(100, 75, 0.75);
  const stone: StoneAt = { out: 0, shown: 0, kind: MORTAR };
  const dirt = layered(6, 4, 76);
  eachTexel(size, (i, u, v) => {
    const block = blocks(u, v);
    const lump = lumps(u, v);
    const crumb = crumbs(u, v);
    const g = grit(u, v);
    stones(u, v, stone);
    const depth = 0.0185 + 0.026 * (0.62 - block) + 0.014 * (0.62 - lump) + 0.0034 * (0.62 - crumb) + 0.0009 * g - 0.0014 * stone.out;
    const shade = 0.93 * (1 + 0.13 * g + 0.16 * (crumb - 0.6) + 0.14 * (lump - 0.6) + 0.12 * (block - 0.6)) * mix(1.06, 0.76, smooth(0.1, 0.9, depth / heightDepth)) * (1 + 0.1 * dirt(u, v));
    t.depth[i] = clamp(depth, 0, heightDepth);
    for (let k = 0; k < 3; k++) t.colour[i * 3 + k] = mix(MORTAR[k]!, stone.kind[k]!, 0.42 * stone.shown) * shade;
    t.rough[i] = 0.95 - 0.1 * stone.shown;
  });
  return maps(t, heightDepth, 2.4, 0.05);
}

/** One piece of the rubble: a stone cut by planes. */
interface Chunk {
  readonly x: number;
  readonly y: number;
  readonly reach: number;
  /** Its faces: height over the middle, and how it falls each way (metres a metre). */
  readonly faces: readonly { readonly h: number; readonly gx: number; readonly gy: number; readonly skin: boolean }[];
  readonly tone: number;
  readonly id: number;
}

/** `count` × `count` chunks a tile about `wide` metres across, standing up to `high` metres over the ground under them. */
function chunks(count: number, wide: number, high: number, seed: number, metres: number): Chunk[] {
  const out: Chunk[] = [];
  for (let j = 0; j < count; j++) for (let i = 0; i < count; i++) {
    const r = (k: number): number => chance(i * 131 + k, j, seed);
    const size = wide * (0.55 + 0.75 * r(0));
    const sides = 5 + Math.floor(r(1) * 3);
    const lift = high * (0.45 + 0.55 * r(2));
    const lean = 0.55 * Math.sqrt(r(3));
    const to = 2 * Math.PI * r(4);
    const faces = [{ h: lift, gx: Math.cos(to) * lean, gy: Math.sin(to) * lean, skin: r(5) < 0.3 }];
    // A second face at the top gives a ridge.
    const lean2 = 0.3 + 0.7 * r(6);
    faces.push({ h: lift + 0.12 * size * r(7), gx: Math.cos(to + 2 + 2 * r(8)) * lean2, gy: Math.sin(to + 2 + 2 * r(8)) * lean2, skin: false });
    for (let s = 0; s < sides; s++) {
      const a = (2 * Math.PI * (s + 0.6 * r(10 + s))) / sides;
      const fall = 1.4 + 2.6 * r(20 + s);
      faces.push({ h: lift + fall * size * 0.5 * (0.6 + 0.4 * r(30 + s)), gx: Math.cos(a) * fall, gy: Math.sin(a) * fall, skin: false });
    }
    out.push({ x: ((i + r(40)) / count) * metres, y: ((j + r(41)) / count) * metres, reach: size, faces, tone: 0.82 + 0.34 * r(42), id: i * 977 + j * 31 + seed });
  }
  return out;
}

/** Broken concrete lying on the ground: chunks of three sizes in their own grit and dust, a few bars among them. */
export function rubble(size: number): SurfaceMaps {
  const heightDepth = 0.12;
  const M = GROUND_TILE_METRES;
  const t = texels(size, M);
  const n = size * size;
  const high = new Float32Array(n);
  const tone = new Float32Array(n);
  const kind = new Uint8Array(n);
  const own = new Uint32Array(n);
  const lie = layered(4, 3, 81);
  const grains = facets(110, 82, 0.6, 1);
  const grit = noise(420, 83);
  const dust = layered(9, 4, 84);
  eachTexel(size, (i, u, v) => {
    high[i] = 0.018 * lie(u, v) + 0.014 * grains(u, v) + 0.001 * grit(u, v);
    tone[i] = 1;
  });
  const put = (list: readonly Chunk[]): void => {
    const texel = M / size;
    for (const k of list) {
      const base = 0.018 * lie(k.x / M, k.y / M);
      const reach = Math.ceil(k.reach / texel);
      const cx = Math.round(k.x / texel);
      const cy = Math.round(k.y / texel);
      for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
        const mx = dx * texel;
        const my = dy * texel;
        let h = 1;
        let face = 0;
        for (let f = 0; f < k.faces.length; f++) {
          const p = k.faces[f]!;
          const at = p.h - p.gx * mx - p.gy * my;
          if (at < h) {
            h = at;
            face = f;
          }
        }
        // Row 0 is the top: y runs up.
        const i = ((size - 1 - (cy + dy) + 4 * size) % size) * size + ((cx + dx + 4 * size) % size);
        const z = base + h;
        if (h > 0 && z > high[i]!) {
          high[i] = z;
          tone[i] = k.tone * (0.94 + 0.12 * chance(k.id, face, 85));
          kind[i] = k.faces[face]!.skin ? 2 : 1;
          own[i] = k.id * 8 + face;
        }
      }
    }
  };
  put(chunks(34, 0.036, 0.022, 86, M));
  put(chunks(17, 0.075, 0.042, 87, M));
  put(chunks(7, 0.17, 0.075, 88, M));
  // Bars lying in it, bent.
  const bars = Array.from({ length: 5 }, (_, k) => ({ x: chance(k, 1, 89) * M, y: chance(k, 2, 89) * M, a: chance(k, 3, 89) * Math.PI, half: 0.16 + 0.2 * chance(k, 4, 89), bend: 0.9 * (chance(k, 5, 89) - 0.5), z: 0.05 + 0.025 * chance(k, 6, 89) }));
  const crumbs = facets(90, 90, 0.5, 1);
  const stones = aggregate(140, 91, 0.6);
  const stone: StoneAt = { out: 0, shown: 0, kind: MORTAR };
  const rustAt = layered(40, 3, 92);
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, high[i]!);
  eachTexel(size, (i, u, v) => {
    const broken = kind[i] !== 2;
    const crumb = crumbs(u, v);
    const g = grit(u, v);
    let h = high[i]! + (kind[i] === 1 ? 0.005 * (crumb - 0.6) : 0) + (broken ? 0.0009 : 0.0003) * g;
    stones(u, v, stone);
    const shown = broken ? stone.shown : 0;
    const from = kind[i] === 0 ? DUST : kind[i] === 2 ? SKIN : MORTAR;
    // Dust has settled on what lies flat and low.
    const low = 1 - smooth(-0.01, 0.05, high[i]!);
    const shade = tone[i]! * (1 + 0.1 * g + (broken ? 0.14 * (crumb - 0.6) : 0) + 0.08 * dust(u, v)) * mix(1, 0.8, low);
    const col: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) col[k] = mix(mix(from[k]!, stone.kind[k]!, 0.7 * shown), DUST[k]!, 0.35 * low) * shade;
    let rough = kind[i] === 2 ? 0.82 : 0.95;
    let metal = 0;
    for (const b of bars) {
      let dx = u * M - b.x;
      let dy = v * M - b.y;
      dx -= M * Math.round(dx / M);
      dy -= M * Math.round(dy / M);
      const along = dx * Math.cos(b.a) + dy * Math.sin(b.a);
      const across = -dx * Math.sin(b.a) + dy * Math.cos(b.a) - b.bend * along * along;
      if (Math.abs(along) > b.half || Math.abs(across) >= BARS.radius) continue;
      const z = b.z + 0.05 * along + Math.sqrt(BARS.radius ** 2 - across ** 2) + 0.0011 * rib(along, across);
      if (z <= h) continue;
      h = z;
      const rust = rustAt(u, v);
      const r = rib(along, across);
      for (let k = 0; k < 3; k++) col[k] = mix(mix(RUST_DARK[k]!, RUST[k]!, clamp(0.55 + 0.7 * rust + 0.25 * r, 0, 1)), RUST_PALE[k]!, 0.3 * r);
      rough = 0.8;
      metal = 0.25 * r;
    }
    t.depth[i] = clamp(top - h, 0, heightDepth);
    for (let k = 0; k < 3; k++) t.colour[i * 3 + k] = col[k]!;
    t.rough[i] = rough;
    t.metal[i] = metal;
  });
  // What stands out of the depth's range would be cut flat: the few tops are pressed under it instead.
  const press = quantile(t.depth, 0.002);
  for (let i = 0; i < n; i++) t.depth[i] = Math.max(0, t.depth[i]! - press);
  return maps(t, heightDepth, 2.2, 0.08);
}
