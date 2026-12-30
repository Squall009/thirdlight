/**
 * The stack's fold: the composite of a world's layers over a box of cells,
 * bottom to top, each layer a pure function of the composite below it and
 * its own source. The same bytes in any order, on any thread: a chunk
 * column is folded with the ring its layers read round it
 * ({@link foldRing}), and the cells inside the ring's rim are the column's
 * compiled cells. This uncached fold is the definition; a cache below a
 * layer must give what it gives.
 *
 * What each kind does is its row of the kind table (kinds.ts). Here:
 * - `base`: the box as read (the fold starts from the world's base cells);
 * - `sculpt`: a cell its cells store writes replaces the composite's, a cell
 *   its dug store holds becomes air; others pass;
 * - `height`: the column's top surface moves to lerp(h, target, weight) +
 *   delta, blended by the mask (column-writer.ts);
 * - `paint`: the top surface's fill-role cells down to the layer's depth
 *   take its material where its weight times the mask beats the column's
 *   hash (column-hash.ts);
 * - `spline`: each spline's writer (structures/spline-writer.ts) over the
 *   composite below as its ground, in the order given, a spline reading
 *   what the ones before it wrote (the writer reads and writes its own
 *   columns only, so its reach is its box);
 * - `heightmap`: in each column its image covers, the ground from the
 *   layer's bottom row up to the sampled surface in its material, air above
 *   (as an import writes it); a mask lerps the surface from the composite's
 *   top towards the image's;
 * - `biome`: per column the biome after the border blend, its first rule
 *   that holds on the composite below giving the top surface's fill cells
 *   their material to its depth (biome-fold.ts);
 * - `city`: a column its store holds a cell in is the store's from its lowest
 *   cell up (its ground, its buildings and the air between and over them);
 *   other columns, and the cells under that, pass;
 * - `groups`: a grouped material's cells near the open take the material its
 *   group picks there (material-groups.ts);
 * - `props`: composed at read over the compiled cells, never folded in.
 */
import { CellDelta } from '../cell-delta';
import { chunkGrid, VOXEL_SIZE_M, type ChunkEdge } from '../coords';
import { SPLINE_WRITER, type SplineVoxelDefinition } from '../structures/spline-writer';
import { MATERIAL_ID_MAX } from '../record';
import { SURFACE_NO_ROW } from '../surface-fields';
import { columnTileSamples, columnTileSide, type ColumnData, type ColumnTile } from './column-grid';
import { layerColumnThreshold } from './column-hash';
import { columnHeight, columnTop, groundColumn, moveColumnTop, paintColumnTop, type FoldBox } from './column-writer';
import { heightmapLevelCells, LAYER_DUG_VALUE, LAYER_HEIGHT_STEPS, type ColumnGridForm } from './layer-format';
import { sampleHeight } from './height-dabs';
import { foldBiome, type BiomeBlend, type BiomeFoldEntry } from './biome-fold';
import { LAYER_KIND_TABLE } from './kinds';
import { foldMaterialGroups, type MaterialGroups } from './material-groups';

/** A 2D layer's channels read by world column (an absent tile reads as its channels' defaults). */
export interface ColumnReader {
  value(channel: number, x: number, z: number): number;
}

/**
 * A reader over a layer's tiles: `tileOf(cx, cz)` gives the tile of the
 * chunk column (null: absent). Each tile's samples are spread out once.
 */
export function columnReader(form: ColumnGridForm, edge: number, tileOf: (cx: number, cz: number) => ColumnTile | null): ColumnReader {
  const side = columnTileSide(edge, form);
  const held = new Map<string, ColumnData[]>();
  return {
    value(channel, x, z) {
      const cx = Math.floor(x / edge);
      const cz = Math.floor(z / edge);
      const key = `${cx},${cz}`;
      let samples = held.get(key);
      if (samples === undefined) held.set(key, (samples = columnTileSamples(form, side, tileOf(cx, cz))));
      const sx = Math.floor((x - cx * edge) / form.sampleCells);
      const sz = Math.floor((z - cz * edge) / form.sampleCells);
      return samples[channel]![sz * side + sx]!;
    },
  };
}

