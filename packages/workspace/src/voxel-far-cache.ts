/**
 * A voxel world's far cache on disk: the far tree's kept nodes
 * (@thirdlight/voxel far-tree.ts) built from the world's region files.
 *
 * Layout: a folder per world (by default `cache/voxel-far/<world>/` in the
 * project, which the project's `.gitignore` keeps out of git) holding
 * `far.json` (format, the world's id, edge and footprint, the levels kept,
 * the world revision it was built from, and per level its region files,
 * nodes and bytes) and a folder `L<level>/` per kept level. A level's nodes
 * are stored exactly as chunks are, in region files of the same format
 * (stacked, the world's footprint, the world's id), at the level's node
 * coordinates: node (nx, ny, nz) of level L is "chunk" (nx, ny, nz) of that
 * level's files. So the cache is read by range, checked and decoded with the
 * code that reads the world, and an export ships its files beside the
 * world's.
 *
 * The cache is derived: the same world gives the same bytes, whichever
 * order or process builds it. A full build works one region column at a
 * time (the levels up to a region's size), then the levels above from those
 * nodes; a rebuild after an edit builds exactly the changed chunks'
 * ancestors at the kept levels, reading their untouched children from the
 * cache, and rewrites only the files holding them.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildFarNode,
  chunkGrid,
  createDenseChunk,
  denseRecordAt,
  GridFrame,
  gridWorldCellBox,
  localIndex,
  resampleGridInto,
  valueMaterial,
  valueRole,
  valueShape,
  valueWetness,
  VOXEL_SIZE_M,
  type GridCellBox,
  type GridPlacement,
  chunksPerRegionSide,
  composedChunkCodec,
  FAR_BRICK_BUILD,
  FAR_BRICKS_BLOB_VERSION,
  FAR_CACHE_FORMAT,
  FAR_CACHE_FORMATS_READ,
  FAR_MIN_LEVEL,
  FAR_LIQUID_CHANNEL_VERSION,
  FAR_GAS_CHANNEL_VERSION,
  decodeFarGasChannel,
  encodeFarGasChannel,
  farGasLevels,
  FarGasTops,
  type FarGasChannel,
  type FarGasNodeChannel,
  farLiquidLevels,
  FarLiquidTops,
  type FarLiquidNodeChannel,
  SEA_MASK_FILE,
  decodeFarLiquidChannel,
  decodeSeaMask,
  encodeFarLiquidChannel,
  encodeSeaMask,
  type FarLiquidChannel,
  type SeaMask,
  type SeaSpec,
  seaComposedCodec,
  seaOpenStart,
  seaOpenThrough,
  seaReaches,
  seaTopChunk,
  WORLD_CELL_MIN_Y,
  regionChunkCodecBytes,
  farBrickDirty,
  farAncestors,
  FarNodeIndex,
  farTopLevel,
  mipNodeKey,
  packRegionChunk,
  parseRegionFileName,
  regionFilesColumns,
  regionFileName,
  RegionIndex,
  REGION_ENTRY_BYTES,
  WORLD_GRID_ID,
  writeRegion,
  type ChunkGrid,
  type FarCells,
  type FarSource,
  type MipNode,
  type PaletteStore,
  type RegionChunkRead,
  type RegionEntry,
  type RegionFootprint,
  type RegionLayout,
} from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { gridFolder, propsFolder, readVoxelWorldManifest, type VoxelWorldManifest } from './voxel-worlds';
import { pickStore, zstdCompress, zstdDecompress } from './voxel-world-files';
import { writeAtomic } from './write';
import type { FarChannelRebuild } from './voxel-far-liquid-build';
import { bakedEntry, bakeFarBricks, farBakeStore, farBrickContentKey, farBricksFolder, FarRebuiltStore, inThreadFarBake, runFarBakeTask, type FarBakeResult, type FarBakeRunner, type FarBakeTask, type FarBricksRebuild } from './voxel-far-bake';

/** The far cache's manifest file in its folder. */
export const FAR_CACHE_MANIFEST = 'far.json';

/** Where a project keeps its worlds' far caches (project-relative; under `cache/`, never committed). */
export const FAR_CACHE_SEGMENTS = ['cache', 'voxel-far'] as const;

/** A project's far cache folder for one world. */
export function farCacheDir(projectDir: string, world: string): string {
  return join(projectDir, ...FAR_CACHE_SEGMENTS, world);
}

/** The folder of a kept level's region files inside a far cache. */
export function farLevelFolder(level: number): string {
  return `L${level}`;
}

/** The far cache layout's region layout: nodes stack like chunks. */
export const FAR_LAYOUT: RegionLayout = 'stacked';

export interface FarCacheLevel {
  readonly level: number;
  /** Its region files (sorted). */
  readonly regions: readonly string[];
  /** Nodes that hold anything. */
  readonly nodes: number;
  /** Bytes of its region files. */
  readonly bytes: number;
}

export interface FarCacheManifest {
  readonly format: number;
  readonly worldId: string;
  readonly edge: number;
  readonly footprint: RegionFootprint;
  readonly minLevel: number;
  readonly maxLevel: number;
  /** The world revision the cache was built from (a cache of another revision is stale). */
  readonly revision: number;
  readonly levels: readonly FarCacheLevel[];
  /** Format 2: every kept node's bricks baked beside it (`B<level>/`), by this build and encoding; absent in format 1. */
  readonly bricks?: FarCacheBricks;
  /** Format 3: the fine levels baked (voxel-far-fine.ts); absent: none (formats 1 and 2, or a world baked to 2 m). */
  readonly fine?: FarCacheFine;
  /** Format 4: the kept nodes' liquid channel (`Q<level>/`, far-liquid.ts); absent: not built (format 3, or none built yet). */
  readonly liquid?: FarCacheLiquid;
  /** Format 5: the kept nodes' gas channel (`G<level>/`, far-gas.ts); absent: not built (format 4, or none built yet). */
  readonly gas?: FarCacheGas;
}

/** A far cache's liquid channel: the blob's version and, per kept level, the region files holding its nodes' channels. */
export interface FarCacheLiquid {
  /** The channel blob's version (`FAR_LIQUID_CHANNEL_VERSION`). */
  readonly version: number;
  readonly levels: readonly FarCacheLevel[];
}

/** The folder of a kept level's liquid channel inside a far cache. */
export function farLiquidFolder(level: number): string {
  return `Q${level}`;
}

/** A far cache's gas channel: a record of the liquid's shape (the gas blob's version, the region files a kept level). */
export type FarCacheGas = FarCacheLiquid;

/** The folder of a kept level's gas channel inside a far cache. */
export function farGasFolder(level: number): string {
  return `G${level}`;
}

/**
 * A far cache's fine levels (levels below its kept ones, far-fine-bake.ts), baked by region column: the level they are
 * baked toward, the build and encoding, and per fine level its files and the columns baked so far.
 */
export interface FarCacheFine {
  /** The finest level the bake goes down to (0: 0.5 m, 1: 1 m). */
  readonly bakeLevel: number;
  /** The fine build's version (`FAR_FINE_BAKE_BUILD`). */
  readonly build: number;
  /** The encoding's version (`FAR_BRICKS_BLOB_VERSION`). */
  readonly blob: number;
  /** Coarsest first. */
  readonly levels: readonly FarCacheFineLevel[];
}

/** A fine level's region files, nodes and bytes, and the level's region columns baked (`rx,rz` at the level's node coordinates, sorted). */
export interface FarCacheFineLevel extends FarCacheLevel {
  readonly columns: readonly string[];
}

/** A far cache's baked bricks: how they were made and, per kept level, their region files. */
export interface FarCacheBricks {
  /** The encoding's version (`FAR_BRICKS_BLOB_VERSION`). */
  readonly blob: number;
  readonly scale: number;
  readonly occlusion: boolean;
  readonly levels: readonly FarCacheLevel[];
}

/** The bricks record of a cache baked now. */
function bricksRecord(levels: readonly FarCacheLevel[]): FarCacheBricks {
  return { blob: FAR_BRICKS_BLOB_VERSION, scale: FAR_BRICK_BUILD.scale, occlusion: FAR_BRICK_BUILD.occlusion === true, levels };
}

/** Why a cache's baked bricks are not this build's (null: they are). */
function bricksStale(b: FarCacheBricks | undefined): string | null {
  if (b === undefined) return 'no baked bricks';
  const now = bricksRecord([]);
  return b.blob !== now.blob || b.scale !== now.scale || b.occlusion !== now.occlusion ? 'bricks baked by another build' : null;
}

