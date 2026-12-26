/**
 * A heightmap as a voxel world's ground (`createVoxelWorld {start: {kind:
 * 'heightmap'}}`, `importHeightmap`): the arguments that place an image's
 * samples in the world, how a sample becomes metres, and the sampler that
 * reads the ground's height under any cell column from a window of the
 * image's rows.
 *
 * The image is read by a {@link HeightSource} the backend opens (its decoders
 * are the backend's; the workspace holds only the interface). A source gives
 * rows on request; a window keeps only the rows the region tile being written
 * needs and drops the rows above it, so a large image is never held whole by
 * the import (a decoder that cannot read part of a file holds its own copy:
 * {@link HeightSource.windowed}).
 *
 * Placement: pixel (i, j)'s centre lies at origin + ((i + ½)·m, (j + ½)·m),
 * m the metres per pixel, columns along +x and rows (top row first) along +z;
 * the image covers [origin, origin + (width, height)·m). The height under a
 * point between centres is the bilinear mix of the four samples round it
 * (clamped at the image's edge), over the samples that hold data: a point
 * whose nearest sample is the no-data value has no height, and its column is
 * left as it was.
 */
import { HEIGHTMAP_STEP_M, MATERIAL_ID_MAX, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** How a sample becomes metres: black and white of the format's range, or metres a unit with an offset. */
export type HeightMapping = { readonly black: number; readonly white: number } | { readonly metresPerUnit: number; readonly offset: number };

/** The arguments of a heightmap import (a heightmap start's, and `importHeightmap`'s besides its world). */
export interface HeightmapSpec {
  /** The image: a file of the project's folder, by its path from the folder (`/` between names). */
  readonly image: string;
  /** Metres a pixel covers on x and on z. */
  readonly metresPerPixel: number;
  readonly heights: HeightMapping;
  /** Where the image's first pixel's outer corner lies on x and z (metres). */
  readonly origin: readonly [number, number];
  /** A sample value that holds no data (its columns are left as they are); null: none, even if the file names one; absent: the file's own (a GeoTIFF's). */
  readonly noData?: number | null;
  /** The voxel material of the ground (a terrain material of the project). */
  readonly material: number;
  /** A raw image's width and height in pixels (a raw file says neither); only for raw images. */
  readonly size?: readonly [number, number];
  /** Each column's own material, from a second image of the heights' pixel size and placement. */
  readonly materials?: HeightmapMaterials;
}

/**
 * A heightmap's materials image: a game-folder file whose sample is a voxel material id (0: the import's `material`),
 * read at the pixel nearest a column's centre (never mixed); that material fills the column's surface cell (a partial
 * one included) and the cells under it down to `depth` metres, the import's `material` below.
 */
export interface HeightmapMaterials {
  readonly image: string;
  readonly depth: number;
}

/** One image opened for reading: its size, its samples' range and rows on request. */
export interface HeightSource {
  /** The format read (named in answers: `png`, `tiff`, `jpeg`, …). */
  readonly format: string;
  readonly width: number;
  readonly height: number;
  /** The largest sample of an integer format (255, 65535, …): black and white map 0 and this; 1 for a float format. */
  readonly unitMax: number;
  /** The file's own no-data value (a GeoTIFF's GDAL tag), or null. */
  readonly noData: number | null;
  /** Rows come from the file as they are asked for (true), or the decoder read the whole image first (false). */
  readonly windowed: boolean;
  /** Rows `y0` … `y0 + count − 1` (top row first), the first channel of each pixel as its sample. */
  rows(y0: number, count: number): Promise<Float64Array>;
  close(): Promise<void>;
}

/**
 * Opens an image of a project for reading, `image` relative to the game
 * folder (where every asset path points and where an upload writes; a
 * project in the data root is its own game folder); throws
 * {@link HeightmapUnreadable} with why it cannot. With `colour`, the image
 * is a colour map: each sample is the pixel's 8-bit red, green and blue
 * packed as 0xRRGGBB (`unitMax` 0xFFFFFF).
 */
export type HeightmapOpen = (gameDir: string, spec: Pick<HeightmapSpec, 'image' | 'size'> & { readonly colour?: boolean }) => Promise<HeightSource>;

/** An image the readers cannot read (its format named), or a raw image without its size. */
export class HeightmapUnreadable extends Error {}

/*
 * Heights are snapped to HEIGHTMAP_STEP_M (a power of two of a metre, so the snap is exact and a height in whole
 * centimetres or millimetres never lies halfway between two steps): the same height stored two ways (a 16-bit PNG
 * in centimetres, a float GeoTIFF in metres, whose float rounding is far under a step) gives the same cells, and a
 * fill level is never decided by that rounding. A heightmap layer keeps its sampled heights in that step.
 */

/** Rows a full pass over an image (its height range) reads at a time. */
export const HEIGHTMAP_PASS_ROWS = 256;

/** A materials image's depth when it names none (metres): a column's material reaches that far under its surface. */
export const HEIGHTMAP_MATERIALS_DEPTH_M = 4;
/** The deepest a materials image's depth reaches (metres); the shallowest is one cell, the steps whole cells. */
export const HEIGHTMAP_MATERIALS_DEPTH_MAX_M = 32;
/**
 * The formats a materials image is read from: integer and lossless only, so a sample is exactly the id written (a
 * lossy or float format could give an id no pixel held).
 */
export const HEIGHTMAP_MATERIALS_FORMATS: readonly string[] = ['png', 'tiff', 'bmp', 'pgm', 'raw16'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);

/** The fields of a spec (without a command's own). */
export const HEIGHTMAP_FIELDS = ['image', 'metresPerPixel', 'heights', 'origin', 'noData', 'material', 'size', 'materials'] as const;

/** A path inside the project's folder: relative, `/` between plain names, no `..`, no hidden name. */
export const projectPath = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1024 && !v.startsWith('/') && !v.includes('\\') && v.split('/').every((n) => n.length > 0 && n !== '..' && n !== '.' && !n.startsWith('.'));

/** A heightmap's fields read and checked (`at`: where they sit in the arguments, for the refusal's path); `extra` fields are the command's own. */
export function parseHeightmapSpec(o: Record<string, unknown>, at: string, extra: readonly string[]): { ok: true; spec: HeightmapSpec } | { ok: false; error: VoxelWorldError } {
  const more = Object.keys(o).find((k) => !(HEIGHTMAP_FIELDS as readonly string[]).includes(k) && !extra.includes(k));
  if (more !== undefined) return refuse('invalid_request', 'validation', `unknown field ${more}`, `${at}/${more}`);
  if (!projectPath(o.image)) return refuse('invalid_request', 'validation', 'image is the path of an image file in the game folder (relative, `/` between names, no `..` or hidden name)', `${at}/image`);
  if (!finite(o.metresPerPixel) || o.metresPerPixel <= 0) return refuse('invalid_request', 'validation', 'metresPerPixel is the metres a pixel covers (above 0)', `${at}/metresPerPixel`);
  const h = o.heights;
  if (typeof h !== 'object' || h === null || Array.isArray(h)) return refuse('invalid_request', 'validation', 'heights is {black, white} (metres) or {metresPerUnit, offset?}', `${at}/heights`);
  const hm = h as Record<string, unknown>;
  let heights: HeightMapping;
  if ('black' in hm || 'white' in hm) {
    const k = Object.keys(hm).find((x) => x !== 'black' && x !== 'white');
    if (k !== undefined) return refuse('invalid_request', 'validation', `unknown field ${k} (heights is {black, white} or {metresPerUnit, offset?})`, `${at}/heights/${k}`);
    if (!finite(hm.black) || !finite(hm.white) || hm.black === hm.white) return refuse('invalid_request', 'validation', 'heights.black and heights.white are two different heights in metres', `${at}/heights`);
    heights = { black: hm.black, white: hm.white };
  } else {
    const k = Object.keys(hm).find((x) => x !== 'metresPerUnit' && x !== 'offset');
    if (k !== undefined) return refuse('invalid_request', 'validation', `unknown field ${k} (heights is {black, white} or {metresPerUnit, offset?})`, `${at}/heights/${k}`);
    if (!finite(hm.metresPerUnit) || hm.metresPerUnit === 0) return refuse('invalid_request', 'validation', 'heights.metresPerUnit is the metres one unit of a sample rises (not 0)', `${at}/heights/metresPerUnit`);
    if (hm.offset !== undefined && !finite(hm.offset)) return refuse('invalid_request', 'validation', 'heights.offset is metres', `${at}/heights/offset`);
    heights = { metresPerUnit: hm.metresPerUnit, offset: (hm.offset as number | undefined) ?? 0 };
  }
  if (o.origin !== undefined && !pair(o.origin)) return refuse('invalid_request', 'validation', 'origin is [x, z] metres: where the image\'s first pixel\'s outer corner lies', `${at}/origin`);
  if (o.noData !== undefined && o.noData !== null && !finite(o.noData)) return refuse('invalid_request', 'validation', 'noData is a sample value (or null: none)', `${at}/noData`);
  if (typeof o.material !== 'number' || !Number.isInteger(o.material) || o.material < 1 || o.material > MATERIAL_ID_MAX) return refuse('invalid_request', 'validation', `material is a voxel material id 1 … ${MATERIAL_ID_MAX}`, `${at}/material`);
  if (o.size !== undefined && (!pair(o.size) || !o.size.every((n) => Number.isInteger(n) && n > 0))) return refuse('invalid_request', 'validation', 'size is [width, height] pixels of a raw image', `${at}/size`);
  let materials: HeightmapMaterials | undefined;
  if (o.materials !== undefined) {
    const mo = o.materials;
    if (typeof mo !== 'object' || mo === null || Array.isArray(mo)) return refuse('invalid_request', 'validation', 'materials is {image, depth?}: an image of material ids beside the heights', `${at}/materials`);
    const mf = mo as Record<string, unknown>;
    const k = Object.keys(mf).find((x) => x !== 'image' && x !== 'depth');
    if (k !== undefined) return refuse('invalid_request', 'validation', `unknown field ${k} (materials is {image, depth?})`, `${at}/materials/${k}`);
    if (!projectPath(mf.image)) return refuse('invalid_request', 'validation', 'materials.image is the path of an image file in the game folder (relative, `/` between names, no `..` or hidden name)', `${at}/materials/image`);
    const depth = mf.depth ?? HEIGHTMAP_MATERIALS_DEPTH_M;
    if (!finite(depth) || depth < VOXEL_SIZE_M || depth > HEIGHTMAP_MATERIALS_DEPTH_MAX_M || !Number.isInteger(depth / VOXEL_SIZE_M)) return refuse('invalid_request', 'validation', `materials.depth is metres ${VOXEL_SIZE_M} … ${HEIGHTMAP_MATERIALS_DEPTH_MAX_M}, a whole number of ${VOXEL_SIZE_M} m cells`, `${at}/materials/depth`);
    materials = { image: mf.image, depth };
  }
  const origin = (o.origin as [number, number] | undefined) ?? [0, 0];
  const spec: HeightmapSpec = {
    image: o.image,
    metresPerPixel: o.metresPerPixel,
    heights,
    origin: [origin[0], origin[1]],
    ...(o.noData !== undefined ? { noData: o.noData as number | null } : {}),
    material: o.material,
    ...(o.size !== undefined ? { size: [(o.size as number[])[0]!, (o.size as number[])[1]!] as const } : {}),
    ...(materials !== undefined ? { materials } : {}),
  };
  return { ok: true, spec };
}

/** Metres of a sample under a mapping (`unitMax`: the format's largest sample, 1 for floats). */
export function sampleMetres(v: number, mapping: HeightMapping, unitMax: number): number {
  const m = 'black' in mapping ? mapping.black + (v / unitMax) * (mapping.white - mapping.black) : mapping.offset + v * mapping.metresPerUnit;
  return Math.round(m / HEIGHTMAP_STEP_M) * HEIGHTMAP_STEP_M;
}

/** The no-data value an import uses: the spec's (null: none), else the file's own. */
export function noDataOf(spec: Pick<HeightmapSpec, 'noData'>, source: Pick<HeightSource, 'noData'>): number | null {
  return spec.noData === undefined ? source.noData : spec.noData;
}

/** Whether a sample holds data. */
const holds = (v: number, noData: number | null): boolean => Number.isFinite(v) && v !== noData && !(noData !== null && Number.isNaN(noData) && Number.isNaN(v));

/** The cells (inclusive, x and z) an image covers: every cell whose centre lies inside it. */
export function coveredCells(spec: Pick<HeightmapSpec, 'origin' | 'metresPerPixel'>, width: number, height: number): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const lo = (o: number): number => Math.ceil(o / VOXEL_SIZE_M - 0.5);
  const hi = (o: number, n: number): number => Math.ceil((o + n * spec.metresPerPixel) / VOXEL_SIZE_M - 0.5) - 1;
  return { minX: lo(spec.origin[0]), maxX: hi(spec.origin[0], width), minZ: lo(spec.origin[1]), maxZ: hi(spec.origin[1], height) };
}

