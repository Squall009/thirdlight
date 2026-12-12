/**
 * The column stroke command, `editLayer` v1: one brush drag over a 2D
 * layer's own grids (its channels or its mask), never over voxels. Like a
 * voxel stroke it is plain JSON rebuilt field by field
 * ({@link canonicalEditLayer}: unknown fields, ops and versions refused), one
 * command at the brush's release.
 *
 * `{ v: 1, world, layer, op, dabs, radius, rim, strength?, material?, biome?, target? }`
 *
 * - `dabs`: dab centres, x z flat, in cells of the world grid (continuous: a
 *   column (x, z) spans [x, x + 1)). A column's coverage is the most any dab
 *   gives it: whole within `radius − rim` of a centre, falling to none at
 *   `radius`.
 * - `raise` / `lower` add to (take from) the height layer's delta: `strength`
 *   height steps (the surface fields' unit, layer-format.ts) at a whole
 *   coverage.
 * - `smooth` adds the delta that smooths the composite under the layer as it
 *   is at the stroke; `flatten` moves the layer's target toward `target`
 *   (height steps) and its weight toward whole. Both by `strength` (0 … 1,
 *   absent 1).
 * - `paint` writes `material` into a paint layer at `strength` (0 … 1, absent
 *   1) of the whole weight; `erase` takes weight away by `strength`.
 * - `maskPaint` / `maskErase` raise (lower) a 2D layer's mask by `strength`.
 * - `biome` writes `biome` (an id of the biome layer's table, ≥ 1).
 *
 * Which kind of layer each op edits, and that the layer is a manual one (or
 * the biome layer's map), is the command layer's to check with the world's
 * stack; the format refuses only what no layer could take.
 */
import { WORLD_CELL_MAX_XZ, WORLD_CELL_MIN_XZ } from '../coords';
import { EditCommandError } from '../edit-command';
import { MATERIAL_ID_MAX } from '../record';
import { VOXEL_WORLD_NAME_RE } from '../region-file';
import { LAYER_ID_MAX } from './layer-format';

/** The column stroke format this build writes and reads. */
export const EDIT_LAYER_VERSION = 1;

export const EDIT_LAYER_OPS = Object.freeze(['raise', 'lower', 'smooth', 'flatten', 'paint', 'erase', 'maskPaint', 'maskErase', 'biome'] as const);
export type EditLayerOp = (typeof EDIT_LAYER_OPS)[number];

/** The largest raise or lower of one stroke, in height steps (a height layer's delta is an i16). */
export const EDIT_LAYER_STEP_MAX = 0x7fff;
/** The largest biome id (a biome grid's sample is a u16; 0 is none). */
export const BIOME_ID_MAX = 0xffff;

/** Which layer kinds an op edits, and whether it writes the layer's mask instead of its channels. */
export const EDIT_LAYER_OP_TARGET: Readonly<Record<EditLayerOp, { readonly kinds: readonly ('height' | 'paint' | 'heightmap' | 'biome')[]; readonly mask: boolean }>> = Object.freeze({
  raise: { kinds: ['height'], mask: false },
  lower: { kinds: ['height'], mask: false },
  smooth: { kinds: ['height'], mask: false },
  flatten: { kinds: ['height'], mask: false },
  paint: { kinds: ['paint'], mask: false },
  erase: { kinds: ['paint'], mask: false },
  maskPaint: { kinds: ['height', 'paint', 'heightmap', 'biome'], mask: true },
  maskErase: { kinds: ['height', 'paint', 'heightmap', 'biome'], mask: true },
  biome: { kinds: ['biome'], mask: false },
});

export interface EditLayerCommand {
  readonly v: 1;
  readonly world: string;
  readonly layer: number;
  readonly op: EditLayerOp;
  /** Dab centres, x z flat, in cells (at least one dab). */
  readonly dabs: readonly number[];
  readonly radius: number;
  readonly rim: number;
  /** Height steps for `raise` / `lower`; a share (0 … 1, absent 1) for the others that take one. */
  readonly strength?: number;
  readonly material?: number;
  readonly biome?: number;
  /** `flatten`: the height in height steps. */
  readonly target?: number;
}

type Json = Record<string, unknown>;