export function manifestBytes(m: FarCacheManifest): Uint8Array {
  const ordered = {
    format: m.format,
    worldId: m.worldId,
    edge: m.edge,
    footprint: m.footprint,
    minLevel: m.minLevel,
    maxLevel: m.maxLevel,
    revision: m.revision,
    levels: m.levels.map((l) => ({ level: l.level, regions: l.regions, nodes: l.nodes, bytes: l.bytes })),
    ...(m.bricks !== undefined ? { bricks: { blob: m.bricks.blob, scale: m.bricks.scale, occlusion: m.bricks.occlusion, levels: m.bricks.levels.map((l) => ({ level: l.level, regions: l.regions, nodes: l.nodes, bytes: l.bytes })) } } : {}),
    ...(m.fine !== undefined ? { fine: { bakeLevel: m.fine.bakeLevel, build: m.fine.build, blob: m.fine.blob, levels: m.fine.levels.map((l) => ({ level: l.level, regions: l.regions, nodes: l.nodes, bytes: l.bytes, columns: l.columns })) } } : {}),
    ...(m.liquid !== undefined ? { liquid: { version: m.liquid.version, levels: m.liquid.levels.map((l) => ({ level: l.level, regions: l.regions, nodes: l.nodes, bytes: l.bytes })) } } : {}),
    ...(m.gas !== undefined ? { gas: { version: m.gas.version, levels: m.gas.levels.map((l) => ({ level: l.level, regions: l.regions, nodes: l.nodes, bytes: l.bytes })) } } : {}),
  };
  return new TextEncoder().encode(`${JSON.stringify(ordered, null, 2)}\n`);
}

/**
 * Reads a far cache's manifest; throws when it is missing or of a format no
 * reader takes (build it again). A format-1 cache reads as one without baked
 * bricks, a format-2 one without fine levels, a format-3 one without the
 * liquid channel, a format-4 one without the gas channel.
 */
export function readFarCacheManifest(cacheDir: string): FarCacheManifest {
  const o = JSON.parse(readFileSync(join(cacheDir, FAR_CACHE_MANIFEST), 'utf8')) as FarCacheManifest;
  if (!FAR_CACHE_FORMATS_READ.includes(o.format)) throw new Error(`far cache format ${String(o.format)}, expected one of ${FAR_CACHE_FORMATS_READ.join(', ')}`);
  return o.format === 1 ? { ...o, bricks: undefined, fine: undefined, liquid: undefined, gas: undefined } : o.format === 2 ? { ...o, fine: undefined, liquid: undefined, gas: undefined } : o.format === 3 ? { ...o, liquid: undefined, gas: undefined } : o.format === 4 ? { ...o, gas: undefined } : o;
}

/** Writes a far cache's manifest (whole, through the durable write). */
export function writeFarCacheManifest(cacheDir: string, m: FarCacheManifest): void {
  writeFarCacheFile(cacheDir, FAR_CACHE_MANIFEST, manifestBytes(m));
}

/** A parsed region file and its bytes. */
interface OpenFile {
  readonly index: RegionIndex;
  readonly bytes: Uint8Array;
}

/** Region files read whole, a few kept (a build reads one column's files, then the next column's). */
class FileCache {
  private readonly files = new Map<string, OpenFile | null>();
  constructor(private readonly keep: number) {}
  get(path: string, read: () => OpenFile | null): OpenFile | null {
    const had = this.files.get(path);
    if (had !== undefined) {
      this.files.delete(path);
      this.files.set(path, had);
      return had;
    }
    const f = read();
    this.files.set(path, f);
    while (this.files.size > this.keep) this.files.delete(this.files.keys().next().value!);
    return f;
  }
}

/** Decodes a region read into cells (null: air; a uniform chunk stays its value). */
export function readCells(grid: ChunkGrid, store: PaletteStore, r: RegionChunkRead): FarCells {
  if (r.kind === 'air') return null;
  if (r.kind === 'uniform') return r.value;
  const bytes = regionChunkCodecBytes(grid, r, zstdDecompress);
  if (bytes === null) return null;
  store.decodeChunk(r.cx, r.cy, r.cz, bytes);
  const out = createDenseChunk(grid);
  const any = store.exportChunk(r.cx, r.cy, r.cz, out);
  store.dropChunk(r.cx, r.cy, r.cz);
  return any ? out : null;
}

/** A node's (or chunk's) region entry from its cells (null: air, no entry). */
function cellsEntry(grid: ChunkGrid, store: PaletteStore, n: { nx: number; ny: number; nz: number }, cells: FarCells): RegionEntry | null {
  if (cells === null) return null;
  if (typeof cells === 'number') return { cx: n.nx, cy: n.ny, cz: n.nz, uniform: cells };
  store.importChunk(n.nx, n.ny, n.nz, cells);
  const bytes = store.encodeChunk(n.nx, n.ny, n.nz);
  store.dropChunk(n.nx, n.ny, n.nz);
  return bytes === null ? null : packRegionChunk(grid, n.nx, n.ny, n.nz, bytes, 'zstd', zstdCompress);
}

/**
 * Replaces (or, for null bytes, removes) a cache file through the durable
 * write, whatever it held: the cache is derived, rebuilt rather than merged.
 */
export function writeFarCacheFile(dir: string, name: string, bytes: Uint8Array | null): void {
  if (bytes === null) {
    rmSync(join(dir, name), { force: true });
    return;
  }
  const out = writeAtomic({ dir, target: name, bytes, allowedPreHashes: [], previousHash: null });
  if (!out.ok) throw new Error(`${join(dir, name)}: not written`);
}

/**
 * Region files of chunks or nodes at one level, read whole by name from a
 * folder (the world's grid folder, or a far cache's level folder).
 */
export class RegionFolder {
  private readonly files: FileCache;
  constructor(
    readonly dir: string,
    readonly grid: ChunkGrid,
    readonly worldId: Uint8Array,
    readonly footprint: RegionFootprint,
    readonly layout: RegionLayout,
    readonly listed: ReadonlySet<string>,
    keep = 16,
    readonly gridId = WORLD_GRID_ID,
  ) {
    this.files = new FileCache(keep);
  }

  file(rx: number, ry: number, rz: number): OpenFile | null {
    const name = regionFileName(this.layout, rx, this.layout === 'stacked' ? ry : 0, rz);
    if (!this.listed.has(name)) return null;
    return this.files.get(join(this.dir, name), () => {
      const bytes = new Uint8Array(readFileSync(join(this.dir, name)));
      const expect = { worldId: this.worldId, gridId: this.gridId, layout: this.layout, grid: this.grid, footprint: this.footprint, rx, ry: this.layout === 'stacked' ? ry : 0, rz };
      return { index: RegionIndex.parse(bytes, { expect }), bytes };
    });
  }

  /** The read of chunk (cx, cy, cz) at this folder's level. Throws on a damaged chunk or file. */
  read(cx: number, cy: number, cz: number): RegionChunkRead {
    const side = chunksPerRegionSide(this.grid, this.footprint);
    const f = this.file(Math.floor(cx / side), Math.floor(cy / side), Math.floor(cz / side));
    if (f === null) return { cx, cy, cz, kind: 'air' };
    const i = f.index.find(cx, cy, cz);
    return i < 0 ? { cx, cy, cz, kind: 'air' } : f.index.read(i, f.bytes);
  }
}

/**
 * A lattice's chunk as its readers see it: its own region read with its prop
 * overlay's laid over it (one composition, `composedChunkCodec`); the read as
 * stored where the overlay holds nothing there. Throws on a damaged chunk.
 */
function readComposed(grid: ChunkGrid, own: RegionFolder, props: RegionFolder | null, cx: number, cy: number, cz: number): RegionChunkRead {
  const r = own.read(cx, cy, cz);
  if (props === null) return r;
  const p = props.read(cx, cy, cz);
  if (p.kind === 'air' || r.kind === 'damaged') return r;
  if (p.kind === 'damaged') return { cx, cy, cz, kind: 'damaged', reason: `prop overlay: ${p.reason}` };
  const bytes = composedChunkCodec(grid, r, p, zstdDecompress);
  return bytes === null ? { cx, cy, cz, kind: 'air' } : { cx, cy, cz, kind: 'stored', bytes, raw: true };
}

/** A lattice's prop overlay folder as its manifest lists it (null: none). */
function propsFolderOf(worldDir: string, m: VoxelWorldManifest, gridId: number, grid: ChunkGrid, worldId: Uint8Array): RegionFolder | null {
  const props = gridId === WORLD_GRID_ID ? m.props : m.grids.find((g) => g.id === gridId)?.props;
  return props === undefined ? null : new RegionFolder(join(worldDir, propsFolder(gridId)), grid, worldId, m.footprint, m.layout, new Set(props.regions), 4, gridId);
}