/**
 * The image's surface range in metres over every sample with data (null: none holds data), read a strip at a time.
 * With `materials` (an image of the same size), the same pass collects the distinct values of its pixels whose height
 * holds data into `seen`.
 */
export async function heightRange(source: HeightSource, spec: HeightmapSpec, held: RowCount, materials?: { readonly source: HeightSource; readonly seen: Set<number> }): Promise<{ min: number; max: number } | null> {
  const noData = noDataOf(spec, source);
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < source.height; y += HEIGHTMAP_PASS_ROWS) {
    const n = Math.min(HEIGHTMAP_PASS_ROWS, source.height - y);
    held.hold(n);
    const rows = await source.rows(y, n);
    const ids = materials === undefined ? null : await materials.source.rows(y, n);
    for (let i = 0; i < rows.length; i++) {
      const v = rows[i]!;
      if (!holds(v, noData)) continue;
      if (ids !== null) materials!.seen.add(ids[i]!);
      const m = sampleMetres(v, spec.heights, source.unitMax);
      if (m < min) min = m;
      if (m > max) max = m;
    }
    held.hold(0);
  }
  return min <= max ? { min, max } : null;
}

/** The most rows of an image an import held at once (what its memory bound is counted in). */
export class RowCount {
  now = 0;
  most = 0;
  hold(rows: number): void {
    this.now = rows;
    if (rows > this.most) this.most = rows;
  }
}

