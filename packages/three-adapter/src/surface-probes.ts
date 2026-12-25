/**
 * The live probes: bounced light at points of regular grids, kept up to date
 * from the surface cache (the probe pass, `surface-probe-pass.ts`, and its
 * CPU twin, `surface-probe-cpu.ts`, compute them; this holds where they
 * are, which wait for light, and what the probe lighting draws).
 *
 * - **Where.** Bricks dense near geometry and sparse in open space
 *   (`probe-bricks.ts`, from what the static scene marks:
 *   `probe-geometry.ts`), found through a sparse map (`buildBrickMap`). A
 *   probe inside geometry is moved out or dropped (never lit, no weight).
 *   The lookup and the shaders also take a grid per room, listed first:
 *   none is made (the passes are fed no rooms, `surface-room-words.ts`).
 * - **Light.** Each update casts `PROBE_SH_RAYS` rays (a spherical
 *   Fibonacci set, turned at random each time) and `PROBE_AXIS_RAYS` along
 *   the axes. A ray that hits a static surface reads its cache texel's
 *   direct light and the probes' own light there (their last update), as a
 *   surface of albedo `BOUNCE_ALBEDO` reflects it; one that hits nothing
 *   sees the sky. Probes read probes, so bounces build up over updates. A
 *   probe in a room casts its rays only to the room's walls unless they
 *   leave by an open portal (`surface-rooms.ts`).
 * - **Walls.** For bricks (interiors of blocks or imported models), what
 *   the axis rays see gives each probe its walls in each brick holding it
 *   (`edgeWalls`), which the probe lighting keeps samples on their side of.
 * - **Stale.** The cache's marks (`SurfaceRelight.onStale`) make the probes
 *   in their box stale; it stays stale for `PROBE_MIN_UPDATES` to
 *   `PROBE_MAX_UPDATES` updates, until one changes its light by less than
 *   `PROBE_SETTLE_SHARE`, and through any update while the cache's direct
 *   light is not settled. Stale probes are updated nearest the eye first.
 *
 * A probe's record (`PROBE_FLOATS`): its first-order spherical harmonics
 * (four RGB coefficients, as the probe lighting reads them: band 0, then
 * y, z, x), its share of rays meeting back faces, its update count and
 * whether it was moved out of geometry, then what its axis rays saw (+x −x
 * +y −y +z −z; 0: nothing).
 *
 * Pure (no three.js, no device).
 */
import { PROBE_VALIDITY_THRESHOLD, ROOM_PROBE_INSET, type ProbeGridBox } from '@thirdlight/project-model';

import { EMPTY_BRICK_MAP, PROBE_BRICK_SIDE, PROBE_PLACED_DROPPED, PROBE_PLACED_MOVED, PLACE_STEP_ITEMS, brickMapAt, brickMapSteps, levelSpacing, placeProbeBricksSteps, type BrickMap, type LatticeIndex, type PlacedBricks, type ProbeMarks, type ProbeSolid } from './probe-bricks';
import { PROBE_WEIGHT_FILLED, PROBE_WEIGHT_MOVED, PROBE_WEIGHT_VALID } from './probe-weights';
import { isSteps, runSteps, type Steps } from './steps';
import { NO_ROOM, roomHoldsCpu } from './surface-room-words';

/** The golden angle (radians): the turn between neighbours of a Fibonacci sphere, the probes' ray and sky directions (its WGSL takes it as a generated constant). */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Rays an update casts for a probe's light, and along the axes for its walls. */
export const PROBE_SH_RAYS = 64;
export const PROBE_AXIS_RAYS = 6;
export const PROBE_RAYS = PROBE_SH_RAYS + PROBE_AXIS_RAYS;
/**
 * The albedo bounced light is reflected with (the cache holds light, not
 * its surfaces' colours): a typical surface's, so a closed room's light
 * builds up to about 1 / (1 − 0.3) of its direct light, not double it.
 */
export const BOUNCE_ALBEDO = 0.3;
/** How far a probe ray runs (spacings of its own level) before it is taken to see the sky. */
export const PROBE_RAY_SPACINGS = 8;
/** How far (m) a hit's point is moved off its surface before the probes are read there: past a room's probe inset, so a wall's room side reads its room. */
export const PROBE_HIT_LIFT = ROOM_PROBE_INSET + 0.05;
/** The least weight an update's light gets against the probe's last (the first updates take more: 1 / their count). */
export const PROBE_BLEND_MIN = 0.25;
/**
 * A probe is settled once an update changes its light by less than this
 * share, or after `PROBE_MAX_UPDATES` updates since it was marked: its
 * turned rays are a noisy estimate (a small bright patch seen by a few of
 * them moves it by tens of per cent an update), which the blend averages
 * out, so noise must not keep it stale. Marks reach every probe a change
 * can relight (a light's reach, a changed box and bounce reach round it),
 * so bounces build up among the marked probes without spreading further.
 */
export const PROBE_SETTLE_SHARE = 0.05;
/** Updates a probe takes at least, and at most, after it was marked (its rays turn each time). */
export const PROBE_MIN_UPDATES = 4;
export const PROBE_MAX_UPDATES = 8;
/** Floats of a probe's record. */
export const PROBE_FLOATS = 24;
/** Words of a grid's record in the pass's words: min, max (f32), probes per axis, its first lattice word, room, level. */
export const GRID_WORDS = 12;
/** Words of the brick map's header in the pass's words: origin, the coarsest side (f32), cells per axis, where its cells and entries start. */
export const BRICK_MAP_WORDS = 9;
/** A brick map entry's word for no brick. */
export const NO_BRICK_WORD = 0xffffffff;
/** The probe update's share of the live light's GPU time a frame (`surfaceLightMs`): medium's 1.5 ms gives the probes 0.5 ms. */
export const PROBE_BUDGET_SHARE = 1 / 3;
/**
 * Probes an update takes before any cost is measured, and at least and at
 * most. An update's GPU time is mostly its tracer's latency (its longest
 * rays, through models' distance fields), not how many rays it casts: on
 * the Iris Xe 64 and 256 of the village's probes cost alike (2.9 ms raw
 * each, 1,024 cost 8.2), so an update never takes fewer than 256, and one
 * that costs more than a frame's budget is followed by frames without one
 * (`tick`).
 */
