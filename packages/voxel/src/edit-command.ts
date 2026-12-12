/**
 * Voxel edit commands, stroke command format v9: one command is one stroke (a brush
 * drag, a box fill, a stamp, a flood to a level, a box of cells copied, or a runtime
 * set/dig of a few cells), so undo,
 * MCP, the editor and game sessions edit at a useful granularity and history
 * stays small.
 *
 * A command is plain JSON, rebuilt field by field by
 * {@link canonicalEditCommand} (unknown fields and versions refused), so it
 * can ride the existing command pipeline as an op's args. Its application
 * (edit-apply.ts) is deterministic: the same command on the same voxels gives
 * the same voxels in any JavaScript engine. For that, a command carries every
 * number it needs already resolved (a stamp's yaw as its cosine and sine, not
 * an angle), and application uses only +, −, ×, ÷, square root, floor and
 * round, which IEEE-754 defines exactly; no sin/cos/pow at apply time.
 *
 * Version 3 adds to version 2 and changes nothing of it: the `flood` kind,
 * the brush modes `smooth` and `flatten`, the gas brush modes `gas` and
 * `degas` with their `density`, and a `paint` whose voxel names no role. A
 * version 2 command is read as before and stays version 2.
 *
 * Version 4 adds to version 3 and changes nothing of it: the `copy` kind (a
 * box of cells copied, or moved, to another place of the same grid, turned
 * by quarter turns and mirrored). Versions 2 and 3 are read as before and
 * stay what they are.
 *
 * Version 5 adds to version 4 and changes nothing of it: a stroke's
 * `waterTable` (true: made with the world's water-table preview on, so
 * ground it opens below the table's level fills from it; absent: it does
 * not). Only strokes that can open ground carry it (brush, fill, stamp, dig,
 * copy). Versions 2–4 are read as before and stay what they are.
 *
 * Version 6 adds to version 5 and changes nothing of it: a `smooth` or
 * `flatten` brush's `strength` (0 … 1, absent: 1, today's stroke), the share
 * of the way to its target a column (or a gas cell) moves. A strength of 1
 * is left out of the canonical form, so such a stroke is the stroke it was.
 * Versions 2–5 are read as before and stay what they are.
 *
 * Version 7 adds to version 6 and changes nothing of it: its `paint` (a
 * brush, fill or stamp) leaves liquid and gas cells as they are, and may
 * name `only`, the materials whose cells it paints (a liquid or a gas among
 * them is then painted too). Versions 2–6 are read as before and stay what
 * they are.
 *
 * Version 8 adds to version 7 and changes nothing of it: a stroke's
 * `layer`, the id of the world's layer it lands on (absent: the world's
 * edit layer). Only the world grid's strokes name one (a structure grid is
 * not a layer). Versions 2–7 are read as before and stay what they are.
 *
 * Version 9 adds to version 8 and changes nothing of it: a fill's `mask`
 * (edit-mask.ts), the columns of its box it writes, as run lengths or a
 * polygon in metres (a 1-bit raster between the box's two heights). A fill
 * without one writes its whole box as before. Versions 2–8 are read as
 * before and stay what they are.
 *
 * Positions are in cells of the command's grid (the world grid, or a
 * structure's own grid), continuous: cell (x, y, z) spans [x, x + 1) on each
 * axis, so its centre is x + 0.5.
 */
import { cellInWorld } from './coords';
import { heldWetness, MATERIAL_ID_MAX, SHAPE_FULL, VOXEL_ROLE_COUNT, WETNESS_MAX } from './record';
import { VOXEL_GRID_ID_MAX, WORLD_GRID_ID } from './region-file';
import { LAYER_ID_MAX } from './layers/layer-format';
import { isGasRole, isMediumRole } from './role-traits';
import { canonicalFillMask, FillMaskError, maskColumns, type FillMask } from './edit-mask';

/** The edit command format this build writes. */
export const VOXEL_EDIT_VERSION = 9;

/** The edit command versions this build reads: each is read as it was written. */
export const VOXEL_EDIT_VERSIONS: readonly number[] = Object.freeze([2, 3, 4, 5, 6, 7, 8, 9]);

