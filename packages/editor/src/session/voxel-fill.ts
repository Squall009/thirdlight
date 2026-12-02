/**
 * The world mode's fill tools and fog brush, as arithmetic: what a click
 * and a drag of the Scene view's voxel brush tool become when the tool is
 * armed with a fill (`viewport/voxel-fill-gesture.ts`) or a fog brush.
 *
 * Nothing here is a command of its own. It builds what the existing
 * commands take:
 * - **fog to a level** and **drain**: one `editVoxels` `flood` stroke from
 *   the open cell at the pick, to the level the drag set, with a gas (or
 *   air, which drains), a reach and a fade;
 * - **water**: one `createEntity` of a `waterBody` object at the seed, so
 *   the lake follows later ground edits (a liquid is never flooded by a
 *   one-off stroke from here);
 * - **a road, path or river**: one `createEntity` of a `spline` object whose
 *   `voxels` section is preset, handed to the spline's own point handles;
 * - **a fog body**: one `createEntity` of a `fogBody` object whose box is
 *   the footprint a drag laid, so the fog follows later ground edits and a
 *   bank of any width is one record (a flood's reach bounds a fill);
 * The fog brush (paint, erase and smooth of a gas's density) is a brush
 * command like the others: `voxelStrokeCommand` in `session/voxel-brush.ts`.
 *
 * Pure.
 */
import { chunkGrid, editChunks, EditRefused, canonicalEditCommand, VOXEL_EDIT_VERSION, VOXEL_ROLE, VOXEL_SIZE_M, type ChunkEdge } from '@thirdlight/voxel';

import type { FloodLeakPlace } from './envelope';
import type { VoxelCell } from './voxel-brush';

/** What a fill gesture makes: fog to a level, the media under a level drained, a water body, a fog body, a spline. */
export type VoxelFillKind = 'fog' | 'drain' | 'water' | 'fogBody' | 'spline' | 'flow';

export type SplineStartKind = 'road' | 'path' | 'river';

/** A level lands on quarter metres (half a cell): fine enough for a shore, coarse enough to hit the same level twice. */
export const FILL_LEVEL_STEP_M = VOXEL_SIZE_M / 2;

/** A place where a refused flood left its bound, as the backend names it (metres in the scene). */
export type FloodLeak = FloodLeakPlace;

/** The open cell a fill starts from: the cell in front of the face the pointer met (the cell itself when the ray began inside it). */
export function seedCell(cell: VoxelCell, normal: VoxelCell): [number, number, number] {
  return [cell[0] + normal[0], cell[1] + normal[1], cell[2] + normal[2]];
}

/** A cell's middle in the grid's metres. */
export function cellMiddleM(c: VoxelCell): [number, number, number] {
  return [(c[0] + 0.5) * VOXEL_SIZE_M, (c[1] + 0.5) * VOXEL_SIZE_M, (c[2] + 0.5) * VOXEL_SIZE_M];
}

/** A level on its step (metres). */
export function snapLevelM(m: number): number {
  const v = Math.round(m / FILL_LEVEL_STEP_M) * FILL_LEVEL_STEP_M;
  return v === 0 ? 0 : v;
}

/**
 * Metres a pixel of the view spans at `distanceM` from the eye (a
 * perspective camera's vertical field of view in degrees, the view's height
 * in pixels): what a vertical drag of the pointer moves a level by.
 */
