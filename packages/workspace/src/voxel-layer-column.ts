/**
 * One chunk column of a layered world compiled from its stack's files: the
 * job the compile runner sends to the far cache worker threads (or runs in
 * this thread, for a change small enough to compile inside its command).
 *
 * A job reads only what its column needs, by range from the files the
 * stack lists (each region file's table once, then the column's chunks),
 * folds the column with the ring its layers read (`foldChunkColumn`), and
 * answers the chunks that differ from the compiled files, as palette codec
 * bytes (null: air), with the cells, parts and material changes they make.
 * It writes nothing: the runner imports the bytes into the world grid and
 * writes them through the world's staged write. What it holds at once is the
 * column's box and its ring: counted in its answer.
 *
 * A job may start from the cache below the selected layer (the composite of
 * every layer under it, region file bytes in the project's cache), where the
 * runner found the cache's key current: then only the layers from the
 * selected one up are folded. A cache job folds a whole region below the
 * selected layer and writes that region's cache files (derived bytes the
 * runner deletes freely; never a world file).
 */
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  changeFeeds,
  chunkGrid,
  chunksPerRegionSide,
  ColumnGrid,
  columnGridFileName,
  columnReader,
  createDenseChunk,
  foldChunkColumn,
  foldLayers,
  foldRing,
  HEIGHT_GRID,
  HEIGHTMAP_GRID,
  heightmapLevelCells,
  LAYER_HEIGHT_STEPS,
  columnHeight,
  columnTop,
  LAYER_KIND_TABLE,
  layerWorldSeed,
  localIndex,
  MASK_GRID,
  materialSwap,
  packRegionChunk,
  PAINT_GRID,
  parseRegionFileName,
  recordValue,
  regionChunkCodecBytes,
  regionFileName,
  RegionIndex,
  REGION_OPEN_PREFETCH,
  regionIndexEnd,
  SPLINE_WRITER,
  SURFACE_NO_ROW,
  valueMaterial,
  valueRole,
  valueShape,
  valueWetness,
  VOXEL_SIZE_M,
  writeRegion,
  WORLD_GRID_ID,
  BIOME_GRID,
  biomeProbeAt,
  type BiomeFoldEntry,
  type BiomeProbe,
  type ChunkEdge,
  type ChunkGrid,
  type ColumnGridForm,
  type ColumnReader,
  type FoldBox,
  type FoldLayer,
  type PaletteStore,
  type RegionChunkRead,
  type RegionEntry,
  type RegionFilePrefix,
  type RegionFootprint,
  type RegionLayout,
  type SplineVoxelDefinition,
} from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { pickStore, zstdCompress, zstdDecompress } from './voxel-world-files';
import { gridFolder } from './voxel-world-manifest';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { carryMedia, type LayerMediaZones } from './voxel-layer-media';

/** What a job needs of the world: its id and storage. */
export interface LayerWorldInfo {
  readonly worldId: string;
  readonly edge: ChunkEdge;
  readonly layout: RegionLayout;
  readonly footprint: RegionFootprint;
}

/** The cache below the selected layer as a job reads or writes it. */
export interface LayerCacheUse {
  /** The cache's folder (`cache/voxel-layers/<world>/<layer id>/`). */
  readonly dir: string;
  /** The selected layer's place in the stack (1 or more: the base has nothing under it). */
  readonly index: number;
  /** The cache's region files a job may read (their region's key is current). */
  readonly files: readonly string[];
}

/** A column job: one chunk column folded and answered against the compiled files. */
export interface LayerColumnTask {
  readonly kind: 'column';
  readonly worldDir: string;
  readonly world: LayerWorldInfo;
  /** The stack, bottom to top, as the manifest lists it. */
  readonly layers: readonly VoxelLayer[];
  /** The compiled region files of the column's region (the world grid's listing there). */
  readonly compiled: readonly string[];
  readonly cx: number;
  readonly cz: number;
  /** Start from the cache below the selected layer where it holds the column's region (absent: fold from the base). */
  readonly cache?: LayerCacheUse;
  /** The splines writing into the world, in their objects' id order: the spline layer's source. */
  readonly splines?: readonly SplineVoxelDefinition[];
  /** Where the media the compiled files hold are carried through (voxel-layer-media.ts; absent: the world has no body). */
  readonly media?: LayerMediaZones;
  /** The project's biomes as the fold reads them, by resource id: the biome layers' source. */
  readonly biomes?: LayerBiomes;
}

/** The project's biomes as a biome layer's fold reads them, by resource id (a biome the project lacks is left out). */
export type LayerBiomes = Readonly<Record<string, BiomeFoldEntry>>;

/** A cache job: a whole region folded below the selected layer, its cache files written. */
export interface LayerCacheTask {
  readonly kind: 'cache';
  readonly worldDir: string;
  readonly world: LayerWorldInfo;
  readonly layers: readonly VoxelLayer[];
  readonly rx: number;
  readonly rz: number;
  /** The cache's folder and the selected layer's place in the stack. */
  readonly dir: string;
  readonly index: number;
  readonly splines?: readonly SplineVoxelDefinition[];
  readonly biomes?: LayerBiomes;
}