/** A structure grid placed for a far build: its files, its cell box, where it stands, its chunks decoded as read. */
interface PlacedFarGrid {
  readonly folder: RegionFolder;
  /** Its prop overlay (null: none). */
  readonly props: RegionFolder | null;
  readonly frame: GridFrame;
  readonly box: GridCellBox;
  /** The world chunks its turned box touches (inclusive). */
  readonly chunks: { readonly lo: readonly number[]; readonly hi: readonly number[] };
  readonly cells: Map<string, FarCells>;
  /** Its place and its files' chunk entries as content-key bytes (made when first asked). */
  content?: Uint8Array[];
}

/** A placed grid's place and every chunk entry its files hold, as stored, for a content key. */
function placedGridContent(g: PlacedFarGrid, grid: ChunkGrid): Uint8Array[] {
  const f = g.frame;
  const out: Uint8Array[] = [new TextEncoder().encode(JSON.stringify({ grid: f.gridId, at: f.position, yaw: f.yawRad }))];
  const e = grid.edge;
  for (let cx = g.box.lo[0] / e; cx < g.box.hi[0] / e; cx++) for (let cy = g.box.lo[1] / e; cy < g.box.hi[1] / e; cy++) for (let cz = g.box.lo[2] / e; cz < g.box.hi[2] / e; cz++) {
    const r = readComposed(grid, g.folder, g.props, cx, cy, cz);
    if (r.kind === 'air') out.push(Uint8Array.of(0));
    else if (r.kind === 'uniform') out.push(Uint8Array.of(1, r.value & 0xff, (r.value >>> 8) & 0xff, (r.value >>> 16) & 0xff, r.value >>> 24));
    else if (r.kind === 'stored') out.push(Uint8Array.of(2, r.raw ? 1 : 0), r.bytes);
    else throw new Error(`grid ${f.gridId} chunk (${cx}, ${cy}, ${cz}): ${r.reason}`);
  }
  return out;
}

/**
 * A world folder's level-0 chunks as a far tree's source. With `grids` (where the world's structure grids stand: not
 * stored with the voxels), each chunk a placed grid's turned box touches is the world's cells with the grid's resampled
 * over them (grid-resample.ts), so the far levels and their bricks see the structures; a grid not in the manifest, or
 * holding nothing, is left out. With none, the world grid's cells as stored. With `sea` (the world's sea and its mask),
 * the sea's cells are composed into every read (`@thirdlight/voxel` `sea.ts`, the column rule), so the far levels,
 * their bricks and the content keys see it as every chunk reader does; the openness of a chunk's cell columns is
 * read from the chunks over it and kept by chunk for this source (null once every column is closed).
 */
export interface FarSea {
  readonly spec: SeaSpec;
  readonly mask: SeaMask;
}

/** A sea as part of a key (a source's cache, a worker's): its level, material and mask's revision and box. */
export function farSeaKey(sea: FarSea | null | undefined): string {
  if (sea == null) return '';
  const m = sea.mask;
  return `${sea.spec.level}:${sea.spec.material}:${m.revision}:${m.x0},${m.z0},${m.width},${m.depth}`;
}

export class FarWorldSource implements FarSource {
  readonly manifest: VoxelWorldManifest;
  readonly grid: ChunkGrid;
  private readonly folder: RegionFolder;
  /** The world grid's prop overlay (null: none). */
  private readonly props: RegionFolder | null;
  private readonly store: PaletteStore;
  private readonly placed: PlacedFarGrid[] = [];

  /**
   * `withProps` false: the lattices' prop overlays are left out (the large-plant set reads the world without them, so
   * it never reads its own plants).
   */
  constructor(
    readonly worldDir: string,
    grids: readonly GridPlacement[] = [],
    withProps = true,
    readonly sea: FarSea | null = null,
  ) {
    this.manifest = readVoxelWorldManifest(worldDir);
    this.grid = chunkGrid(this.manifest.edge);
    this.seaFloor = regionFilesColumns(this.grid, this.manifest.layout, this.manifest.footprint, this.manifest.regions)?.minY ?? null;
    const id = hexToBytes(this.manifest.worldId);
    this.folder = new RegionFolder(join(worldDir, gridFolder(WORLD_GRID_ID)), this.grid, id, this.manifest.footprint, this.manifest.layout, new Set(this.manifest.regions));
    this.props = withProps ? propsFolderOf(worldDir, this.manifest, WORLD_GRID_ID, this.grid, id) : null;
    this.store = pickStore(this.grid);
    for (const place of grids) {
      const listed = this.manifest.grids.find((g) => g.id === place.gridId);
      if (listed === undefined) continue;
      const folder = new RegionFolder(join(worldDir, gridFolder(place.gridId)), this.grid, id, this.manifest.footprint, this.manifest.layout, new Set(listed.regions), 4, place.gridId);
      const props = withProps ? propsFolderOf(worldDir, this.manifest, place.gridId, this.grid, id) : null;
      // Its cell box: the chunks its files and its overlay's hold.
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      const c = { cx: 0, cy: 0, cz: 0 };
      const files = [...listed.regions.map((name) => ({ name, from: folder })), ...(props === null ? [] : (listed.props?.regions ?? [])).map((name) => ({ name, from: props! }))];
      for (const { name, from } of files) {
        const at = parseRegionFileName(this.manifest.layout, name);
        if (at === null) continue;
        const f = from.file(at.rx, at.ry, at.rz);
        if (f === null) continue;
        for (let i = 0; i < f.index.size; i++) {
          f.index.coordOf(i, c);
          const p = [c.cx, c.cy, c.cz];
          for (let a = 0; a < 3; a++) {
            lo[a] = Math.min(lo[a]!, p[a]!);
            hi[a] = Math.max(hi[a]!, p[a]! + 1);
          }
        }
      }
      if (lo[0] === Infinity) continue;
      const e = this.grid.edge;
      const box: GridCellBox = { lo: [lo[0]! * e, lo[1]! * e, lo[2]! * e], hi: [hi[0]! * e, hi[1]! * e, hi[2]! * e] };
      const frame = new GridFrame(place);
      const w = gridWorldCellBox(box, frame, VOXEL_SIZE_M);
      this.placed.push({ folder, props, frame, box, chunks: { lo: w.lo.map((v) => Math.floor(v / e)), hi: w.hi.map((v) => Math.floor((v - 1) / e)) }, cells: new Map() });
    }
  }