/** A version this build reads. */
export type EditVersion = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/**
 * What a stroke does to the cells it covers:
 * - `place` writes its voxel whatever was there;
 * - `add` writes only into air or liquid (and, when smooth, grows a cell of
 *   its own material), never replacing other solid voxels;
 * - `dig` removes (when smooth, lowers the density, emptying a cell to air);
 * - `paint` changes material, role and wetness of non-air cells and keeps
 *   their shape; when its voxel names no role, each cell keeps its own.
 *   From version 7 it leaves liquid and gas cells, and with `only` paints
 *   just the cells of the materials named.
 */
export type EditMode = 'place' | 'add' | 'dig' | 'paint';
export const EDIT_MODES: readonly EditMode[] = Object.freeze(['place', 'add', 'dig', 'paint']);

/**
 * What only a brush does: it moves what is there instead of writing a voxel.
 * - `smooth` relaxes the ground's surface under the brush (no voxel), or the
 *   density of the gas its voxel names;
 * - `flatten` moves the ground's surface toward the plane at `height`.
 */
export type SurfaceMode = 'smooth' | 'flatten';
export const SURFACE_MODES: readonly SurfaceMode[] = Object.freeze(['smooth', 'flatten']);

/**
 * The gas brush: it writes or takes out a gas in open cells and leaves
 * every other cell (ground, built cells, openings, liquids) as it is.
 * - `gas` writes its voxel's gas into air and into cells of that same gas,
 *   each at `density` × its coverage, never lowering a denser cell; a cell
 *   of another gas is left;
 * - `degas` lowers every gas cell's density, whatever its material, by
 *   `density` × its coverage, a cell lowered to none becoming air.
 * The coverage is the soft rim's when `smooth`, else 1 inside the brush.
 */
export type GasMode = 'gas' | 'degas';
export const GAS_MODES: readonly GasMode[] = Object.freeze(['gas', 'degas']);

/** A brush's mode. */
export type BrushMode = EditMode | SurfaceMode | GasMode;
export const BRUSH_MODES: readonly BrushMode[] = Object.freeze([...EDIT_MODES, ...SURFACE_MODES, ...GAS_MODES]);

/** The voxel a stroke writes: its shape comes from the stroke (full, or its coverage when smooth). */
export interface EditVoxel {
  readonly material: number;
  /** Left out only by a `paint`: each cell keeps its role. */
  readonly role?: number;
  readonly wetness: number;
}

/** What a flood writes: a medium's material and role, or air (both 0), which drains. */
export interface FloodValue {
  readonly material: number;
  readonly role: number;
}

/** A voxel written exactly, shape included (runtime set). */
export interface SetVoxel extends EditVoxel {
  readonly shape: number;
}

/**
 * Brush shapes; `size` is half extents in cells on x, y, z. A sphere's are
 * all its radius and a cylinder's x and z its radius: the canonical form
 * fills them in from size[0] (and size[1]), so one stroke has one payload.
 */
export type BrushShape = 'sphere' | 'box' | 'cylinder';
export const BRUSH_SHAPES: readonly BrushShape[] = Object.freeze(['sphere', 'box', 'cylinder']);

interface EditBase {
  readonly v: EditVersion;
  /** The grid edited: 0 the world grid, else a structure's own grid. */
  readonly grid: number;
  /** Version 5, a stroke that opens ground: made with the water table's preview on (absent: off). */
  readonly waterTable?: true;
  /** Version 8, the world grid only: the id of the layer the stroke lands on (absent: the world's edit layer). */
  readonly layer?: number;
}

/** The most materials a paint's `only` names. */
export const PAINT_ONLY_MAX = 64;

/** Version 7, a `paint` only (brush, fill or stamp): the materials whose cells it paints, ascending, each once. */
interface PaintOnly {
  readonly only?: readonly number[];
}