/** An image's samples by pixel, as far as its rows are held: what the surface under a column is mixed from. */
export interface HeightSamples {
  /** Sample (i, j); its row must be held. */
  at(i: number, j: number): number;
}

/**
 * Rows of an image side by side (`first`: the row the samples begin with), in memory that threads share: a region tile
 * is sampled from them on whichever thread makes it, and nothing is copied to hand them over.
 */
export interface RowBand {
  readonly first: number;
  readonly width: number;
  readonly samples: Float64Array;
}

/** The rows a band holds. */
export const bandRows = (b: RowBand): number => b.samples.length / b.width;

/** A band read by pixel. */
export class BandSamples implements HeightSamples {
  private readonly first: number;
  private readonly width: number;
  private readonly samples: Float64Array;

  constructor(band: RowBand) {
    this.first = band.first;
    this.width = band.width;
    this.samples = band.samples;
  }

  at(i: number, j: number): number {
    const v = this.samples[(j - this.first) * this.width + i];
    if (v === undefined) throw new Error(`heightmap row ${j} is not held (rows ${this.first} … ${this.first + this.samples.length / this.width - 1})`);
    return v;
  }
}

/**
 * The rows of an image a region tile row needs, read as they are asked for
 * (top to bottom) and dropped once the tiles below no longer need them. Each
 * {@link need} makes a new band (the rows both hold are copied): a tile still
 * being made on another thread keeps the one it was given.
 */