  /**
   * What the placed grids over world chunks `min`…`max` (inclusive) put there, as bytes for a content key: each grid's
   * place and every chunk entry its files hold, as stored. Empty where no grid stands.
   */
  placedContent(min: readonly number[], max: readonly number[]): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const g of this.placed) {
      if ([0, 1, 2].some((a) => g.chunks.hi[a]! < min[a]! || g.chunks.lo[a]! > max[a]!)) continue;
      out.push(...(g.content ??= placedGridContent(g, this.grid)));
    }
    return out;
  }

  /** Each placed grid's id and the box of world chunks its turned box touches (inclusive). */
  placedGridBoxes(): Array<{ readonly gridId: number; readonly lo: readonly number[]; readonly hi: readonly number[] }> {
    return this.placed.map((g) => ({ gridId: g.frame.gridId, lo: g.chunks.lo, hi: g.chunks.hi }));
  }

  /** The world chunks each placed grid's turned box touches, every one listed once. */
  placedChunks(): Array<readonly [number, number, number]> {
    const out = new Map<string, readonly [number, number, number]>();
    for (const g of this.placed) {
      for (let cx = g.chunks.lo[0]!; cx <= g.chunks.hi[0]!; cx++) for (let cy = g.chunks.lo[1]!; cy <= g.chunks.hi[1]!; cy++) for (let cz = g.chunks.lo[2]!; cz <= g.chunks.hi[2]!; cz++) out.set(`${cx},${cy},${cz}`, [cx, cy, cz]);
    }
    return [...out.values()];
  }

  /** The world's floor (a stacked world's lowest stack's first cell row; null: columns): no sea is composed under it. */
  private readonly seaFloor: number | null;

  /** A level-0 chunk's region read as stored (a content key reads its bytes). Throws on a damaged file. */
  read(cx: number, cy: number, cz: number): RegionChunkRead {
    const r = readComposed(this.grid, this.folder, this.props, cx, cy, cz);
    const sea = this.sea;
    if (sea === null || r.kind === 'damaged' || (this.seaFloor !== null && cy * this.grid.edge < this.seaFloor) || !seaReaches(this.grid, cx, cy, cz, sea.spec, sea.mask)) return r;
    const over = cy === seaTopChunk(this.grid, sea.spec.level) ? seaOpenStart(this.grid) : this.seaOpenBelow(cx, cy + 1, cz);
    if (over === null) return r;
    const bytes = seaComposedCodec(this.grid, r, sea.spec, sea.mask, over.slice(), zstdDecompress);
    return bytes === null ? { cx, cy, cz, kind: 'air' } : { cx, cy, cz, kind: 'stored', bytes, raw: true };
  }

  /** The chunk rows of chunk column (cx, cz) the sea can hold cells in (from its top chunk down while a cell column is open; none without a sea). */
  seaChunkRows(cx: number, cz: number): number[] {
    if (this.sea === null) return [];
    const rows: number[] = [];
    const bottom = Math.floor(Math.max(WORLD_CELL_MIN_Y, this.seaFloor ?? WORLD_CELL_MIN_Y) / this.grid.edge);
    for (let cy = seaTopChunk(this.grid, this.sea.spec.level); cy >= bottom && this.seaOpenBelow(cx, cy + 1, cz) !== null; cy--) rows.push(cy);
    return rows;
  }

  /** By chunk: its cell columns' openness to the sea's level at its bottom (null: all closed). */
  private readonly seaOpen = new Map<string, Uint8Array | null>();

  /** Chunk (cx, cy, cz)'s cell columns open from its bottom up to the sea's level (null: none; never changed by a caller). */
  private seaOpenBelow(cx: number, cy: number, cz: number): Uint8Array | null {
    const sea = this.sea!;
    const top = seaTopChunk(this.grid, sea.spec.level);
    if (cy > top) return seaOpenStart(this.grid);
    const key = `${cx},${cy},${cz}`;
    const had = this.seaOpen.get(key);
    if (had !== undefined) return had;
    const over = cy === top ? seaOpenStart(this.grid) : this.seaOpenBelow(cx, cy + 1, cz);
    let open: Uint8Array | null = null;
    if (over !== null) {
      open = over.slice();
      const r = readComposed(this.grid, this.folder, this.props, cx, cy, cz);
      if (r.kind === 'damaged') throw new Error(`chunk (${cx}, ${cy}, ${cz}): ${r.reason}`);
      const codec = regionChunkCodecBytes(this.grid, r, zstdDecompress);
      if (codec !== null) {
        this.store.decodeChunk(0, 0, 0, codec);
        const cells = createDenseChunk(this.grid);
        this.store.exportChunk(0, 0, 0, cells);
        this.store.dropChunk(0, 0, 0);
        seaOpenThrough(cells, this.grid, cx, cy, cz, sea.spec.level, sea.mask, open);
      }
      if (!open.includes(1)) open = null;
    }
    this.seaOpen.set(key, open);
    return open;
  }

  chunk(cx: number, cy: number, cz: number): FarCells {
    return this.chunkParts(cx, cy, cz).all;
  }

  /** A chunk's cells with the placed grids resampled over them (`all`), and the world grid's own (`own`: what the gas channel reads, structure grids' gas left out). */
  chunkParts(cx: number, cy: number, cz: number): { readonly all: FarCells; readonly own: FarCells } {
    const r = this.read(cx, cy, cz);
    if (r.kind === 'damaged') throw new Error(`chunk (${cx}, ${cy}, ${cz}): ${r.reason}`);
    const own = readCells(this.grid, this.store, r);
    const over = this.placed.filter((g) => cx >= g.chunks.lo[0]! && cx <= g.chunks.hi[0]! && cy >= g.chunks.lo[1]! && cy <= g.chunks.hi[1]! && cz >= g.chunks.lo[2]! && cz <= g.chunks.hi[2]!);
    if (over.length === 0) return { all: own, own };
    const out = createDenseChunk(this.grid);
    if (typeof own === 'number') {
      out.material.fill(valueMaterial(own));
      out.role.fill(valueRole(own));
      out.shape.fill(valueShape(own));
      out.wetness.fill(valueWetness(own));
    } else if (own !== null) {
      out.material.set(own.material);
      out.role.set(own.role);
      out.shape.set(own.shape);
      out.wetness.set(own.wetness);
    }
    let written = 0;
    for (const g of over) written += resampleGridInto(out, this.grid, cx, cy, cz, g.frame, g.box, (x, y, z) => this.gridRecord(g, x, y, z), VOXEL_SIZE_M);
    return { all: written === 0 ? own : out, own };
  }

  /** A placed grid's record at a cell of its own frame (0: air or not held). */
  private gridRecord(g: PlacedFarGrid, x: number, y: number, z: number): number {
    const sh = this.grid.shift;
    const key = `${x >> sh},${y >> sh},${z >> sh}`;
    let c = g.cells.get(key);
    if (c === undefined) {
      const r = readComposed(this.grid, g.folder, g.props, x >> sh, y >> sh, z >> sh);
      if (r.kind === 'damaged') throw new Error(`grid ${g.frame.gridId} chunk (${x >> sh}, ${y >> sh}, ${z >> sh}): ${r.reason}`);
      c = readCells(this.grid, this.store, r);
      g.cells.set(key, c);
    }
    if (c === null) return 0;
    if (typeof c === 'number') return c;
    return denseRecordAt(c, localIndex(this.grid, x & this.grid.mask, y & this.grid.mask, z & this.grid.mask));
  }

  /** The level at which one node spans one region (chunks a region side = 2^level). */
  get columnLevel(): number {
    return Math.log2(chunksPerRegionSide(this.grid, this.manifest.footprint));
  }

  /**
   * The world's region columns (rx, rz), sorted: the world grid's, and those the placed grids' turned boxes touch (a
   * structure standing where the world grid has no region is in the far field too).
   */
  columns(): Array<readonly [number, number]> {
    const seen = new Map<string, readonly [number, number]>();
    for (const name of [...this.manifest.regions, ...(this.manifest.props?.regions ?? [])]) {
      const at = parseRegionFileName(this.manifest.layout, name);
      if (at !== null) seen.set(`${at.rx},${at.rz}`, [at.rx, at.rz]);
    }
    const shift = this.columnLevel;
    for (const g of this.placed) {
      for (let rx = g.chunks.lo[0]! >> shift; rx <= g.chunks.hi[0]! >> shift; rx++) for (let rz = g.chunks.lo[2]! >> shift; rz <= g.chunks.hi[2]! >> shift; rz++) seen.set(`${rx},${rz}`, [rx, rz]);
    }
    return [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }

  /** The node rows (ny at {@link columnLevel}) a region column holds anything in. */
  columnRows(rx: number, rz: number): number[] {
    const rows = new Set<number>();
    const shift = this.columnLevel;
    // The world grid's files, then its prop overlay's (a stand of props over a column the ground leaves empty).
    const named = [...this.manifest.regions.map((name) => ({ name, from: this.folder })), ...(this.props === null ? [] : (this.manifest.props?.regions ?? [])).map((name) => ({ name, from: this.props! }))];
    for (const { name, from } of named) {
      const at = parseRegionFileName(this.manifest.layout, name);
      if (at === null || at.rx !== rx || at.rz !== rz) continue;
      if (this.manifest.layout === 'stacked') {
        rows.add(at.ry);
        continue;
      }
      const f = from.file(rx, 0, rz)!;
      const c = { cx: 0, cy: 0, cz: 0 };
      for (let i = 0; i < f.index.size; i++) rows.add(f.index.coordOf(i, c).cy >> shift);
    }
    // The rows the placed grids reach in this column (a house above the world grid's highest region).
    for (const g of this.placed) {
      if (rx < g.chunks.lo[0]! >> shift || rx > g.chunks.hi[0]! >> shift || rz < g.chunks.lo[2]! >> shift || rz > g.chunks.hi[2]! >> shift) continue;
      for (let ry = g.chunks.lo[1]! >> shift; ry <= g.chunks.hi[1]! >> shift; ry++) rows.add(ry);
    }
    // The sea's rows over the column's ground (a chunk row the world leaves empty under the level holds sea).
    if (this.sea !== null && rows.size > 0) {
      const top = seaTopChunk(this.grid, this.sea.spec.level) >> shift;
      for (let ry = Math.min(...rows); ry <= top; ry++) rows.add(ry);
    }
    return [...rows].sort((a, b) => a - b);
  }
}

/** A far cache's kept nodes read from its level folders. */
export class FarCacheReader {
  readonly manifest: FarCacheManifest;
  readonly grid: ChunkGrid;
  private readonly folders = new Map<number, RegionFolder>();
  private readonly brickFolders = new Map<number, RegionFolder>();
  private readonly liquidFolders = new Map<number, RegionFolder>();
  private readonly gasFolders = new Map<number, RegionFolder>();
  private readonly store: PaletteStore;

