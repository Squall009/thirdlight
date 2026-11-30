/**
 * The `spline` component: one generic curve through points, each with an
 * optional tangent, width and roll. What uses it reads the curve
 * (`spline-curve.ts`): scripts (`ctx.splines`, later camera rails and
 * movers), the terrain (a road or river carved, flattened and painted along
 * it, scatter kept clear of it), and the meshes and pieces made along it
 * (a road surface, a river's water, fences and walls).
 *
 * Points are offsets from the object's position, which is all that places
 * the curve (no rotation or scale), as a terrain and a block layer are
 * placed: what a spline carves and makes stays where the points say in the
 * world.
 *
 * Everything past the points is optional and absent means "not used": a
 * spline with only points changes nothing in the level.
 *
 * Pure.
 */
import type { ModelErrorV2 } from './errors';
import { MATERIAL_LAYER_MAX } from './material-layers';
import { ID_RE } from './validate';
import { validateDecalLayerMask } from './decals';
import { isPlainObject } from '@thirdlight/shared';
import { isDigest } from './content-helpers';
import { MATERIAL_ID_MAX, SPLINE_VOXEL_KINDS, type SplineVoxelKind } from '@thirdlight/voxel';

/** The bounds of one spline's values (per request: the 64 KiB command bounds a spline's points first). */
export const SPLINE_LIMITS = Object.freeze({
  minPoints: 2,
  maxPoints: 4096,
  /** Metres either way for a point or a tangent. */
  coordinate: 100_000,
  /** Metres across. */
  widthMax: 1000,
  /** Degrees either way the cross-section turns about the curve. */
  rollMax: 89,
  /** Metres of falloff, depth, offset and margin. */
  distanceMax: 1000,
  profilePoints: 64,
  pieces: 16,
});

/** A point without a width of its own, and a spline without `width`, is this wide (m): a lane and its verges. */
export const SPLINE_WIDTH_DEFAULT = 4;
/** Metres past the half width over which a carve, flatten or paint fades out. */
export const SPLINE_FALLOFF_DEFAULT = 4;
/** Metres past the half width kept clear of scatter. */
export const SPLINE_SCATTER_MARGIN_DEFAULT = 1;
/** Metres between the cross-sections of a spline's mesh (its finest level). */
export const SPLINE_MESH_STEP_DEFAULT = 1;
/** Metres a surface mesh sits above its points (above ground the spline flattened to them). */
export const SPLINE_SURFACE_OFFSET_DEFAULT = 0.05;
/** A river's flow along the spline (m/s) and how far its foam reaches in from each bank (m). */
export const SPLINE_WATER_FLOW_DEFAULT = 1;
export const SPLINE_WATER_FOAM_DEFAULT = 1.5;
/** A river's depth (metres) when its `voxels` section names no bed. */
export const SPLINE_RIVER_DEPTH_DEFAULT = 1;
/** The material slot a spline's mesh wears (`materials: {"spline": id}` or `{"*": id}`). */
export const SPLINE_MATERIAL_SLOT = 'spline';

/** How the ground follows a spline: both ways, only down, only up, or not at all (paint only). */
export const SPLINE_TERRAIN_SHAPES = ['flatten', 'carve', 'raise', 'none'] as const;
export type SplineTerrainShape = (typeof SPLINE_TERRAIN_SHAPES)[number];
export const SPLINE_MESH_KINDS = ['surface', 'water'] as const;
export type SplineMeshKind = (typeof SPLINE_MESH_KINDS)[number];

export interface SplinePoint {
  /** Metres from the object's position. */
  at: [number, number, number];
  /** The curve's direction and pull here (metres per segment, as a Hermite tangent; absent: from the neighbours, a smooth Catmull-Rom curve). */
  tangent?: [number, number, number];
  /** Metres across here (absent: the spline's `width`). */
  width?: number;
  /** Degrees the cross-section turns about the curve here, right side up (absent: 0, level). */
  roll?: number;
}