export const PROBE_START_COUNT = 256;
export const PROBE_MIN_COUNT = 256;
export const PROBE_MAX_COUNT = 4096;
/** Frames over which a waiting probe's distance halves when stale probes are ordered. */
const PROBE_AGING_FRAMES = 30;

/**
 * How far (m) a probe's rays start off its lattice point: lattice points
 * fall on block and grid boundaries, where a ray starting exactly on a face
 * would take either cell by a rounding.
 */
const PROBE_ORIGIN_NUDGE = [0.0013, 0.0017, 0.0011];

/** Updates one ordering of the stale probes feeds (`LiveProbes.plan`). */
const PLAN_AHEAD = 8;

/** Bricks laid out, and grid points listed, in one step of a placement. */
const STEP_BRICKS = 128;
const STEP_POINTS = 8192;
/** Probes looked at together when a box is marked: a brick's worth. */
const CHUNK_PROBES = PROBE_BRICK_SIDE ** 3;

/** A waiting probe's squared distance factor after `frames` frames: its distance halves every `PROBE_AGING_FRAMES` (looked up, not raised). */
const AGING = Float32Array.from({ length: PROBE_AGING_FRAMES * 20 + 1 }, (_, f) => 0.25 ** (f / PROBE_AGING_FRAMES));
function agingOf(frames: number): number {
  return AGING[Math.min(AGING.length - 1, Math.max(0, frames))]!;
}

/** Index of the validity (back-face share), the update count and the moved flag in a probe's record. */
export const PROBE_VALIDITY_AT = 12;
export const PROBE_UPDATES_AT = 13;
export const PROBE_MOVED_AT = 14;
export const PROBE_AXES_AT = 16;

/** SH basis constants (band 0, band 1) and three's irradiance factors for them. */
export const SH_Y0 = 0.282095;
export const SH_Y1 = 0.488603;
export const SH_E0 = 0.886227;
export const SH_E1 = 1.023328;

export interface LiveProbeGrid extends ProbeGridBox {
  /** Stable while its box and probes stay. */
  readonly key: string;
  /** Where its probes' indices start in `LiveProbes.lattice` (x fastest, then y, then z). */
  readonly at: number;
  /** The room its probes are in (`NO_ROOM`: not a room's grid). */
  readonly room: number;
  /** Its brick's level (`probe-bricks.ts`), or -1: a room's grid. */
  readonly level: number;
}

/** The static scene's marks and solid test (`probe-geometry.ts`). */
export interface ProbeGeometry {
  readonly marks: ProbeMarks;
  readonly solid: ProbeSolid;
}

/** What the probes are placed from. */
export interface ProbePlacement {
  /** Nothing is placed again while this stays. */
  readonly key: string;
  /** Asked only when the key changed (made at once, or in steps). */
  readonly geometry: () => ProbeGeometry | Steps<ProbeGeometry>;
}

/** What a lookup of the probes reads (`LiveProbes` holds it). */
export interface ProbeLookup {
  readonly grids: readonly LiveProbeGrid[];
  /** Grids of rooms (the first ones). */
  readonly roomGrids: number;
  readonly lattice: Uint32Array;
  readonly map: BrickMap;
  readonly state: Float32Array;
}

/** A probe's irradiance at normal `n` from its record's coefficients (the probe lighting's sum). */
export function shIrradiance(rec: ArrayLike<number>, at: number, n: readonly number[], out: number[] = [0, 0, 0]): number[] {
  for (let c = 0; c < 3; c += 1) {
    out[c] = SH_E0 * rec[at + c]! + SH_E1 * (rec[at + 3 + c]! * n[1]! + rec[at + 6 + c]! * n[2]! + rec[at + 9 + c]! * n[0]!);
  }
  return out;
}

/** A probe's weight in the interpolation: none before its first update (or never lit), little when it sees back faces, half when it was moved out of geometry. */
export function liveProbeWeight(rec: ArrayLike<number>, at: number): number {
  if (rec[at + PROBE_UPDATES_AT]! < 1) return 0;
  if (rec[at + PROBE_VALIDITY_AT]! > PROBE_VALIDITY_THRESHOLD) return PROBE_WEIGHT_FILLED;
  return rec[at + PROBE_MOVED_AT]! > 0 ? PROBE_WEIGHT_MOVED : PROBE_WEIGHT_VALID;
}

/**
 * Each probe's walls from what the probes see straight along the axes
 * (`along`: 6 distances a probe, +x −x +y −y +z −z, 0 where nothing is hit):
 * the edge from a probe to the next one along an axis is cut when each of
 * the two sees a surface before the other; the cut is where its two
 * surfaces' middle is, as a share of the edge (0…1). `out`: 6 floats a probe,
 * per axis the cut flag (1 or 0) and the share.
 */
export function edgeWalls(grid: ProbeGridBox, along: Float32Array, out: Float32Array): void {
  const n = grid.resolution as readonly number[];
  const [nx, ny] = n as [number, number, number];
  const step = [0, 1, 2].map((a) => (grid.max[a]! - grid.min[a]!) / (n[a]! - 1));
  const offset = [1, nx, nx * ny];
  out.fill(0);
  for (let i = 0; i < along.length / 6; i++) {
    const at = [i % nx, Math.floor(i / nx) % ny, Math.floor(i / (nx * ny))];
    for (let a = 0; a < 3; a++) {
      if (at[a]! >= n[a]! - 1) continue;
      const s = step[a]!;
      const fromLo = along[i * 6 + a * 2]!;
      const fromHi = along[(i + offset[a]!) * 6 + a * 2 + 1]!;
      if (!(fromLo > 0 && fromLo < s && fromHi > 0 && fromHi < s)) continue;
      out[i * 6 + a * 2] = 1;
      out[i * 6 + a * 2 + 1] = (fromLo / s + (1 - fromHi / s)) / 2;
    }
  }
}

/**
 * The grid the probes are read from at `q` (-1: none): the first room's
 * grid within `PROBE_HIT_LIFT` of it (a room's grid stands that far inside
 * its walls; outside its box only for a point in its room, `rooms` the
 * packed rooms), else the finest brick there (`brickMapAt`, held at the
 * map's edge within the lift).
 */