/** A probe job: what a biome layer does at one world column, read on the composite below it (the Rules rail's read). */
export interface LayerProbeTask {
  readonly kind: 'probe';
  readonly worldDir: string;
  readonly world: LayerWorldInfo;
  /** The stack, bottom to top. */
  readonly layers: readonly VoxelLayer[];
  /** The biome layer read. */
  readonly layer: number;
  /** The world column (cells). */
  readonly x: number;
  readonly z: number;
  readonly splines?: readonly SplineVoxelDefinition[];
  readonly biomes?: LayerBiomes;
}

export type LayerTask = LayerColumnTask | LayerCacheTask | LayerProbeTask;

/** A changed chunk of a column as its region file holds it, packed on the thread that folded it (null: air). */
export interface LayerChunkEntry {
  readonly cy: number;
  readonly entry: RegionEntry | null;
}

export interface LayerColumnResult {
  readonly kind: 'column';
  readonly cx: number;
  readonly cz: number;
  /** The chunks whose cells differ from the compiled files. */
  readonly chunks: readonly LayerChunkEntry[];
  readonly cells: number;
  /** DERIVED_PART bits the changed cells feed. */
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  /** Layers folded (the base read counts as none). */
  readonly evaluated: number;
  /** Whether it started from the cache below the selected layer. */
  readonly cached: boolean;
  /** Cells its box held (the column and its ring, over its rows). */
  readonly heldCells: number;
  /** Cells whose media (a body's liquid, its bank's wetness, a fog body's gas) the compiled files held and the fold kept. */
  readonly carried: number;
}

export interface LayerCacheResult {
  readonly kind: 'cache';
  readonly rx: number;
  readonly rz: number;
  /** The cache files written (each region file of the region column that holds a chunk), with their sizes. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly bytes: number }>;
  /** Layers folded over all its columns. */
  readonly evaluated: number;
  /** The most cells one column's box held. */
  readonly heldCells: number;
}

export interface LayerProbeResult {
  readonly kind: 'probe';
  readonly probe: BiomeProbe;
}

export type LayerResult = LayerColumnResult | LayerCacheResult | LayerProbeResult;

/** A stack holding a kind the fold does not evaluate yet: refused by name, never folded as if it were not there. */
export class LayerKindNotBuilt extends Error {
  override readonly name = 'LayerKindNotBuilt';
  constructor(readonly kind: string) {
    super(`the stack holds a ${kind} layer, which the compile does not evaluate yet`);
  }
}

/**
 * A region file read by range: its table once, a chunk's bytes when asked, through one descriptor held for the job.
 * A write of the world puts a new file in place by renaming it over this one, so the job keeps reading the file whose
 * table it read: its offsets never land in another file's bytes while the compile writes batches beside it.
 */
class RangeRegion {
  readonly index: RegionIndex;
  /** The chunks each column of the region holds, by column (cx, cz). */
  readonly columns = new Map<string, number[]>();
  constructor(
    readonly path: string,
    index: RegionIndex,
    private readonly fd: number,
  ) {
    this.index = index;
    const c = { cx: 0, cy: 0, cz: 0 };
    for (let i = 0; i < index.size; i++) {
      index.coordOf(i, c);
      const k = `${c.cx},${c.cz}`;
      let list = this.columns.get(k);
      if (list === undefined) this.columns.set(k, (list = []));
      list.push(c.cy);
    }
  }