export interface SplineTerrainSettings {
  /** How heights follow the spline (absent: flatten). */
  shape?: SplineTerrainShape;
  /** Metres past the half width the change fades over (absent: {@link SPLINE_FALLOFF_DEFAULT}). */
  falloff?: number;
  /** Metres below the points the centre line is cut (a river's channel, shallowing to the edges; absent: 0). */
  depth?: number;
  /** Metres below the points the whole width lies (a road's bed under its surface mesh; absent: 0). */
  offset?: number;
  /** Paint a material layer along it, over the material rules and under hand paint. */
  paint?: { layer: number; strength?: number; width?: number; falloff?: number };
  /** Splines apply lowest first (absent: 0; equal ones by object id). */
  order?: number;
}

export interface SplineScatterSettings {
  /** Metres past the half width kept clear (absent: {@link SPLINE_SCATTER_MARGIN_DEFAULT}). */
  margin?: number;
  /** Only these scatter rules are kept clear (absent: every rule). */
  rules?: string[];
}

export interface SplineMeshSettings {
  /** surface: the profile swept along (a road, a path, a wall); water: a river's surface carrying its flow and banks (absent: surface). */
  kind?: SplineMeshKind;
  /** The cross-section, left to right: [across, up], across in half widths (−1 the left edge, 1 the right), up in metres (absent: a flat strip). */
  profile?: [number, number][];
  /** Metres above the points (absent: {@link SPLINE_SURFACE_OFFSET_DEFAULT} for a surface, 0 for water). */
  offset?: number;
  /** Metres along the curve one texture repeat covers (absent: the spline's width). */
  tiling?: number;
  /** Metres between cross-sections at the finest level (absent: {@link SPLINE_MESH_STEP_DEFAULT}). */
  step?: number;
  /** Colliders from the mesh (absent: true for a surface, false for water). */
  collision?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** water: m/s along the curve (absent: {@link SPLINE_WATER_FLOW_DEFAULT}). */
  flow?: number;
  /** water: metres in from each bank the foam reaches (absent: {@link SPLINE_WATER_FOAM_DEFAULT}). */
  foam?: number;
}

export interface SplinePieceSettings {
  /** The model repeated along the curve (a fence segment, a post, a wall section). */
  asset: { assetId: string; piece?: string };
  /** Metres between pieces along the curve. */
  spacing: number;
  /** Metres from the start of the curve to the first piece (absent: 0). */
  start?: number;
  /** [across, up] metres from the curve (absent: on it). */
  offset?: [number, number];
  /** Degrees each piece turns about up beyond facing along the curve (absent: 0). */
  yaw?: number;
  /** Pieces stand upright (absent: true); false: they lean with the curve's slope and roll. */
  upright?: boolean;
  /** Pieces carry their model's `_COL` colliders (absent: true). */
  collide?: boolean;
  castShadow?: boolean;
}

/**
 * What a spline writes into its scene's voxel world (the world its scene's `voxelWorld` object names): a road or a
 * path (its surface material across the width at the curve's height, its bed under it, its shoulders meeting the
 * ground, air cleared above) or a river (its liquid from the curve's height down its depth, its bed under it). The
 * backend writes the voxels and keeps what they replaced, so a changed spline gives the ground back and writes again
 * (one undo step); exports ship the voxels, never this section.
 */
export interface SplineVoxelSettings {
  kind: SplineVoxelKind;
  /** The surface's voxel material (a road, a path) or the liquid's (a river). */
  material: number;
  /** Under a road: its material and depth (metres); a river's bed material and its depth. */
  bed?: { material: number; depth: number };
  /** How the sides meet the ground: metres across, and metres up or down a metre across (1: 45°). */
  shoulder?: { width: number; slope: number };
  /** Metres of air cleared above (a road through a hill). */
  clear?: number;
}