export class RowWindow implements HeightSamples {
  private samples: BandSamples | null = null;
  private held: RowBand | null = null;

  constructor(
    private readonly source: Pick<HeightSource, 'width' | 'height' | 'rows'>,
    private readonly count: RowCount,
  ) {}

  /** Rows `lo` … `hi` (clamped to the image) held; rows above `lo` dropped. */
  async need(lo: number, hi: number): Promise<RowBand> {
    const { width, height } = this.source;
    const a = Math.max(0, Math.min(height - 1, lo));
    const b = Math.max(0, Math.min(height - 1, hi));
    const had = this.held;
    const end = had === null ? 0 : had.first + bandRows(had);
    // Rows above the ones held are read again (the tiles are written top to bottom, so only a new pass does this).
    const kept = had === null || a < had.first || a >= end ? 0 : end - a;
    const rows = Math.max(b - a + 1, kept);
    const samples = new Float64Array(new SharedArrayBuffer(rows * width * Float64Array.BYTES_PER_ELEMENT));
    if (kept > 0) samples.set(had!.samples.subarray((a - had!.first) * width));
    if (rows > kept) samples.set(await this.source.rows(a + kept, rows - kept), kept * width);
    this.held = { first: a, width, samples };
    this.samples = new BandSamples(this.held);
    this.count.hold(rows);
    return this.held;
  }