  /** The file opened and its table read (null: `missingIsAir` and no file there). */
  static open(path: string, expect: Parameters<typeof RegionIndex.parse>[1]['expect'], missingIsAir = false): RangeRegion | null {
    let fd: number;
    try {
      fd = openSync(path, 'r');
    } catch (e) {
      if (missingIsAir && (e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    try {
      const head = readAt(fd, 0, REGION_OPEN_PREFETCH);
      const end = regionIndexEnd(head);
      const table = head.length >= end ? head.subarray(0, end) : readAt(fd, 0, end);
      return new RangeRegion(path, RegionIndex.parse(table, { expect }), fd);
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  }

  read(cx: number, cy: number, cz: number): RegionChunkRead {
    const i = this.index.find(cx, cy, cz);
    if (i < 0) return { cx, cy, cz, kind: 'air' };
    if (this.index.isUniform(i)) return this.index.read(i, new Uint8Array(0));
    const at = this.index.offsetOf(i);
    return this.index.read(i, readAt(this.fd, at, this.index.storedBytes(i)), at);
  }

  close(): void {
    closeSync(this.fd);
  }
}

function readAt(fd: number, at: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let n = 0;
  while (n < length) {
    const got = readSync(fd, out, n, length - n, at + n);
    if (got === 0) break;
    n += got;
  }
  return out.subarray(0, n);
}

/**
 * One store of region files (a layer's, the compiled grid's, a cache's) read by range, a column at a time; closed at
 * the job's end. `missingIsAir`: a listed file gone is read as air (the compiled grid's: a batch written meanwhile
 * removed a region it emptied); elsewhere a listed file missing is damage, and the job fails.
 */
class RangeStore {
  private readonly regions = new Map<string, RangeRegion | null>();
  constructor(
    private readonly dir: string,
    private readonly grid: ChunkGrid,
    private readonly world: LayerWorldInfo,
    private readonly listed: ReadonlySet<string>,
    private readonly prefix: RegionFilePrefix = 'r',
    private readonly missingIsAir = false,
  ) {}

  close(): void {
    for (const r of this.regions.values()) r?.close();
    this.regions.clear();
  }

  /** The region files of region column (rx, rz) this store lists. */
  private filesOf(rx: number, rz: number): RangeRegion[] {
    const out: RangeRegion[] = [];
    for (const name of this.listed) {
      const at = parseRegionFileName(this.world.layout, name, this.prefix);
      if (at === null || at.rx !== rx || at.rz !== rz) continue;
      let r = this.regions.get(name);
      if (r === undefined) {
        r = RangeRegion.open(join(this.dir, name), { worldId: hexToBytes(this.world.worldId), gridId: WORLD_GRID_ID, layout: this.world.layout, grid: this.grid, footprint: this.world.footprint, rx: at.rx, ry: at.ry, rz: at.rz }, this.missingIsAir);
        this.regions.set(name, r);
      }
      if (r !== null) out.push(r);
    }
    return out;
  }

  /** The rows of chunks it holds in a chunk column. */
  chunksAt(cx: number, cz: number): number[] {
    const side = chunksPerRegionSide(this.grid, this.world.footprint);
    const out: number[] = [];
    for (const r of this.filesOf(Math.floor(cx / side), Math.floor(cz / side))) out.push(...(r.columns.get(`${cx},${cz}`) ?? []));
    return out;
  }

  read(cx: number, cy: number, cz: number): RegionChunkRead {
    const side = chunksPerRegionSide(this.grid, this.world.footprint);
    const rx = Math.floor(cx / side);
    const rz = Math.floor(cz / side);
    const name = regionFileName(this.world.layout, rx, this.world.layout === 'stacked' ? Math.floor(cy / side) : 0, rz, this.prefix);
    if (!this.listed.has(name)) return { cx, cy, cz, kind: 'air' };
    const r = this.filesOf(rx, rz).find((f) => f.path === join(this.dir, name));
    return r === undefined ? { cx, cy, cz, kind: 'air' } : r.read(cx, cy, cz);
  }
}

/** Decodes chunk reads into record values and encodes them back: one scratch store per job. */
export class ChunkCodec {
  private readonly store: PaletteStore;
  private readonly dense;
  constructor(readonly grid: ChunkGrid) {
    this.store = pickStore(grid);
    this.dense = createDenseChunk(grid);
  }

  /** A read's cells into `out` (a chunk's cells, local index order); false: air. Throws on a damaged chunk. */
  values(read: RegionChunkRead, out: Uint32Array): boolean {
    if (read.kind === 'air') return false;
    if (read.kind === 'uniform') {
      out.fill(read.value);
      return true;
    }
    const bytes = regionChunkCodecBytes(this.grid, read, zstdDecompress);
    if (bytes === null) return false;
    const { cx, cy, cz } = read;
    this.store.decodeChunk(cx, cy, cz, bytes);
    this.store.exportChunk(cx, cy, cz, this.dense);
    this.store.dropChunk(cx, cy, cz);
    const d = this.dense;
    for (let i = 0; i < out.length; i++) out[i] = d.material[i] === 0 ? 0 : recordValue(d.material[i]!, d.role[i]!, d.shape[i]!, d.wetness[i]!);
    return true;
  }

  /** A store's chunk as record values into `out` (all 0 where it is absent). */
  fromStore(store: PaletteStore, cx: number, cy: number, cz: number, out: Uint32Array): void {
    const d = this.dense;
    if (!store.exportChunk(cx, cy, cz, d)) {
      out.fill(0);
      return;
    }
    for (let i = 0; i < out.length; i++) out[i] = d.material[i] === 0 ? 0 : recordValue(d.material[i]!, d.role[i]!, d.shape[i]!, d.wetness[i]!);
  }

  /** Codec bytes (null: air) as record values into `out`. */
  fromBytes(cx: number, cy: number, cz: number, bytes: Uint8Array | null, out: Uint32Array): void {
    if (bytes === null) {
      out.fill(0);
      return;
    }
    this.store.decodeChunk(cx, cy, cz, bytes);
    this.fromStore(this.store, cx, cy, cz, out);
    this.store.dropChunk(cx, cy, cz);
  }

  /** Record values written as a store's chunk (an all-air chunk is dropped). */
  intoStore(store: PaletteStore, cx: number, cy: number, cz: number, values: Uint32Array): void {
    const d = this.dense;
    let any = false;
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!;
      if (v !== 0) any = true;
      d.material[i] = valueMaterial(v);
      d.role[i] = valueRole(v);
      d.shape[i] = valueShape(v);
      d.wetness[i] = valueWetness(v);
    }
    if (any) store.importChunk(cx, cy, cz, d);
    else store.dropChunk(cx, cy, cz);
  }

  /** A chunk's cells as codec bytes (null: air). */
  bytes(cx: number, cy: number, cz: number, values: Uint32Array): Uint8Array | null {
    let any = false;
    const d = this.dense;
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!;
      if (v !== 0) any = true;
      d.material[i] = valueMaterial(v);
      d.role[i] = valueRole(v);
      d.shape[i] = valueShape(v);
      d.wetness[i] = valueWetness(v);
    }
    if (!any) return null;
    this.store.importChunk(cx, cy, cz, d);
    const out = this.store.encodeChunk(cx, cy, cz);
    this.store.dropChunk(cx, cy, cz);
    return out;
  }
}

/** A job's reads of the stack's sources. */
class StackSources {
  readonly grid: ChunkGrid;
  readonly worldSeed: number;
  private readonly stores = new Map<string, RangeStore>();
  /** Stores the job opened beside the stack's (the compiled grid's, a cache's): closed with them. */
  private readonly adopted: RangeStore[] = [];
  private readonly grids = new Map<string, ColumnGrid>();
  constructor(
    readonly worldDir: string,
    readonly world: LayerWorldInfo,
    readonly layers: readonly VoxelLayer[],
    readonly splines: readonly SplineVoxelDefinition[] = [],
    readonly biomes: LayerBiomes = {},
  ) {
    this.grid = chunkGrid(world.edge);
    this.worldSeed = layerWorldSeed(hexToBytes(world.worldId));
    for (const l of layers) if (l.on && !LAYER_KIND_TABLE[l.kind].folded) throw new LayerKindNotBuilt(l.kind);
  }

  /** A store the job opened itself, closed with the stack's. */
  adopt(s: RangeStore): RangeStore {
    this.adopted.push(s);
    return s;
  }

  /** The job's files let go of (each store's descriptors). */
  close(): void {
    for (const s of [...this.stores.values(), ...this.adopted]) s.close();
  }

  /** A layer's region store (`r.` cells, or a sculpt layer's `d.` dug store). */
  store(l: VoxelLayer, prefix: RegionFilePrefix = 'r'): RangeStore {
    const key = `${l.id}:${prefix}`;
    let s = this.stores.get(key);
    if (s === undefined) {
      const listed = new Set(l.files.filter((n) => parseRegionFileName(this.world.layout, n, prefix) !== null));
      this.stores.set(key, (s = new RangeStore(join(this.worldDir, layerFolder(l.id)), this.grid, this.world, listed, prefix)));
    }
    return s;
  }

  /** A 2D layer's channels (or its mask's) by world column; null where it lists no grid file anywhere asked. */
  reader(l: VoxelLayer, file: 'c' | 'm', form: ColumnGridForm): ColumnReader {
    const side = chunksPerRegionSide(this.grid, this.world.footprint);
    const listed = new Set(file === 'c' ? l.files : (l.mask?.files ?? []));
    return columnReader(form, this.world.edge, (cx, cz) => {
      const rx = Math.floor(cx / side);
      const rz = Math.floor(cz / side);
      const name = columnGridFileName(file, rx, rz);
      if (!listed.has(name)) return null;
      const key = `${l.id}/${name}`;
      let g = this.grids.get(key);
      if (g === undefined) {
        const bytes = new Uint8Array(readFileSync(join(this.worldDir, layerFolder(l.id), name)));
        g = ColumnGrid.parse(bytes, { worldId: hexToBytes(this.world.worldId), layerId: l.id, rx, rz, edge: this.world.edge, footprint: this.world.footprint, form });
        this.grids.set(key, g);
      }
      return g.tile(cx - rx * side, cz - rz * side, zstdDecompress);
    });
  }

  /** The rows a heightmap layer writes in a chunk column (its bottom up to its highest surface there), or null where its image does not reach. */
  heightmapRows(l: VoxelLayer & { kind: 'heightmap' }, cx: number, cz: number): { lo: number; hi: number } | null {
    const r = this.reader(l, 'c', HEIGHTMAP_GRID);
    const e = this.world.edge;
    let top = -Infinity;
    for (let x = cx * e; x < cx * e + e; x++) {
      for (let z = cz * e; z < cz * e + e; z++) {
        const level = heightmapLevelCells(r.value(0, x, z));
        if (!Number.isNaN(level) && level > top) top = level;
      }
    }
    if (top === -Infinity) return null;
    const bottom = heightmapBottomRow(l);
    return { lo: bottom, hi: Math.max(bottom, Math.ceil(top) - 1) };
  }

  /** The highest cell a height layer can lift a column's top to, above `top` (its old top cell): from its tile's largest raise and target. */
  heightReach(l: VoxelLayer, cx: number, cz: number, top: number): number {
    const r = this.reader(l, 'c', HEIGHT_GRID);
    let raise = 0;
    let target = -Infinity;
    const e = this.world.edge;
    for (let x = cx * e; x < cx * e + e; x++) {
      for (let z = cz * e; z < cz * e + e; z++) {
        raise = Math.max(raise, r.value(0, x, z));
        if (r.value(2, x, z) > 0) target = Math.max(target, r.value(1, x, z));
      }
    }
    return Math.max(top + Math.ceil(raise / LAYER_HEIGHT_STEPS) + 1, Number.isFinite(target) ? Math.ceil(target / LAYER_HEIGHT_STEPS) + 1 : top);
  }
}

/** The world row a heightmap layer's ground starts at. */
export function heightmapBottomRow(l: VoxelLayer & { kind: 'heightmap' }): number {
  return Math.round(l.settings.bottom / VOXEL_SIZE_M);
}

/** Fills a box's rows of one chunk from its cells (local index order). */
function intoBox(box: FoldBox, grid: ChunkGrid, cx: number, cy: number, cz: number, cells: Uint32Array, values: Uint32Array): void {
  const e = grid.edge;
  for (let lx = 0; lx < e; lx++) {
    const bx = cx * e + lx - box.ox;
    if (bx < 0 || bx >= box.sx) continue;
    for (let lz = 0; lz < e; lz++) {
      const bz = cz * e + lz - box.oz;
      if (bz < 0 || bz >= box.sz) continue;
      const base = (bx * box.sz + bz) * box.sy;
      for (let ly = 0; ly < e; ly++) {
        const by = cy * e + ly - box.oy;
        if (by < 0 || by >= box.sy) continue;
        values[base + by] = cells[localIndex(grid, lx, ly, lz)]!;
      }
    }
  }
}

/** One chunk's cells out of a box (local index order). */
function outOfBox(box: FoldBox, grid: ChunkGrid, cx: number, cy: number, cz: number, out: Uint32Array): void {
  const e = grid.edge;
  for (let lx = 0; lx < e; lx++) {
    const base = (cx * e + lx - box.ox) * box.sz;
    for (let lz = 0; lz < e; lz++) {
      const col = (base + cz * e + lz - box.oz) * box.sy;
      for (let ly = 0; ly < e; ly++) out[localIndex(grid, lx, ly, lz)] = box.values[col + cy * e + ly - box.oy]!;
    }
  }
}

/** The layers above the base as the fold reads them over a box, and the chunk rows their stores hold in the column. */
function foldLayersOver(src: StackSources, layers: readonly VoxelLayer[], box: FoldBox, codec: ChunkCodec): FoldLayer[] {
  const out: FoldLayer[] = [{ id: 0, kind: 'base' }];
  const g = src.grid;
  const e = g.edge;
  const cells = new Uint32Array(g.cellsPerChunk);
  /** A store's cells over the box. */
  const intoBoxFrom = (s: RangeStore, into: Uint32Array): void => {
    for (let cx = Math.floor(box.ox / e); cx <= Math.floor((box.ox + box.sx - 1) / e); cx++) {
      for (let cz = Math.floor(box.oz / e); cz <= Math.floor((box.oz + box.sz - 1) / e); cz++) {
        for (const cy of s.chunksAt(cx, cz)) if (codec.values(s.read(cx, cy, cz), cells)) intoBox(box, g, cx, cy, cz, cells, into);
      }
    }
  };
  for (const l of layers) {
    if (!l.on) continue;
    switch (l.kind) {
      case 'base':
        break;
      case 'sculpt': {
        const own = { cells: new Uint32Array(box.values.length), dug: new Uint32Array(box.values.length) };
        intoBoxFrom(src.store(l, 'r'), own.cells);
        intoBoxFrom(src.store(l, 'd'), own.dug);
        out.push({ id: l.id, kind: 'sculpt', ...own });
        break;
      }
      case 'city': {
        const own = new Uint32Array(box.values.length);
        intoBoxFrom(src.store(l), own);
        out.push({ id: l.id, kind: 'city', cells: own });
        break;
      }
      case 'height':
        out.push({ id: l.id, kind: 'height', grid: src.reader(l, 'c', HEIGHT_GRID), mask: l.mask?.on === true ? src.reader(l, 'm', MASK_GRID) : null });
        break;
      case 'paint':
        out.push({ id: l.id, kind: 'paint', depthM: l.settings.depthM, grid: src.reader(l, 'c', PAINT_GRID), mask: l.mask?.on === true ? src.reader(l, 'm', MASK_GRID) : null });
        break;
      case 'spline': {
        const meets = src.splines.filter((d) => {
          const b = SPLINE_WRITER.box(d);
          return b !== null && b.minX < box.ox + box.sx && b.maxX >= box.ox && b.minZ < box.oz + box.sz && b.maxZ >= box.oz;
        });
        out.push({ id: l.id, kind: 'spline', edge: src.world.edge, definitions: meets });
        break;
      }
      case 'heightmap':
        out.push({ id: l.id, kind: 'heightmap', levels: src.reader(l, 'c', HEIGHTMAP_GRID), mask: l.mask?.on === true ? src.reader(l, 'm', MASK_GRID) : null, bottom: heightmapBottomRow(l), material: l.settings.material });
        break;
      case 'biome': {
        const biomes = new Map<number, BiomeFoldEntry>();
        for (const e of l.settings.biomes) {
          const b = Object.hasOwn(src.biomes, e.biome) ? src.biomes[e.biome] : undefined;
          if (b !== undefined) biomes.set(e.id, b);
        }
        out.push({ id: l.id, kind: 'biome', grid: src.reader(l, 'c', BIOME_GRID), mask: l.mask?.on === true ? src.reader(l, 'm', MASK_GRID) : null, blend: l.settings.blend, biomes });
        break;
      }
      case 'groups':
        out.push({ id: l.id, kind: 'groups', groups: l.settings });
        break;
      case 'props':
        out.push({ id: l.id, kind: 'props' });
        break;
      default:
        throw new LayerKindNotBuilt(l.kind);
    }
  }
  return out;
}

/**
 * The chunk rows a column is folded over: every row a 3D store holds there, the rows of each spline's course box that
 * meets the column, then as high as a height layer can lift its top.
 */
function columnRows(src: StackSources, layers: readonly VoxelLayer[], start: RangeStore, cx: number, cz: number): { lo: number; hi: number } | null {
  const rows: number[] = [...start.chunksAt(cx, cz)];
  const e = src.grid.edge;
  for (const l of layers) {
    if (!l.on) continue;
    if (l.kind === 'sculpt') rows.push(...src.store(l, 'r').chunksAt(cx, cz), ...src.store(l, 'd').chunksAt(cx, cz));
    if (l.kind === 'city') rows.push(...src.store(l).chunksAt(cx, cz));
    if (l.kind === 'heightmap') {
      const h = src.heightmapRows(l, cx, cz);
      if (h !== null) rows.push(Math.floor(h.lo / e), Math.floor(h.hi / e));
    }
    if (l.kind !== 'spline') continue;
    for (const d of src.splines) {
      const b = SPLINE_WRITER.box(d);
      if (b === null || b.maxX < cx * e || b.minX >= cx * e + e || b.maxZ < cz * e || b.minZ >= cz * e + e) continue;
      rows.push(Math.floor(b.minY / e), Math.floor(b.maxY / e));
    }
  }
  if (rows.length === 0) return null;
  const lo = Math.min(...rows);
  let hi = Math.max(...rows);
  for (const l of layers) if (l.on && l.kind === 'height') hi = Math.max(hi, Math.floor(src.heightReach(l, cx, cz, (hi + 1) * e - 1) / e));
  return { lo, hi };
}

/** The ring the stack's layers read round a column (every reach the fold sums). */
function stackRing(layers: readonly VoxelLayer[]): number {
  return foldRing(layers.filter((l) => l.on).map((l) => ({ id: l.id, kind: l.kind }) as FoldLayer));
}

/** Folds one column: `start` holds the composite the fold begins from, `layers` the layers folded over it. */
function foldColumn(src: StackSources, codec: ChunkCodec, start: RangeStore, layers: readonly VoxelLayer[], cx: number, cz: number): { box: FoldBox; evaluated: number; held: number } | null {
  const rows = columnRows(src, layers, start, cx, cz);
  if (rows === null) return null;
  const g = src.grid;
  const e = g.edge;
  const cells = new Uint32Array(g.cellsPerChunk);
  let held = 0;
  let evaluated = 0;
  const read = (box: FoldBox): void => {
    held = box.values.length;
    for (let x = Math.floor(box.ox / e); x <= Math.floor((box.ox + box.sx - 1) / e); x++) {
      for (let z = Math.floor(box.oz / e); z <= Math.floor((box.oz + box.sz - 1) / e); z++) {
        for (let y = rows.lo; y <= rows.hi; y++) if (codec.values(start.read(x, y, z), cells)) intoBox(box, g, x, y, z, cells, box.values);
      }
    }
  };
  const over = (box: FoldBox): FoldLayer[] => {
    const ls = foldLayersOver(src, layers, box, codec);
    evaluated += ls.length - 1;
    return ls;
  };
  const box = foldChunkColumn(cx, cz, e, rows.lo * e, (rows.hi - rows.lo + 1) * e, stackRing(layers), read, over, { worldSeed: src.worldSeed });
  return { box, evaluated, held };
}

/** The stack's layers from `from` up, and the store the fold starts from there. */
function startOf(src: StackSources, task: LayerColumnTask): { start: RangeStore; layers: readonly VoxelLayer[]; cached: boolean } {
  const c = task.cache;
  const side = chunksPerRegionSide(src.grid, task.world.footprint);
  const rx = Math.floor(task.cx / side);
  const rz = Math.floor(task.cz / side);
  const usable = c?.files.filter((n) => {
    const at = parseRegionFileName(task.world.layout, n);
    return at !== null && at.rx === rx && at.rz === rz;
  });
  if (c !== undefined && usable !== undefined && usable.length > 0) return { start: src.adopt(new RangeStore(c.dir, src.grid, task.world, new Set(usable))), layers: task.layers.slice(c.index), cached: true };
  return { start: src.store(task.layers[0]!), layers: task.layers.slice(1), cached: false };
}

/** A column job: the column folded and compared with the compiled files. */
export function foldLayerColumn(task: LayerColumnTask): LayerColumnResult {
  const src = new StackSources(task.worldDir, task.world, task.layers, task.splines, task.biomes);
  try {
    const codec = new ChunkCodec(src.grid);
    const compiled = src.adopt(new RangeStore(join(task.worldDir, gridFolder(WORLD_GRID_ID)), src.grid, task.world, new Set(task.compiled), 'r', true));
    const { start, layers, cached } = startOf(src, task);
    const folded = foldColumn(src, codec, start, layers, task.cx, task.cz);
    const g = src.grid;
    const e = g.edge;
    const was = new Uint32Array(g.cellsPerChunk);
    const now = new Uint32Array(g.cellsPerChunk);
    const chunks: LayerChunkEntry[] = [];
    const swaps = new Set<number>();
    let cells = 0;
    let parts = 0;
    let carried = 0;
    const rows = new Set(compiled.chunksAt(task.cx, task.cz));
    if (folded !== null) for (let y = folded.box.oy / e; y < (folded.box.oy + folded.box.sy) / e; y++) rows.add(y);
    for (const cy of [...rows].sort((a, b) => a - b)) {
      if (!codec.values(compiled.read(task.cx, cy, task.cz), was)) was.fill(0);
      const inBox = folded !== null && cy * e >= folded.box.oy && cy * e < folded.box.oy + folded.box.sy;
      if (inBox) outOfBox(folded.box, g, task.cx, cy, task.cz, now);
      else now.fill(0);
      if (task.media !== undefined) carried += carryMedia(g, task.cx, cy, task.cz, was, now, task.media);
      let changed = 0;
      for (let i = 0; i < now.length; i++) {
        const a = was[i]!;
        const b = now[i]!;
        if (a === b) continue;
        changed++;
        parts |= changeFeeds(a, b);
        if (valueMaterial(a) !== valueMaterial(b)) swaps.add(materialSwap(valueMaterial(a), valueMaterial(b)));
      }
      if (changed === 0) continue;
      cells += changed;
      const bytes = codec.bytes(task.cx, cy, task.cz, now);
      chunks.push({ cy, entry: bytes === null ? null : packRegionChunk(g, task.cx, cy, task.cz, bytes, 'zstd', zstdCompress) });
    }
    return { kind: 'column', cx: task.cx, cz: task.cz, chunks, cells, parts, materialSwaps: [...swaps].sort((a, b) => a - b), evaluated: folded?.evaluated ?? 0, cached, heldCells: folded?.held ?? 0, carried };
  } finally {
    src.close();
  }
}

/** A cache job: every column of a region folded below the selected layer, its cache files written. */
export function foldLayerCache(task: LayerCacheTask): LayerCacheResult {
  const src = new StackSources(task.worldDir, task.world, task.layers, task.splines, task.biomes);
  try {
    const codec = new ChunkCodec(src.grid);
    const g = src.grid;
    const e = g.edge;
    const side = chunksPerRegionSide(g, task.world.footprint);
    const below = task.layers.slice(1, task.index);
    const start = src.store(task.layers[0]!);
    const now = new Uint32Array(g.cellsPerChunk);
    const byFile = new Map<string, { ry: number; entries: RegionEntry[] }>();
    let evaluated = 0;
    let heldCells = 0;
    for (let cx = task.rx * side; cx < task.rx * side + side; cx++) {
      for (let cz = task.rz * side; cz < task.rz * side + side; cz++) {
        const folded = foldColumn(src, codec, start, below, cx, cz);
        if (folded === null) continue;
        evaluated += folded.evaluated;
        heldCells = Math.max(heldCells, folded.held);
        for (let cy = folded.box.oy / e; cy < (folded.box.oy + folded.box.sy) / e; cy++) {
          outOfBox(folded.box, g, cx, cy, cz, now);
          const bytes = codec.bytes(cx, cy, cz, now);
          if (bytes === null) continue;
          const ry = task.world.layout === 'stacked' ? Math.floor(cy / side) : 0;
          const name = regionFileName(task.world.layout, task.rx, ry, task.rz);
          let f = byFile.get(name);
          if (f === undefined) byFile.set(name, (f = { ry, entries: [] }));
          f.entries.push(packRegionChunk(g, cx, cy, cz, bytes, 'zstd', zstdCompress));
        }
      }
    }
    mkdirSync(task.dir, { recursive: true });
    const files: { name: string; bytes: number }[] = [];
    for (const [name, f] of [...byFile].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const bytes = writeRegion({ worldId: hexToBytes(task.world.worldId), gridId: WORLD_GRID_ID, layout: task.world.layout, grid: g, footprint: task.world.footprint, rx: task.rx, ry: f.ry, rz: task.rz, compressor: 'zstd' }, f.entries);
      // A cache is this process's own: written beside its name, then renamed over it.
      const tmp = join(task.dir, `.${name}.tmp-${process.pid}`);
      writeFileSync(tmp, bytes);
      renameSync(tmp, join(task.dir, name));
      files.push({ name, bytes: bytes.length });
    }
    // A file of an earlier cache of this region that now holds nothing goes.
    for (const name of readdirSync(task.dir)) {
      const at = parseRegionFileName(task.world.layout, name);
      if (at !== null && at.rx === task.rx && at.rz === task.rz && !byFile.has(name)) rmSync(join(task.dir, name), { force: true });
    }
    return { kind: 'cache', rx: task.rx, rz: task.rz, files, evaluated, heldCells };
  } finally {
    src.close();
  }
}

/**
 * The composite of a stack's bottom layers over chunks (`layers`: the base first, up to and with the layer whose
 * view a stroke edits), as codec bytes a chunk (null: air), folded a chunk column at a time as a compile folds it.
 * Chunks outside a column's folded rows are air: nothing of these layers reaches there.
 */
export function foldLayerView(worldDir: string, world: LayerWorldInfo, layers: readonly VoxelLayer[], chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, splines: readonly SplineVoxelDefinition[] = [], biomes: LayerBiomes = {}): Map<string, Uint8Array | null> {
  const src = new StackSources(worldDir, world, layers, splines, biomes);
  try {
    const codec = new ChunkCodec(src.grid);
    const e = src.grid.edge;
    const byColumn = new Map<string, number[]>();
    for (const c of chunks) {
      const k = `${c.cx},${c.cz}`;
      const list = byColumn.get(k);
      if (list === undefined) byColumn.set(k, [c.cy]);
      else list.push(c.cy);
    }
    const out = new Map<string, Uint8Array | null>();
    const now = new Uint32Array(src.grid.cellsPerChunk);
    for (const [k, rows] of byColumn) {
      const [cx, cz] = k.split(',').map(Number) as [number, number];
      const folded = foldColumn(src, codec, src.store(layers[0]!), layers.slice(1), cx, cz);
      for (const cy of rows) {
        const inBox = folded !== null && cy * e >= folded.box.oy && cy * e < folded.box.oy + folded.box.sy;
        if (!inBox) {
          out.set(`${cx},${cy},${cz}`, null);
          continue;
        }
        outOfBox(folded.box, src.grid, cx, cy, cz, now);
        out.set(`${cx},${cy},${cz}`, codec.bytes(cx, cy, cz, now));
      }
    }
    return out;
  } finally {
    src.close();
  }
}

/**
 * The height of each column's top surface (height steps; NaN: no top) of the composite of a stack's bottom layers
 * (`layers`: the base first, up to and with the layer a column stroke reads at), over chunk columns, folded as a
 * compile folds them. By chunk column (`cx,cz`): its columns, x fastest.
 */
export function foldColumnHeights(worldDir: string, world: LayerWorldInfo, layers: readonly VoxelLayer[], columns: ReadonlyArray<readonly [number, number]>, splines: readonly SplineVoxelDefinition[] = [], biomes: LayerBiomes = {}): Map<string, Float64Array> {
  const src = new StackSources(worldDir, world, layers, splines, biomes);
  try {
    const codec = new ChunkCodec(src.grid);
    const e = src.grid.edge;
    const out = new Map<string, Float64Array>();
    for (const [cx, cz] of columns) {
      const h = new Float64Array(e * e).fill(Number.NaN);
      const folded = foldColumn(src, codec, src.store(layers[0]!), layers.slice(1), cx, cz);
      if (folded !== null) {
        const b = folded.box;
        for (let x = 0; x < e; x++) {
          for (let z = 0; z < e; z++) {
            const c = x * b.sz + z;
            const t = columnTop(b, c);
            if (t !== SURFACE_NO_ROW) h[z * e + x] = columnHeight(b, c, t);
          }
        }
      }
      out.set(`${cx},${cz}`, h);
    }
    return out;
  } finally {
    src.close();
  }
}

/**
 * A probe job: the composite below a biome layer folded over the column's chunk column with the ring the layer reads
 * round it, and the layer's choice at the column read back (`biomeProbeAt`: the fold's own arithmetic).
 */
export function probeLayerBiome(task: LayerProbeTask): LayerProbeResult {
  const at = task.layers.findIndex((l) => l.id === task.layer);
  const l = task.layers[at];
  if (l === undefined || l.kind !== 'biome' || at === 0) throw new Error(`layer ${task.layer} is not a biome layer of the stack`);
  const below = task.layers.slice(0, at);
  const src = new StackSources(task.worldDir, task.world, below, task.splines, task.biomes);
  try {
    const codec = new ChunkCodec(src.grid);
    const e = src.grid.edge;
    const cx = Math.floor(task.x / e);
    const cz = Math.floor(task.z / e);
    const start = src.store(below[0]!);
    const over = below.slice(1);
    const rows = columnRows(src, over, start, cx, cz);
    const biomes = new Map<number, BiomeFoldEntry>();
    for (const b of l.settings.biomes) {
      const found = task.biomes !== undefined && Object.hasOwn(task.biomes, b.biome) ? task.biomes[b.biome] : undefined;
      if (found !== undefined) biomes.set(b.id, found);
    }
    let box: FoldBox | null = null;
    if (rows !== null) {
      const cells = new Uint32Array(src.grid.cellsPerChunk);
      const read = (b: FoldBox): void => {
        for (let x = Math.floor(b.ox / e); x <= Math.floor((b.ox + b.sx - 1) / e); x++) {
          for (let z = Math.floor(b.oz / e); z <= Math.floor((b.oz + b.sz - 1) / e); z++) {
            for (let y = rows.lo; y <= rows.hi; y++) if (codec.values(start.read(x, y, z), cells)) intoBox(b, src.grid, x, y, z, cells, b.values);
          }
        }
      };
      // The ring of the layers below and the biome layer's own (the surface fields round the column).
      box = foldChunkColumn(cx, cz, e, rows.lo * e, (rows.hi - rows.lo + 1) * e, stackRing([...over, l]), read, (b) => foldLayersOver(src, over, b, codec), { worldSeed: src.worldSeed }, true);
    }
    const probe = biomeProbeAt(box, l.id, src.reader(l, 'c', BIOME_GRID), l.mask?.on === true ? src.reader(l, 'm', MASK_GRID) : null, l.settings.blend, biomes, src.worldSeed, task.x, task.z);
    return { kind: 'probe', probe };
  } finally {
    src.close();
  }
}

/** A fold job of any kind, run in this thread (the worker threads run the same). */
export function runLayerTask(task: LayerTask): LayerResult {
  return task.kind === 'column' ? foldLayerColumn(task) : task.kind === 'cache' ? foldLayerCache(task) : probeLayerBiome(task);
}