export function probeGridAt(p: ProbeLookup, q: readonly number[], rooms: Uint32Array | null = null): number {
  const m = PROBE_HIT_LIFT;
  for (let k = 0; k < p.roomGrids; k += 1) {
    const b = p.grids[k]!;
    if (!(q[0]! >= b.min[0] - m && q[0]! <= b.max[0] + m && q[1]! >= b.min[1] - m && q[1]! <= b.max[1] + m && q[2]! >= b.min[2] - m && q[2]! <= b.max[2] + m)) continue;
    const inside = q[0]! >= b.min[0] && q[0]! <= b.max[0] && q[1]! >= b.min[1] && q[1]! <= b.max[1] && q[2]! >= b.min[2] && q[2]! <= b.max[2];
    if (inside || (rooms !== null && roomHoldsCpu(rooms, b.room, q))) return k;
  }
  return brickMapAt(p.map, q, m);
}

/**
 * The irradiance (rgb) the probes give a point `q` facing `n`: from the grid
 * `probeGridAt` finds, the point held inside it, trilinear between its
 * probes by their weights (0: no grid there, or none of its probes lit).
 */
export function probesIrradianceAt(p: ProbeLookup, q: readonly number[], n: readonly number[], out: number[] = [0, 0, 0], rooms: Uint32Array | null = null): number[] {
  out[0] = out[1] = out[2] = 0;
  const gi = probeGridAt(p, q, rooms);
  if (gi < 0) return out;
  const g = p.grids[gi]!;
  const state = p.state;
  const r = g.resolution;
  const sh = LOOKUP_SH.fill(0);
  const i0 = LOOKUP_I0;
  const t = LOOKUP_T;
  for (let a = 0; a < 3; a += 1) {
    const c = Math.min(g.max[a]!, Math.max(g.min[a]!, q[a]!));
    const f = r[a]! > 1 ? ((c - g.min[a]!) / (g.max[a]! - g.min[a]!)) * (r[a]! - 1) : 0;
    i0[a] = Math.min(Math.max(0, Math.floor(f)), Math.max(0, r[a]! - 2));
    t[a] = r[a]! > 1 ? Math.min(1, Math.max(0, f - i0[a]!)) : 0;
  }
  let wsum = 0;
  for (let k = 0; k < 8; k += 1) {
    const ix = Math.min(r[0]! - 1, i0[0]! + (k & 1));
    const iy = Math.min(r[1]! - 1, i0[1]! + ((k >> 1) & 1));
    const iz = Math.min(r[2]! - 1, i0[2]! + ((k >> 2) & 1));
    const tri = (k & 1 ? t[0]! : 1 - t[0]!) * ((k >> 1) & 1 ? t[1]! : 1 - t[1]!) * ((k >> 2) & 1 ? t[2]! : 1 - t[2]!);
    const at = p.lattice[g.at + ix + iy * r[0]! + iz * r[0]! * r[1]!]! * PROBE_FLOATS;
    const w = tri * liveProbeWeight(state, at);
    if (w <= 0) continue;
    for (let j = 0; j < 12; j += 1) sh[j]! += state[at + j]! * w;
    wsum += w;
  }
  if (wsum <= 0) return out;
  for (let j = 0; j < 12; j += 1) sh[j]! /= wsum;
  shIrradiance(sh, 0, n, out);
  for (let k = 0; k < 3; k += 1) out[k] = Math.max(0, out[k]!);
  return out;
}

/** Scratch for `probesIrradianceAt` (it runs per traced ray in the CPU twin and per texel in the cache view). */
const LOOKUP_SH = new Float64Array(12);
const LOOKUP_I0 = [0, 0, 0];
const LOOKUP_T = [0, 0, 0];