/** A brush stroke: one shape dragged through dab centres; a cell's coverage is the most any dab gives it. */
export interface BrushEdit extends EditBase, PaintOnly {
  readonly kind: 'brush';
  readonly shape: BrushShape;
  readonly size: readonly [number, number, number];
  /** Dab centres, x y z flat, in cells (at least one dab). */
  readonly points: readonly number[];
  readonly mode: BrushMode;
  /** Absent for `dig`, `degas`, `flatten` and a `smooth` of the ground; a `smooth` or a `gas` names the gas. */
  readonly voxel?: EditVoxel;
  /**
   * A soft rim: partial density there for `add` and `dig` (projected
   * materials) and for `gas` and `degas`; for `smooth` and `flatten` the
   * stroke's weight falls with the coverage instead of ending at half of it.
   */
  readonly smooth: boolean;
  /** `flatten` only: the plane's height in cells. */
  readonly height?: number;
  /** Version 6, `smooth` and `flatten` only (0 … 1; absent: 1): the share of the way to its target a column moves where the brush's weight is whole. */
  readonly strength?: number;
  /** `gas` and `degas` only (1 … 15): the density written, or taken out, where the brush covers a whole cell. */
  readonly density?: number;
}

/** A box of whole cells, both corners inclusive. */
export interface FillEdit extends EditBase, PaintOnly {
  readonly kind: 'fill';
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly mode: EditMode;
  readonly voxel?: EditVoxel;
  /** Version 9: the columns of the box it writes (absent: every column). */
  readonly mask?: FillMask;
}

/**
 * A voxelized mesh placed with a transform: world = origin + scale × yaw(local),
 * yaw about the vertical axis given as [cos, sin] (resolved by the tool).
 * `stamp.hash` names the exact shape (stampShapeHash), so a changed stamp
 * asset is refused rather than silently giving different voxels.
 */
export interface StampEdit extends EditBase, PaintOnly {
  readonly kind: 'stamp';
  readonly stamp: { readonly id: string; readonly hash: string };
  readonly origin: readonly [number, number, number];
  readonly yaw: readonly [number, number];
  readonly scale: number;
  readonly mode: EditMode;
  readonly voxel?: EditVoxel;
  readonly smooth: boolean;
}

/** Cells set exactly (the runtime's set: one command per gameplay action). */
export interface SetEdit extends EditBase {
  readonly kind: 'set';
  /** Cells, x y z flat, integers. */
  readonly cells: readonly number[];
  readonly voxel: SetVoxel;
}

/** Cells emptied (the runtime's dig). */
export interface DigEdit extends EditBase {
  readonly kind: 'dig';
  readonly cells: readonly number[];
}

/**
 * A medium filled to a level from a seed, through the open cells joined to
 * it (the level fill, water/level-fill.ts): refused, naming where it leaks,
 * when it would pass its reach or the world's edge. Air as the value drains
 * the media it reaches instead.
 */
export interface FloodEdit extends EditBase {
  readonly v: 3 | 4 | 5 | 6 | 7 | 8 | 9;
  readonly kind: 'flood';
  /** The cell the fill starts from (above the level: from the level's row in its column). */
  readonly seed: readonly [number, number, number];
  /** The surface's height in cells: a cell fills while its bottom lies below it. */
  readonly level: number;
  readonly value: FloodValue;
  /** How far the fill may spread, in cells: between column centres from the seed's column, and in rows under the cell it starts from. */
  readonly reach: number;
  /** A gas only: the metres under the level over which its density falls from full to none at the level. */
  readonly fade?: number;
}

/** A quarter turn count about the vertical (0 … 3), counter-clockwise seen from above. */
export type CopyTurn = 0 | 1 | 2 | 3;

/**
 * A box of cells copied to another place of the same grid (edit-copy.ts):
 * every source cell is read before the first write, so boxes that overlap
 * are exact. The box is turned by `turn` quarter turns about the vertical,
 * then mirrored across its own middle (`mirror`), by index arithmetic; `to`
 * is the cell the turned box's min corner lands on. `move` leaves the
 * source cells air (those the copy does not write over); `skipAir` writes
 * nothing where the source holds air. Defaults (turn 0, no mirror, false)
 * are left out of the canonical form, so one copy has one payload.
 */
export interface CopyEdit extends EditBase {
  readonly v: 4 | 5 | 6 | 7 | 8 | 9;
  readonly kind: 'copy';
  /** The source cells, both corners inclusive. */
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly turn?: 1 | 2 | 3;
  readonly mirror?: 'x' | 'z';
  readonly move?: true;
  readonly skipAir?: true;
}