  constructor(readonly cacheDir: string) {
    this.manifest = readFarCacheManifest(cacheDir);
    this.grid = chunkGrid(this.manifest.edge as 16 | 32);
    const id = hexToBytes(this.manifest.worldId);
    for (const l of this.manifest.levels) this.folders.set(l.level, new RegionFolder(join(cacheDir, farLevelFolder(l.level)), this.grid, id, this.manifest.footprint, FAR_LAYOUT, new Set(l.regions)));
    for (const l of this.manifest.bricks?.levels ?? []) this.brickFolders.set(l.level, new RegionFolder(join(cacheDir, farBricksFolder(l.level)), this.grid, id, this.manifest.footprint, FAR_LAYOUT, new Set(l.regions)));
    for (const l of this.manifest.liquid?.levels ?? []) this.liquidFolders.set(l.level, new RegionFolder(join(cacheDir, farLiquidFolder(l.level)), this.grid, id, this.manifest.footprint, FAR_LAYOUT, new Set(l.regions)));
    for (const l of this.manifest.gas?.levels ?? []) this.gasFolders.set(l.level, new RegionFolder(join(cacheDir, farGasFolder(l.level)), this.grid, id, this.manifest.footprint, FAR_LAYOUT, new Set(l.regions)));
    this.store = pickStore(this.grid);
  }

  /** A kept node's liquid channel (null: no liquid tops it, or the cache's channel is not built at its level). */
  liquidChannel(n: MipNode): FarLiquidChannel | null {
    const e = folderEntry(this.liquidFolders.get(n.level), this.grid, this.manifest.footprint, n);
    if (e === null || 'uniform' in e) return null;
    return decodeFarLiquidChannel(e.raw ? e.stored : zstdDecompress(e.stored), this.grid.edge);
  }

  /** A kept node's gas channel (null: no gas over it, or the cache's channel is not built at its level). */
  gasChannel(n: MipNode): FarGasChannel | null {
    const e = folderEntry(this.gasFolders.get(n.level), this.grid, this.manifest.footprint, n);
    if (e === null || 'uniform' in e) return null;
    return decodeFarGasChannel(e.raw ? e.stored : zstdDecompress(e.stored), this.grid.edge);
  }

  /** A kept node's baked bricks entry (null: none stored, or the cache bakes none at its level). */
  bricksEntry(n: MipNode): RegionEntry | null {
    return folderEntry(this.brickFolders.get(n.level), this.grid, this.manifest.footprint, n);
  }

  /** A kept node's cells (null: air). */
  node(n: MipNode): FarCells {
    const f = this.folders.get(n.level);
    if (f === undefined) throw new RangeError(`level ${n.level} is not kept (${this.manifest.minLevel} … ${this.manifest.maxLevel})`);
    const r = f.read(n.nx, n.ny, n.nz);
    if (r.kind === 'damaged') throw new Error(`far node ${mipNodeKey(n)}: ${r.reason}`);
    return readCells(this.grid, this.store, r);
  }

  /** A kept node's entry as stored (null: air): what a rebuild carries over unchanged. */
  entry(n: MipNode): RegionEntry | null {
    return folderEntry(this.folders.get(n.level), this.grid, this.manifest.footprint, n);
  }

  /** Every kept node that holds anything, with its stored bytes: what the far selection reads. */
  index(): FarNodeIndex {
    const idx = new FarNodeIndex(this.grid, this.manifest.minLevel, this.manifest.maxLevel);
    const c = { cx: 0, cy: 0, cz: 0 };
    for (const l of this.manifest.levels) {
      const f = this.folders.get(l.level)!;
      for (const name of l.regions) {
        const at = parseRegionFileName(FAR_LAYOUT, name)!;
        const file = f.file(at.rx, at.ry, at.rz)!;
        for (let i = 0; i < file.index.size; i++) {
          file.index.coordOf(i, c);
          idx.add({ level: l.level, nx: c.cx, ny: c.cy, nz: c.cz }, file.index.storedBytes(i) + REGION_ENTRY_BYTES);
        }
      }
    }
    return idx;
  }
}

/** A node's entry in a level folder as stored (null: none). */
function folderEntry(f: RegionFolder | undefined, grid: ChunkGrid, footprint: RegionFootprint, n: MipNode): RegionEntry | null {
  if (f === undefined) return null;
  const side = chunksPerRegionSide(grid, footprint);
  const file = f.file(Math.floor(n.nx / side), Math.floor(n.ny / side), Math.floor(n.nz / side));
  if (file === null) return null;
  const i = file.index.find(n.nx, n.ny, n.nz);
  return i < 0 ? null : file.index.entry(i, file.bytes);
}

/** One region column's kept nodes: per kept level up to the column level, their entries. */
export interface FarColumnResult {
  readonly rx: number;
  readonly rz: number;
  /** [level, entries] for levels minLevel … columnLevel. */
  readonly levels: ReadonlyArray<readonly [number, RegionEntry[]]>;
  /** The liquid channels of its nodes at `minLevel` (far-liquid-build.ts), from the chunks the nodes were built of. */
  readonly liquid: FarLiquidNodeChannel[];
  /** The gas channels of its nodes at `minLevel` (far-gas-build.ts), from the same chunks' level-0 cells. */
  readonly gas: FarGasNodeChannel[];
}

/**
 * Builds a region column's kept nodes (levels `minLevel` … the column
 * level, where one node spans the region) from the world's chunks: what a
 * worker does for one column of a full build.
 */
export function farColumnNodes(world: FarWorldSource, rx: number, rz: number, minLevel = FAR_MIN_LEVEL): FarColumnResult {
  const top = world.columnLevel;
  if (minLevel > top) throw new RangeError(`lowest far level ${minLevel} is above the column level ${top}`);
  const store = pickStore(world.grid);
  const out = new Map<number, RegionEntry[]>();
  for (let l = minLevel; l <= top; l++) out.set(l, []);
  // The liquid's tops are taken from the chunks as the nodes read them: no chunk is read twice.
  const span = world.grid.edge << top;
  const tops = new FarLiquidTops(world.grid, rx * span, rz * span, span);
  const gas = new FarGasTops(world.grid, rx * span, rz * span, span);
  const src: FarSource = {
    grid: world.grid,
    chunk: (cx, cy, cz) => {
      const c = world.chunkParts(cx, cy, cz);
      tops.add(cx, cy, cz, c.all);
      gas.add(cx, cy, cz, c.own);
      return c.all;
    },
  };
  for (const ny of world.columnRows(rx, rz)) {
    buildFarNode(src, { level: top, nx: rx, ny, nz: rz }, (n, cells) => {
      if (n.level < minLevel) return;
      const e = cellsEntry(world.grid, store, n, cells);
      if (e !== null) out.get(n.level)!.push(e);
    });
  }
  return { rx, rz, levels: [...out.entries()], liquid: tops.channels(minLevel), gas: gas.channels(minLevel) };
}

/** What a far cache build did. */
export interface FarBuildReport {
  readonly manifest: FarCacheManifest;
  /** Nodes kept per level (index: level). */
  readonly nodes: number[];
  /** Bytes of the level files (the nodes). */
  readonly bytes: number;
  /** Bytes of the baked bricks' files. */
  readonly brickBytes: number;
  readonly ms: number;
  /** Of {@link ms}: baking the bricks. */
  readonly bakeMs: number;
}

/** How a full far cache build runs: its levels' lowest, the region columns' runner, the bake jobs' runner. */
export interface FarBuildOptions {
  readonly minLevel?: number;
  /** Where the world's structure grids stand (not stored with the voxels): resampled into the far levels (the {@link FarWorldSource} note). */
  readonly grids?: readonly GridPlacement[];
  /** The world's sea and its mask, composed into every chunk read (the {@link FarWorldSource} note). */
  readonly sea?: FarSea | null;
  readonly run?: FarColumnRunner;
  /** Runs the bake jobs (default: here, one after another, from the fresh cache's level files). */
  readonly bake?: FarBakeRunner;
}

/** Runs a full build's region columns (in workers, or here one after another). */
export type FarColumnRunner = (columns: ReadonlyArray<readonly [number, number]>, minLevel: number) => AsyncIterable<FarColumnResult> | Iterable<FarColumnResult>;

/**
 * Builds a world's far cache from its region files into `cacheDir`
 * (replacing what is there): the region columns through `run` (default: in
 * this thread, one after another), then the levels above the column level
 * from their nodes. Written into a fresh folder beside `cacheDir` and moved
 * into place last, so a cache folder is always whole.
 */
export async function buildFarCache(worldDir: string, cacheDir: string, opts: FarBuildOptions = {}): Promise<FarBuildReport> {
  const fresh = farCacheBuildDir(cacheDir);
  const report = await buildFarCacheInto(worldDir, fresh, opts);
  swapFarCache(fresh, cacheDir);
  return report;
}

/** The folder a full build of `cacheDir` writes into before it is moved into place. */
export function farCacheBuildDir(cacheDir: string): string {
  return `${cacheDir}.building`;
}

/**
 * Moves a whole cache built in `fresh` into `cacheDir`. The old folder is
 * renamed aside first and removed last, so there is no moment without a
 * cache folder for a reader to find.
 */
export function swapFarCache(fresh: string, cacheDir: string): void {
  const old = `${cacheDir}.old`;
  rmSync(old, { recursive: true, force: true });
  if (existsSync(cacheDir)) renameSync(cacheDir, old);
  renameSync(fresh, cacheDir);
  rmSync(old, { recursive: true, force: true });
}