export interface SplineComponent {
  points: SplinePoint[];
  /** The curve runs back from the last point to the first (absent: false). */
  closed?: boolean;
  /** Metres across where a point names none (absent: {@link SPLINE_WIDTH_DEFAULT}). */
  width?: number;
  /** Carve, flatten or raise the terrains it crosses, and paint them (absent: they are left as they are). */
  terrain?: SplineTerrainSettings;
  /** Keep the terrains' and block layers' scatter clear of it (absent: scatter is placed over it). */
  scatter?: SplineScatterSettings;
  /** A mesh along it (absent: none). */
  mesh?: SplineMeshSettings;
  /** Models repeated along it (absent: none). */
  pieces?: SplinePieceSettings[];
  /** SHA-256 of the mesh and pieces the project host made from the fields above (written by the host; absent: nothing made). */
  data?: string;
  /** The decal layers projected decals mark its mesh and pieces in, a bit mask (decals.ts; absent: every layer). */
  decalLayers?: number;
  /** Voxels it writes into its scene's voxel world (absent: none). */
  voxels?: SplineVoxelSettings;
  /** A flow guide: the fluid along it flows its way (absent: none; a river the editor starts gets one). */
  flow?: SplineFlowSettings;
}

/**
 * A flow guide: the fluid along the curve flows the curve's way (first point to last) at `speed`, across `width`
 * (absent: the spline's width at each point), blending out over `falloff` metres past the half width. Shipped in
 * exports, so a game's flow and settle read it.
 */
export interface SplineFlowSettings {
  /** m/s along the curve (absent: {@link SPLINE_WATER_FLOW_DEFAULT}). */
  speed?: number;
  /** Metres across (absent: the spline's width). */
  width?: number;
  /** Metres past the half width over which the flow blends out (absent: {@link SPLINE_FALLOFF_DEFAULT}). */
  falloff?: number;
}

/** The fastest guided flow (m/s): a mountain torrent runs under 10; this leaves room for a game's own. */
export const SPLINE_FLOW_SPEED_MAX = 100;
/** The flow guide's fields in canonical order. */
export const SPLINE_FLOW_FIELDS: readonly string[] = Object.freeze(['speed', 'width', 'falloff']);

/** The component's fields in canonical order. */
export const SPLINE_FIELDS: readonly string[] = Object.freeze(['points', 'closed', 'width', 'terrain', 'scatter', 'mesh', 'pieces', 'data', 'decalLayers', 'voxels', 'flow']);
const VOXELS_FIELDS = ['kind', 'material', 'bed', 'shoulder', 'clear'];
const POINT_FIELDS = ['at', 'tangent', 'width', 'roll'];
const TERRAIN_FIELDS_ = ['shape', 'falloff', 'depth', 'offset', 'paint', 'order'];
const PAINT_FIELDS = ['layer', 'strength', 'width', 'falloff'];
const SCATTER_FIELDS = ['margin', 'rules'];
const MESH_FIELDS = ['kind', 'profile', 'offset', 'tiling', 'step', 'collision', 'castShadow', 'receiveShadow', 'flow', 'foam'];
const PIECE_FIELDS = ['asset', 'spacing', 'start', 'offset', 'yaw', 'upright', 'collide', 'castShadow'];
const RULE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const within = (v: unknown, lo: number, hi: number): boolean => finite(v) && v >= lo && v <= hi;
const vec = (v: unknown, n: number, lo: number, hi: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => within(x, lo, hi));

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