export type VoxelEditCommand = BrushEdit | FillEdit | StampEdit | SetEdit | DigEdit | FloodEdit | CopyEdit;

/** A command the format refuses: `path` names the field (JSON pointer). */
export class EditCommandError extends Error {
  override readonly name = 'EditCommandError';
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
  }
}

type Json = Record<string, unknown>;

function obj(v: unknown, path: string): Json {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new EditCommandError(path, 'expected an object');
  return v as Json;
}

function only(o: Json, path: string, keys: readonly string[]): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new EditCommandError(`${path}/${k}`, 'unknown field');
}

function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new EditCommandError(path, `expected an integer in [${min}, ${max}]`);
  return v;
}

function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new EditCommandError(path, 'expected a finite number');
  // −0 and 0 must not give two payloads for one stroke.
  return v === 0 ? 0 : v;
}

function triple(v: unknown, path: string, each: (x: unknown, p: string) => number): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) throw new EditCommandError(path, 'expected [x, y, z]');
  return [each(v[0], `${path}/0`), each(v[1], `${path}/1`), each(v[2], `${path}/2`)];
}

function oneOf<T extends string>(v: unknown, path: string, options: readonly T[]): T {
  if (typeof v !== 'string' || !options.includes(v as T)) throw new EditCommandError(path, `expected one of ${options.join(', ')}`);
  return v as T;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') throw new EditCommandError(path, 'expected true or false');
  return v;
}

function editVoxel(v: unknown, path: string, keepsRole: boolean): EditVoxel {
  const o = obj(v, path);
  only(o, path, ['material', 'role', 'wetness']);
  const material = int(o.material, `${path}/material`, 1, MATERIAL_ID_MAX);
  // Each cell keeps its role: the wetness is held to what each cell's role holds when it is written.
  if (keepsRole && o.role === undefined) return { material, wetness: int(o.wetness, `${path}/wetness`, 0, WETNESS_MAX) };
  const role = int(o.role, `${path}/role`, 0, VOXEL_ROLE_COUNT - 1);
  // A role that holds no wetness (a gas) is written dry: the command names 0.
  return { material, role, wetness: int(o.wetness, `${path}/wetness`, 0, heldWetness(role, WETNESS_MAX)) };
}

function floodValue(v: unknown, path: string): FloodValue {
  const o = obj(v, path);
  only(o, path, ['material', 'role']);
  const material = int(o.material, `${path}/material`, 0, MATERIAL_ID_MAX);
  // Air is one value, so two payloads never mean the same drain.
  if (material === 0) return { material: 0, role: int(o.role, `${path}/role`, 0, 0) };
  const role = int(o.role, `${path}/role`, 0, VOXEL_ROLE_COUNT - 1);
  if (!isMediumRole(role)) throw new EditCommandError(`${path}/role`, 'a flood writes a medium (a liquid or a gas), or air to drain');
  return { material, role };
}

function setVoxel(v: unknown, path: string): SetVoxel {
  const o = obj(v, path);
  only(o, path, ['material', 'role', 'shape', 'wetness']);
  const material = int(o.material, `${path}/material`, 0, MATERIAL_ID_MAX);
  // Air is one value, so two payloads never mean the same cells.
  if (material === 0) return { material: 0, role: int(o.role, `${path}/role`, 0, 0), shape: int(o.shape, `${path}/shape`, 0, 0), wetness: int(o.wetness, `${path}/wetness`, 0, 0) };
  const role = int(o.role, `${path}/role`, 0, VOXEL_ROLE_COUNT - 1);
  return {
    material,
    role,
    shape: int(o.shape, `${path}/shape`, 1, SHAPE_FULL),
    wetness: int(o.wetness, `${path}/wetness`, 0, heldWetness(role, WETNESS_MAX)),
  };
}

function modeVoxel(o: Json, path: string, v: EditVersion): { mode: EditMode; voxel?: EditVoxel } {
  const mode = oneOf(o.mode, `${path}/mode`, EDIT_MODES);
  if (mode === 'dig') {
    if (o.voxel !== undefined) throw new EditCommandError(`${path}/voxel`, 'a dig writes no voxel');
    return { mode };
  }
  return { mode, voxel: editVoxel(o.voxel, `${path}/voxel`, v >= 3 && mode === 'paint') };
}

