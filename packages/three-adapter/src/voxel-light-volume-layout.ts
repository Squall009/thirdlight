/**
 * The voxel light volume's layout and its arithmetic, pure of three.js and
 * of the GPU (voxel-light-volume.ts keeps it on the GPU; the WGSL update and
 * the surfaces' read follow these steps, and the tests check them here).
 *
 * - **Cells.** Light is kept in the open cells (0.5 m) that touch a solid
 *   one across a face, as six values a cell: the light arriving at a surface
 *   facing +X, −X, +Y, −Y, +Z, −Z there (an ambient cube). The walk's
 *   `light` stop decides what is solid, so a cell is open exactly where the
 *   update's rays pass. Storing on the open side keeps each side of a 0.5 m
 *   wall apart: a reader blends only open cells on its own side.
 * - **Bricks.** Cells are kept in bricks of 4³ (2 m, the walk's own bricks):
 *   a brick is resident when it holds an open cell and it or a brick sharing
 *   a face with it holds a solid cell, within a window of bricks round the
 *   camera ({@link VOLUME_WINDOW_BRICKS}). A brick takes a slot of the pool:
 *   `VOLUME_BRICK_TEXELS` words, a cell's six faces side by side.
 * - **Words.** A face is one u32: RGB with a shared exponent (9 bits each,
 *   5 of exponent, as the RGB9E5 format), the exponent never 0 for a cell
 *   that holds light, so a word of 0 is "no light here" (a solid cell, one
 *   not lit yet) and black is not.
 * - **The window.** A brick's place in the window's index is its world brick
 *   coordinate modulo the window on each axis (wrapped): a move writes only
 *   the bricks that enter and leave.
 */
import type { ScalarOps } from '@thirdlight/shared';
import { OCCUPANCY, shaderGridSide, VOXEL_SIZE_M, type WalkBlockView, type WalkSource } from '@thirdlight/voxel';

/**
 * `material.userData[VOLUME_READ_KEY] = false`: the material's draws do not read the light volume. Every other lit draw
 * on a page the volume lights reads it (voxel surfaces, kit pieces, props, moving objects): one light for all.
 */
export const VOLUME_READ_KEY = 'tlVoxelLightVolume';

/** The worlds' chunk edge (cells) the volume's grids come in: its glows and emitters read a chunk's shader grid. */
export const VOLUME_CHUNK_EDGE = 32;
/** That grid's side, its border included (the derive's shader grid). */
export const VOLUME_GRID_SIDE = shaderGridSide(VOLUME_CHUNK_EDGE);

/** Cells a brick spans along each axis, and its log2. */
export const VOLUME_BRICK_CELLS = 4;
export const VOLUME_BRICK_SHIFT = 2;
/** Cells a brick holds. */
export const VOLUME_BRICK_VOLUME = VOLUME_BRICK_CELLS ** 3;
/** Faces a cell holds (+X, −X, +Y, −Y, +Z, −Z). */
export const VOLUME_FACES = 6;
/** Words (pool texels) a brick takes. */
export const VOLUME_BRICK_TEXELS = VOLUME_BRICK_VOLUME * VOLUME_FACES;
/** Bricks a pool row holds, and the pool's and the colours' row widths (texels). */
export const VOLUME_BRICKS_PER_ROW = 16;
export const VOLUME_POOL_WIDTH = VOLUME_BRICKS_PER_ROW * VOLUME_BRICK_TEXELS;
export const VOLUME_ALBEDO_WIDTH = VOLUME_BRICKS_PER_ROW * VOLUME_BRICK_VOLUME;
/**
 * The window of bricks round the camera (x, y, z): 96 × 48 × 96 m, so the cells reach past the low tier's detail ring
 * (about 45 m) round the eye, and 24 m above and below it.
 */
export const VOLUME_WINDOW_BRICKS: readonly [number, number, number] = [48, 24, 48];
/** Cells a level-0 walk block spans (32: a storage chunk). */
const BLOCK_CELLS = 32;
const BLOCK_BRICKS = BLOCK_CELLS / VOLUME_BRICK_CELLS;

/**
 * Levels of the volume: 0 the 0.5 m cells beside surfaces; 1, 2 and 3 coarser cells of 1, 2 and 4 m (a level's cell
 * is 2^level level-0 cells a side, as the voxel mips) for open air, where a reader finds no 0.5 m cell holding light.
 */
export const VOLUME_LEVELS = 4;

/** Which draws read the volume, by kind (a bit each): the voxel surfaces, the kit pieces, every other lit draw, lit particles. */
export const VOLUME_READ_KINDS = Object.freeze({ surface: 1, kit: 2, prop: 4, particle: 8 });
export type VolumeReadKind = keyof typeof VOLUME_READ_KINDS;
/** `material.userData[VOLUME_READ_KIND_KEY]`: the kind a lit material's draws read as (absent: `prop`). */
export const VOLUME_READ_KIND_KEY = 'tlVoxelLightVolumeKind';
/**
 * `material.userData[VOLUME_PARTICLE_CENTRE_KEY]`: a lit particle material's particle centre (a world-space node of
 * its vertex stage), where its read is taken once a vertex (absent: the vertex's own place).
 */
export const VOLUME_PARTICLE_CENTRE_KEY = 'tlVoxelLightVolumeParticle';

/**
 * What the surfaces' read does, by the page's `surfaceRead` flag: a comparison of what each part of it costs, never a
 * product setting. `0`: nothing reads (the volume lit, unread). Otherwise a list of: `level0` (level 0 alone; where it
 * holds no light the flat term stays), `coarse` (the coarse levels alone), `index` (the index read, no face: a cell in a
 * kept brick reads a fixed grey), `nodecode` (the faces loaded, their words taken as plain numbers: the decode left
 * out), the kinds that read (`surface`, `kit`, `prop`, `particle`; none named: all), and `particlepixel` (lit particles read per pixel
 * as other lit draws do, as they did before their read was taken once a vertex), `calls` (each level's read and each
 * cell's a call of its own, as on an Intel GPU, where others go over the levels in a loop and ask for a level's cells all
 * at once), `cellcalls` (each cell's a call, the levels in a loop) and `loop` (the cells in a loop of their own, one
 * after another). Two probes draw what the read decided
 * in place of the light, to see on the GPU what a CPU twin can only predict: `cover` (green under a roof, red open, blue
 * where the coarse cap is on; magenta: the program has no sun field) and `weight` (grey: the share the volume's light
 * takes over the levels read), `share` (the ambient light a surface gets as a share of the flat term outdoors, in bands:
 * under 0.1 blue, 0.25 green, 0.5 yellow, else red; half as bright where the cover reads open).
 */
export interface VolumeReadFlag {
  readonly read: boolean;
  readonly levels: 'all' | 'level0' | 'coarse';
  readonly probe: 'light' | 'index' | 'nodecode' | 'cover' | 'weight' | 'share';
  readonly kinds: number;
  readonly particlePixel: boolean;
  readonly calls: 'none' | 'cells' | 'all';
  /** The eight cells of a level one after another in a loop, not all at once. */
  readonly loop: boolean;
}

export function volumeReadFlag(flag: string | null): VolumeReadFlag {
  const parts = new Set((flag ?? '').split(',').map((s) => s.trim()));
  let kinds = 0;
  for (const [k, bit] of Object.entries(VOLUME_READ_KINDS)) if (parts.has(k)) kinds |= bit;
  return {
    read: flag !== '0',
    levels: parts.has('level0') ? 'level0' : parts.has('coarse') ? 'coarse' : 'all',
    probe: parts.has('index') ? 'index' : parts.has('nodecode') ? 'nodecode' : parts.has('cover') ? 'cover' : parts.has('weight') ? 'weight' : parts.has('share') ? 'share' : 'light',
    kinds: kinds === 0 ? VOLUME_READ_KINDS.surface | VOLUME_READ_KINDS.kit | VOLUME_READ_KINDS.prop | VOLUME_READ_KINDS.particle : kinds,
    particlePixel: parts.has('particlepixel'),
    calls: parts.has('calls') ? 'all' : parts.has('cellcalls') ? 'cells' : 'none',
    loop: parts.has('loop'),
  };
}