  at(i: number, j: number): number {
    if (this.samples === null) throw new Error(`heightmap row ${j} is not held (no row is)`);
    return this.samples.at(i, j);
  }

  release(): void {
    this.held = null;
    this.samples = null;
    this.count.hold(0);
  }
}

/** The pixel (along one axis of `n` pixels from `origin`) nearest a cell's centre: the sample a column's material is read from. */
export function nearestPixel(origin: number, metresPerPixel: number, n: number, cell: number): number {
  return Math.min(n - 1, Math.max(0, Math.floor(((cell + 0.5) * VOXEL_SIZE_M - origin) / metresPerPixel)));
}

/** The image row span (inclusive) the samples under cell rows z0 … z1 read. */
export function rowSpan(spec: Pick<HeightmapSpec, 'origin' | 'metresPerPixel'>, z0: number, z1: number): [number, number] {
  const v = (z: number): number => ((z + 0.5) * VOXEL_SIZE_M - spec.origin[1]) / spec.metresPerPixel - 0.5;
  return [Math.floor(v(z0)), Math.floor(v(z1)) + 1];
}

/**
 * The surface under cell column (x, z) in metres, from the held rows: the bilinear mix of the four samples round the
 * column's centre over those that hold data; NaN when the nearest one holds none.
 */
export function heightAt(window: HeightSamples, source: Pick<HeightSource, 'width' | 'height' | 'unitMax'>, spec: HeightmapSpec, noData: number | null, x: number, z: number): number {
  const u = Math.min(source.width - 1, Math.max(0, ((x + 0.5) * VOXEL_SIZE_M - spec.origin[0]) / spec.metresPerPixel - 0.5));
  const v = Math.min(source.height - 1, Math.max(0, ((z + 0.5) * VOXEL_SIZE_M - spec.origin[1]) / spec.metresPerPixel - 0.5));
  const i0 = Math.floor(u);
  const j0 = Math.floor(v);
  const i1 = Math.min(i0 + 1, source.width - 1);
  const j1 = Math.min(j0 + 1, source.height - 1);
  const fu = u - i0;
  const fv = v - j0;
  const near = window.at(fu < 0.5 ? i0 : i1, fv < 0.5 ? j0 : j1);
  if (!holds(near, noData)) return NaN;
  let sum = 0;
  let weight = 0;
  const w00 = (1 - fu) * (1 - fv);
  const w10 = fu * (1 - fv);
  const w01 = (1 - fu) * fv;
  const w11 = fu * fv;
  if (w00 > 0) {
    const s = window.at(i0, j0);
    if (holds(s, noData)) (sum += w00 * s), (weight += w00);
  }
  if (w10 > 0) {
    const s = window.at(i1, j0);
    if (holds(s, noData)) (sum += w10 * s), (weight += w10);
  }
  if (w01 > 0) {
    const s = window.at(i0, j1);
    if (holds(s, noData)) (sum += w01 * s), (weight += w01);
  }
  if (w11 > 0) {
    const s = window.at(i1, j1);
    if (holds(s, noData)) (sum += w11 * s), (weight += w11);
  }
  if (weight === 0) return sampleMetres(near, spec.heights, source.unitMax);
  return sampleMetres(sum / weight, spec.heights, source.unitMax);
}