export function metresPerPixel(fovDeg: number, viewHeightPx: number, distanceM: number): number {
  return (2 * distanceM * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(1, viewHeightPx);
}

/** The level a drag gives: the level it began at, raised by the pointer's way up the screen (pixels) at the seed's distance. */
export function draggedLevelM(startM: number, upPx: number, perPixelM: number): number {
  return snapLevelM(startM + upPx * perPixelM);
}

/** A flood as the tool sends it. */
export interface FloodStroke {
  readonly grid: number;
  readonly seed: VoxelCell;
  /** The level, metres in the grid. */
  readonly levelM: number;
  /** The gas written (its voxel material id); null: air, which drains. */
  readonly gas: number | null;
  /** How far the fill may spread from the seed, metres. */
  readonly reachM: number;
  /** A gas: the metres under the level over which its density falls to none (0: full density up to the level). */
  readonly fadeM: number;
}

/** The fill's one `editVoxels` command: a v3 `flood` (lengths in cells, the fade in metres). */
export function floodCommand(s: FloodStroke): Record<string, unknown> {
  return {
    v: VOXEL_EDIT_VERSION,
    grid: s.grid,
    kind: 'flood',
    seed: [s.seed[0], s.seed[1], s.seed[2]],
    level: s.levelM / VOXEL_SIZE_M,
    value: s.gas === null ? { material: 0, role: 0 } : { material: s.gas, role: VOXEL_ROLE.gas },
    reach: Math.max(0, Math.round(s.reachM / VOXEL_SIZE_M)),
    ...(s.gas !== null && s.fadeM > 0 ? { fade: s.fadeM } : {}),
  };
}

/**
 * The widest reach one flood may have, in metres, on a world of `edge`
 * cells a chunk: a flood counts its whole reach against the work one stroke
 * may take, so the bound is the command's own (asked of `editChunks`, never
 * a number kept here). Found for a fill a chunk deep from a chunk's corner,
 * the worst place for it; whole metres.
 */
export function floodReachBoundM(edge: ChunkEdge = 32): number {
  const grid = chunkGrid(edge);
  const fits = (reachCells: number): boolean => {
    try {
      editChunks(grid, canonicalEditCommand({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'flood', seed: [0, 0, 0], level: edge, value: { material: 1, role: VOXEL_ROLE.gas }, reach: reachCells }));
      return true;
    } catch (e) {
      if (e instanceof EditRefused) return false;
      throw e;
    }
  };
  let lo = 1;
  let hi = 4096;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return Math.floor(lo * VOXEL_SIZE_M);
}

/** What the status line says of a refused flood's leaks. */
export function leakMessage(what: string, leaks: readonly FloodLeak[]): string {
  const first = leaks[0];
  const where = first === undefined ? '' : `, first at (${first.at.map((v) => v.toFixed(1)).join(', ')}) m`;
  const how = first?.kind === 'world' ? 'out of the world' : 'past its reach';
  return `${what} leaks ${how} at ${leaks.length} place${leaks.length === 1 ? '' : 's'}${where}: nothing was written. Close the gap, lower the level or shorten the reach (the red marks show where).`;
}

// ---- water and splines: objects made by the existing create command -----------------------------

/** A water body made at a click: `createEntity`'s args (the object stands in its seed cell's middle; the reach is the component's default). */
export function waterBodyCreate(o: { sceneId: string | null; world: string; seed: VoxelCell; levelM: number; material: number; name?: string }): Record<string, unknown> {
  return {
    ...(o.sceneId !== null ? { sceneId: o.sceneId } : {}),
    parentId: null,
    kind: 'group',
    name: o.name ?? 'Water',
    transform: { position: cellMiddleM(o.seed) },
    components: { waterBody: { world: o.world, level: o.levelM, material: o.material } },
  };
}

/** A length to the millimetre, never -0. */
const round3 = (v: number): number => {
  const r = Math.round(v * 1000) / 1000;
  return r === 0 ? 0 : r;
};

/** A footprint shorter than this both ways is a click, not a drag: nothing to lay a fog body's box on. */
export const FOG_BODY_MIN_M = 1;

/** The footprint a fog body's drag lays (metres): from the cell pressed to the cell released, both whole (the ends snapped outward to the cells' edges). */
export function fogBodyFootprint(from: readonly [number, number, number], to: readonly [number, number, number]): { readonly min: readonly [number, number]; readonly max: readonly [number, number] } {
  const m = VOXEL_SIZE_M;
  const lo = (a: number, b: number): number => Math.floor(Math.min(a, b) / m) * m;
  const hi = (a: number, b: number): number => Math.max(lo(a, b) + m, Math.ceil(Math.max(a, b) / m) * m);
  return { min: [lo(from[0], to[0]), lo(from[2], to[2])], max: [hi(from[0], to[0]), hi(from[2], to[2])] };
}

/**
 * A fog body laid by a drag from `from` to `to` (surface points in the scene, metres): `createEntity`'s args for an
 * object standing at the footprint's middle on the lower of the two ends (the box's bottom centre), its box the
 * footprint wide and `heightM` high. Null: the drag is a click (shorter than {@link FOG_BODY_MIN_M} both ways).
 */
export function fogBodyCreate(o: { sceneId: string | null; world: string; from: readonly [number, number, number]; to: readonly [number, number, number]; heightM: number; material: number; density: number; fadeM: number; name?: string }): Record<string, unknown> | null {
  if (Math.abs(o.to[0] - o.from[0]) < FOG_BODY_MIN_M && Math.abs(o.to[2] - o.from[2]) < FOG_BODY_MIN_M) return null;
  const f = fogBodyFootprint(o.from, o.to);
  const bottom = Math.min(o.from[1], o.to[1]);
  return {
    ...(o.sceneId !== null ? { sceneId: o.sceneId } : {}),
    parentId: null,
    kind: 'group',
    name: o.name ?? 'Fog',
    transform: { position: [round3((f.min[0] + f.max[0]) / 2), round3(bottom), round3((f.min[1] + f.max[1]) / 2)] },
    components: { fogBody: { world: o.world, size: [round3(f.max[0] - f.min[0]), round3(Math.max(VOXEL_SIZE_M, o.heightM)), round3(f.max[1] - f.min[1])], material: o.material, density: o.density, fade: Math.max(0, o.fadeM) } },
  };
}

/** A spline's `voxels` section as it starts. */
export interface SplineStartVoxels {
  readonly kind: SplineStartKind;
  readonly material: number;
  readonly bed?: { readonly material: number; readonly depth: number };
}

/** What a new voxel section starts as: a road or path of `solid` on a metre of bed, a river of `liquid` (null: no such material). */
export function splineStartVoxels(kind: SplineStartKind, solid: number | null, liquid: number | null): SplineStartVoxels | null {
  const m = kind === 'river' ? liquid : solid;
  if (m === null) return null;
  return kind === 'river' ? { kind, material: m } : { kind, material: m, bed: { material: m, depth: 1 } };
}

/** Metres across a spline starts with: a lane, a footpath, a stream. */
export const SPLINE_START_WIDTH_M: Readonly<Record<SplineStartKind, number>> = Object.freeze({ road: 4, path: 1.5, river: 4 });

/** A first stretch shorter than this is a click, not a drag: nothing to lay a road along. */
export const SPLINE_START_MIN_M = 1;

/**
 * A spline started by a drag from `from` to `to` (metres in the scene):
 * `createEntity`'s args for an object at `from` whose two points are the
 * drag's ends and whose `voxels` section is preset (a river's with a flow
 * guide along it). Null: the drag is too
 * short to be a stretch.
 */
export function splineCreate(o: { sceneId: string | null; from: readonly [number, number, number]; to: readonly [number, number, number]; voxels: SplineStartVoxels }): Record<string, unknown> | null {
  const d = [o.to[0] - o.from[0], o.to[1] - o.from[1], o.to[2] - o.from[2]] as const;
  if (Math.hypot(d[0], d[2]) < SPLINE_START_MIN_M) return null;
  const name = o.voxels.kind === 'road' ? 'Road' : o.voxels.kind === 'path' ? 'Path' : 'River';
  return {
    ...(o.sceneId !== null ? { sceneId: o.sceneId } : {}),
    parentId: null,
    kind: 'group',
    name,
    transform: { position: [round3(o.from[0]), round3(o.from[1]), round3(o.from[2])] },
    // A river is a flow guide too, every field the engine's default (its speed, the spline's width, the falloff).
    components: { spline: { points: [{ at: [0, 0, 0] }, { at: [round3(d[0]), round3(d[1]), round3(d[2])] }], width: SPLINE_START_WIDTH_M[o.voxels.kind], voxels: o.voxels, ...(o.voxels.kind === 'river' ? { flow: {} } : {}) } },
  };
}

/** A flow guide's settings as the Flow rail lays it: its speed along the curve (m/s), its width and falloff (metres). */
export interface FlowGuideStart {
  readonly speed: number;
  readonly widthM: number;
  readonly falloffM: number;
}

/** What the Flow rail starts with: a stream's walking pace across a channel's width, blending out over a few metres. */
export const FLOW_GUIDE_START: FlowGuideStart = Object.freeze({ speed: 1, widthM: 4, falloffM: 4 });

/**
 * A flow guide laid by a drag from `from` to `to` (metres in the scene): `createEntity`'s args for a spline object at
 * `from` whose two points are the drag's ends and which carries only a `flow` section (it writes no voxel: the
 * liquid along it flows from its first point toward its last, at the speed, across the spline's width, blending out
 * over the falloff). Null: the drag is too short to be a stretch.
 */
export function flowGuideCreate(o: { sceneId: string | null; from: readonly [number, number, number]; to: readonly [number, number, number]; guide: FlowGuideStart }): Record<string, unknown> | null {
  const d = [o.to[0] - o.from[0], o.to[1] - o.from[1], o.to[2] - o.from[2]] as const;
  if (Math.hypot(d[0], d[2]) < SPLINE_START_MIN_M) return null;
  return {
    ...(o.sceneId !== null ? { sceneId: o.sceneId } : {}),
    parentId: null,
    kind: 'group',
    name: 'Flow guide',
    transform: { position: [round3(o.from[0]), round3(o.from[1]), round3(o.from[2])] },
    components: { spline: { points: [{ at: [0, 0, 0] }, { at: [round3(d[0]), round3(d[1]), round3(d[2])] }], width: round3(o.guide.widthM), flow: { speed: round3(o.guide.speed), falloff: round3(o.guide.falloffM) } } },
  };
}