/**
 * Each level's window of bricks (4³ of its cells) round the camera: level 0 as {@link VOLUME_WINDOW_BRICKS}; the coarse
 * levels a clipmap of 12 × 6 × 12 bricks, each reaching twice as far as the last (1 m cells over 48 × 24 × 48 m, 2 m
 * over 96 × 48 × 96 m, 4 m over 192 × 96 × 192 m).
 */
export const VOLUME_LEVEL_WINDOWS: readonly (readonly [number, number, number])[] = [VOLUME_WINDOW_BRICKS, [12, 6, 12], [12, 6, 12], [12, 6, 12]];
/** The index texture's row width (a level-0 window row of bricks across, by its depth): every level's rows fit in it. */
export const VOLUME_INDEX_WIDTH = VOLUME_WINDOW_BRICKS[0] * VOLUME_WINDOW_BRICKS[2];
/** The index texture's first row of each level (the levels' windows stacked by rows), and its rows. */
export const VOLUME_INDEX_ROW_BASE: readonly number[] = VOLUME_LEVEL_WINDOWS.map((_, l) => VOLUME_LEVEL_WINDOWS.slice(0, l).reduce((s, d) => s + d[1], 0));
export const VOLUME_INDEX_ROWS = VOLUME_LEVEL_WINDOWS.reduce((s, d) => s + d[1], 0);

/** Metres a cell of `level` spans. */
export function volumeCellM(level: number): number {
  return VOXEL_SIZE_M * 2 ** level;
}

/** A cell's place in its brick (0 … 63): x, then y, then z. */
export function volumeCellIndex(lx: number, ly: number, lz: number): number {
  return lx + VOLUME_BRICK_CELLS * (ly + VOLUME_BRICK_CELLS * lz);
}

/** The pool texel of face `face` of cell `cell` (0 … 63) of the brick in `slot`. */
export function volumePoolTexel(slot: number, cell: number, face: number): [number, number] {
  const i = slot * VOLUME_BRICK_TEXELS + cell * VOLUME_FACES + face;
  return [i % VOLUME_POOL_WIDTH, Math.floor(i / VOLUME_POOL_WIDTH)];
}

/**
 * The boxes of a texture of a strip a slot ({@link VOLUME_BRICK_VOLUME} texels of a row, {@link VOLUME_BRICKS_PER_ROW} a
 * row) that hold the `count` slots from `slot` on: what is left of a first row, the whole rows as one, what a last row
 * has. `from`: the box's first slot, counted from `slot`; `slots`: how many it holds, in the order of its rows.
 */
export function volumeStripBoxes(slot: number, count: number): { readonly from: number; readonly slots: number; readonly x: number; readonly y: number; readonly width: number; readonly height: number }[] {
  const boxes = [];
  for (let from = 0; from < count; ) {
    const column = (slot + from) % VOLUME_BRICKS_PER_ROW;
    const height = column === 0 ? Math.max(1, Math.floor((count - from) / VOLUME_BRICKS_PER_ROW)) : 1;
    const across = Math.min(VOLUME_BRICKS_PER_ROW - column, count - from);
    boxes.push({ from, slots: across * height, x: column * VOLUME_BRICK_VOLUME, y: Math.floor((slot + from) / VOLUME_BRICKS_PER_ROW), width: across * VOLUME_BRICK_VOLUME, height });
    from += across * height;
  }
  return boxes;
}

/** Rows in any order as runs of neighbours: each one's first row and how many it holds. */
export function volumeRowRuns(rows: Iterable<number>): [first: number, count: number][] {
  const runs: [number, number][] = [];
  for (const y of [...rows].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] + last[1] === y) last[1]++;
    else runs.push([y, 1]);
  }
  return runs;
}

/** A world brick's place in the window's index (each axis modulo the window), as the index texture's texel. */
export function volumeIndexTexel(bx: number, by: number, bz: number, dims: readonly number[] = VOLUME_WINDOW_BRICKS): [number, number] {
  const m = (v: number, n: number): number => ((v % n) + n) % n;
  return [m(bx, dims[0]!) + dims[0]! * m(bz, dims[2]!), m(by, dims[1]!)];
}

/** A brick of `level`'s place in the index texture (its level's window, wrapped, in that level's rows). */
export function volumeLevelIndexTexel(level: number, bx: number, by: number, bz: number): [number, number] {
  const [x, y] = volumeIndexTexel(bx, by, bz, VOLUME_LEVEL_WINDOWS[level]!);
  return [x, VOLUME_INDEX_ROW_BASE[level]! + y];
}

/** A world brick's key (bricks of its level within ±8192 across, ±2048 up). */
export function volumeBrickKey(bx: number, by: number, bz: number, level = 0): number {
  return ((bx + 8192) * 4096 + (by + 2048)) * 16384 + (bz + 8192) + level * 2 ** 40;
}

