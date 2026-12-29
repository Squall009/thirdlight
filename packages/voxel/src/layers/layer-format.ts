/**
 * The layer stack's stored forms, as every package reads them: the kinds of
 * layer a world's manifest may list, what each kind stores (its files and the
 * channels of its column grids), the value a sculpt layer's dug store holds,
 * the unit heights are kept in, and the byte budget of the caches below a
 * layer.
 *
 * A world's stack is the source of its world grid's voxels in the editor; the
 * compiled result is the world grid's region files, which every reader keeps
 * reading. Nothing here is read at run time: an export ships the compiled
 * voxels and no layer file.
 */
import { MATERIAL_ID_MAX, recordValue, SHAPE_FULL, VOXEL_ROLE, checkRecordValue } from '../record';
import { VOXEL_SIZE_M } from '../coords';

/** Every kind of layer, in no order (a stack's order is its own). */
export const LAYER_KINDS = Object.freeze(['base', 'sculpt', 'height', 'paint', 'stamp', 'spline', 'props', 'heightmap', 'biome', 'city'] as const);
export type LayerKind = (typeof LAYER_KINDS)[number];

/** Whether a value names a kind of layer. */
export function isLayerKind(v: unknown): v is LayerKind {
  return (LAYER_KINDS as readonly unknown[]).includes(v);
}

/** The base layer's id: the bottom of every stack, the start of the fold. */
export const BASE_LAYER_ID = 0;
/** The largest layer id (u32; ids are never reused in a world). */
export const LAYER_ID_MAX = 0xffffffff;

/**
 * The one value a sculpt layer's dug store holds: a cell the layer writes as
 * air. Any valid non-air value would do (air is one value, 0, and every
 * reader refuses a second); this one is a whole terrain cell of the last
 * material id, so a dug store is a plain region file of form-2 values.
 */
export const LAYER_DUG_VALUE = recordValue(MATERIAL_ID_MAX, VOXEL_ROLE.terrain, SHAPE_FULL, 0);

/** Throws unless a dug store's cell is air or {@link LAYER_DUG_VALUE} (`what` names where it was read). */
export function checkDugValue(v: number, what = 'dug store value'): void {
  checkRecordValue(v, what);
  if (v !== 0 && v !== LAYER_DUG_VALUE) throw new RangeError(`${what}: value ${v} is not a dug cell (a dug store holds air or the dug value only)`);
}

/**
 * Height steps a cell: the surface fields' unit (a cell's fill in
 * {@link SHAPE_FULL} steps), so a column's height is its top row times this
 * plus the top cell's fill. A height layer's delta and target are in it.
 */
export const LAYER_HEIGHT_STEPS = SHAPE_FULL;

/** Metres of one height step. */
export const LAYER_HEIGHT_STEP_M = VOXEL_SIZE_M / LAYER_HEIGHT_STEPS;

/**
 * Bytes of caches below a layer one world keeps on disk (least recently used
 * dropped past it): one layer cached over a whole 10 km world (about 1.0 GB
 * of compiled regions there).
 */
export const LAYER_CACHE_BUDGET_BYTES = 1024 ** 3;

/** The type of one channel of a column grid. */
export type ColumnChannelType = 'u8' | 'u16' | 'i16' | 'i32';
export const COLUMN_CHANNEL_TYPES: readonly ColumnChannelType[] = Object.freeze(['u8', 'u16', 'i16', 'i32']);

/** One channel of a column grid: its type and the value an absent tile holds (where the layer passes). */
export interface ColumnChannel {
  readonly name: string;
  readonly type: ColumnChannelType;
  readonly fallback: number;
}

/** A column grid's layout: its channels and the cells one sample covers on a side. */
export interface ColumnGridForm {
  readonly channels: readonly ColumnChannel[];
  readonly sampleCells: 1 | 2 | 4;
}

/** A height layer's grid: per 0.5 m column a delta and a target (height steps) and the target's weight (0 … 255). */
export const HEIGHT_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([
    { name: 'delta', type: 'i16', fallback: 0 },
    { name: 'target', type: 'i32', fallback: 0 },
    { name: 'weight', type: 'u8', fallback: 0 },
  ] as const),
  sampleCells: 1,
});

/** A paint layer's grid: per 0.5 m column a material (0: none) and its weight (0 … 255). */
export const PAINT_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([
    { name: 'material', type: 'u16', fallback: 0 },
    { name: 'weight', type: 'u8', fallback: 0 },
  ] as const),
  sampleCells: 1,
});

/**
 * A heightmap's sampled surface steps: what a heightmap layer's image gives
 * each 0.5 m column, in {@link HEIGHTMAP_STEP_M} from 0 m (heights are snapped
 * to that step when the image is read, so the integer is exact).
 */
export const HEIGHTMAP_STEP_M = 1 / 4096;

/** A heightmap grid's value where the image holds no data or does not reach: the layer passes there. */
export const HEIGHTMAP_NO_LEVEL = -0x80000000;

/** The surface of a heightmap grid's value, in cells (a 32-bit float, as the import's ground is written from), or NaN where it holds none. */
export function heightmapLevelCells(v: number): number {
  return v === HEIGHTMAP_NO_LEVEL ? Number.NaN : Math.fround((v * HEIGHTMAP_STEP_M) / VOXEL_SIZE_M);
}