/**
 * Builds a world's whole far cache into `fresh` (emptied first), leaving
 * the cache in use untouched: what a worker thread runs while the backend
 * serves the old cache and commands go on.
 */
export async function buildFarCacheInto(worldDir: string, fresh: string, opts: FarBuildOptions = {}): Promise<FarBuildReport> {
  const t0 = performance.now();
  const world = new FarWorldSource(worldDir, opts.grids, true, opts.sea ?? null);
  const minLevel = opts.minLevel ?? FAR_MIN_LEVEL;
  const columns = world.columns();
  const columnLevel = world.columnLevel;
  const side = chunksPerRegionSide(world.grid, world.manifest.footprint);
  const xs = columns.map((c) => c[0]);
  const zs = columns.map((c) => c[1]);
  const span = columns.length === 0 ? 1 : Math.max(Math.max(...xs) - Math.min(...xs) + 1, Math.max(...zs) - Math.min(...zs) + 1) * side;
  const maxLevel = Math.max(columnLevel, farTopLevel(span, minLevel));
  const byLevel = new Map<number, Map<string, RegionEntry>>();
  for (let l = minLevel; l <= maxLevel; l++) byLevel.set(l, new Map());
  const run = opts.run ?? ((cols, min) => cols.map(([rx, rz]) => farColumnNodes(world, rx, rz, min)));
  const lowest: FarLiquidNodeChannel[] = [];
  const lowestGas: FarGasNodeChannel[] = [];
  for await (const r of run(columns, minLevel)) {
    for (const [level, entries] of r.levels) for (const e of entries) byLevel.get(level)!.set(mipNodeKey({ level, nx: e.cx, ny: e.cy, nz: e.cz }), e);
    lowest.push(...r.liquid);
    lowestGas.push(...r.gas);
  }
  // The levels above a region's size, from the column level's nodes.
  const store = pickStore(world.grid);
  const memo = new Map<string, FarCells>();
  const decode = (n: MipNode): FarCells => {
    const e = byLevel.get(n.level)?.get(mipNodeKey(n));
    if (e === undefined) return null;
    return readCells(world.grid, store, 'uniform' in e ? { cx: n.nx, cy: n.ny, cz: n.nz, kind: 'uniform', value: e.uniform } : { cx: n.nx, cy: n.ny, cz: n.nz, kind: 'stored', bytes: e.stored, raw: e.raw });
  };
  const upper: FarSource = {
    grid: world.grid,
    chunk: () => {
      throw new Error('the far levels above a region are built from its nodes, never from chunks');
    },
    cached: (n) => (n.level === columnLevel ? decode(n) : n.level > columnLevel ? (memo.get(mipNodeKey(n)) ?? null) : undefined),
  };
  for (let l = columnLevel + 1; l <= maxLevel; l++) {
    const parents = new Map<string, MipNode>();
    for (const e of byLevel.get(l - 1)!.values()) {
      const p = { level: l, nx: e.cx >> 1, ny: e.cy >> 1, nz: e.cz >> 1 };
      parents.set(mipNodeKey(p), p);
    }
    const list = [...parents.values()].sort((a, b) => a.nx - b.nx || a.ny - b.ny || a.nz - b.nz);
    for (const p of list) {
      const cells = buildFarNode({ ...upper, cached: (n) => (n.level === l ? undefined : upper.cached!(n)) }, p);
      memo.set(mipNodeKey(p), cells);
      const e = cellsEntry(world.grid, store, p, cells);
      if (e !== null) byLevel.get(l)!.set(mipNodeKey(p), e);
    }
    // Only the level just built is read by the next one.
    for (const k of [...memo.keys()]) if (!k.startsWith(`${l}:`)) memo.delete(k);
  }
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true });
  const levels: FarCacheLevel[] = [];
  const id = hexToBytes(world.manifest.worldId);
  for (let l = minLevel; l <= maxLevel; l++) levels.push(writeLevel(join(fresh, farLevelFolder(l)), world.grid, id, world.manifest.footprint, l, byLevel.get(l)!.values()));
  const nodesOnly: FarCacheManifest = { format: FAR_CACHE_FORMAT, worldId: world.manifest.worldId, edge: world.manifest.edge, footprint: world.manifest.footprint, minLevel, maxLevel, revision: world.manifest.revision, levels };
  // The nodes' manifest first: the bake jobs read the fresh cache's level files through it.
  writeFileSync(join(fresh, FAR_CACHE_MANIFEST), manifestBytes(nodesOnly));
  const tb = performance.now();
  const bricks = await bakeLevels(fresh, world.grid, id, world.manifest.footprint, minLevel, maxLevel, byLevel, opts.bake);
  const bakeMs = performance.now() - tb;
  writeFileSync(join(fresh, FAR_CACHE_MANIFEST), manifestBytes({ ...nodesOnly, bricks }));
  const liquid = writeFarLiquidChannels(fresh, farLiquidLevels(lowest, world.grid.edge, minLevel, maxLevel));
  const gas = writeFarGasChannels(fresh, farGasLevels(lowestGas, world.grid.edge, minLevel, maxLevel));
  const manifest: FarCacheManifest = { ...nodesOnly, bricks, liquid, gas };
  const nodes: number[] = [];
  for (let l = 0; l <= maxLevel; l++) nodes.push(levels.find((x) => x.level === l)?.nodes ?? 0);
  return { manifest, nodes, bytes: levels.reduce((s, l) => s + l.bytes, 0), brickBytes: bricks.levels.reduce((s, l) => s + l.bytes, 0), ms: performance.now() - t0, bakeMs };
}

/**
 * Bakes every kept node's bricks into the cache at `dir` (its level files
 * and nodes' manifest written): a job a level file, through `run` (default:
 * here), each job's entries written as the level's bricks file of the same
 * name. The same bytes whichever runner and order.
 */
async function bakeLevels(dir: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, minLevel: number, maxLevel: number, byLevel: ReadonlyMap<number, ReadonlyMap<string, RegionEntry>>, run?: FarBakeRunner): Promise<FarCacheBricks> {
  const side = chunksPerRegionSide(grid, footprint);
  const tasks: FarBakeTask[] = [];
  for (let l = minLevel; l <= maxLevel; l++) {
    const files = new Map<string, Array<readonly [number, number, number]>>();
    for (const e of byLevel.get(l)!.values()) {
      const name = regionFileName(FAR_LAYOUT, Math.floor(e.cx / side), Math.floor(e.cy / side), Math.floor(e.cz / side));
      const list = files.get(name) ?? [];
      list.push([e.cx, e.cy, e.cz]);
      files.set(name, list);
    }
    for (const [region, nodes] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) tasks.push({ cacheDir: dir, level: l, region, nodes });
  }
  let runner = run;
  if (runner === undefined) {
    const reader = new FarCacheReader(dir);
    runner = inThreadFarBake(grid.edge, minLevel, (n) => reader.entry(n));
  }
  const byFile = new Map<number, RegionEntry[]>();
  for await (const r of runner(tasks)) byFile.set(r.level, [...(byFile.get(r.level) ?? []), ...r.entries]);
  const levels: FarCacheLevel[] = [];
  for (let l = minLevel; l <= maxLevel; l++) levels.push(writeLevel(join(dir, farBricksFolder(l)), grid, worldId, footprint, l, byFile.get(l) ?? []));
  return bricksRecord(levels);
}

/**
 * Writes a far cache's liquid channel: each node's channel (far-liquid.ts) into the `Q<level>/` region files of its
 * level, a node whose columns hold no liquid left out, and the manifest's `liquid` record (format 4). Every kept level
 * is listed, so a level without liquid reads as built. The cache's nodes and bricks are left as they are.
 */
export function writeFarLiquidChannels(cacheDir: string, channels: ReadonlyArray<{ readonly node: MipNode; readonly channel: FarLiquidChannel }>): FarCacheLiquid {
  const liquid: FarCacheLiquid = { version: FAR_LIQUID_CHANNEL_VERSION, levels: writeChannelLevels(cacheDir, farLiquidFolder, channels, encodeFarLiquidChannel) };
  writeFarCacheManifest(cacheDir, { ...readFarCacheManifest(cacheDir), format: FAR_CACHE_FORMAT, liquid });
  return liquid;
}

/**
 * Writes a far cache's gas channel as {@link writeFarLiquidChannels} writes the liquid's: `G<level>/` files, a node
 * without gas left out, every kept level listed, the manifest's `gas` record (format 5).
 */
export function writeFarGasChannels(cacheDir: string, channels: ReadonlyArray<{ readonly node: MipNode; readonly channel: FarGasChannel }>): FarCacheGas {
  const gas: FarCacheGas = { version: FAR_GAS_CHANNEL_VERSION, levels: writeChannelLevels(cacheDir, farGasFolder, channels, encodeFarGasChannel) };
  writeFarCacheManifest(cacheDir, { ...readFarCacheManifest(cacheDir), format: FAR_CACHE_FORMAT, gas });
  return gas;
}