/** A layer as the fold reads it: its kind, id, whether it is on, and its source over the box. */
export type FoldLayer = { readonly id: number; readonly on?: boolean } & (
  | { readonly kind: 'base' }
  | {
      readonly kind: 'sculpt';
      /** The cells store over the box (0: not written), indexed as the box. */
      readonly cells: Uint32Array;
      /** The dug store over the box (`LAYER_DUG_VALUE`: written as air, 0: not), indexed as the box. */
      readonly dug: Uint32Array;
    }
  | { readonly kind: 'height'; readonly grid: ColumnReader; readonly mask: ColumnReader | null }
  | { readonly kind: 'paint'; readonly depthM: number; readonly grid: ColumnReader; readonly mask: ColumnReader | null }
  | {
      readonly kind: 'spline';
      /** The world's chunk edge (the writer works a chunk at a time). */
      readonly edge: ChunkEdge;
      /** The splines writing into the world, in their order (their object ids'). */
      readonly definitions: readonly SplineVoxelDefinition[];
    }
  | {
      readonly kind: 'heightmap';
      /** Its sampled surface (HEIGHTMAP_GRID) by world column. */
      readonly levels: ColumnReader;
      readonly mask: ColumnReader | null;
      /** The world row its ground starts at. */
      readonly bottom: number;
      readonly material: number;
    }
  | {
      readonly kind: 'biome';
      /** Its biome ids (BIOME_GRID) by world column. */
      readonly grid: ColumnReader;
      readonly mask: ColumnReader | null;
      readonly blend: BiomeBlend;
      /** The biome each grid id names (an id left out passes). */
      readonly biomes: ReadonlyMap<number, BiomeFoldEntry>;
    }
  | {
      readonly kind: 'city';
      /** Its cells over the box (0: air), indexed as the box. */
      readonly cells: Uint32Array;
    }
  | { readonly kind: 'groups'; readonly groups: MaterialGroups }
  | { readonly kind: 'props' }
);

/** What the fold reads beside the layers: the world's hash seed (`layerWorldSeed`). */
export interface FoldContext {
  readonly worldSeed: number;
}

/** Cells a fold changed, by layer id (counted, never timed). */
export type FoldCounts = Map<number, number>;

/**
 * The columns of ring a chunk column is folded with: the sum of the
 * composite reaches of the layers above the base (each reads the composite
 * below it that far round a column it writes).
 */
export function foldRing(layers: readonly FoldLayer[]): number {
  let ring = 0;
  for (const l of layers) {
    if (l.on === false) continue;
    const reach = LAYER_KIND_TABLE[l.kind].compositeReach(null);
    if (typeof reach === 'number') ring += reach;
  }
  return ring;
}

function foldSculpt(box: FoldBox, cells: Uint32Array, dug: Uint32Array): number {
  const n = box.values.length;
  if (cells.length !== n || dug.length !== n) throw new RangeError('a sculpt layer read over another box');
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const was = box.values[i]!;
    const d = dug[i]!;
    if (d !== 0 && d !== LAYER_DUG_VALUE) throw new RangeError(`a dug store holds ${d}, not the dug value`);
    const now = d !== 0 ? 0 : cells[i] !== 0 ? cells[i]! : was;
    if (now !== was) {
      box.values[i] = now;
      changed++;
    }
  }
  return changed;
}

/** A city's columns: from the lowest cell the store holds in a column up, the store's cells replace the composite's. */
function foldCity(box: FoldBox, cells: Uint32Array): number {
  if (cells.length !== box.values.length) throw new RangeError('a city layer read over another box');
  let changed = 0;
  for (let at = 0; at < cells.length; at += box.sy) {
    let y = 0;
    while (y < box.sy && cells[at + y] === 0) y++;
    for (; y < box.sy; y++) {
      const now = cells[at + y]!;
      if (box.values[at + y] === now) continue;
      box.values[at + y] = now;
      changed++;
    }
  }
  return changed;
}

/** A mask's weight at a column (255: whole, also with no mask). */
const maskAt = (mask: ColumnReader | null, x: number, z: number): number => (mask === null ? 255 : mask.value(0, x, z));