function finite(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new EditCommandError(path, 'expected a finite number');
  return v === 0 ? 0 : v;
}

function whole(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new EditCommandError(path, `expected an integer in [${min}, ${max}]`);
  return v;
}

/** The fields each op takes beside the common ones, and whether its `strength` is a share (absent 1) or steps (required). */
const OP_FIELDS: Readonly<Record<EditLayerOp, { readonly fields: readonly string[]; readonly strength: 'share' | 'steps' | null }>> = {
  raise: { fields: ['strength'], strength: 'steps' },
  lower: { fields: ['strength'], strength: 'steps' },
  smooth: { fields: ['strength'], strength: 'share' },
  flatten: { fields: ['strength', 'target'], strength: 'share' },
  paint: { fields: ['strength', 'material'], strength: 'share' },
  erase: { fields: ['strength'], strength: 'share' },
  maskPaint: { fields: ['strength'], strength: 'share' },
  maskErase: { fields: ['strength'], strength: 'share' },
  biome: { fields: ['biome'], strength: null },
};

const COMMON = ['v', 'world', 'layer', 'op', 'dabs', 'radius', 'rim'];

/** The command rebuilt field by field, or {@link EditCommandError} naming the field. */
export function canonicalEditLayer(input: unknown): EditLayerCommand {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new EditCommandError('', 'expected an object');
  const o = input as Json;
  if (o.v !== EDIT_LAYER_VERSION) throw new EditCommandError('/v', `unknown column stroke version ${String(o.v)}`);
  if (typeof o.op !== 'string' || !(EDIT_LAYER_OPS as readonly string[]).includes(o.op)) throw new EditCommandError('/op', `expected one of ${EDIT_LAYER_OPS.join(', ')}`);
  const op = o.op as EditLayerOp;
  const spec = OP_FIELDS[op];
  for (const k of Object.keys(o)) if (!COMMON.includes(k) && !spec.fields.includes(k)) throw new EditCommandError(`/${k}`, `unknown field (a ${op} takes ${spec.fields.join(', ') || 'none'})`);
  if (typeof o.world !== 'string' || !VOXEL_WORLD_NAME_RE.test(o.world)) throw new EditCommandError('/world', 'expected a voxel world name');
  const layer = whole(o.layer, '/layer', 0, LAYER_ID_MAX);
  if (!Array.isArray(o.dabs) || o.dabs.length === 0 || o.dabs.length % 2 !== 0) throw new EditCommandError('/dabs', 'expected x z pairs, at least one');
  const dabs = o.dabs.map((d, i) => {
    const n = finite(d, `/dabs/${i}`);
    if (n < WORLD_CELL_MIN_XZ || n > WORLD_CELL_MAX_XZ + 1) throw new EditCommandError(`/dabs/${i}`, 'a dab outside the world');
    return n;
  });
  const radius = finite(o.radius, '/radius');
  if (radius <= 0) throw new EditCommandError('/radius', 'a radius is > 0 cells');
  const rim = finite(o.rim, '/rim');
  if (rim < 0 || rim > radius) throw new EditCommandError('/rim', 'a rim is 0 … the radius');
  let strength: number | undefined;
  if (spec.strength === 'steps') strength = whole(o.strength, '/strength', 1, EDIT_LAYER_STEP_MAX);
  else if (spec.strength === 'share' && o.strength !== undefined) {
    const s = finite(o.strength, '/strength');
    if (s < 0 || s > 1) throw new EditCommandError('/strength', 'a strength is 0 … 1');
    // A whole strength is left out, so one stroke has one payload.
    if (s !== 1) strength = s;
  }
  const material = op === 'paint' ? whole(o.material, '/material', 1, MATERIAL_ID_MAX) : undefined;
  const biome = op === 'biome' ? whole(o.biome, '/biome', 1, BIOME_ID_MAX) : undefined;
  const target = op === 'flatten' ? whole(o.target, '/target', -0x80000000, 0x7fffffff) : undefined;
  return { v: EDIT_LAYER_VERSION, world: o.world, layer, op, dabs, radius, rim, ...(strength !== undefined ? { strength } : {}), ...(material !== undefined ? { material } : {}), ...(biome !== undefined ? { biome } : {}), ...(target !== undefined ? { target } : {}) };
}