function only(v: Record<string, unknown>, keys: readonly string[], path: string, errors: ModelErrorV2[], what: string): void {
  for (const k of Object.keys(v)) if (!keys.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown ${what} field "${k}"`, k);
}

function metres(v: Record<string, unknown>, key: string, path: string, errors: ModelErrorV2[], lo: number, hi: number, what: string): void {
  if (v[key] !== undefined && !within(v[key], lo, hi)) err(errors, 'field_value', `${path}/${key}`, `${key} is ${what}`, v[key]);
}

function bool(v: Record<string, unknown>, key: string, path: string, errors: ModelErrorV2[]): void {
  if (v[key] !== undefined && typeof v[key] !== 'boolean') err(errors, 'field_type', `${path}/${key}`, `${key} is true or false`, v[key]);
}

export function validateSplineComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  const L = SPLINE_LIMITS;
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'a spline is an object { points, closed?, width?, terrain?, scatter?, mesh?, pieces? }', value);
  only(value, SPLINE_FIELDS, path, errors, 'spline');
  const pts = value['points'];
  if (pts === undefined) err(errors, 'field_missing', `${path}/points`, 'points is required');
  else if (!Array.isArray(pts) || pts.length < L.minPoints || pts.length > L.maxPoints) err(errors, 'field_value', `${path}/points`, `points is a list of ${L.minPoints}-${L.maxPoints} points {at, tangent?, width?, roll?}`, Array.isArray(pts) ? pts.length : pts);
  else {
    pts.forEach((q, i) => {
      const p = `${path}/points/${i}`;
      if (!isPlainObject(q)) return err(errors, 'field_type', p, 'a point is {at: [x, y, z], tangent?, width?, roll?}', q);
      only(q, POINT_FIELDS, p, errors, 'point');
      if (!vec(q['at'], 3, -L.coordinate, L.coordinate)) err(errors, 'field_value', `${p}/at`, `at is [x, y, z] metres from the object, within ±${L.coordinate}`, q['at']);
      if (q['tangent'] !== undefined && !vec(q['tangent'], 3, -L.coordinate, L.coordinate)) err(errors, 'field_value', `${p}/tangent`, `tangent is [x, y, z] metres, within ±${L.coordinate}`, q['tangent']);
      metres(q, 'width', p, errors, 0, L.widthMax, `0-${L.widthMax} metres`);
      metres(q, 'roll', p, errors, -L.rollMax, L.rollMax, `${-L.rollMax} to ${L.rollMax} degrees`);
    });
  }
  bool(value, 'closed', path, errors);
  if (value['closed'] === true && Array.isArray(pts) && pts.length < 3) err(errors, 'field_value', `${path}/closed`, 'a closed spline has at least 3 points', pts.length);
  metres(value, 'width', path, errors, 0, L.widthMax, `0-${L.widthMax} metres`);
  const t = value['terrain'];
  if (t !== undefined) {
    const p = `${path}/terrain`;
    if (!isPlainObject(t)) err(errors, 'field_type', p, 'terrain is {shape?, falloff?, depth?, offset?, paint?, order?}', t);
    else {
      only(t, TERRAIN_FIELDS_, p, errors, 'terrain');
      if (t['shape'] !== undefined && !(SPLINE_TERRAIN_SHAPES as readonly unknown[]).includes(t['shape'])) err(errors, 'field_value', `${p}/shape`, `shape is ${SPLINE_TERRAIN_SHAPES.join(', ')}`, t['shape']);
      for (const k of ['falloff', 'depth', 'offset']) metres(t, k, p, errors, 0, L.distanceMax, `0-${L.distanceMax} metres`);
      if (t['order'] !== undefined && !(Number.isInteger(t['order']) && Math.abs(t['order'] as number) <= 1_000_000)) err(errors, 'field_value', `${p}/order`, 'order is a whole number', t['order']);
      const paint = t['paint'];
      if (paint !== undefined) {
        const pp = `${p}/paint`;
        if (!isPlainObject(paint)) err(errors, 'field_type', pp, 'paint is {layer, strength?, width?, falloff?}', paint);
        else {
          only(paint, PAINT_FIELDS, pp, errors, 'paint');
          if (!(Number.isInteger(paint['layer']) && (paint['layer'] as number) >= 0 && (paint['layer'] as number) <= MATERIAL_LAYER_MAX)) err(errors, 'field_value', `${pp}/layer`, `layer is the material layer painted, 0-${MATERIAL_LAYER_MAX}`, paint['layer']);
          metres(paint, 'strength', pp, errors, 0.01, 1, '0.01-1');
          metres(paint, 'width', pp, errors, 0, L.widthMax, `0-${L.widthMax} metres`);
          metres(paint, 'falloff', pp, errors, 0, L.distanceMax, `0-${L.distanceMax} metres`);
        }
      }
    }
  }
  const sc = value['scatter'];
  if (sc !== undefined) {
    const p = `${path}/scatter`;
    if (!isPlainObject(sc)) err(errors, 'field_type', p, 'scatter is {margin?, rules?}', sc);
    else {
      only(sc, SCATTER_FIELDS, p, errors, 'scatter');
      metres(sc, 'margin', p, errors, 0, L.distanceMax, `0-${L.distanceMax} metres`);
      const rules = sc['rules'];
      if (rules !== undefined && !(Array.isArray(rules) && rules.every((r) => typeof r === 'string' && RULE_ID_RE.test(r)))) err(errors, 'field_value', `${p}/rules`, 'rules is a list of scatter rule ids', rules);
    }
  }
  const m = value['mesh'];
  if (m !== undefined) {
    const p = `${path}/mesh`;
    if (!isPlainObject(m)) err(errors, 'field_type', p, 'mesh is {kind?, profile?, offset?, tiling?, step?, collision?, castShadow?, receiveShadow?, flow?, foam?}', m);
    else {
      only(m, MESH_FIELDS, p, errors, 'mesh');
      if (m['kind'] !== undefined && !(SPLINE_MESH_KINDS as readonly unknown[]).includes(m['kind'])) err(errors, 'field_value', `${p}/kind`, `kind is ${SPLINE_MESH_KINDS.join(', ')}`, m['kind']);
      const prof = m['profile'];
      if (prof !== undefined && !(Array.isArray(prof) && prof.length >= 2 && prof.length <= L.profilePoints && prof.every((q) => vec(q, 2, -L.distanceMax, L.distanceMax)))) {
        err(errors, 'field_value', `${p}/profile`, `profile is 2-${L.profilePoints} points [across, up] (across in half widths, up in metres), left to right`, prof);
      }
      metres(m, 'offset', p, errors, -L.distanceMax, L.distanceMax, `metres within ±${L.distanceMax}`);
      metres(m, 'tiling', p, errors, 0.01, L.distanceMax, `0.01-${L.distanceMax} metres`);
      if (m['step'] !== undefined && !(finite(m['step']) && m['step'] >= 0.05 && m['step'] <= 100)) err(errors, 'field_value', `${p}/step`, 'step is 0.05-100 metres', m['step']);
      for (const k of ['collision', 'castShadow', 'receiveShadow']) bool(m, k, p, errors);
      metres(m, 'flow', p, errors, 0, 100, '0-100 m/s');
      metres(m, 'foam', p, errors, 0, L.widthMax, `0-${L.widthMax} metres`);
    }
  }
  const pieces = value['pieces'];
  if (pieces !== undefined) {
    if (!Array.isArray(pieces) || pieces.length > L.pieces) err(errors, 'field_value', `${path}/pieces`, `pieces is a list of at most ${L.pieces} {asset, spacing, …}`, pieces);
    else {
      pieces.forEach((q, i) => {
        const p = `${path}/pieces/${i}`;
        if (!isPlainObject(q)) return err(errors, 'field_type', p, 'a piece is {asset: {assetId, piece?}, spacing, start?, offset?, yaw?, upright?, collide?, castShadow?}', q);
        only(q, PIECE_FIELDS, p, errors, 'piece');
        const a = q['asset'];
        if (!isPlainObject(a)) err(errors, 'field_type', `${p}/asset`, 'asset is {assetId, piece?}: the model repeated', a);
        else {
          only(a, ['assetId', 'piece'], `${p}/asset`, errors, 'asset');
          if (typeof a['assetId'] !== 'string' || !ID_RE.test(a['assetId'])) err(errors, 'field_value', `${p}/asset/assetId`, 'assetId names the model repeated', a['assetId']);
          if (a['piece'] !== undefined && !(typeof a['piece'] === 'string' && a['piece'].length >= 1 && a['piece'].length <= 128)) err(errors, 'field_value', `${p}/asset/piece`, 'piece is 1-128 characters: a named piece of the file', a['piece']);
        }
        if (!(finite(q['spacing']) && q['spacing'] >= 0.05 && q['spacing'] <= L.distanceMax)) err(errors, 'field_value', `${p}/spacing`, `spacing is 0.05-${L.distanceMax} metres between pieces`, q['spacing']);
        metres(q, 'start', p, errors, 0, L.coordinate, `0-${L.coordinate} metres`);
        if (q['offset'] !== undefined && !vec(q['offset'], 2, -L.distanceMax, L.distanceMax)) err(errors, 'field_value', `${p}/offset`, `offset is [across, up] metres within ±${L.distanceMax}`, q['offset']);
        metres(q, 'yaw', p, errors, -360, 360, '-360 to 360 degrees');
        for (const k of ['upright', 'collide', 'castShadow']) bool(q, k, p, errors);
      });
    }
  }
  validateSplineVoxels(value['voxels'], `${path}/voxels`, errors);
  const flow = value['flow'];
  if (flow !== undefined) {
    if (!isPlainObject(flow)) err(errors, 'field_type', `${path}/flow`, 'flow is {speed?, width?, falloff?}', flow);
    else {
      only(flow, SPLINE_FLOW_FIELDS, `${path}/flow`, errors, 'flow');
      metres(flow, 'speed', `${path}/flow`, errors, 0, SPLINE_FLOW_SPEED_MAX, `0-${SPLINE_FLOW_SPEED_MAX} m/s along the curve`);
      if (flow['width'] !== undefined && !(finite(flow['width']) && flow['width'] > 0 && flow['width'] <= L.widthMax)) err(errors, 'field_value', `${path}/flow/width`, `width is metres above 0, at most ${L.widthMax}`, flow['width']);
      metres(flow, 'falloff', `${path}/flow`, errors, 0, L.distanceMax, `0-${L.distanceMax} metres`);
    }
  }
  if (value['data'] !== undefined && !isDigest(value['data'])) err(errors, 'field_value', `${path}/data`, 'data is the SHA-256 of what the host made along the spline (64 lowercase hex)', value['data']);
  validateDecalLayerMask(value['decalLayers'], `${path}/decalLayers`, errors, 0);
}

const voxelMaterial = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MATERIAL_ID_MAX;

function validateSplineVoxels(v: unknown, p: string, errors: ModelErrorV2[]): void {
  if (v === undefined) return;
  const L = SPLINE_LIMITS;
  if (!isPlainObject(v)) return err(errors, 'field_type', p, 'voxels is {kind, material, bed?, shoulder?, clear?}', v);
  only(v, VOXELS_FIELDS, p, errors, 'voxels');
  if (!(SPLINE_VOXEL_KINDS as readonly unknown[]).includes(v['kind'])) err(errors, v['kind'] === undefined ? 'field_missing' : 'field_value', `${p}/kind`, `kind is ${SPLINE_VOXEL_KINDS.join(', ')}`, v['kind']);
  if (!voxelMaterial(v['material'])) err(errors, v['material'] === undefined ? 'field_missing' : 'field_value', `${p}/material`, `material is a voxel material id (1-${MATERIAL_ID_MAX}): the surface's, or a river's liquid`, v['material']);
  const bed = v['bed'];
  if (bed !== undefined) {
    if (!isPlainObject(bed)) err(errors, 'field_type', `${p}/bed`, 'bed is {material, depth}', bed);
    else {
      only(bed, ['material', 'depth'], `${p}/bed`, errors, 'bed');
      if (!voxelMaterial(bed['material'])) err(errors, 'field_value', `${p}/bed/material`, `material is a voxel material id (1-${MATERIAL_ID_MAX})`, bed['material']);
      if (!(finite(bed['depth']) && bed['depth'] > 0 && bed['depth'] <= L.distanceMax)) err(errors, 'field_value', `${p}/bed/depth`, `depth is metres above 0, at most ${L.distanceMax}`, bed['depth']);
    }
  }
  const sh = v['shoulder'];
  if (sh !== undefined) {
    if (!isPlainObject(sh)) err(errors, 'field_type', `${p}/shoulder`, 'shoulder is {width, slope}', sh);
    else {
      only(sh, ['width', 'slope'], `${p}/shoulder`, errors, 'shoulder');
      if (!(finite(sh['width']) && sh['width'] > 0 && sh['width'] <= L.distanceMax)) err(errors, 'field_value', `${p}/shoulder/width`, `width is metres above 0, at most ${L.distanceMax}`, sh['width']);
      if (!(finite(sh['slope']) && sh['slope'] > 0 && sh['slope'] <= 100)) err(errors, 'field_value', `${p}/shoulder/slope`, 'slope is metres up or down a metre across, above 0, at most 100 (1: 45°)', sh['slope']);
    }
  }
  metres(v, 'clear', p, errors, 0, L.distanceMax, `0-${L.distanceMax} metres`);
}

const v3 = (v: readonly number[]): [number, number, number] => [v[0]!, v[1]!, v[2]!];
/** Only the fields present, in `keys` order. */
function pick<T extends object>(v: T, keys: readonly string[]): T {
  const src = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out as T;
}

/** The component in canonical form (fields and nested fields in order). */
export function canonicalSpline(c: SplineComponent): SplineComponent {
  const out: SplineComponent = {
    points: c.points.map((q) => pick({ at: v3(q.at), ...(q.tangent !== undefined ? { tangent: v3(q.tangent) } : {}), ...(q.width !== undefined ? { width: q.width } : {}), ...(q.roll !== undefined ? { roll: q.roll } : {}) }, POINT_FIELDS)),
  };
  if (c.closed !== undefined) out.closed = c.closed;
  if (c.width !== undefined) out.width = c.width;
  if (c.terrain !== undefined) {
    const t = pick(c.terrain, TERRAIN_FIELDS_);
    if (t.paint !== undefined) t.paint = pick(t.paint, PAINT_FIELDS);
    out.terrain = t;
  }
  if (c.scatter !== undefined) out.scatter = pick({ ...c.scatter, ...(c.scatter.rules !== undefined ? { rules: [...c.scatter.rules] } : {}) }, SCATTER_FIELDS);
  if (c.mesh !== undefined) out.mesh = pick({ ...c.mesh, ...(c.mesh.profile !== undefined ? { profile: c.mesh.profile.map((q) => [q[0], q[1]] as [number, number]) } : {}) }, MESH_FIELDS);
  if (c.pieces !== undefined) out.pieces = c.pieces.map((q) => pick({ ...q, asset: { assetId: q.asset.assetId, ...(q.asset.piece !== undefined ? { piece: q.asset.piece } : {}) }, ...(q.offset !== undefined ? { offset: [q.offset[0], q.offset[1]] as [number, number] } : {}) }, PIECE_FIELDS));
  if (c.data !== undefined) out.data = c.data;
  if (c.decalLayers !== undefined) out.decalLayers = c.decalLayers;
  if (c.voxels !== undefined) {
    const v = c.voxels;
    out.voxels = { kind: v.kind, material: v.material, ...(v.bed !== undefined ? { bed: { material: v.bed.material, depth: v.bed.depth } } : {}), ...(v.shoulder !== undefined ? { shoulder: { width: v.shoulder.width, slope: v.shoulder.slope } } : {}), ...(v.clear !== undefined ? { clear: v.clear } : {}) };
  }
  if (c.flow !== undefined) out.flow = pick(c.flow, SPLINE_FLOW_FIELDS);
  return out;
}

/** Whether the host makes anything from the spline (a mesh or pieces): what `data` holds. */
export function splineMakesData(c: Pick<SplineComponent, 'mesh' | 'pieces'>): boolean {
  return c.mesh !== undefined || (c.pieces !== undefined && c.pieces.length > 0);
}

/** The model assets a spline's pieces repeat. */
export function splinePieceAssets(c: Pick<SplineComponent, 'pieces'> | undefined): string[] {
  return [...new Set((c?.pieces ?? []).map((p) => p.asset.assetId))];
}