/** A brush's mode with what it writes: the four voxel modes, or from version 3 a surface or a gas mode. */
function brushMode(o: Json, v: EditVersion): { mode: BrushMode; voxel?: EditVoxel; height?: number; density?: number } {
  // A version 2 command names one of its own four modes, and is refused as it always was.
  if (v < 3) return modeVoxel(o, '', v);
  const mode = oneOf(o.mode, '/mode', BRUSH_MODES);
  if (mode === 'gas' || mode === 'degas') {
    if (o.height !== undefined) throw new EditCommandError('/height', 'only a flatten names a height');
    if (o.density === undefined) throw new EditCommandError('/density', `a ${mode} names its density (1 … ${SHAPE_FULL})`);
    const density = int(o.density, '/density', 1, SHAPE_FULL);
    if (mode === 'degas') {
      if (o.voxel !== undefined) throw new EditCommandError('/voxel', 'a degas writes no voxel: it lowers every gas under the brush');
      return { mode, density };
    }
    const voxel = editVoxel(o.voxel, '/voxel', false);
    if (!isGasRole(voxel.role!)) throw new EditCommandError('/voxel/role', 'a gas brush writes a gas: name a voxel whose role is a gas');
    return { mode, voxel, density };
  }
  if (o.density !== undefined) throw new EditCommandError('/density', 'only a gas or a degas names a density');
  if (mode !== 'smooth' && mode !== 'flatten') {
    if (o.height !== undefined) throw new EditCommandError('/height', 'only a flatten names a height');
    return modeVoxel(o, '', v);
  }
  if (mode === 'flatten') {
    if (o.voxel !== undefined) throw new EditCommandError('/voxel', 'a flatten writes no voxel: new ground takes the material of the ground under it');
    return { mode: 'flatten', height: num(o.height, '/height') };
  }
  if (o.height !== undefined) throw new EditCommandError('/height', 'only a flatten names a height');
  if (o.voxel === undefined) return { mode: 'smooth' };
  const voxel = editVoxel(o.voxel, '/voxel', false);
  if (!isGasRole(voxel.role!)) throw new EditCommandError('/voxel/role', 'a smooth with a voxel relaxes a gas: name a gas, or no voxel to smooth the ground');
  return { mode: 'smooth', voxel };
}

/**
 * A cell list in its canonical order: sorted by x, then z, then y (the
 * order chunk keys and cells inside a chunk use), each cell once. A set or
 * dig changes the same cells whatever order or repeats it was sent with,
 * so one stroke has one payload.
 */
function cellList(v: unknown, path: string): number[] {
  if (!Array.isArray(v) || v.length === 0 || v.length % 3 !== 0) throw new EditCommandError(path, 'expected x y z triples, at least one');
  const cells: [number, number, number][] = [];
  for (let i = 0; i < v.length; i += 3) {
    const x = int(v[i], `${path}/${i}`, -0x8000, 0x7fff);
    const y = int(v[i + 1], `${path}/${i + 1}`, -0x2000, 0x1fff);
    const z = int(v[i + 2], `${path}/${i + 2}`, -0x8000, 0x7fff);
    if (!cellInWorld(x, y, z)) throw new EditCommandError(`${path}/${i}`, 'cell outside the world');
    cells.push([x, y, z]);
  }
  cells.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
  const out: number[] = [];
  for (let k = 0; k < cells.length; k++) {
    const c = cells[k]!;
    const p = cells[k - 1];
    if (p !== undefined && p[0] === c[0] && p[1] === c[1] && p[2] === c[2]) continue;
    out.push(c[0], c[1], c[2]);
  }
  return out;
}