function foldHeight(box: FoldBox, grid: ColumnReader, mask: ColumnReader | null): number {
  let changed = 0;
  for (let ix = 0; ix < box.sx; ix++) {
    for (let iz = 0; iz < box.sz; iz++) {
      const x = box.ox + ix;
      const z = box.oz + iz;
      const delta = grid.value(0, x, z);
      const weight = grid.value(2, x, z);
      if (delta === 0 && weight === 0) continue;
      const m = maskAt(mask, x, z);
      if (m === 0) continue;
      const c = ix * box.sz + iz;
      const t = columnTop(box, c);
      if (t === SURFACE_NO_ROW) continue;
      const h = columnHeight(box, c, t);
      // The sample's height, then lerp(h, it, mask): whole steps, exactly rounded.
      const moved = sampleHeight({ delta, target: grid.value(1, x, z), weight }, h) - h;
      const target = h + Math.round((moved * m) / 255);
      changed += moveColumnTop(box, c, target);
    }
  }
  return changed;
}

function foldPaint(box: FoldBox, layerId: number, depthM: number, grid: ColumnReader, mask: ColumnReader | null, ctx: FoldContext): number {
  const depthCells = Math.max(1, Math.ceil(depthM / VOXEL_SIZE_M));
  let changed = 0;
  for (let ix = 0; ix < box.sx; ix++) {
    for (let iz = 0; iz < box.sz; iz++) {
      const x = box.ox + ix;
      const z = box.oz + iz;
      const material = grid.value(0, x, z);
      const weight = grid.value(1, x, z);
      if (material === 0 || material > MATERIAL_ID_MAX || weight === 0) continue;
      // Kept where weight × mask beats the column's hash: a dither of the weight, the same columns on every read.
      if (weight * maskAt(mask, x, z) <= layerColumnThreshold(ctx.worldSeed, layerId, x, z) * 255) continue;
      changed += paintColumnTop(box, ix * box.sz + iz, material, depthCells);
    }
  }
  return changed;
}

function foldHeightmap(box: FoldBox, levels: ColumnReader, mask: ColumnReader | null, bottom: number, material: number): number {
  let changed = 0;
  for (let ix = 0; ix < box.sx; ix++) {
    for (let iz = 0; iz < box.sz; iz++) {
      const x = box.ox + ix;
      const z = box.oz + iz;
      let level = heightmapLevelCells(levels.value(0, x, z));
      if (Number.isNaN(level)) continue;
      const m = maskAt(mask, x, z);
      if (m === 0) continue;
      const c = ix * box.sz + iz;
      if (m < 255) {
        // Part of the way from the composite's top (or the ground's bottom where it has none) to the image's surface.
        const t = columnTop(box, c);
        const from = t === SURFACE_NO_ROW ? bottom : columnHeight(box, c, t) / LAYER_HEIGHT_STEPS;
        level = from + ((level - from) * m) / 255;
      }
      changed += groundColumn(box, c, level, bottom, material);
    }
  }
  return changed;
}

/**
 * Each spline written over the box as its writer writes it into a world: what it writes is worked out over the
 * composite as it is before that spline (the ground it reads, cells outside the box read as air), then written. The
 * box must hold the rows of its course box where it meets a column.
 */
function foldSpline(box: FoldBox, edge: ChunkEdge, defs: readonly SplineVoxelDefinition[]): number {
  const grid = chunkGrid(edge);
  const s = grid.shift;
  const ground = {
    value: (x: number, y: number, z: number): number => {
      const bx = x - box.ox;
      const by = y - box.oy;
      const bz = z - box.oz;
      if (bx < 0 || by < 0 || bz < 0 || bx >= box.sx || by >= box.sy || bz >= box.sz) return 0;
      return box.values[(bx * box.sz + bz) * box.sy + by]!;
    },
  };
  let changed = 0;
  const delta = new CellDelta();
  const at: number[] = [];
  const to: number[] = [];
  for (const def of defs) {
    const b = SPLINE_WRITER.box(def);
    if (b === null) continue;
    const x0 = Math.max(b.minX, box.ox);
    const x1 = Math.min(b.maxX, box.ox + box.sx - 1);
    const y0 = Math.max(b.minY, box.oy);
    const y1 = Math.min(b.maxY, box.oy + box.sy - 1);
    const z0 = Math.max(b.minZ, box.oz);
    const z1 = Math.min(b.maxZ, box.oz + box.sz - 1);
    if (x0 > x1 || y0 > y1 || z0 > z1) continue;
    at.length = 0;
    to.length = 0;
    for (let cx = x0 >> s; cx <= x1 >> s; cx++) {
      for (let cz = z0 >> s; cz <= z1 >> s; cz++) {
        for (let cy = y0 >> s; cy <= y1 >> s; cy++) {
          delta.count = 0;
          SPLINE_WRITER.chunk(def, grid, cx, cy, cz, ground, delta);
          for (let k = 0; k < delta.count; k++) {
            const i = delta.cells[k]!;
            const bx = (cx << s) + (i >>> (s << 1)) - box.ox;
            const by = (cy << s) + (i & grid.mask) - box.oy;
            const bz = (cz << s) + ((i >>> s) & grid.mask) - box.oz;
            if (bx < 0 || by < 0 || bz < 0 || bx >= box.sx || by >= box.sy || bz >= box.sz) continue;
            at.push((bx * box.sz + bz) * box.sy + by);
            to.push(delta.values[k]!);
          }
        }
      }
    }
    // Written after the whole course is worked out: a spline reads the ground as it was before it, never its own cells.
    for (let k = 0; k < at.length; k++) {
      if (box.values[at[k]!] === to[k]) continue;
      box.values[at[k]!] = to[k]!;
      changed++;
    }
  }
  return changed;
}