/** Put the `k` smallest of `keys[0..n)` (with their `order`) first, in no particular order (quickselect). */
export function selectSmallest(keys: Float32Array, order: Uint32Array, n: number, k: number): void {
  let lo = 0;
  let hi = n - 1;
  const swap = (a: number, b: number): void => {
    const kk = keys[a]!;
    keys[a] = keys[b]!;
    keys[b] = kk;
    const o = order[a]!;
    order[a] = order[b]!;
    order[b] = o;
  };
  while (lo < hi && k > lo && k <= hi) {
    const pivot = keys[(lo + hi) >> 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (keys[i]! < pivot) i += 1;
      while (keys[j]! > pivot) j -= 1;
      if (i <= j) {
        swap(i, j);
        i += 1;
        j -= 1;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return;
  }
}

export interface LiveProbeDiagnostics {
  readonly grids: number;
  /** Bricks of each level (finest first). */
  readonly bricks: readonly number[];
  readonly probes: number;
  /** Probes lit (not dropped inside geometry, nor a brick's probe standing in a room), and of those moved out of geometry. */
  readonly lit: number;
  readonly moved: number;
  readonly stale: number;
  readonly settled: boolean;
  /** Probes an update takes now, and the last update's GPU time (ms; null: none measured). */
  readonly perUpdate: number;
  readonly msUsed: number | null;
  /** The last change's time until settled (ms) and updates (null: none yet). */
  readonly lastSettleMs: number | null;
  readonly updates: number;
  /** The last placement's main-thread time (ms). */
  readonly placeMs: number;
  /** The most main-thread time (ms) one frame gave the last placement, where a host makes it a share a frame. */
  readonly placeFrameMs?: number;
}

/** The words of a layout the passes read (grids, lattice, brick map), and where the lattice and the map start in them. */
export interface ProbeLayoutWords {
  readonly words: Uint32Array;
  readonly latticeAt: number;
  readonly mapAt: number;
}

/** The grids' table, the lattice and the brick map as the passes read them, in steps. */
function* layoutWordsSteps(grids: readonly LiveProbeGrid[], lattice: Uint32Array, map: BrickMap): Steps<ProbeLayoutWords> {
  const latticeAt = grids.length * GRID_WORDS;
  const mapAt = latticeAt + lattice.length;
  const cellsAt = mapAt + BRICK_MAP_WORDS;
  const entriesAt = cellsAt + map.cells.length;
  const u = new Uint32Array(entriesAt + map.entries.length);
  const f = new Float32Array(u.buffer);
  for (let k = 0; k < grids.length; k += 1) {
    if (k % PLACE_STEP_ITEMS === PLACE_STEP_ITEMS - 1) yield;
    const g = grids[k]!;
    const at = k * GRID_WORDS;
    f.set(g.min, at);
    f.set(g.max, at + 3);
    u.set(g.resolution, at + 6);
    u[at + 9] = latticeAt + g.at;
    u[at + 10] = g.room;
    u[at + 11] = g.level;
  }
  yield;
  u.set(lattice, latticeAt);
  f.set(map.origin, mapAt);
  f[mapAt + 3] = map.top;
  u.set(map.dims, mapAt + 4);
  u[mapAt + 7] = cellsAt;
  u[mapAt + 8] = entriesAt;
  u.set(map.cells, cellsAt);
  // An empty entry (`NO_BRICK`) is all ones as a word: `NO_BRICK_WORD`.
  u.set(map.entries, entriesAt);
  yield;
  return { words: u, latticeAt, mapAt };
}

/** What a placement's probes are, and which of the old ones they were (`LiveProbes.placeSteps`). */
interface CarriedProbes {
  readonly positions: Float32Array;
  readonly around: Float32Array;
  readonly reach: Float32Array;
  readonly rooms: Uint32Array;
  readonly excluded: Uint8Array;
  readonly moved: Uint8Array;
  /** Per new probe, the old one it was (-1: none), and the other way round. */
  readonly was: Int32Array;
  readonly became: Int32Array;
  /** The new records: only whether each was moved, until the placement is put in. */
  readonly state: Float32Array;
  /** Probes a tile holds as something else than they are now: dropped where they stood free or the other way round, or moved. */
  readonly other: number[];
  lit: number;
  movedCount: number;
}

/** The probe lighting's tile key of a live grid (what a bake saves its tile under). */
export function liveProbeTileKey(g: Pick<LiveProbeGrid, 'key'>): string {
  return `${LIVE_TILE}${g.key}`;
}
const LIVE_TILE = 'live:';

/** The grid a tile key is of (`liveProbeTileKey`'s inverse). */
export function gridKeyOfTile(key: string): string {
  return key.startsWith(LIVE_TILE) ? key.slice(LIVE_TILE.length) : key;
}

/**
 * A saved grid's probes as a bake left them (`LiveProbes.seed`): its box and
 * resolution, and per point its record's light (twelve values, as
 * `PROBE_FLOATS` holds them), whether it was lit, filled from neighbours, and
 * its walls (per axis the cut flag and the cut's share of the edge).
 */
export interface SavedProbeGrid {
  readonly min: readonly number[];
  readonly max: readonly number[];
  readonly resolution: readonly number[];
  /** Point `l`'s light into `light` (12) and walls into `walls` (6); null: never lit. */
  read(l: number, light: Float32Array, walls: Float32Array): { filled: boolean } | null;
}

export class LiveProbes implements ProbeLookup {
  grids: LiveProbeGrid[] = [];
  roomGrids = 0;
  /** Per grid point (from each grid's `at`), its probe. */
  lattice: Uint32Array = new Uint32Array(0);
  map: BrickMap = EMPTY_BRICK_MAP;
  /** Probe records (`PROBE_FLOATS` each): what the pass wrote, read back. */
  state: Float32Array = new Float32Array(0);
  /** Where each probe's rays start, and how far they run (m). */
  positions: Float32Array = new Float32Array(0);
  reach: Float32Array = new Float32Array(0);
  rooms: Uint32Array = new Uint32Array(0);
  /** Bumped when the probes were placed again (the pass uploads them and the probes start over). */
  layout = 0;
  /** Per probe, the grids holding it (from `holdersAt[i]` to `holdersAt[i + 1]`). */
  private holdersAt = new Uint32Array(1);
  private holders = new Uint32Array(0);
  /** Which probe stands where (by lattice key): what names a probe's place across placements. */
  private index: LatticeIndex | null = null;
  /** The box round each `CHUNK_PROBES` probes in turn (they were made brick by brick, so they stand together): 6 floats each. */
  private around: Float32Array = new Float32Array(0);
  private stale = new Uint8Array(0);
  /** Probes never lit: dropped inside geometry. */
  private excluded: Uint8Array = new Uint8Array(0);
  private since = new Int32Array(0);
  private marked = new Int32Array(0);
  private staleCount = 0;
  private frame = 0;
  /** The placement's key (null: none; undefined: never placed). */
  private placedFor: string | null | undefined = undefined;
  private perUpdate = PROBE_START_COUNT;
  private msPerProbe: number | null = null;
  private msUsed: number | null = null;
  /** GPU time (ms) the last updates took that frames have not paid off with their budget yet (the next waits for it). */
  private owed = 0;
  private settling: number | null = null;
  private lastSettleMs: number | null = null;
  private updates = 0;
  private placeMs = 0;
  /** The placement's bricks per level and its lit and moved probes. */
  private counts = { bricks: [0, 0, 0] as readonly number[], lit: 0, moved: 0 };
  private words: ProbeLayoutWords = runSteps(layoutWordsSteps([], this.lattice, this.map));
  /** Scratch for `plan`: the stale probes' keys and indices. */
  private order = { keys: new Float32Array(0), order: new Uint32Array(0) };
  /** The nearest stale probes of the last ordering (`plan` picks among them for a few updates): keys, indices, how many, plans since, and where the eye was. */
  private queue = { keys: new Float32Array(0), order: new Uint32Array(0), length: 0, plans: 0, eye: [Infinity, Infinity, Infinity] };
  /** Probes that took saved light since `takeSeeded`. */
  private seeded = 0;
  /** Probes whose records changed since `takeChangedGrids`, each once (`isChanged`). */
  private changed: number[] = [];
  private isChanged: Uint8Array = new Uint8Array(0);

  constructor(readonly spacing: number, private budgetMs: number) {}

  setBudget(ms: number): void {
    this.budgetMs = ms;
  }

  /**
   * Once a frame: the frame's budget pays off what earlier updates took.
   * While any is owed no update is planned, so updates whose least cost is
   * over a frame's budget run every few frames and the probes average the
   * budget (they settle later instead). A frame whose surface light has
   * nothing stale (`lightIdle`) gives the probes the light's whole budget
   * (their share is `PROBE_BUDGET_SHARE` of it).
   */
  tick(lightIdle = false): void {
    if (this.owed <= 0) return;
    const pay = lightIdle ? this.budgetMs / PROBE_BUDGET_SHARE : this.budgetMs;
    this.owed = pay > 0 ? Math.max(0, this.owed - pay) : 0;
  }

  /**
   * Place the probes: bricks from `placement` (null: none); nothing changes
   * while its key stays. A probe at a place it held before keeps its light
   * and its stale state. True when they were placed again.
   */
  place(placement: ProbePlacement | null): boolean {
    return runSteps(this.placeSteps(placement));
  }

  /**
   * `place` in steps: the probes stay as they are (and go on updating)
   * until the last step puts the new ones in at once, carrying the light the
   * kept ones hold by then.
   */
  *placeSteps(placement: ProbePlacement | null): Steps<boolean> {
    const key = placement?.key ?? null;
    if (key === this.placedFor) return false;
    const work = this.placing(placement, key);
    // Main-thread time spent (between steps only: the time a caller waits between them is not the placement's).
    let busy = 0;
    for (;;) {
      const t0 = performance.now();
      const { done } = work.next();
      busy += performance.now() - t0;
      if (done === true) break;
      yield;
    }
    this.placeMs = busy;
    return true;
  }

  private *placing(placement: ProbePlacement | null, key: string | null): Steps<void> {
    const made = placement?.geometry() ?? null;
    const geometry = made !== null && isSteps(made) ? yield* made : made;
    const placed = geometry === null ? null : yield* placeProbeBricksSteps(yield* geometry.marks.finishSteps(), geometry.solid);
    yield;
    const bricks = placed?.bricks ?? [];
    const count = placed?.keys.length ?? 0;
    const n3 = PROBE_BRICK_SIDE ** 3;
    const lattice = placed?.ids ?? new Uint32Array(0);
    const grids: LiveProbeGrid[] = [];
    const levels = [0, 0, 0];
    for (const b of bricks) {
      if (grids.length % STEP_BRICKS === STEP_BRICKS - 1) yield;
      const max = [b.min[0] + b.side, b.min[1] + b.side, b.min[2] + b.side] as [number, number, number];
      grids.push({ min: [...b.min], max, resolution: [PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE], key: `b${b.level}:${b.at.join(',')}`, at: grids.length * n3, room: NO_ROOM, level: b.level });
      levels[b.level]! += 1;
    }
    const map = yield* brickMapSteps(grids.map((g, id) => ({ min: g.min, side: g.max[0] - g.min[0], id })));
    const words = yield* layoutWordsSteps(grids, lattice, map);
    // Who holds each probe (a brick's face probes are its neighbours' too): their tiles take its changes.
    const holdersAt = new Uint32Array(count + 1);
    for (let k = 0; k < lattice.length; k += 1) {
      if (k % STEP_POINTS === 0) yield;
      holdersAt[lattice[k]! + 1]! += 1;
    }
    for (let i = 0; i < count; i += 1) {
      if (i % STEP_POINTS === 0) yield;
      holdersAt[i + 1]! += holdersAt[i]!;
    }
    const holders = new Uint32Array(lattice.length);
    const fill = holdersAt.slice(0, count);
    for (let k = 0; k < lattice.length; k += 1) {
      if (k % STEP_POINTS === 0) yield;
      holders[fill[lattice[k]!]!++] = Math.floor(k / n3);
    }
    const next = yield* this.carriedSteps(placed, count);
    yield;
    // Put in at once: the kept probes take their light and stale state as they are now.
    const { was, became, excluded, state } = next;
    const old = { state: this.state, stale: this.stale, since: this.since, marked: this.marked, changed: this.changed };
    const stale = new Uint8Array(count);
    const since = new Int32Array(count);
    const marked = new Int32Array(count);
    let waiting = 0;
    for (let i = 0; i < count; ) {
      const from = was[i]!;
      // Most were neighbours before as they are now: a run of them is one copy.
      let n = 1;
      if (from >= 0) {
        while (i + n < count && was[i + n] === from + n) n += 1;
        state.set(old.state.subarray(from * PROBE_FLOATS, (from + n) * PROBE_FLOATS), i * PROBE_FLOATS);
        stale.set(old.stale.subarray(from, from + n), i);
        since.set(old.since.subarray(from, from + n), i);
        marked.set(old.marked.subarray(from, from + n), i);
      } else if (excluded[i] === 0) {
        stale[i] = 1;
        since[i] = this.frame;
        this.settling ??= -1;
      }
      i += n;
    }
    for (let i = 0; i < count; i += 1) {
      waiting += stale[i]!;
      state[i * PROBE_FLOATS + PROBE_MOVED_AT] = next.moved[i]!;
    }
    this.placedFor = key;
    this.grids = grids;
    this.lattice = lattice;
    this.map = map;
    this.words = words;
    this.state = state;
    this.positions = next.positions;
    this.around = next.around;
    this.reach = next.reach;
    this.rooms = next.rooms;
    this.index = placed?.index ?? null;
    this.stale = stale;
    this.excluded = excluded;
    this.since = since;
    this.marked = marked;
    this.staleCount = waiting;
    this.holdersAt = holdersAt;
    this.holders = holders;
    this.counts = { bricks: levels, lit: next.lit, moved: next.movedCount };
    this.layout += 1;
    // Changes not yet taken go on under the probes' new indices: tiles kept across the placement take them too.
    this.changed = next.other;
    this.isChanged = new Uint8Array(count);
    for (const i of next.other) this.isChanged[i] = 1;
    for (const o of old.changed) if (became[o]! >= 0) this.touch(became[o]!);
    this.queue.plans = PLAN_AHEAD;
  }

  /** What each new probe is, and which old one it was (its light and stale state are taken when the placement is put in). */
  private *carriedSteps(placed: PlacedBricks | null, count: number): Steps<CarriedProbes> {
    const out: CarriedProbes = {
      positions: new Float32Array(count * 3),
      around: new Float32Array(Math.ceil(count / CHUNK_PROBES) * 6),
      reach: new Float32Array(count),
      rooms: new Uint32Array(count).fill(NO_ROOM),
      excluded: new Uint8Array(count),
      moved: new Uint8Array(count),
      was: new Int32Array(count).fill(-1),
      became: new Int32Array(this.count).fill(-1),
      state: new Float32Array(count * PROBE_FLOATS),
      other: [],
      lit: 0,
      movedCount: 0,
    };
    if (placed === null) return out;
    const { positions, around } = out;
    for (let i = 0; i < count; i += 1) {
      if (i % PLACE_STEP_ITEMS === PLACE_STEP_ITEMS - 1) yield;
      const box = Math.floor(i / CHUNK_PROBES) * 6;
      for (let a = 0; a < 3; a += 1) {
        positions[i * 3 + a] = placed.origins[i * 3 + a]! + PROBE_ORIGIN_NUDGE[a]!;
        const v = positions[i * 3 + a]!;
        around[box + a] = i % CHUNK_PROBES === 0 ? v : Math.min(around[box + a]!, v);
        around[box + 3 + a] = i % CHUNK_PROBES === 0 ? v : Math.max(around[box + 3 + a]!, v);
      }
      out.reach[i] = PROBE_RAY_SPACINGS * levelSpacing(this.spacing, placed.levels[i]!);
      const placedAs = placed.states[i]!;
      const was = this.index?.get(placed.keys[i]!) ?? -1;
      const moved = placedAs === PROBE_PLACED_MOVED ? 1 : 0;
      if (was >= 0 && (this.excluded[was] !== (placedAs === PROBE_PLACED_DROPPED ? 1 : 0) || (this.probeMoved(was) ? 1 : 0) !== moved)) out.other.push(i);
      if (placedAs === PROBE_PLACED_DROPPED) {
        out.excluded[i] = 1;
        continue;
      }
      out.lit += 1;
      out.moved[i] = moved;
      out.movedCount += moved;
      // Written now too: the memory of tens of megabytes of records is the page's before they are all copied in at once.
      out.state[i * PROBE_FLOATS + PROBE_MOVED_AT] = moved;
      // One that stood inside geometry has no light to keep: it starts as a new one does.
      if (was < 0 || this.excluded[was] === 1) continue;
      out.was[i] = was;
      out.became[was] = i;
    }
    return out;
  }

  get count(): number {
    return this.rooms.length;
  }

  /** Probe `i`'s record changed: the tiles holding it take it again. */
  private touch(i: number): void {
    if (this.isChanged[i] === 1) return;
    this.isChanged[i] = 1;
    this.changed.push(i);
  }

  private markProbe(i: number): void {
    if (this.excluded[i] === 1) return;
    if (this.stale[i] === 0) {
      this.stale[i] = 1;
      this.staleCount += 1;
      this.settling ??= -1;
    }
    this.since[i] = this.frame;
    this.marked[i] = 0;
  }

  /** `seedSteps` at once. Returns how many took the saved light. */
  seed(saved: (key: string) => SavedProbeGrid | null): number {
    runSteps(this.seedSteps(saved));
    return this.takeSeeded();
  }

  /** How many probes took saved light since the last call. */
  takeSeeded(): number {
    const n = this.seeded;
    this.seeded = 0;
    return n;
  }

  /**
   * Probes placed and not yet updated take the light a bake saved for them
   * (`saved`: a grid's saved probes by its tile key, null where none match
   * its box and resolution): their light, the walls between them as cuts
   * along their axes (what the axis rays would have seen), settled. The
   * light of a probe already updated live, or updated while the steps are
   * taken, is its own. Where any took it `layout` changes at the end (the
   * records are uploaded). A placement put in meanwhile ends it: the probes
   * that are left are to be seeded again.
   */
  *seedSteps(saved: (key: string) => SavedProbeGrid | null): Steps<void> {
    const { layout, grids, lattice, state } = this;
    /** Probes never updated; `TOOK` once they hold saved light. */
    const fresh = new Uint8Array(this.count);
    for (let i = 0; i < fresh.length; i += 1) fresh[i] = this.excluded[i] === 0 && state[i * PROBE_FLOATS + PROBE_UPDATES_AT]! < 1 ? 1 : 0;
    const TOOK = 2;
    /** Whether probe `i` still waits, or holds what it took here and no update since. */
    const takes = (i: number): boolean => fresh[i] === (state[i * PROBE_FLOATS + PROBE_UPDATES_AT]! < 1 ? 1 : TOOK) && state[i * PROBE_FLOATS + PROBE_UPDATES_AT]! <= PROBE_MIN_UPDATES;
    const light = new Float32Array(12);
    const walls = new Float32Array(6);
    let any = false;
    for (let gi = 0; gi < grids.length; gi += 1) {
      if (gi % (PLACE_STEP_ITEMS / CHUNK_PROBES) === 0) {
        yield;
        if (this.layout !== layout) return;
      }
      const g = grids[gi]!;
      const [nx, ny, nz] = g.resolution;
      const points = nx * ny * nz;
      let waits = false;
      for (let l = 0; l < points && !waits; l += 1) waits = fresh[lattice[g.at + l]!] !== 0;
      if (!waits) continue;
      const t = saved(liveProbeTileKey(g));
      if (t === null || [0, 1, 2].some((k) => t.resolution[k] !== g.resolution[k] || Math.abs(t.min[k]! - g.min[k]!) > 1e-4 || Math.abs(t.max[k]! - g.max[k]!) > 1e-4)) continue;
      const offset = [1, nx, nx * ny];
      for (let l = 0; l < points; l += 1) {
        const i = lattice[g.at + l]!;
        if (!takes(i)) continue;
        const got = t.read(l, light, walls);
        if (got === null) continue;
        const at = i * PROBE_FLOATS;
        if (fresh[i] !== TOOK) {
          fresh[i] = TOOK;
          state.set(light, at);
          state[at + PROBE_VALIDITY_AT] = got.filled ? 1 : 0;
          // As if updated often: a later update blends in at the least share.
          state[at + PROBE_UPDATES_AT] = PROBE_MIN_UPDATES;
          if (this.stale[i] === 1) {
            this.stale[i] = 0;
            this.staleCount -= 1;
          }
          this.touch(i);
          this.seeded += 1;
          any = true;
        }
        if (g.room !== NO_ROOM) continue;
        // A cut at share s of the edge to the next point: this probe saw a surface s along it, the next one 1 − s back.
        const p = [l % nx, Math.floor(l / nx) % ny, Math.floor(l / (nx * ny))];
        for (let a = 0; a < 3; a += 1) {
          if (!(walls[a * 2]! > 0.5) || p[a]! >= g.resolution[a]! - 1) continue;
          const next = lattice[g.at + l + offset[a]!]!;
          if (!takes(next)) continue;
          const step = (g.max[a]! - g.min[a]!) / (g.resolution[a]! - 1);
          const share = Math.min(0.999, Math.max(0.001, walls[a * 2 + 1]!));
          state[at + PROBE_AXES_AT + a * 2] = share * step;
          state[next * PROBE_FLOATS + PROBE_AXES_AT + a * 2 + 1] = (1 - share) * step;
        }
      }
    }
    // The GPU's records are put there again only on a new layout: saved light seeded after the first upload must reach it.
    if (any) this.layout += 1;
  }

  /**
   * Every probe starts over, stale: its next update's light replaces what it
   * held rather than being blended into it (at the least share a probe
   * updated often keeps most of its past, so light it saw before a change
   * lingers for many updates). The records go to the GPU again.
   */
  restart(): void {
    for (let i = 0; i < this.count; i += 1) {
      if (this.excluded[i] === 1) continue;
      const at = i * PROBE_FLOATS;
      this.state.fill(0, at, at + PROBE_UPDATES_AT + 1);
      this.markProbe(i);
      this.touch(i);
    }
    this.queue.plans = PLAN_AHEAD;
    this.owed = 0;
    this.layout += 1;
  }

  /** The probes in a box are stale (null: all of them). */
  markBox(min: readonly number[] | null, max: readonly number[] | null): void {
    this.markBoxes(min === null || max === null ? null : [{ min, max }]);
  }

  /** The probes in one of the boxes are stale (null: all of them). */
  markBoxes(boxes: readonly { readonly min: readonly number[]; readonly max: readonly number[] }[] | null): void {
    // Newly marked probes may be nearer than the kept ordering's: order again.
    this.queue.plans = PLAN_AHEAD;
    const { positions: P, around: A, count } = this;
    if (boxes === null) {
      for (let i = 0; i < count; i += 1) this.markProbe(i);
      return;
    }
    const B = new Float64Array(boxes.length * 6);
    boxes.forEach(({ min, max }, k) => {
      B.set(min, k * 6);
      B.set(max, k * 6 + 3);
    });
    /** The boxes that hold a part of the group looked at. */
    const near = new Int32Array(boxes.length);
    // A hundred thousand probes against dozens of boxes: a group standing together first, then each of those a box's edge cuts through.
    for (let from = 0, a = 0; from < count; from += CHUNK_PROBES, a += 6) {
      const x0 = A[a]!;
      const y0 = A[a + 1]!;
      const z0 = A[a + 2]!;
      const x1 = A[a + 3]!;
      const y1 = A[a + 4]!;
      const z1 = A[a + 5]!;
      let whole = false;
      let parts = 0;
      for (let b = 0; b < B.length && !whole; b += 6) {
        if (x0 > B[b + 3]! || x1 < B[b]! || y0 > B[b + 4]! || y1 < B[b + 1]! || z0 > B[b + 5]! || z1 < B[b + 2]!) continue;
        whole = x0 >= B[b]! && x1 <= B[b + 3]! && y0 >= B[b + 1]! && y1 <= B[b + 4]! && z0 >= B[b + 2]! && z1 <= B[b + 5]!;
        near[parts++] = b;
      }
      if (parts === 0) continue;
      const to = Math.min(count, from + CHUNK_PROBES);
      for (let i = from; i < to; i += 1) {
        let inside = whole;
        const x = P[i * 3]!;
        const y = P[i * 3 + 1]!;
        const z = P[i * 3 + 2]!;
        for (let k = 0; k < parts && !inside; k += 1) {
          const b = near[k]!;
          inside = x >= B[b]! && x <= B[b + 3]! && y >= B[b + 1]! && y <= B[b + 4]! && z >= B[b + 2]! && z <= B[b + 5]!;
        }
        if (inside) this.markProbe(i);
      }
    }
  }

  get isSettled(): boolean {
    return this.staleCount === 0;
  }

  /**
   * This update's probes: stale ones nearest `eye` first (a waiting one's
   * distance halves every `PROBE_AGING_FRAMES`), as many as the budget
   * holds. Ordering every stale probe (tens of thousands in an open scene)
   * costs more main-thread time than the update it feeds, so one ordering
   * keeps the nearest `PLAN_AHEAD` updates' worth, and the next updates pick
   * among them while the eye stays within a probe spacing.
   */
  plan(eye: readonly number[], now: number): Uint32Array {
    this.frame += 1;
    if (this.settling === -1) this.settling = now;
    if (this.staleCount === 0 || this.budgetMs <= 0 || this.owed > 0) return new Uint32Array(0);
    const q = this.queue;
    const near = Math.max(Math.abs(eye[0]! - q.eye[0]!), Math.abs(eye[1]! - q.eye[1]!), Math.abs(eye[2]! - q.eye[2]!)) <= this.spacing;
    if (q.plans < PLAN_AHEAD && near) {
      const out = this.takeQueued(this.perUpdate);
      if (out.length > 0) return out;
    }
    if (this.order.keys.length < this.staleCount) this.order = { keys: new Float32Array(this.count), order: new Uint32Array(this.count) };
    const { keys, order } = this.order;
    const P = this.positions;
    const [ex, ey, ez] = [eye[0]!, eye[1]!, eye[2]!];
    let n = 0;
    // Squared distances, aged by the square of the halving (the order is the same; tens of thousands may wait).
    for (let i = 0; i < this.count; i += 1) {
      if (this.stale[i] === 0) continue;
      const dx = P[i * 3]! - ex;
      const dy = P[i * 3 + 1]! - ey;
      const dz = P[i * 3 + 2]! - ez;
      keys[n] = (dx * dx + dy * dy + dz * dz) * agingOf(this.frame - this.since[i]!);
      order[n] = i;
      n += 1;
    }
    // The nearest few updates' worth (a selection, not a sort).
    const keep = Math.min(n, this.perUpdate * PLAN_AHEAD);
    selectSmallest(keys, order, n, keep);
    if (q.keys.length < keep) {
      q.keys = new Float32Array(keep);
      q.order = new Uint32Array(keep);
    }
    q.keys.set(keys.subarray(0, keep));
    q.order.set(order.subarray(0, keep));
    q.length = keep;
    q.plans = 0;
    q.eye = [ex, ey, ez];
    return this.takeQueued(this.perUpdate);
  }

  /** The nearest `take` of the kept ordering's probes still stale (as `plan` would pick among them; empty once none is). */
  private takeQueued(take: number): Uint32Array {
    const q = this.queue;
    q.plans += 1;
    let n = 0;
    for (let i = 0; i < q.length; i += 1) {
      if (this.stale[q.order[i]!] === 0) continue;
      q.keys[n] = q.keys[i]!;
      q.order[n] = q.order[i]!;
      n += 1;
    }
    q.length = n;
    const k = Math.min(take, n);
    if (k <= 0) return new Uint32Array(0);
    selectSmallest(q.keys, q.order, n, k);
    return q.order.slice(0, k);
  }

  /**
   * An update's results (`values`: the probes' new records, in `probes`
   * order): kept, and the probes whose light still moves stay stale with
   * their neighbours. `settledDirect`: the cache's direct light is settled
   * (until then every updated probe stays stale).
   */
  accept(probes: Uint32Array, values: Float32Array, settledDirect: boolean, now: number): void {
    this.updates += 1;
    const e0 = [0, 0, 0];
    const e1 = [0, 0, 0];
    const up = [0, 1, 0];
    for (let k = 0; k < probes.length; k += 1) {
      const i = probes[k]!;
      if (i >= this.count || this.excluded[i] === 1) continue;
      const at = i * PROBE_FLOATS;
      shIrradiance(this.state, at, up, e0);
      const had = this.state[at + PROBE_UPDATES_AT]!;
      this.state.set(values.subarray(k * PROBE_FLOATS, (k + 1) * PROBE_FLOATS), at);
      shIrradiance(this.state, at, up, e1);
      const before = e0[0]! + e0[1]! + e0[2]!;
      const after = e1[0]! + e1[1]! + e1[2]!;
      const share = Math.abs(after - before) / Math.max(after, before, 1e-6);
      this.touch(i);
      this.marked[i]! += 1;
      const done = (share <= PROBE_SETTLE_SHARE && this.marked[i]! >= PROBE_MIN_UPDATES) || this.marked[i]! >= PROBE_MAX_UPDATES;
      if (had >= 1 && done && settledDirect) {
        if (this.stale[i] === 1) {
          this.stale[i] = 0;
          this.staleCount -= 1;
        }
        continue;
      }
      if (this.stale[i] === 0) {
        this.stale[i] = 1;
        this.staleCount += 1;
      }
    }
    if (this.staleCount === 0 && this.settling !== null) {
      this.lastSettleMs = now - (this.settling < 0 ? now : this.settling);
      this.settling = null;
    }
  }

  /** The GPU time (ms) an update of `count` probes took: later updates take as many as the budget holds, at least `PROBE_MIN_COUNT`, and wait while its time past the budget is owed. */
  report(ms: number, count: number): void {
    if (!(count > 0) || !(ms >= 0)) return;
    this.msUsed = ms;
    this.owed += ms;
    const per = ms / count;
    this.msPerProbe = this.msPerProbe === null ? per : this.msPerProbe + (per - this.msPerProbe) * 0.25;
    this.perUpdate = Math.min(PROBE_MAX_COUNT, Math.max(PROBE_MIN_COUNT, Math.floor(this.budgetMs / Math.max(this.msPerProbe, 1e-9) / 64) * 64));
  }

  /** A probe's record changed since the last call of `takeChangedGrids`. */
  get changes(): boolean {
    return this.changed.length > 0;
  }

  /**
   * Tells the grids holding a probe whose record changed since the last call (one again for each such probe). The walls
   * of the points before it, which its axis rays decide too, are the same grids'.
   */
  takeChangedGrids(tell: (grid: number) => void): void {
    const { changed, isChanged, holdersAt, holders } = this;
    for (const i of changed) {
      isChanged[i] = 0;
      for (let h = holdersAt[i]!; h < holdersAt[i + 1]!; h += 1) tell(holders[h]!);
    }
    this.changed = [];
  }

  /** Whether every probe of grid `gi` has light (those dropped inside geometry never have any). */
  gridLit(gi: number): boolean {
    const g = this.grids[gi]!;
    const points = g.resolution[0] * g.resolution[1] * g.resolution[2];
    for (let l = 0; l < points; l += 1) {
      const i = this.lattice[g.at + l]!;
      if (this.excluded[i] === 0 && this.state[i * PROBE_FLOATS + PROBE_UPDATES_AT]! < 1) return false;
    }
    return true;
  }

  /** Probe `i`'s weight in the probe lighting (`liveProbeWeight`). */
  probeWeight(i: number): number {
    return liveProbeWeight(this.state, i * PROBE_FLOATS);
  }

  /** Whether probe `i` is lit at all (not dropped inside geometry, nor a brick's probe standing in a room). */
  probeLit(i: number): boolean {
    return this.excluded[i] === 0;
  }

  /** Whether probe `i` was moved out of geometry. */
  probeMoved(i: number): boolean {
    return this.state[i * PROBE_FLOATS + PROBE_MOVED_AT]! > 0;
  }

  /** The grids' table, the lattice and the brick map as the passes read them (made with the placement). */
  layoutWords(): ProbeLayoutWords {
    return this.words;
  }

  diagnostics(): LiveProbeDiagnostics {
    const { bricks, lit, moved } = this.counts;
    return { grids: this.grids.length, bricks, probes: this.count, lit, moved, stale: this.staleCount, settled: this.staleCount === 0, perUpdate: this.perUpdate, msUsed: this.msUsed, lastSettleMs: this.lastSettleMs, updates: this.updates, placeMs: this.placeMs };
  }
}