/**
 * A heightmap layer's grid: per 0.5 m column the image's surface sampled
 * under it (bilinear, snapped), in {@link HEIGHTMAP_STEP_M}. It is the image
 * read once (the layer's source is the image; this is it at the world's
 * columns, so the fold, on any thread, reads files only).
 */
export const HEIGHTMAP_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([{ name: 'level', type: 'i32', fallback: HEIGHTMAP_NO_LEVEL }] as const),
  sampleCells: 1,
});

/** A biome layer's grid: per 1 m column a biome id of the layer's table (0: none, the layer passes). */
export const BIOME_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([{ name: 'biome', type: 'u16', fallback: 0 }] as const),
  sampleCells: 2,
});

/**
 * A city layer's ground: per 0.5 m column its surface (as a heightmap's, {@link HEIGHTMAP_STEP_M}) and the voxel
 * material of the ground there, all the way down. What stands on it is in the layer's region files.
 */
export const CITY_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([
    { name: 'level', type: 'i32', fallback: HEIGHTMAP_NO_LEVEL },
    { name: 'material', type: 'u16', fallback: 0 },
  ] as const),
  sampleCells: 1,
});

/**
 * A 2D layer's mask: per 0.5 m column a weight (0 … 255). An absent tile is
 * the whole weight, so a mask switched on changes nothing until it is
 * painted.
 */
export const MASK_GRID: ColumnGridForm = Object.freeze({
  channels: Object.freeze([{ name: 'weight', type: 'u8', fallback: 255 }] as const),
  sampleCells: 1,
});

/** What a kind keeps in its folder: region files (`r.`, and `d.` for a sculpt layer), column grids (`c.`), both (a city layer's ground and buildings), a placement list, or nothing. */
export type LayerFiles = 'regions' | 'columns' | 'columns+regions' | 'stamps' | 'none';

/** What a kind of layer is in the stored form (the evaluator's columns are the kind table's, kinds.ts). */
export interface LayerKindForm {
  readonly shape: '2d' | '3d';
  /** Hand edits land on it (a brush, a stroke); a generated kind changes only through its own sources and settings. */
  readonly manual: boolean;
  readonly files: LayerFiles;
  /** Its column grid (kinds that keep `columns`). */
  readonly grid: ColumnGridForm | null;
}

export const LAYER_KIND_FORMS: Readonly<Record<LayerKind, LayerKindForm>> = Object.freeze({
  base: { shape: '3d', manual: false, files: 'regions', grid: null },
  sculpt: { shape: '3d', manual: true, files: 'regions', grid: null },
  height: { shape: '2d', manual: true, files: 'columns', grid: HEIGHT_GRID },
  paint: { shape: '2d', manual: true, files: 'columns', grid: PAINT_GRID },
  stamp: { shape: '3d', manual: true, files: 'stamps', grid: null },
  spline: { shape: '3d', manual: false, files: 'none', grid: null },
  props: { shape: '3d', manual: false, files: 'none', grid: null },
  heightmap: { shape: '2d', manual: false, files: 'columns', grid: HEIGHTMAP_GRID },
  biome: { shape: '2d', manual: false, files: 'columns', grid: BIOME_GRID },
  city: { shape: '3d', manual: false, files: 'columns+regions', grid: CITY_GRID },
});

/** Whether hand edits may land on a kind of layer. */
export function isManualLayerKind(kind: LayerKind): boolean {
  return LAYER_KIND_FORMS[kind].manual;
}

/**
 * A stack's edit layer: where a voxel stroke naming no layer lands. The Hand
 * edits sculpt layer is made with the stack, so it is the sculpt layer of the
 * lowest id; a later sculpt layer (a higher id) takes a stroke only when it is
 * named. Null: the stack holds no sculpt layer.
 */
export function editLayerOf<L extends { readonly id: number; readonly kind: LayerKind }>(layers: readonly L[]): L | null {
  let best: L | null = null;
  for (const l of layers) if (l.kind === 'sculpt' && (best === null || l.id < best.id)) best = l;
  return best;
}

/** A stamp layer's placement list, its one file. */
export const LAYER_STAMPS_FILE = 'stamps.json';

/** A column grid's file name: `c.<x>.<z>.vxc` for a layer's channels, `m.<x>.<z>.vxc` for its mask. */
export function columnGridFileName(file: 'c' | 'm', rx: number, rz: number): string {
  return `${file}.${rx}.${rz}.vxc`;
}

/** The region column a column grid's file name gives, or null when it is not one. */
export function parseColumnGridFileName(name: string): { file: 'c' | 'm'; rx: number; rz: number } | null {
  const m = /^([cm])\.(-?\d+)\.(-?\d+)\.vxc$/.exec(name);
  if (m === null) return null;
  const rx = Number(m[2]);
  const rz = Number(m[3]);
  if (!Number.isSafeInteger(rx) || !Number.isSafeInteger(rz)) return null;
  const file = m[1] as 'c' | 'm';
  return columnGridFileName(file, rx, rz) === name ? { file, rx, rz } : null;
}

/**
 * The evaluator's version: what a stack's fold computes. A change of any
 * kind's arithmetic moves it, and every content key with it, so every
 * compiled region and cache is made again.
 */
export const LAYER_EVALUATOR_VERSION = 1;