/** A copy's fields rebuilt (version 4): the source box, where it lands (inside the world), and its options. */
function copyEdit(o: Json, grid: number, v: 4 | 5 | 6 | 7 | 8 | 9): CopyEdit {
  only(o, '', ['v', 'grid', 'kind', 'min', 'max', 'to', 'turn', 'mirror', 'move', 'skipAir']);
  const min = triple(o.min, '/min', (x, p) => int(x, p, -0x8000, 0x7fff));
  const max = triple(o.max, '/max', (x, p) => int(x, p, -0x8000, 0x7fff));
  if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) throw new EditCommandError('/max', 'max below min');
  if (!cellInWorld(...min) || !cellInWorld(...max)) throw new EditCommandError('/min', 'box outside the world');
  const to = triple(o.to, '/to', (x, p) => int(x, p, -0x8000, 0x7fff));
  const turn = o.turn === undefined ? 0 : int(o.turn, '/turn', 0, 3);
  const mirror = o.mirror === undefined ? undefined : oneOf(o.mirror, '/mirror', ['x', 'z'] as const);
  const move = o.move === undefined ? false : bool(o.move, '/move');
  const skipAir = o.skipAir === undefined ? false : bool(o.skipAir, '/skipAir');
  // A turn by an odd count swaps the box's x and z extents.
  const ex = max[0] - min[0];
  const ez = max[2] - min[2];
  const [dx, dz] = turn % 2 === 1 ? [ez, ex] : [ex, ez];
  if (!cellInWorld(...to) || !cellInWorld(to[0] + dx, to[1] + max[1] - min[1], to[2] + dz)) throw new EditCommandError('/to', 'the copy lands outside the world');
  return { v, grid, kind: 'copy', min, max, to, ...(turn !== 0 ? { turn: turn as 1 | 2 | 3 } : {}), ...(mirror !== undefined ? { mirror } : {}), ...(move ? { move: true as const } : {}), ...(skipAir ? { skipAir: true as const } : {}) };
}

const BRUSH_FIELDS_2 = ['v', 'grid', 'kind', 'shape', 'size', 'points', 'mode', 'voxel', 'smooth'];
const BRUSH_FIELDS_3 = [...BRUSH_FIELDS_2, 'height', 'density'];
const BRUSH_FIELDS_6 = [...BRUSH_FIELDS_3, 'strength'];
const BRUSH_FIELDS_7 = [...BRUSH_FIELDS_6, 'only'];

/** A paint's `only` (version 7; read only there): material ids, sorted and each once, so one stroke has one payload. */
function paintOnly(given: unknown, mode: BrushMode, v: EditVersion): { only?: number[] } {
  if (given === undefined) return {};
  if (v < 7) throw new EditCommandError('/only', 'unknown field');
  if (mode !== 'paint') throw new EditCommandError('/only', 'only a paint names the materials it paints');
  if (!Array.isArray(given) || given.length === 0 || given.length > PAINT_ONLY_MAX) throw new EditCommandError('/only', `expected 1 … ${PAINT_ONLY_MAX} material ids`);
  const ids = given.map((m, i) => int(m, `/only/${i}`, 1, MATERIAL_ID_MAX));
  return { only: [...new Set(ids)].sort((a, b) => a - b) };
}

/** A fill's mask (version 9; the field is refused as unknown before): its canonical form, or nothing. */
function fillMask(given: unknown, min: readonly number[], max: readonly number[]): { mask?: FillMask } {
  if (given === undefined) return {};
  const { width, depth } = maskColumns(min, max);
  try {
    return { mask: canonicalFillMask(given, width, depth) };
  } catch (e) {
    if (e instanceof FillMaskError) throw new EditCommandError(`/mask${e.path}`, e.message);
    throw e;
  }
}

/** A smooth's or a flatten's strength (version 6; read only there): 0 … 1, absent 1. */
function brushStrength(given: unknown, mode: BrushMode): number {
  if (given === undefined) return 1;
  if (mode !== 'smooth' && mode !== 'flatten') throw new EditCommandError('/strength', 'only a smooth or a flatten has a strength');
  const s = num(given, '/strength');
  if (s < 0 || s > 1) throw new EditCommandError('/strength', 'a strength is 0 … 1');
  return s;
}

/** Stamp yaw: cos² + sin² must be 1 within this (a resolved rotation, not a scale). */
const YAW_TOLERANCE = 1e-9;

/**
 * The command rebuilt field by field, or {@link EditCommandError}. Bounds
 * outside the world are refused here (stamps once their shape is known, in
 * edit-apply.ts).
 */