/** A side channel's level files written afresh (a node whose columns hold none left out); the levels' records. */
function writeChannelLevels<C extends { readonly material: Uint16Array }>(cacheDir: string, folder: (level: number) => string, channels: ReadonlyArray<{ readonly node: MipNode; readonly channel: C }>, encode: (c: C) => Uint8Array): FarCacheLevel[] {
  const m = readFarCacheManifest(cacheDir);
  const grid = chunkGrid(m.edge as 16 | 32);
  const worldId = hexToBytes(m.worldId);
  const levels: FarCacheLevel[] = [];
  for (let l = m.minLevel; l <= m.maxLevel; l++) {
    const dir = join(cacheDir, folder(l));
    rmSync(dir, { recursive: true, force: true });
    const entries = channels.filter((c) => c.node.level === l && c.channel.material.some((x) => x !== 0)).map((c) => bakedEntry(c.node, encode(c.channel)));
    levels.push(writeLevel(dir, grid, worldId, m.footprint, l, entries));
  }
  return levels;
}

/** Writes a world's sea mask beside its far cache (far-liquid.ts; null: removes it, the world has no sea). */
export function writeSeaMask(cacheDir: string, mask: SeaMask | null): void {
  mkdirSync(cacheDir, { recursive: true });
  writeFarCacheFile(cacheDir, SEA_MASK_FILE, mask === null ? null : encodeSeaMask(mask));
}

/** A world's sea mask beside its far cache (null: none written). */
export function readSeaMask(cacheDir: string): SeaMask | null {
  const path = join(cacheDir, SEA_MASK_FILE);
  return existsSync(path) ? decodeSeaMask(new Uint8Array(readFileSync(path))) : null;
}

/** Groups entries into the level's region files and writes them; returns the level's record. */
function writeLevel(dir: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, level: number, entries: Iterable<RegionEntry>): FarCacheLevel {
  mkdirSync(dir, { recursive: true });
  const side = chunksPerRegionSide(grid, footprint);
  const files = new Map<string, { rx: number; ry: number; rz: number; entries: RegionEntry[] }>();
  let nodes = 0;
  for (const e of entries) {
    const rx = Math.floor(e.cx / side), ry = Math.floor(e.cy / side), rz = Math.floor(e.cz / side);
    const name = regionFileName(FAR_LAYOUT, rx, ry, rz);
    let f = files.get(name);
    if (f === undefined) files.set(name, (f = { rx, ry, rz, entries: [] }));
    f.entries.push(e);
    nodes++;
  }
  let bytes = 0;
  for (const [name, f] of files) {
    const b = writeRegion({ worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint, rx: f.rx, ry: f.ry, rz: f.rz, compressor: 'zstd' }, f.entries);
    writeFileSync(join(dir, name), b);
    bytes += b.length;
  }
  return { level, regions: [...files.keys()].sort(), nodes, bytes };
}

/** What a rebuild after an edit did. */
export interface FarRebuildReport {
  /** The nodes built again: every ancestor of the changed chunks at the kept levels, lowest level first. */
  readonly rebuilt: readonly MipNode[];
  /** The level files written (`L<level>/<name>`, then the bricks' `B<level>/<name>`), sorted. */
  readonly files: readonly string[];
  readonly ms: number;
  /** The baked bricks built again or reused (absent: the cache bakes none). */
  readonly bricks?: FarBricksRebuild;
  /** The baked fine levels' nodes built again or reused (absent: the cache bakes none; voxel-far-fine.ts). */
  readonly fine?: FarBricksRebuild;
  /** The liquid channel built again (voxel-far-liquid-build.ts; absent: the cache holds none). */
  readonly liquid?: FarChannelRebuild;
  /** The gas channel built again (voxel-far-liquid-build.ts `rebuildFarGas`; absent: the cache holds none). */
  readonly gas?: FarChannelRebuild;
}

/** The world chunks placed structure grids lie over (what the far build reads of them), from their files in the world folder. */
export function placedGridChunks(worldDir: string, places: readonly GridPlacement[]): Array<readonly [number, number, number]> {
  return places.length === 0 ? [] : new FarWorldSource(worldDir, places).placedChunks();
}

/**
 * Builds again exactly the kept ancestors of `chunks` (changed in the world
 * folder since the cache was built) and rewrites only the level files
 * holding them, then the manifest (at the world's revision now). Untouched
 * children are read from the cache, so the result equals a full build.
 * `grids`: where the world's structure grids stand, resampled into the
 * chunks they touch (the {@link FarWorldSource} note).
 */