/**
 * Folds the stack over a box, in place: `box` holds the base cells when
 * called and the composite of every layer that is on when it returns. The
 * first layer is the base; {@link FoldLayer} holds only the kinds the fold
 * evaluates (the kind table's `folded`). Returns the cells each layer
 * changed.
 */
export function foldLayers(box: FoldBox, layers: readonly FoldLayer[], ctx: FoldContext): FoldCounts {
  if (layers[0]?.kind !== 'base') throw new RangeError('a fold starts from the base layer');
  if (box.values.length !== box.sx * box.sy * box.sz) throw new RangeError('a fold box of another size');
  const counts: FoldCounts = new Map();
  for (const l of layers) {
    if (l.on === false) continue;
    let n = 0;
    switch (l.kind) {
      case 'base':
      case 'props':
        break;
      case 'sculpt':
        n = foldSculpt(box, l.cells, l.dug);
        break;
      case 'city':
        n = foldCity(box, l.cells);
        break;
      case 'height':
        n = foldHeight(box, l.grid, l.mask);
        break;
      case 'paint':
        n = foldPaint(box, l.id, l.depthM, l.grid, l.mask, ctx);
        break;
      case 'spline':
        n = foldSpline(box, l.edge, l.definitions);
        break;
      case 'heightmap':
        n = foldHeightmap(box, l.levels, l.mask, l.bottom, l.material);
        break;
      case 'biome':
        n = foldBiome(box, l.id, l.grid, l.mask, l.blend, l.biomes, ctx.worldSeed);
        break;
      case 'groups':
        n = foldMaterialGroups(box, l.groups, ctx.worldSeed);
        break;
    }
    counts.set(l.id, n);
  }
  return counts;
}

/**
 * The chunk column (cx, cz) folded: `read(box)` fills a box with the base
 * cells over the column and its ring (rows `oy` … `oy + sy − 1`), and each
 * layer's source is read over it by `layersOver(box)`. Returns the column's
 * cells (edge × sy × edge, the box's index), the ring dropped unless
 * `keepRing` (a probe reads the fields round a column).
 */
export function foldChunkColumn(cx: number, cz: number, edge: number, oy: number, sy: number, ring: number, read: (box: FoldBox) => void, layersOver: (box: FoldBox) => readonly FoldLayer[], ctx: FoldContext, keepRing = false): FoldBox {
  const box: FoldBox = { ox: cx * edge - ring, oy, oz: cz * edge - ring, sx: edge + 2 * ring, sy, sz: edge + 2 * ring, values: new Uint32Array((edge + 2 * ring) ** 2 * sy) };
  read(box);
  foldLayers(box, layersOver(box), ctx);
  if (ring === 0 || keepRing) return box;
  const out: FoldBox = { ox: cx * edge, oy, oz: cz * edge, sx: edge, sy, sz: edge, values: new Uint32Array(edge * edge * sy) };
  for (let x = 0; x < edge; x++) for (let z = 0; z < edge; z++) out.values.set(box.values.subarray(((x + ring) * box.sz + z + ring) * sy, ((x + ring) * box.sz + z + ring + 1) * sy), (x * edge + z) * sy);
  return out;
}