export function canonicalEditCommand(input: unknown): VoxelEditCommand {
  const given = obj(input, '');
  if (!VOXEL_EDIT_VERSIONS.includes(given.v as number)) throw new EditCommandError('/v', `unknown edit command version ${String(given.v)}`);
  const v = given.v as EditVersion;
  // The water table's preview (version 5) and the layer (version 8) lie beside every kind's own fields: read them, then the rest as before.
  const { waterTable: preview, layer: named, ...rest } = given;
  const o = v >= 8 ? rest : v >= 5 ? { ...rest, ...(named !== undefined ? { layer: named } : {}) } : given;
  const waterTable = v >= 5 && preview !== undefined ? bool(preview, '/waterTable') : false;
  const grid = int(o.grid, '/grid', 0, VOXEL_GRID_ID_MAX);
  const layer = v >= 8 && named !== undefined ? int(named, '/layer', 0, LAYER_ID_MAX) : undefined;
  if (layer !== undefined && grid !== WORLD_GRID_ID) throw new EditCommandError('/layer', "a structure grid's stroke names no layer: only the world grid is a layer stack");
  const kind = oneOf(o.kind, '/kind', v >= 4 ? (['brush', 'fill', 'stamp', 'set', 'dig', 'flood', 'copy'] as const) : v >= 3 ? (['brush', 'fill', 'stamp', 'set', 'dig', 'flood'] as const) : (['brush', 'fill', 'stamp', 'set', 'dig'] as const));
  let cmd: VoxelEditCommand;
  switch (kind) {
    case 'brush': {
      only(o, '', v >= 7 ? BRUSH_FIELDS_7 : v >= 6 ? BRUSH_FIELDS_6 : v >= 3 ? BRUSH_FIELDS_3 : BRUSH_FIELDS_2);
      const shape = oneOf(o.shape, '/shape', BRUSH_SHAPES);
      const given = triple(o.size, '/size', (x, p) => {
        const n = num(x, p);
        if (n < 0) throw new EditCommandError(p, 'a size is ≥ 0');
        return n;
      });
      const size: [number, number, number] = shape === 'sphere' ? [given[0], given[0], given[0]] : shape === 'cylinder' ? [given[0], given[1], given[0]] : given;
      if (!Array.isArray(o.points) || o.points.length === 0 || o.points.length % 3 !== 0) throw new EditCommandError('/points', 'expected x y z triples, at least one');
      const points = o.points.map((p, i) => num(p, `/points/${i}`));
      const mv = brushMode(o, v);
      const strength = brushStrength(o.strength, mv.mode);
      cmd = { v, grid, kind, shape, size, points, mode: mv.mode, ...(mv.voxel !== undefined ? { voxel: mv.voxel } : {}), smooth: bool(o.smooth, '/smooth'), ...(mv.height !== undefined ? { height: mv.height } : {}), ...(mv.density !== undefined ? { density: mv.density } : {}), ...(strength !== 1 ? { strength } : {}), ...paintOnly(o.only, mv.mode, v) };
      break;
    }
    case 'fill': {
      only(o, '', v >= 9 ? ['v', 'grid', 'kind', 'min', 'max', 'mode', 'voxel', 'only', 'mask'] : ['v', 'grid', 'kind', 'min', 'max', 'mode', 'voxel', 'only']);
      const min = triple(o.min, '/min', (x, p) => int(x, p, -0x8000, 0x7fff));
      const max = triple(o.max, '/max', (x, p) => int(x, p, -0x8000, 0x7fff));
      if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) throw new EditCommandError('/max', 'max below min');
      if (!cellInWorld(...min) || !cellInWorld(...max)) throw new EditCommandError('/min', 'box outside the world');
      const mv = modeVoxel(o, '', v);
      cmd = { v, grid, kind, min, max, ...mv, ...paintOnly(o.only, mv.mode, v), ...fillMask(o.mask, min, max) };
      break;
    }
    case 'stamp': {
      only(o, '', ['v', 'grid', 'kind', 'stamp', 'origin', 'yaw', 'scale', 'mode', 'voxel', 'smooth', 'only']);
      const s = obj(o.stamp, '/stamp');
      only(s, '/stamp', ['id', 'hash']);
      if (typeof s.id !== 'string' || s.id.length === 0) throw new EditCommandError('/stamp/id', 'expected a stamp id');
      if (typeof s.hash !== 'string' || !/^[0-9a-f]{64}$/.test(s.hash)) throw new EditCommandError('/stamp/hash', 'expected the stamp shape hash (64 hex digits)');
      if (!Array.isArray(o.yaw) || o.yaw.length !== 2) throw new EditCommandError('/yaw', 'expected [cos, sin]');
      const yaw: [number, number] = [num(o.yaw[0], '/yaw/0'), num(o.yaw[1], '/yaw/1')];
      if (Math.abs(yaw[0] * yaw[0] + yaw[1] * yaw[1] - 1) > YAW_TOLERANCE) throw new EditCommandError('/yaw', 'cos² + sin² must be 1');
      const scale = num(o.scale, '/scale');
      if (scale <= 0) throw new EditCommandError('/scale', 'a scale is > 0');
      const mv = modeVoxel(o, '', v);
      cmd = { v, grid, kind, stamp: { id: s.id, hash: s.hash }, origin: triple(o.origin, '/origin', num), yaw, scale, ...mv, smooth: bool(o.smooth, '/smooth'), ...paintOnly(o.only, mv.mode, v) };
      break;
    }
    case 'set':
      only(o, '', ['v', 'grid', 'kind', 'cells', 'voxel']);
      cmd = { v, grid, kind, cells: cellList(o.cells, '/cells'), voxel: setVoxel(o.voxel, '/voxel') };
      break;
    case 'dig':
      only(o, '', ['v', 'grid', 'kind', 'cells']);
      cmd = { v, grid, kind, cells: cellList(o.cells, '/cells') };
      break;
    case 'flood': {
      only(o, '', ['v', 'grid', 'kind', 'seed', 'level', 'value', 'reach', 'fade']);
      const seed = triple(o.seed, '/seed', (x, p) => int(x, p, -0x8000, 0x7fff));
      if (!cellInWorld(...seed)) throw new EditCommandError('/seed', 'cell outside the world');
      const value = floodValue(o.value, '/value');
      const reach = num(o.reach, '/reach');
      if (reach < 0) throw new EditCommandError('/reach', 'a reach is ≥ 0');
      let fade: number | undefined;
      if (o.fade !== undefined) {
        if (!isGasRole(value.role)) throw new EditCommandError('/fade', 'only a gas fades');
        fade = num(o.fade, '/fade');
        if (fade <= 0) throw new EditCommandError('/fade', 'a fade is > 0 (leave it out for full density everywhere)');
      }
      cmd = { v: (v >= 4 ? v : 3) as 3 | 4 | 5 | 6 | 7 | 8 | 9, grid, kind, seed, level: num(o.level, '/level'), value, reach, ...(fade !== undefined ? { fade } : {}) };
      break;
    }
    case 'copy':
      cmd = copyEdit(o, grid, v >= 5 ? (v as 5 | 6 | 7 | 8 | 9) : 4);
      break;
  }
  if (waterTable) {
    if (cmd.kind === 'set' || cmd.kind === 'flood') throw new EditCommandError('/waterTable', `a ${cmd.kind} opens no ground: only a brush, fill, stamp, dig or copy is made with the water table's preview`);
    cmd = { ...cmd, waterTable: true };
  }
  if (layer !== undefined) cmd = { ...cmd, layer };
  if ((cmd.kind === 'brush' || cmd.kind === 'stamp') && cmd.smooth && cmd.mode !== 'add' && cmd.mode !== 'dig' && cmd.mode !== 'smooth' && cmd.mode !== 'flatten' && cmd.mode !== 'gas' && cmd.mode !== 'degas') throw new EditCommandError('/smooth', 'only add, dig, gas and degas strokes are smooth');
  return cmd;
}

/**
 * A command as a running game applies it (a script's `ctx.voxels`, an
 * export's host): canonical, and naming no layer. A game edits the voxels
 * it was shipped, over the compiled result; the layer stack is the
 * editor's and never ships, so a stroke naming a layer has nowhere to land.
 */
export function runtimeEditCommand(input: unknown): VoxelEditCommand {
  const cmd = canonicalEditCommand(input);
  if (cmd.layer !== undefined) throw new EditCommandError('/layer', 'a running game edits the voxels, never a layer: the layer stack is the editor\'s and does not ship');
  return cmd;
}