/** The face (0 … 5) whose surface faces along axis `axis` (0 x, 1 y, 2 z) toward `sign`. */
export function volumeFace(axis: number, sign: number): number {
  return axis * 2 + (sign < 0 ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------------------------
// Words: RGB with a shared exponent

const MANTISSA_BITS = 9;
const EXP_BIAS = 15;
const MAX_EXP = 31;

/**
 * A face's word for light `rgb` (≥ 0; the CPU twin of the WGSL `volume_encode`): RGB9E5 with the exponent at least 1,
 * so a cell that holds light (even none) is never the word 0.
 */
export function volumeEncode(r: number, g: number, b: number): number {
  const top = 65408;
  const cr = Math.min(Math.max(r, 0), top);
  const cg = Math.min(Math.max(g, 0), top);
  const cb = Math.min(Math.max(b, 0), top);
  const m = Math.max(cr, cg, cb);
  let e = Math.max(-EXP_BIAS - 1, Math.floor(Math.log2(Math.max(m, 1e-30)))) + 1 + EXP_BIAS;
  e = Math.min(Math.max(e, 1), MAX_EXP);
  let scale = 2 ** (e - EXP_BIAS - MANTISSA_BITS);
  if (Math.floor(m / scale + 0.5) === 1 << MANTISSA_BITS && e < MAX_EXP) {
    e += 1;
    scale *= 2;
  }
  const q = (v: number): number => Math.min((1 << MANTISSA_BITS) - 1, Math.floor(v / scale + 0.5));
  return (q(cr) | (q(cg) << 9) | (q(cb) << 18) | (e << 27)) >>> 0;
}

/** A face's light from its word (0: none held; the CPU twin of the surfaces' decode). */
export function volumeDecode(w: number): [number, number, number] {
  const e = w >>> 27;
  const scale = 2 ** (e - EXP_BIAS - MANTISSA_BITS);
  return [(w & 511) * scale, ((w >>> 9) & 511) * scale, ((w >>> 18) & 511) * scale];
}

/** The WGSL of the words' encode and decode (the update pass reads its neighbours' light and writes its own). */
export function volumeWordsWgsl(): string {
  return /* wgsl */ `
fn volume_encode(c: vec3<f32>) -> u32 {
  let v = clamp(c, vec3<f32>(0.0), vec3<f32>(65408.0));
  let m = max(v.x, max(v.y, v.z));
  var e = clamp(i32(floor(log2(max(m, 1e-30)))) + 1 + ${EXP_BIAS}, 1, ${MAX_EXP});
  var scale = exp2(f32(e - ${EXP_BIAS + MANTISSA_BITS}));
  if (u32(floor(m / scale + 0.5)) == ${1 << MANTISSA_BITS}u && e < ${MAX_EXP}) { e = e + 1; scale = scale * 2.0; }
  let q = min(vec3<u32>(floor(v / scale + 0.5)), vec3<u32>(${(1 << MANTISSA_BITS) - 1}u));
  return q.x | (q.y << 9u) | (q.z << 18u) | (u32(e) << 27u);
}

fn volume_decode(w: u32) -> vec3<f32> {
  let scale = exp2(f32(i32(w >> 27u) - ${EXP_BIAS + MANTISSA_BITS}));
  return vec3<f32>(f32(w & 511u), f32((w >> 9u) & 511u), f32((w >> 18u) & 511u)) * scale;
}
`;
}

/** The exponent's bias and the mantissa bits (the surfaces' decode in TSL takes them from here). */
export const VOLUME_WORD = Object.freeze({ mantissaBits: MANTISSA_BITS, expBias: EXP_BIAS });

// ---------------------------------------------------------------------------------------------------------------
// The ambient cube

/**
 * The light on a surface facing `n` (unit) from a cell's six faces (one channel): each axis's face on the normal's
 * side, weighted by the normal's square along it. One definition for the CPU and the surfaces' read.
 */
export function ambientCubeSteps<F, B>(o: ScalarOps<F, B>, nx: F, ny: F, nz: F, faces: readonly [F, F, F, F, F, F]): F {
  const zero = o.n(0);
  const x = o.select(o.lt(nx, zero), faces[1], faces[0]);
  const y = o.select(o.lt(ny, zero), faces[3], faces[2]);
  const z = o.select(o.lt(nz, zero), faces[5], faces[4]);
  return o.add(o.add(o.mul(o.mul(nx, nx), x), o.mul(o.mul(ny, ny), y)), o.mul(o.mul(nz, nz), z));
}

// ---------------------------------------------------------------------------------------------------------------
// How an update writes a face

/**
 * A face's light is the mean of about the last 1 / this of its brick's updates (an estimate is blended in by
 * 1 / (⌈updates / this⌉ + 1)): the estimates made while the bounces a brick reads were still building fade out, where a
 * mean of every estimate kept them (a closed white box held 0.62 of its light after 8 updates and 0.79 after 64 with
 * the plain mean, 0.74 and 0.98 with this; vitest `voxel-light-volume-reference.test.ts`).
 */
export const VOLUME_HISTORY_SHARE = 4;

/** The weight a brick's new estimate is blended in by after `updates` updates (1: it replaces what was there). */
export function volumeBlendWeight(updates: number): number {
  return 1 / (Math.ceil(updates / VOLUME_HISTORY_SHARE) + 1);
}

/** Half a cell off a surface along its normal, where a reader looks for its open cell (metres, of a 0.5 m cell). */
export const VOLUME_READ_OFFSET_CELLS = 0.5;

/**
 * The light a surface at `p` (metres) facing `n` (unit) reads, the CPU reference of the surfaces' read: the eight
 * cells round the point half a cell off it along `n`, weighted trilinearly, only those holding light counted
 * (`faces(x, y, z)`: the six faces' light of a cell, null where none is held), divided by the weight they had; each
 * cell's light is the ambient cube's ({@link ambientCubeSteps}: every face toward `n`, by n²). `nearest`: the one cell
 * the point lies in, with all the weight where it holds light (a lit particle's read at its centre). `along`: the
 * direction the point is taken off along (absent: `n`; zero: the point itself, a particle's read).
 * Returns the light, the weight (0: none of the eight holds light; the reader keeps its flat term) and the weight of the
 * cells the level knows (`faces` undefined: outside its window, or in no kept brick; null: known, holding no light).
 */
export function volumeReadAt(p: readonly number[], n: readonly number[], cellM: number, faces: (x: number, y: number, z: number) => readonly (readonly number[])[] | null | undefined, o: ScalarOps<number, boolean>, nearest = false, along: readonly number[] = n): { light: [number, number, number]; weight: number; known: number } {
  const g = [0, 1, 2].map((a) => (p[a]! + along[a]! * VOLUME_READ_OFFSET_CELLS * cellM) / cellM - 0.5);
  const cube = (fc: readonly (readonly number[])[], ch: number): number => ambientCubeSteps(o, n[0]!, n[1]!, n[2]!, [fc[0]![ch]!, fc[1]![ch]!, fc[2]![ch]!, fc[3]![ch]!, fc[4]![ch]!, fc[5]![ch]!]);
  if (nearest) {
    const c = g.map((v) => Math.floor(v + 0.5));
    const fc = faces(c[0]!, c[1]!, c[2]!);
    if (fc == null) return { light: [0, 0, 0], weight: 0, known: fc === null ? 1 : 0 };
    return { light: [cube(fc, 0), cube(fc, 1), cube(fc, 2)], weight: 1, known: 1 };
  }
  const i0 = g.map(Math.floor);
  const f = g.map((v, a) => v - i0[a]!);
  const light: [number, number, number][] = [];
  const weights: number[] = [];
  let held = 0;
  let known = 0;
  for (let k = 0; k < 8; k++) {
    const c = [0, 1, 2].map((a) => i0[a]! + ((k >> a) & 1));
    const w = [0, 1, 2].reduce((acc, a) => acc * (((k >> a) & 1) === 1 ? f[a]! : 1 - f[a]!), 1);
    weights.push(w);
    light.push([0, 0, 0]);
    if (w <= VOLUME_READ_MIN_WEIGHT) continue;
    const fc = faces(c[0]!, c[1]!, c[2]!);
    if (fc !== undefined) known += w;
    if (fc == null) continue;
    light[k] = [cube(fc, 0), cube(fc, 1), cube(fc, 2)];
    held |= 1 << k;
  }
  // A surface reads the cells on its own side (a particle, read at its centre, has no side).
  const surface = along[0] !== 0 || along[1] !== 0 || along[2] !== 0;
  const counted = surface ? volumeReadReach(held, f, along) : held;
  const sum: [number, number, number] = [0, 0, 0];
  let wsum = 0;
  for (let k = 0; k < 8; k++) {
    if (((counted >> k) & 1) === 0) continue;
    for (let ch = 0; ch < 3; ch++) sum[ch as 0 | 1 | 2] += weights[k]! * light[k]![ch]!;
    wsum += weights[k]!;
  }
  return { light: wsum > 0 ? [sum[0] / wsum, sum[1] / wsum, sum[2] / wsum] : [0, 0, 0], weight: wsum, known };
}

/** A cell of the eight round a read's point weighs less than this: it is neither loaded nor counted, nor passed through. */
export const VOLUME_READ_MIN_WEIGHT = 1e-4;

/**
 * The share of a surface's normal along an axis from which a step along that axis leaves the surface (the read's
 * first cell where the point's own holds none): a wall turned up to 84° from the axis still steps off along it.
 */
export const VOLUME_READ_OFF_SURFACE = 0.1;

/**
 * Which of the eight cells round a surface's read point it counts (a bit a cell, `k` = x + 2y + 4z of the box): those
 * a face step at a time from the cell the point lies in through cells holding light (`held`, the same bits), so a cell
 * across a solid one from the surface is never read. A thin solid whose cells touch only by an edge (a roof's steps, a
 * turned wall stamped as a staircase, a room's inner corner) stops the light walk, but the eight cells round a point
 * beside it can hold cells of both sides: read whole, the outside's light showed on the inside as lines and glows.
 * Where the point's own cell holds no light (it lies in a solid cell: a turned wall is stamped up to a cell off the
 * drawn one) the walk starts from another of the eight that holds light: first one reached from the point's cell by
 * steps off the surface alone (along axes the normal has a part on, at least {@link VOLUME_READ_OFF_SURFACE}), the one
 * most toward the normal less the point's distance to it (cells, summed over its steps); else the one nearest the point
 * (the first of equals in the cells' order). A cell along the surface from a solid one may lie on either side of it
 * (above a turned wall's top, the eave's air), so it is the last choice. `f`: the point in the box (the eight cells'
 * weights); `along`: the surface's normal (unit). The CPU twin of the read's `reach` (voxel-light-volume-read.ts).
 */
export function volumeReadReach(held: number, f: readonly number[], along: readonly number[]): number {
  const k0 = (f[0]! >= 0.5 ? 1 : 0) | (f[1]! >= 0.5 ? 2 : 0) | (f[2]! >= 0.5 ? 4 : 0);
  let seed = 0;
  if (((held >> k0) & 1) === 1) seed = 1 << k0;
  else {
    let best = -Infinity;
    for (let k = 0; k < 8; k++) {
      const j = k ^ k0;
      if (j === 0 || ((held >> k) & 1) === 0) continue;
      let toward = 0;
      let away = 0;
      let off = true;
      for (let a = 0; a < 3; a++) {
        if (((j >> a) & 1) === 0) continue;
        // A step along a moves the cell's middle a cell along the normal's part on a.
        toward += ((k0 >> a) & 1) === 1 ? -along[a]! : along[a]!;
        away += Math.abs(f[a]! - 0.5);
        off &&= Math.abs(along[a]!) >= VOLUME_READ_OFF_SURFACE;
      }
      // Off the surface first (ranks above −4), then by nearness alone (below it).
      const rank = off ? toward - away : -4 - away;
      if (rank > best) {
        best = rank;
        seed = 1 << k;
      }
    }
  }
  let reach = seed;
  // A shortest way between two of the eight through some of them is at most four steps (the longest path of a cube's
  // corners that never passes beside itself).
  for (let step = 0; step < 4; step++) reach = held & (reach | volumeReadSpread(reach));
  return reach;
}

/** The cells a face step from any of `m`'s (bits of the eight cells, `k` = x + 2y + 4z). */
export function volumeReadSpread(m: number): number {
  return (((m & 0x55) << 1) | ((m & 0xaa) >> 1) | ((m & 0x33) << 2) | ((m & 0xcc) >> 2) | ((m & 0x0f) << 4) | ((m & 0xf0) >> 4)) & 0xff;
}

/** A level's read weight at which it takes all of what is left (a smooth step from 0 up to it). */
export const VOLUME_FULL_WEIGHT = 0.25;
/** What is left below this share is not read from coarser levels (the surfaces' read skips them). */
export const VOLUME_LEFT_MIN = 1e-3;

/** A level's share of what is left from its read's weight: a smooth step from 0 to {@link VOLUME_FULL_WEIGHT}. */
export function volumeWeightShare(w: number): number {
  const t = Math.min(Math.max(w / VOLUME_FULL_WEIGHT, 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Which levels a point reads, and the light (the CPU reference of the surfaces' read): level 0 first, then each coarser
 * level for what the finer ones left: a level's read (`volumeReadAt` with its cell size) takes its share
 * ({@link volumeWeightShare}) of what is left — a surface's by the weight of the cells the level knows round the point
 * where it reads some light, a particle's (`nearest`, or no `along`) by its weight — so a point beside a surface reads
 * its 0.5 m cells, a point in open air (a character's head over a field, the middle of a room) the first coarse level
 * holding light round it, and a point no level holds keeps its flat term (weight 0). `faces(level, x, y, z)`: a cell
 * of that level's six faces, null where it holds no light, undefined where the level does not know it. `cap`: the
 * coarse levels' light held to the stand-in's ({@link volumeCoarseCap}; null: none).
 */
export function volumeReadLevels(p: readonly number[], n: readonly number[], faces: (level: number, x: number, y: number, z: number) => readonly (readonly number[])[] | null | undefined, o: ScalarOps<number, boolean>, nearest = false, along: readonly number[] = n, cap: VolumeCoarseCapAt | null = null): { light: [number, number, number]; weight: number; shares: number[] } {
  const surface = !nearest && (along[0] !== 0 || along[1] !== 0 || along[2] !== 0);
  let left = 1;
  const acc = [0, 0, 0];
  const shares: number[] = [];
  for (let level = 0; level < VOLUME_LEVELS; level++) {
    if (left <= VOLUME_LEFT_MIN) {
      shares.push(0);
      continue;
    }
    const r = volumeReadAt(p, n, volumeCellM(level), (x, y, z) => faces(level, x, y, z), o, nearest && level === 0, along);
    // A surface's level takes its share by the cells it knows round the point (where it reads some light): beside a
    // thin solid most of the eight are solid, and a share by those holding light let the coarse levels, whose cells span
    // the solid, light it from the other side. Elsewhere (a particle) by the cells holding light.
    const a = volumeWeightShare(surface ? (r.weight > 0 ? r.known : 0) : r.weight);
    const kept = level > 0 && cap !== null ? volumeCoarseCap(o, r.light, cap.limit, cap.on) : 1;
    for (let k = 0; k < 3; k++) acc[k]! += left * a * r.light[k]! * kept;
    shares.push(left * a);
    left *= 1 - a;
  }
  const weight = 1 - left;
  const d = Math.max(weight, 1e-4);
  return { light: [acc[0]! / d, acc[1]! / d, acc[2]! / d], weight, shares };
}

/**
 * A lit particle's read (the CPU reference of the read its vertices take): the levels' light at the particle's centre
 * itself (no surface to step off), facing the eye, level 0 from the one cell the centre lies in (where a particle
 * beside a surface finds its 0.5 m cell), the coarse levels from their eight cells round it (open air).
 */
export function volumeParticleRead(centre: readonly number[], eye: readonly number[], faces: (level: number, x: number, y: number, z: number) => readonly (readonly number[])[] | null | undefined, o: ScalarOps<number, boolean>): { light: [number, number, number]; weight: number; shares: number[] } {
  return volumeReadLevels(centre, towardEyeSteps(o, eye[0]! - centre[0]!, eye[1]! - centre[1]!, eye[2]! - centre[2]!), faces, o, true, [0, 0, 0]);
}

/** Shorter than this (m, squared) the way to the eye has no direction. */
const AT_EYE_M2 = 1e-12;

/**
 * The direction of (`x`, `y`, `z`), the way from a point to the eye; straight up at the eye itself, where a march through
 * fog may begin: a way of no length has none, and dividing by it gives a colour that is no number.
 */
export function towardEyeSteps<F, B>(o: ScalarOps<F, B>, x: F, y: F, z: F): [F, F, F] {
  const far = o.add(o.add(o.mul(x, x), o.mul(y, y)), o.mul(z, z));
  const at = o.lt(far, o.n(AT_EYE_M2));
  const length = o.sqrt(o.max(far, o.n(AT_EYE_M2)));
  return [o.select(at, o.n(0), o.div(x, length)), o.select(at, o.n(1), o.div(y, length)), o.select(at, o.n(0), o.div(z, length))];
}

// ---------------------------------------------------------------------------------------------------------------
// Which cells and bricks hold light

/** Whether a level-0 cell stops light, by the walk's blocks (null where no block is known: the walk passes as air). */
export function volumeSolidAt(src: WalkSource, x: number, y: number, z: number): boolean {
  const v = src.block(0, x >> 5, y >> 5, z >> 5, 'light');
  if (v === null) return false;
  return v.flag === OCCUPANCY.solid || (v.flag === OCCUPANCY.mixed && v.cell(((x & 31) * BLOCK_CELLS + (z & 31)) * BLOCK_CELLS + (y & 31)));
}

/**
 * The steps from a level-0 cell to the cells whose solidity makes it hold light: its six faces, then its twelve edges
 * (the update's WGSL `volume_holds` walks the same list in the same order).
 */
export const VOLUME_HOLD_STEPS: readonly (readonly [number, number, number])[] = Object.freeze([
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  [1, 1, 0], [1, -1, 0], [-1, 1, 0], [-1, -1, 0], [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1], [0, 1, 1], [0, 1, -1], [0, -1, 1], [0, -1, -1],
] as const);

/**
 * Whether a level-0 cell holds light: open, with a solid cell across one of its faces or edges (the update's rule,
 * cell by cell). By a turned wall, stamped as a staircase, the open cells in the staircase's notches touch it only by
 * an edge; holding light there, the cells on the room's side join one another by faces, so a surface's read reaches
 * four to six of its eight cells instead of one column or another (the wall then showed in blocks a cell wide). Open
 * cells only: a solid one never holds light, so the read still never passes a solid.
 */
export function volumeCellHolds(src: WalkSource, x: number, y: number, z: number): boolean {
  if (volumeSolidAt(src, x, y, z)) return false;
  for (const [dx, dy, dz] of VOLUME_HOLD_STEPS) if (volumeSolidAt(src, x + dx, y + dy, z + dz)) return true;
  return false;
}

/** A level-0 block's bricks as the volume reads them: which hold a solid cell and which are solid through. */
export interface VolumeBlockBricks {
  /** A bit a brick (index `(x · 8 + z) · 8 + y`): it holds a cell that stops light. */
  readonly some: Uint32Array;
  /** A bit a brick: every cell of it stops light. */
  readonly all: Uint32Array;
}

const BRICK_WORDS = BLOCK_BRICKS ** 3 / 32;

/** The brick index inside a block of local brick (x, y, z) (the walk's order). */
function blockBrickIndex(x: number, y: number, z: number): number {
  return (x * BLOCK_BRICKS + z) * BLOCK_BRICKS + y;
}

/** A block's brick bits from its view (light stop). */
export function volumeBlockBricks(view: WalkBlockView): VolumeBlockBricks {
  const some = new Uint32Array(BRICK_WORDS);
  const all = new Uint32Array(BRICK_WORDS);
  if (view.flag === OCCUPANCY.empty) return { some, all };
  if (view.flag === OCCUPANCY.solid) {
    some.fill(0xffffffff);
    all.fill(0xffffffff);
    return { some, all };
  }
  for (let i = 0; i < BLOCK_BRICKS ** 3; i++) {
    if (view.brick(i) === OCCUPANCY.empty) continue;
    some[i >>> 5]! |= 1 << (i & 31);
    const bx = Math.floor(i / (BLOCK_BRICKS * BLOCK_BRICKS));
    const bz = Math.floor(i / BLOCK_BRICKS) % BLOCK_BRICKS;
    const by = i % BLOCK_BRICKS;
    let full = true;
    for (let x = 0; x < 4 && full; x++) for (let z = 0; z < 4 && full; z++) for (let y = 0; y < 4 && full; y++) full = view.cell(((bx * 4 + x) * BLOCK_CELLS + bz * 4 + z) * BLOCK_CELLS + by * 4 + y);
    if (full) all[i >>> 5]! |= 1 << (i & 31);
  }
  return { some, all };
}

/** Reads a world brick's bits from the blocks known (null block: unknown, read as open air). */
export type VolumeBlockLookup = (bx: number, by: number, bz: number) => VolumeBlockBricks | null;

function brickBit(blocks: VolumeBlockLookup, x: number, y: number, z: number, which: 'some' | 'all'): boolean {
  const b = blocks(x >> 3, y >> 3, z >> 3);
  if (b === null) return false;
  const i = blockBrickIndex(x & 7, y & 7, z & 7);
  return ((b[which][i >>> 5]! >>> (i & 31)) & 1) === 1;
}

/**
 * Whether a world brick (bricks of 4 cells) is kept: it holds an open cell, and it or a brick across one of its faces
 * holds a solid one. A cell holding light by a face lies in a kept brick (its solid neighbour is in its own brick or in
 * one across a face); one holding by an edge does unless its solid neighbour lies only in a brick across that edge (it
 * then holds nothing: no slot). A kept brick may hold none (its cells' rule is the update's).
 */
export function volumeBrickKept(blocks: VolumeBlockLookup, bx: number, by: number, bz: number): boolean {
  if (brickBit(blocks, bx, by, bz, 'all')) return false;
  if (brickBit(blocks, bx, by, bz, 'some')) return true;
  return brickBit(blocks, bx + 1, by, bz, 'some') || brickBit(blocks, bx - 1, by, bz, 'some') || brickBit(blocks, bx, by + 1, bz, 'some') || brickBit(blocks, bx, by - 1, bz, 'some') || brickBit(blocks, bx, by, bz + 1, 'some') || brickBit(blocks, bx, by, bz - 1, 'some');
}

/**
 * Whether a cell of a coarse `level` (≥ 1) stops light, as the voxel mips decide: some level-0 cell inside it does (by
 * the walk's level-0 blocks: a cell's bits at 1 m, the walk's 2 m bricks' bits at 2 and 4 m). Where no level-0 block is
 * known it is open, as the level-0 cells are. Level 0: the cell itself. The update's WGSL `volume_coarse_solid`.
 */
export function volumeCoarseSolid(src: WalkSource, level: number, x: number, y: number, z: number): boolean {
  if (level === 0) return volumeSolidAt(src, x, y, z);
  const n = 1 << level;
  const f = [x * n, y * n, z * n];
  const v = src.block(0, f[0]! >> 5, f[1]! >> 5, f[2]! >> 5, 'light');
  if (v === null || v.flag === OCCUPANCY.empty) return false;
  if (v.flag === OCCUPANCY.solid) return true;
  const l = f.map((c) => c & 31);
  if (n >= VOLUME_BRICK_CELLS) {
    const m = n / VOLUME_BRICK_CELLS;
    const b = l.map((c) => c / VOLUME_BRICK_CELLS);
    for (let i = 0; i < m; i++) for (let k = 0; k < m; k++) for (let j = 0; j < m; j++) if (v.brick(blockBrickIndex(b[0]! + i, b[1]! + j, b[2]! + k)) !== OCCUPANCY.empty) return true;
    return false;
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) if (v.cell(((l[0]! + i) * BLOCK_CELLS + l[2]! + k) * BLOCK_CELLS + l[1]! + j)) return true;
  return false;
}

/** Whether a cell of `level` holds light: level 0 by {@link volumeCellHolds}; a coarse cell wherever it is open (open air too). */
export function volumeLevelCellHolds(src: WalkSource, level: number, x: number, y: number, z: number): boolean {
  return level === 0 ? volumeCellHolds(src, x, y, z) : !volumeCoarseSolid(src, level, x, y, z);
}

/**
 * Whether a brick of `level` is kept: level 0 by {@link volumeBrickKept}; a coarse brick, made of 2^level level-0 bricks a
 * side, by the same rule over them (not every one of them solid through, and some light-stopping cell in it or in a
 * coarse brick across one of its faces), so a coarse level is kept near what is solid and not in the open sky.
 */
export function volumeLevelBrickKept(blocks: VolumeBlockLookup, level: number, bx: number, by: number, bz: number): boolean {
  if (level === 0) return volumeBrickKept(blocks, bx, by, bz);
  const n = 1 << level;
  const some = (cx: number, cy: number, cz: number): boolean => {
    if (n === BLOCK_BRICKS) return blocks(cx, cy, cz)?.some.some((w) => w !== 0) ?? false;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) if (brickBit(blocks, cx * n + i, cy * n + j, cz * n + k, 'some')) return true;
    return false;
  };
  // No open cell in it: at 2 m and up a cell is one level-0 brick or more, so some light-stopping cell in each of its
  // cells (exact); at 1 m by its level-0 bricks solid through (a brick partly solid may still close every 1 m cell).
  const per = n / 4 > 1 ? n / 4 : 1;
  const all = (cx: number, cy: number, cz: number): boolean => {
    const which = level === 1 ? 'all' : 'some';
    for (let i = 0; i < n; i += per) for (let j = 0; j < n; j += per) for (let k = 0; k < n; k += per) {
      let closed = false;
      for (let a = 0; a < per && !closed; a++) for (let b = 0; b < per && !closed; b++) for (let c = 0; c < per && !closed; c++) closed = brickBit(blocks, cx * n + i + a, cy * n + j + b, cz * n + k + c, which);
      if (!closed) return false;
    }
    return true;
  };
  if (all(bx, by, bz)) return false;
  return some(bx, by, bz) || some(bx + 1, by, bz) || some(bx - 1, by, bz) || some(bx, by + 1, bz) || some(bx, by - 1, bz) || some(bx, by, bz + 1) || some(bx, by, bz - 1);
}

/**
 * The bricks of a block whose light-stopping cells differ between two pages' views (an edit's or an arrival's bricks).
 * A page marks a brick only when a cell of it stops light (walk-pages.ts packs the brick bits from the cells), so a
 * marked brick against nothing (a block not held, an empty one, an unmarked brick) differs without reading its cells.
 */
export function volumeChangedBricks(before: WalkBlockView | null, after: WalkBlockView | null): number[] {
  const out: number[] = [];
  const stop = (v: WalkBlockView | null, i: number): boolean => v !== null && (v.flag === OCCUPANCY.solid || (v.flag === OCCUPANCY.mixed && v.cell(i)));
  for (let bi = 0; bi < BLOCK_BRICKS ** 3; bi++) {
    const bx = Math.floor(bi / (BLOCK_BRICKS * BLOCK_BRICKS));
    const bz = Math.floor(bi / BLOCK_BRICKS) % BLOCK_BRICKS;
    const by = bi % BLOCK_BRICKS;
    const quick = (v: WalkBlockView | null): number => (v === null ? -1 : v.flag !== OCCUPANCY.mixed ? v.flag : v.brick(bi));
    // Both empty there (or both solid through), or nothing stops light on either side (a block not held, or an empty
    // brick: a block taken out over open air): nothing differs inside the brick.
    const qa = quick(before);
    const qb = quick(after);
    if (qa === qb && qa !== OCCUPANCY.mixed) continue;
    if (qa <= OCCUPANCY.empty && qb <= OCCUPANCY.empty) continue;
    if ((qa <= OCCUPANCY.empty && qb === OCCUPANCY.mixed) || (qb <= OCCUPANCY.empty && qa === OCCUPANCY.mixed)) {
      out.push(bi);
      continue;
    }
    let differs = false;
    for (let x = 0; x < 4 && !differs; x++) for (let z = 0; z < 4 && !differs; z++) for (let y = 0; y < 4 && !differs; y++) {
      const i = ((bx * 4 + x) * BLOCK_CELLS + bz * 4 + z) * BLOCK_CELLS + by * 4 + y;
      differs = stop(before, i) !== stop(after, i);
    }
    if (differs) out.push(bi);
  }
  return out;
}

/** A block brick index's local brick (x, y, z). */
export function volumeBlockBrick(bi: number): [number, number, number] {
  return [Math.floor(bi / (BLOCK_BRICKS * BLOCK_BRICKS)), bi % BLOCK_BRICKS, Math.floor(bi / BLOCK_BRICKS) % BLOCK_BRICKS];
}

/** Bricks a level-0 block spans along each axis, and its log2 shift. */
export const VOLUME_BLOCK_BRICKS = BLOCK_BRICKS;
export const VOLUME_BLOCK_BRICKS_SHIFT = Math.log2(BLOCK_BRICKS);

/** Bricks round a changed brick whose light starts again from nothing (farther ones within the reach keep half). */
export const VOLUME_MARK_NEAR_BRICKS = 2;
/** The same in the bricks of level `level`: a coarse one's next brick. */
const nearBricks = (level: number): number => (level === 0 ? VOLUME_MARK_NEAR_BRICKS : 1);

/** The keys ({@link volumeBrickKey}) of the bricks of every level beside the level-0 bricks lo … hi (inclusive), those with them. */
export function volumeBesideKeys(lo: readonly number[], hi: readonly number[]): number[] {
  const out: number[] = [];
  for (let level = 0; level < VOLUME_LEVELS; level++) {
    const [x0, y0, z0] = lo.map((v) => Math.floor(v / (1 << level)) - nearBricks(level)) as [number, number, number];
    const [x1, y1, z1] = hi.map((v) => Math.floor(v / (1 << level)) + nearBricks(level)) as [number, number, number];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) out.push(volumeBrickKey(x, y, z, level));
  }
  return out;
}

/** Bricks from brick `b` to the box lo … hi (inclusive): the largest of the axes' gaps, 0 inside. */
export function volumeBoxGap(b: readonly number[], lo: readonly number[], hi: readonly number[]): number {
  let d = 0;
  for (let a = 0; a < 3; a++) {
    const g = b[a]! < lo[a]! ? lo[a]! - b[a]! : b[a]! > hi[a]! ? b[a]! - hi[a]! : 0;
    if (g > d) d = g;
  }
  return d;
}

/**
 * A kept brick's updates after a change to the bricks lo … hi (inclusive, world bricks) that rays of `reachBricks`
 * can reach: from nothing within {@link VOLUME_MARK_NEAR_BRICKS} of them, at most half of `settle` within the reach,
 * null (untouched) past it. The distance is the largest of the axes' gaps (a ray's reach along any axis).
 */
export function volumeMarkedUpdates(b: readonly number[], lo: readonly number[], hi: readonly number[], updates: number, reachBricks: number, settle: number, nearBricks = VOLUME_MARK_NEAR_BRICKS): number | null {
  const d = volumeBoxGap(b, lo, hi);
  if (d > reachBricks) return null;
  return d <= nearBricks ? 0 : Math.min(updates, settle >> 1);
}

/**
 * The updates of its history a brick keeps when blocks change in places that cover `seen` of all directions round it,
 * of the tier's `history`: that part of its rays brings other light now, the rest what they brought before. Light held
 * at a cut to k updates makes up (k / u)⁴ of the mean at u ({@link volumeBlendWeight}), so it comes round to the edit
 * within about as many updates again; the less it can have changed the more it keeps, three quarters of its history at
 * most (a third of so small a change is then left when it is refined). From nothing, one block broken in a street took
 * the light of every room within the rays' reach back to a single noisy estimate, and cost the graphics card a whole
 * history of updates of each of them.
 */
export function volumeEditKeeps(seen: number, history: number): number {
  return Math.min((history * 3) >> 2, Math.floor(VOLUME_EDIT_SEEN / seen));
}

/** {@link volumeEditKeeps}: an edit that covers this part of what a brick sees would leave it one update. */
const VOLUME_EDIT_SEEN = 1 / 8;

/** How much of all directions a box of `size` bricks covers at most, seen from `gap` bricks away (its largest outline). */
export function volumeBoxSeen(size: readonly number[], gap: number): number {
  const [x, y, z] = size as [number, number, number];
  return Math.hypot(x * y, y * z, z * x) / (4 * Math.PI * gap * gap);
}

/** A kept brick as marking reads and writes it. */
export interface VolumeMarkable {
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly level: number;
  updates: number;
}

/**
 * The bricks a ray from which can reach any of the level-0 boxes lo … hi (inclusive, world bricks) marked stale:
 * {@link volumeMarkedUpdates} for each box in turn, in one pass. A brick takes what its nearest box gives (from
 * nothing beats half, half beats untouched: the order of the boxes changes nothing), and is listed where the first
 * box that reaches it would have listed it. `reach`: each level's reach in its own bricks; a coarse brick is measured
 * in its own bricks (the boxes scaled to its level; near: the next brick). Returns the bricks marked, in that order.
 *
 * `history` (the tier's; an edit of the world's blocks, absent for light that changed): the bricks beside the boxes are
 * left out (they start from nothing as the edit comes: {@link volumeBesideKeys}), and one farther off is cut to what the
 * boxes leave it together ({@link volumeEditKeeps}, one update at least). It is among the bricks returned only where that
 * is too little to count as settled: the others are refined on from there.
 */
export function volumeMarkBoxes<B extends VolumeMarkable>(bricks: Iterable<B>, list: ReadonlyArray<readonly [readonly number[], readonly number[]]>, reach: readonly number[], settle: number, history = 0): B[] {
  const at = [0, 0, 0];
  // What each box covers of the directions round a place one level-0 brick from it.
  const covers = list.map(([lo, hi]) => volumeBoxSeen([0, 1, 2].map((a) => hi[a]! - lo[a]! + 1), 1));
  // Each level's boxes in its own bricks, flat (lo x y z, hi x y z): a brick is held against every box.
  const levels = reach.map((r, l) => {
    const flat = new Int32Array(list.length * 6);
    list.forEach(([lo, hi], i) => {
      for (let a = 0; a < 3; a++) {
        flat[i * 6 + a] = Math.floor(lo[a]! / (1 << l));
        flat[i * 6 + 3 + a] = Math.floor(hi[a]! / (1 << l));
      }
    });
    return { reach: r, near: nearBricks(l), flat };
  });
  const lo = [0, 0, 0];
  const hi = [0, 0, 0];
  const marked: Array<readonly [number, B]> = [];
  for (const b of bricks) {
    const { flat, reach: r, near } = levels[b.level]!;
    const x = b.bx;
    const y = b.by;
    const z = b.bz;
    let first = -1;
    let nearest = -1;
    let best = Infinity;
    let seen = 0;
    for (let o = 0; o < flat.length; o += 6) {
      const gx = x < flat[o]! ? flat[o]! - x : x > flat[o + 3]! ? x - flat[o + 3]! : 0;
      if (gx > r) continue;
      const gy = y < flat[o + 1]! ? flat[o + 1]! - y : y > flat[o + 4]! ? y - flat[o + 4]! : 0;
      if (gy > r) continue;
      const gz = z < flat[o + 2]! ? flat[o + 2]! - z : z > flat[o + 5]! ? z - flat[o + 5]! : 0;
      if (gz > r) continue;
      const d = Math.max(gx, gy, gz);
      if (first < 0) first = o / 6;
      seen += covers[o / 6]! / (d << b.level) ** 2;
      if (d < best) {
        best = d;
        nearest = o;
        // Near: from nothing whatever comes after, and the first box is found.
        if (d <= near) break;
      }
    }
    if (first < 0) continue;
    if (history > 0) {
      if (best <= near) continue;
      const keeps = Math.max(1, volumeEditKeeps(seen, history));
      b.updates = Math.min(b.updates, keeps);
      if (keeps < settle) marked.push([first, b]);
      continue;
    }
    at[0] = x;
    at[1] = y;
    at[2] = z;
    for (let a = 0; a < 3; a++) {
      lo[a] = flat[nearest + a]!;
      hi[a] = flat[nearest + 3 + a]!;
    }
    const u = volumeMarkedUpdates(at, lo, hi, b.updates, r, settle, b.level === 0 ? undefined : 1);
    if (u === null) continue;
    b.updates = u;
    marked.push([first, b]);
  }
  // A stable sort: within a box's bricks, the order they were walked in.
  marked.sort((p, q) => p[0] - q[0]);
  return marked.map((m) => m[1]);
}

// ---------------------------------------------------------------------------------------------------------------
// The lamps a brick lists

/**
 * f32 words a lamp takes in the volume's lamp table, as five vec4s: place and reach; colour × intensity and decay; a
 * spot's axis or an area light's facing, and its kind field (the clustered lights' record: kind in the low two bits,
 * its flags above); an area light's first half side and a spot's cos of its outer half-angle; its second half side and
 * the cos of the inner one. One description of a lamp with the clustered lights (`ClusterLights`): the update lights a
 * spot within its cone and an area light by its shape from these words.
 */
export const VOLUME_LAMP_FLOATS = 20;
/**
 * The kind field's bit, in the volume's own lamp table, of an emitter made of a brick's glowing faces
 * (voxel-light-volume-emitters.ts): a cell aims at it, a ray's hit is not lit by it. Above the clustered lights' bits.
 */
export const VOLUME_GLOW_EMITTER = 16;
/** vec4s a lamp takes. */
export const VOLUME_LAMP_VEC4S = VOLUME_LAMP_FLOATS / 4;

/**
 * Lamps a brick's list holds at most (a level-0 brick's, or a coarse one's: a hit whose level-0 brick holds no slot,
 * past the level-0 window, is lit by the finest coarse brick holding it that has one). A brick reached by more keeps those that give it the most light
 * ({@link volumeLampStrength}); the rest are counted (bricks over, lamps dropped), never dropped silently. Sized by
 * measurement on the town with many lamps (the phase plan's results); a tier setting when the volume is tuned.
 */
export const VOLUME_LAMP_LIST_ENTRIES = 16;
/** u32 words a slot's list takes: the lamps listed, the lamps that reach the brick (listed or not), the entries. */
export const VOLUME_LAMP_LIST_WORDS = VOLUME_LAMP_LIST_ENTRIES + 2;
/** Metres a level-0 brick spans. */
export const VOLUME_BRICK_M = VOLUME_BRICK_CELLS * VOXEL_SIZE_M;

/**
 * Metres round the eye (each way across) within which the flat stand-in's cover may come from the sun field's far
 * window where its near one does not know a column (`sunCoveredStandIn`): the level-0 window's half, where the bricks
 * that will light those surfaces are kept.
 */
export const VOLUME_STAND_IN_REACH_M = (VOLUME_WINDOW_BRICKS[0] * VOLUME_BRICK_M) / 2;

/**
 * The share of the flat ambient, sky and environment term a surface keeps where the volume holds no light for it
 * (before its bricks are lit, past the windows): the tier's `indoorShare` under a roof (`covered` 1), all of it under
 * the open sky. The read blends it toward the volume's light by the weight the volume holds there, whatever the bricks'
 * state, so a room arrived at by a jump never reads the street's ambient.
 */
export function volumeStandInShare<F, B>(o: ScalarOps<F, B>, covered: F, indoorShare: F): F {
  return o.add(o.n(1), o.mul(covered, o.sub(indoorShare, o.n(1))));
}

/**
 * Where a surface's coarse levels stand in for its level-0 light (`on` 1: a voxel surface or kit piece under a roof,
 * inside the level-0 window), the share of a coarse level's light (`light`, RGB) it keeps: no more than `limit`, the
 * flat stand-in's light there (RGB summed; the flat term at the indoor share). Inside the level-0 window every surface
 * has level-0 bricks, so a coarse read there means they are not lit yet (a start, a jump, the world streaming in), and
 * the coarse cells (1 to 4 m) were lit by rays over a world whose 0.5 m walls had not arrived or that they span: a room
 * read them as bright as the street for seconds. Only ever darker; past the window, outdoors and once level 0 holds the
 * light nothing changes. Props and particles in a room's air read the coarse levels settled, so they are not capped.
 */
export function volumeCoarseCap<F, B>(o: ScalarOps<F, B>, light: readonly F[], limit: F, on: F): F {
  const sum = o.add(o.add(light[0]!, light[1]!), light[2]!);
  const keep = o.min(o.n(1), o.div(limit, o.max(sum, o.n(1e-6))));
  return o.add(o.sub(o.n(1), on), o.mul(on, keep));
}

/** The coarse levels' cap of a surface's read ({@link volumeCoarseCap}): the stand-in's light summed, and where it holds (0 … 1). */
export interface VolumeCoarseCapAt {
  readonly limit: number;
  readonly on: number;
}

/**
 * The light a surface's ambient ends with (the CPU twin of the read's mix, RGB): the volume's light `read.light` by its
 * weight, the flat term `flat` at the stand-in's share (`covered`, the tier's `indoorShare`) for what it leaves.
 */
export function volumeSurfaceAmbient(read: { light: readonly number[]; weight: number }, flat: readonly number[], covered: number, indoorShare: number, o: ScalarOps<number, boolean>): [number, number, number] {
  const k = volumeStandInShare(o, covered, indoorShare);
  return [0, 1, 2].map((c) => flat[c]! * k * (1 - read.weight) + read.light[c]! * read.weight) as [number, number, number];
}

/** The squared distance from `p` to brick (bx, by, bz) of `level`'s box (0 inside it). */
export function volumeLampBrickGap2(px: number, py: number, pz: number, bx: number, by: number, bz: number, level = 0): number {
  const m = VOLUME_BRICK_M * 2 ** level;
  const g = (v: number, b: number): number => {
    const lo = b * m;
    const hi = lo + m;
    return v < lo ? lo - v : v > hi ? v - hi : 0;
  };
  const x = g(px, bx);
  const y = g(py, by);
  const z = g(pz, bz);
  return x * x + y * y + z * z;
}

/** Whether lamp `i` of a lamp table reaches brick (bx, by, bz) of `level`: its reach sphere meets the brick's box (strictly). */
export function volumeLampReaches(lamps: ArrayLike<number>, i: number, bx: number, by: number, bz: number, level = 0): boolean {
  const o = i * VOLUME_LAMP_FLOATS;
  const r = lamps[o + 3]!;
  return volumeLampBrickGap2(lamps[o]!, lamps[o + 1]!, lamps[o + 2]!, bx, by, bz, level) < r * r;
}

/**
 * How much light lamp `i` gives brick (bx, by, bz), the rule an overflowing list keeps lamps by: its brightest channel
 * times its falloff (the update's: 1 / d^decay, floored at 0.01, smoothed to 0 at the reach) at the brick's nearest
 * point to it (d at least 0.1 m: a lamp inside the brick counts as one 0.1 m off). The update's WGSL `lamp_strength`.
 */
export function volumeLampStrength(lamps: ArrayLike<number>, i: number, bx: number, by: number, bz: number, level = 0): number {
  const o = i * VOLUME_LAMP_FLOATS;
  const r = lamps[o + 3]!;
  const d = Math.sqrt(volumeLampBrickGap2(lamps[o]!, lamps[o + 1]!, lamps[o + 2]!, bx, by, bz, level));
  const t = d / r;
  const w = Math.min(Math.max(1 - t * t * t * t, 0), 1);
  return (Math.max(lamps[o + 4]!, lamps[o + 5]!, lamps[o + 6]!) * w * w) / Math.max(Math.max(d, 0.1) ** lamps[o + 7]!, 0.01);
}

/** A brick's lamp list: the lamps listed (table indices, ascending) and how many reach it (listed or not). */
export interface VolumeBrickLamps {
  readonly listed: number[];
  readonly total: number;
}

/**
 * The share of a brick's lamp light ({@link volumeLampStrength} summed over the lamps reaching it) its weakest lamps may
 * together give and go unlisted: they are negligible against the others (a street of lamps lighting one brick: the far
 * ones' falloff leaves them a few hundredths of the near ones'), and a list then holds only the lamps that matter.
 */
export const VOLUME_LAMP_NEGLIGIBLE = 0.02;

/** The spot's axis or an area light's facing, its cone's cos, and its kind field, in a lamp's words. */
const LAMP_AXIS = 8;
const LAMP_FIELD = 11;
const LAMP_COS_OUTER = 15;

/**
 * Whether lamp `i` can light anything in brick (bx, by, bz) of `level` beyond its reach sphere's test: a spot only where
 * its cone meets the brick's bounding sphere, a one-sided area light only where the brick has a point in front of its
 * plane. The update's WGSL `lamp_faces_brick`.
 */
export function volumeLampFacesBrick(lamps: ArrayLike<number>, i: number, bx: number, by: number, bz: number, level = 0): boolean {
  const o = i * VOLUME_LAMP_FLOATS;
  const field = lamps[o + LAMP_FIELD]!;
  const kind = field & 3;
  if (kind === 0 || (kind >= 2 && (field & 4) !== 0)) return true;
  const m = VOLUME_BRICK_M * 2 ** level;
  const h = m / 2;
  const v = [(bx + 0.5) * m - lamps[o]!, (by + 0.5) * m - lamps[o + 1]!, (bz + 0.5) * m - lamps[o + 2]!];
  const ax = [lamps[o + LAMP_AXIS]!, lamps[o + LAMP_AXIS + 1]!, lamps[o + LAMP_AXIS + 2]!];
  const along = v[0]! * ax[0]! + v[1]! * ax[1]! + v[2]! * ax[2]!;
  if (kind >= 2) return along + h * (Math.abs(ax[0]!) + Math.abs(ax[1]!) + Math.abs(ax[2]!)) > 0;
  const d = Math.hypot(v[0]!, v[1]!, v[2]!);
  const rb = h * Math.sqrt(3);
  if (d <= rb) return true;
  const theta = Math.acos(Math.min(1, Math.max(-1, along / d)));
  return theta - Math.asin(rb / d) < Math.acos(Math.min(1, Math.max(-1, lamps[o + LAMP_COS_OUTER]!)));
}

/**
 * The lamps brick (bx, by, bz) of `level` lists, the CPU reference of the list build (`volumeLampListWgsl`): of the
 * lamps of the table (`count` lamps) whose reach meets the brick's box and that can light it there
 * ({@link volumeLampFacesBrick}), the strongest ({@link volumeLampStrength}; equal strengths: the lower index), as many
 * as `entries` hold and as many as leave the rest under `negligible` of their sum ({@link VOLUME_LAMP_NEGLIGIBLE}),
 * listed by index; `total` counts every one that reaches it.
 */
export function volumeBrickLamps(lamps: ArrayLike<number>, count: number, bx: number, by: number, bz: number, entries = VOLUME_LAMP_LIST_ENTRIES, level = 0, negligible = VOLUME_LAMP_NEGLIGIBLE): VolumeBrickLamps {
  const ranked: Array<readonly [number, number]> = [];
  let sum = 0;
  for (let i = 0; i < count; i++) {
    if (!volumeLampReaches(lamps, i, bx, by, bz, level) || !volumeLampFacesBrick(lamps, i, bx, by, bz, level)) continue;
    const s = volumeLampStrength(lamps, i, bx, by, bz, level);
    ranked.push([i, s]);
    sum += s;
  }
  ranked.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  let n = Math.min(entries, ranked.length);
  let rest = 0;
  for (let k = n; k < ranked.length; k++) rest += ranked[k]![1];
  // The weakest listed go while what is left out stays negligible.
  while (n > 0 && rest + ranked[n - 1]![1] <= negligible * sum) rest += ranked[--n]![1];
  return { listed: ranked.slice(0, n).map((s) => s[0]).sort((a, b) => a - b), total: ranked.length };
}

/** The level-0 bricks a lamp's reach sphere can meet (inclusive, a box of them; those in it are tested one by one). */
export function volumeLampBrickBox(lamps: ArrayLike<number>, i: number): [number[], number[]] {
  const o = i * VOLUME_LAMP_FLOATS;
  const r = lamps[o + 3]!;
  return [[0, 1, 2].map((a) => Math.floor((lamps[o + a]! - r) / VOLUME_BRICK_M)), [0, 1, 2].map((a) => Math.floor((lamps[o + a]! + r) / VOLUME_BRICK_M))];
}

/**
 * The brick whose lamp list lights a ray's hit, the CPU reference of the update's WGSL `lamp_list_at`: of the open
 * level-0 cell (x, y, z) in front of the hit, the level-0 brick holding it when it lies in that level's window and has a
 * list (`listed(level, bx, by, bz)`: kept, with a slot), else the finest coarse level's brick holding it that does;
 * null when none does (the hit loops over the whole lamp table). `origins`: each level's window corner brick.
 */
export function volumeLampListBrick(x: number, y: number, z: number, origins: readonly (readonly number[])[], listed: (level: number, bx: number, by: number, bz: number) => boolean): [number, number, number, number] | null {
  for (let level = 0; level < VOLUME_LEVELS; level++) {
    const sh = VOLUME_BRICK_SHIFT + level;
    const b = [x >> sh, y >> sh, z >> sh];
    const o = origins[level]!;
    const d = VOLUME_LEVEL_WINDOWS[level]!;
    if (b.some((v, a) => v < o[a]! || v >= o[a]! + d[a]!)) continue;
    if (listed(level, b[0]!, b[1]!, b[2]!)) return [level, b[0]!, b[1]!, b[2]!];
  }
  return null;
}