export function rebuildFarCache(worldDir: string, cacheDir: string, changed: Iterable<{ readonly cx: number; readonly cy: number; readonly cz: number }>, grids: readonly GridPlacement[] = [], sea: FarSea | null = null): FarRebuildReport {
  const t0 = performance.now();
  const chunks = [...changed];
  const world = new FarWorldSource(worldDir, grids, true, sea);
  const cache = new FarCacheReader(cacheDir);
  const m = cache.manifest;
  if (m.worldId !== world.manifest.worldId || m.edge !== world.manifest.edge || m.footprint !== world.manifest.footprint) throw new Error('the far cache is of another world: build it again');
  const ancestors = farAncestors(chunks, m.minLevel, m.maxLevel);
  const stale = new Set(ancestors.map(mipNodeKey));
  const built = new Map<string, FarCells>();
  const src: FarSource = {
    grid: world.grid,
    chunk: (cx, cy, cz) => world.chunk(cx, cy, cz),
    cached: (n) => {
      if (n.level < m.minLevel) return undefined;
      const key = mipNodeKey(n);
      return stale.has(key) ? built.get(key) : cache.node(n);
    },
  };
  for (const n of ancestors) built.set(mipNodeKey(n), buildFarNode(src, n));
  // Rewrite the files holding a rebuilt node: their other entries carried over as stored.
  const store = pickStore(world.grid);
  const side = chunksPerRegionSide(world.grid, m.footprint);
  const id = hexToBytes(m.worldId);
  const touched = new Map<string, { level: number; rx: number; ry: number; rz: number }>();
  for (const n of ancestors) {
    const rx = Math.floor(n.nx / side), ry = Math.floor(n.ny / side), rz = Math.floor(n.nz / side);
    touched.set(`${farLevelFolder(n.level)}/${regionFileName(FAR_LAYOUT, rx, ry, rz)}`, { level: n.level, rx, ry, rz });
  }
  const levels = new Map(m.levels.map((l) => [l.level, { ...l, regions: new Set(l.regions) }]));
  const written: string[] = [];
  for (const [path, t] of [...touched.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const dir = join(cacheDir, farLevelFolder(t.level));
    const name = regionFileName(FAR_LAYOUT, t.rx, t.ry, t.rz);
    const entries = new Map<string, RegionEntry>();
    const lv = levels.get(t.level)!;
    if (lv.regions.has(name)) {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const index = RegionIndex.parse(bytes, { expect: { worldId: id, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid: world.grid, footprint: m.footprint, rx: t.rx, ry: t.ry, rz: t.rz } });
      for (let i = 0; i < index.size; i++) {
        const e = index.entry(i, bytes)!;
        entries.set(mipNodeKey({ level: t.level, nx: e.cx, ny: e.cy, nz: e.cz }), e);
      }
    }
    for (const n of ancestors) {
      if (n.level !== t.level || Math.floor(n.nx / side) !== t.rx || Math.floor(n.ny / side) !== t.ry || Math.floor(n.nz / side) !== t.rz) continue;
      const key = mipNodeKey(n);
      const e = cellsEntry(world.grid, store, n, built.get(key)!);
      if (e === null) entries.delete(key);
      else entries.set(key, e);
    }
    mkdirSync(dir, { recursive: true });
    const bytes = entries.size === 0 ? null : writeRegion({ worldId: id, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid: world.grid, footprint: m.footprint, rx: t.rx, ry: t.ry, rz: t.rz, compressor: 'zstd' }, entries.values());
    writeFarCacheFile(dir, name, bytes);
    if (bytes === null) lv.regions.delete(name);
    else lv.regions.add(name);
    written.push(path);
  }
  const counted: FarCacheLevel[] = [...levels.values()].sort((a, b) => a.level - b.level).map((l) => countFarLevel(join(cacheDir, farLevelFolder(l.level)), world.grid, id, m.footprint, l.level, [...l.regions].sort()));
  const manifest: FarCacheManifest = { ...m, revision: world.manifest.revision, levels: counted };
  writeFarCacheFile(cacheDir, FAR_CACHE_MANIFEST, manifestBytes(manifest));
  if (m.bricks === undefined) return { rebuilt: ancestors, files: written, ms: performance.now() - t0 };
  const bricks = rebakeBricks(cacheDir, world.grid, id, chunks, written);
  return { rebuilt: ancestors, files: written.sort(), ms: performance.now() - t0, bricks };
}

/**
 * The baked bricks an edit of `chunks` made stale (the cache's nodes already
 * rebuilt), built again or taken from the rebuilt store by content, written
 * into the level bricks files holding them (their other entries carried
 * over), then the manifest. `written` gets the files' paths.
 */
function rebakeBricks(cacheDir: string, grid: ChunkGrid, worldId: Uint8Array, chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, written: string[]): FarBricksRebuild {
  const t0 = performance.now();
  const reader = new FarCacheReader(cacheDir);
  const m = reader.manifest;
  const dirty = farBrickDirty(chunks, grid.edge, FAR_BRICK_BUILD, m.minLevel, m.maxLevel);
  const store = farBakeStore(grid);
  const rebuilt = new FarRebuiltStore(cacheDir);
  const entryOf = (n: MipNode): RegionEntry | null => reader.entry(n);
  const side = chunksPerRegionSide(grid, m.footprint);
  const byFile = new Map<string, { level: number; rx: number; ry: number; rz: number; put: Map<string, RegionEntry | null> }>();
  let built = 0;
  let reused = 0;
  for (const n of dirty) {
    let e: RegionEntry | null = null;
    if (reader.entry(n) !== null) {
      const key = farBrickContentKey(n, m.minLevel, entryOf);
      let bytes = rebuilt.get(key);
      if (bytes === null) {
        bytes = bakeFarBricks(grid, store, n, m.minLevel, entryOf);
        rebuilt.put(key, bytes);
        built++;
      } else reused++;
      e = bakedEntry(n, bytes);
    }
    const rx = Math.floor(n.nx / side), ry = Math.floor(n.ny / side), rz = Math.floor(n.nz / side);
    const path = `${farBricksFolder(n.level)}/${regionFileName(FAR_LAYOUT, rx, ry, rz)}`;
    let f = byFile.get(path);
    if (f === undefined) byFile.set(path, (f = { level: n.level, rx, ry, rz, put: new Map() }));
    f.put.set(mipNodeKey(n), e);
  }
  const levels = new Map(m.bricks!.levels.map((l) => [l.level, { ...l, regions: new Set(l.regions) }]));
  for (const [path, f] of [...byFile].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const dir = join(cacheDir, farBricksFolder(f.level));
    const name = regionFileName(FAR_LAYOUT, f.rx, f.ry, f.rz);
    const lv = levels.get(f.level);
    if (lv === undefined) continue;
    const entries = new Map<string, RegionEntry>();
    if (lv.regions.has(name)) {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const index = RegionIndex.parse(bytes, { expect: { worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint: m.footprint, rx: f.rx, ry: f.ry, rz: f.rz } });
      for (let i = 0; i < index.size; i++) {
        const e = index.entry(i, bytes)!;
        entries.set(mipNodeKey({ level: f.level, nx: e.cx, ny: e.cy, nz: e.cz }), e);
      }
    }
    for (const [key, e] of f.put) {
      if (e === null) entries.delete(key);
      else entries.set(key, e);
    }
    mkdirSync(dir, { recursive: true });
    const bytes = entries.size === 0 ? null : writeRegion({ worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint: m.footprint, rx: f.rx, ry: f.ry, rz: f.rz, compressor: 'zstd' }, entries.values());
    writeFarCacheFile(dir, name, bytes);
    if (bytes === null) lv.regions.delete(name);
    else lv.regions.add(name);
    written.push(path);
  }
  const counted = [...levels.values()].sort((a, b) => a.level - b.level).map((l) => countFarLevel(join(cacheDir, farBricksFolder(l.level)), grid, worldId, m.footprint, l.level, [...l.regions].sort()));
  writeFarCacheFile(cacheDir, FAR_CACHE_MANIFEST, manifestBytes({ ...m, bricks: { ...m.bricks!, levels: counted } }));
  return { dirty: dirty.length, built, reused, ms: performance.now() - t0 };
}

/** A bake job run in this thread from its cache's level files (what a bake worker runs; readers kept by folder). */
export function runFarBakeFromCache(t: FarBakeTask): FarBakeResult {
  if (bakeReader?.cacheDir !== t.cacheDir) bakeReader = { cacheDir: t.cacheDir, reader: new FarCacheReader(t.cacheDir), store: null };
  const r = bakeReader;
  r.store ??= farBakeStore(r.reader.grid);
  return runFarBakeTask(t, r.reader.grid, r.reader.manifest.minLevel, (n) => r.reader.entry(n), r.store);
}

let bakeReader: { cacheDir: string; reader: FarCacheReader; store: PaletteStore | null } | null = null;

export function countFarLevel(dir: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, level: number, regions: string[]): FarCacheLevel {
  let nodes = 0;
  let bytes = 0;
  for (const name of regions) {
    const b = new Uint8Array(readFileSync(join(dir, name)));
    const at = parseRegionFileName(FAR_LAYOUT, name)!;
    nodes += RegionIndex.parse(b, { expect: { worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint, ...at } }).size;
    bytes += b.length;
  }
  return { level, regions, nodes, bytes };
}

/** Every file of a far cache (manifest first, then level files), relative to its folder: what an export ships. */
export function farCacheFiles(cacheDir: string): string[] {
  if (!existsSync(join(cacheDir, FAR_CACHE_MANIFEST))) return [];
  const m = readFarCacheManifest(cacheDir);
  const out = [FAR_CACHE_MANIFEST];
  // Only the files the manifest lists: anything else in a level folder is debris, never shipped.
  for (const l of m.levels) for (const name of l.regions) out.push(`${farLevelFolder(l.level)}/${name}`);
  for (const l of m.bricks?.levels ?? []) for (const name of l.regions) out.push(`${farBricksFolder(l.level)}/${name}`);
  for (const l of m.fine?.levels ?? []) for (const name of l.regions) out.push(`${farBricksFolder(l.level)}/${name}`);
  for (const l of m.liquid?.levels ?? []) for (const name of l.regions) out.push(`${farLiquidFolder(l.level)}/${name}`);
  for (const l of m.gas?.levels ?? []) for (const name of l.regions) out.push(`${farGasFolder(l.level)}/${name}`);
  // The world's sea mask lies beside the cache (rebuilt from the voxels with it) and ships with it.
  if (existsSync(join(cacheDir, SEA_MASK_FILE))) out.push(SEA_MASK_FILE);
  return out;
}

/**
 * Whether a far cache is current for a world (its manifest of this format,
 * the world's id, edge and footprint, and the world's revision): null when
 * it is, else why not (it is then built again).
 */
export function farCacheStale(cacheDir: string, world: Pick<VoxelWorldManifest, 'worldId' | 'edge' | 'footprint' | 'revision'>): string | null {
  let m: FarCacheManifest;
  try {
    m = readFarCacheManifest(cacheDir);
  } catch (e) {
    return existsSync(join(cacheDir, FAR_CACHE_MANIFEST)) ? `unreadable: ${e instanceof Error ? e.message : String(e)}` : 'not built';
  }
  if (m.worldId !== world.worldId || m.edge !== world.edge || m.footprint !== world.footprint) return 'of another world';
  // Format 2 holds the same coarse levels as formats 3 to 5 (which add the fine levels a world bakes and the liquid and gas channels, without which it is built again).
  if (m.format < 2) return `format ${m.format}: built again with its bricks`;
  const b = bricksStale(m.bricks);
  if (b !== null) return b;
  if (m.liquid === undefined) return 'no liquid channel: built again with it';
  if (m.gas === undefined) return 'no gas channel: built again with it';
  if (m.revision !== world.revision) return `built at revision ${m.revision}, the world is at ${world.revision}`;
  return null;
}

/**
 * A full build's region columns in this thread, one at a time, giving the
 * event loop back between columns: what a backend that serves other
 * requests meanwhile runs (a column of a mountain world takes about a
 * second).
 */
export function yieldingFarRunner(worldDir: string, grids: readonly GridPlacement[] = [], sea: FarSea | null = null): FarColumnRunner {
  return async function* run(columns, minLevel) {
    const world = new FarWorldSource(worldDir, grids, true, sea);
    for (const [rx, rz] of columns) {
      yield farColumnNodes(world, rx, rz, minLevel);
      await new Promise<void>((ok) => setImmediate(ok));
    }
  };
}

/**
 * How long an export waits for a world's far cache that is being built
 * before it ships the world without one (and says so in its warnings):
 * long enough for a world of a few km² built in the background, short of
 * the editor's wait for an export's answer.
 */
export const FAR_EXPORT_WAIT_MS = 120_000;
