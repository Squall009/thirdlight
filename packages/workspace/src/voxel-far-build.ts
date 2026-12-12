/**
 * A world's whole far cache built with its memory bounded by a region column, not the world, and rebuilt at the cost
 * of what changed.
 *
 * The build goes in steps, each written to disk before the next reads it:
 *
 * 1. **Columns.** Each region column's kept nodes (the levels up to the column level) and its lowest nodes' liquid
 *    and gas channels are built (`farColumnNodes`, on threads where the runner has them) and written at once as the
 *    column's file in `columns/`, named with the key it was built from ({@link farColumnKeys}: the column's region
 *    files' bytes, the structure grids over it, the sea's mask over it and the build's versions). Only one column's
 *    nodes are held here at a time.
 * 2. **Levels.** Each kept level up to the column level is written a level file group at a time (the columns one
 *    level file spans, read from their files); the levels above from the files just written, a group at a time.
 * 3. **Bricks.** Each level file's nodes baked (threads where the runner has them) and written as its bricks file as
 *    it lands.
 * 4. The liquid and gas channels, then the manifest.
 *
 * A build cut (a lost process, a pause) leaves its folder; the next build into it keeps every column file whose key
 * still matches and bakes only the bricks files not yet written. A build beside a cache in use (`from`) takes that
 * cache's column files whose keys match, and its bricks files whose level file is unchanged and that no changed
 * column's nodes reach (`farBrickDirty`): a cache left behind its world by a lost rebuild is built again for the
 * columns that changed, not whole. Column files stay in the cache (`columns/`): they are the build's memory, never
 * read by a page and never shipped. A stop flag ({@link farBuildStop}) ends a build at its next column or file.
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  buildFarNode,
  chunksPerRegionSide,
  decodeFarGasChannel,
  decodeFarLiquidChannel,
  encodeFarGasChannel,
  encodeFarLiquidChannel,
  FAR_BRICK_BUILD,
  FAR_CACHE_FORMAT,
  FAR_GAS_CHANNEL_VERSION,
  FAR_LIQUID_CHANNEL_VERSION,
  FAR_MIN_LEVEL,
  farBrickDirty,
  farGasLevels,
  farLiquidLevels,
  farTopLevel,
  mipNodeKey,
  parseRegionFileName,
  RegionIndex,
  SEA_COLUMN_CELLS,
  seaColumnOf,
  seaMaskAt,
  WORLD_GRID_ID,
  writeRegion,
  type ChunkGrid,
  type FarGasNodeChannel,
  type FarLiquidNodeChannel,
  type FarSource,
  type GridPlacement,
  type MipNode,
  type RegionEntry,
  type RegionFootprint,
} from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { gridFolder, propsFolder } from './voxel-world-manifest';
import { pickStore, zstdCompress, zstdDecompress } from './voxel-world-files';
import { farBricksFolder, inThreadFarBake, type FarBakeRunner, type FarBakeTask } from './voxel-far-bake';
import {
  bricksRecord,
  bricksStale,
  cellsEntry,
  countFarLevel,
  FAR_CACHE_MANIFEST,
  FAR_LAYOUT,
  farCacheBuildDir,
  FarCacheReader,
  farColumnNodes,
  farLevelFolder,
  FarWorldSource,
  manifestBytes,
  readCells,
  readFarCacheManifest,
  RegionFolder,
  swapFarCache,
  writeFarCacheFile,
  writeFarGasChannels,
  writeFarLiquidChannels,
  writeLevel,
  type FarCacheBricks,
  type FarCacheLevel,
  type FarCacheManifest,
  type FarColumnResult,
  type FarSea,
} from './voxel-far-cache';

/** The folder of a far cache's column files (the build's memory: never read by a page, never shipped). */
export const FAR_COLUMNS_FOLDER = 'columns';

/** A column file's version (`TLFC`). */
export const FAR_COLUMN_FILE_VERSION = 1;

const COLUMN_MAGIC = 0x43464c54; // 'TLFC'
/** Magic, version (u8, three bytes pad), the key's 32 bytes, rx, rz (i32): what a key check reads. */
const COLUMN_HEAD_BYTES = 4 + 4 + 32 + 8;

/** A column file's name in `columns/`. */
export function farColumnFileName(rx: number, rz: number): string {
  return `c.${rx}.${rz}.far`;
}

/** A column's `rx,rz` key. */
const columnId = (rx: number, rz: number): string => `${rx},${rz}`;

/** The marker a build writes once its levels are written from the column files whose keys it names. */
const LEVELS_MARKER = 'levels.done';

/** A full build was stopped (paused or cancelled) by its flag: its folder is left as it is, for a later build to go on. */
export class FarBuildStopped extends Error {
  constructor() {
    super('the far build was stopped');
  }
}

/** A stop flag a build reads between columns and files (shared with its thread): set with {@link stopFarBuild}. */
export function farBuildStop(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(4));
}

/** Sets a stop flag: the build ends at its next column or file. */
export function stopFarBuild(flag: Int32Array): void {
  Atomics.store(flag, 0, 1);
}

/** Whether a stop flag is set. */
export function farBuildStopped(flag: Int32Array | undefined): boolean {
  return flag !== undefined && Atomics.load(flag, 0) !== 0;
}

/**
 * Each region column's content key: the build's versions, the column's region files of the world grid and its prop
 * overlay (name and bytes), what the placed structure grids put over it and the sea's mask over it. Two columns with
 * the same key build the same nodes and channels; a column's nodes read nothing outside it.
 */
export function farColumnKeys(world: FarWorldSource, minLevel: number): Map<string, string> {
  const m = world.manifest;
  const head = JSON.stringify({ format: FAR_CACHE_FORMAT, column: FAR_COLUMN_FILE_VERSION, liquid: FAR_LIQUID_CHANNEL_VERSION, gas: FAR_GAS_CHANNEL_VERSION, minLevel, worldId: m.worldId, edge: m.edge, footprint: m.footprint, layout: m.layout, sea: world.sea === null ? null : world.sea.spec });
  const files = new Map<string, string[]>();
  const named = [...m.regions.map((name) => join(gridFolder(WORLD_GRID_ID), name)), ...(m.props?.regions ?? []).map((name) => join(propsFolder(WORLD_GRID_ID), name))];
  for (const path of named) {
    const at = parseRegionFileName(m.layout, path.slice(path.lastIndexOf('/') + 1));
    if (at === null) continue;
    const id = columnId(at.rx, at.rz);
    files.set(id, [...(files.get(id) ?? []), path]);
  }
  const side = chunksPerRegionSide(world.grid, m.footprint);
  const out = new Map<string, string>();
  for (const [rx, rz] of world.columns()) {
    const h = createHash('sha256').update(head);
    for (const path of (files.get(columnId(rx, rz)) ?? []).sort()) h.update(`\u0000${path}\u0000`).update(createHash('sha256').update(readFileSync(join(world.worldDir, path))).digest());
    for (const part of world.placedContent([rx * side, -(2 ** 30), rz * side], [(rx + 1) * side - 1, 2 ** 30, (rz + 1) * side - 1])) h.update(part);
    if (world.sea !== null) {
      const mask = world.sea.mask;
      const cells = side * world.grid.edge;
      const bits: number[] = [];
      for (let z = rz * cells; z < (rz + 1) * cells; z += SEA_COLUMN_CELLS) for (let x = rx * cells; x < (rx + 1) * cells; x += SEA_COLUMN_CELLS) bits.push(seaMaskAt(mask, seaColumnOf(x), seaColumnOf(z)) ? 1 : 0);
      h.update(Uint8Array.from(bits));
    }
    out.set(columnId(rx, rz), h.digest('hex'));
  }
  return out;
}

/** A column file read back: its key and what `farColumnNodes` made of the column. */
export interface FarColumnFile extends FarColumnResult {
  readonly key: string;
}

/** Writes a column's nodes and channels as its file's bytes, under `key`. */
export function encodeFarColumn(key: string, r: FarColumnResult): Uint8Array {
  const parts: Uint8Array[] = [];
  const u32 = (v: number): Uint8Array => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return b;
  };
  const i32x3 = (a: number, b: number, c: number): Uint8Array => {
    const out = new Uint8Array(12);
    const v = new DataView(out.buffer);
    v.setInt32(0, a, true);
    v.setInt32(4, b, true);
    v.setInt32(8, c, true);
    return out;
  };
  parts.push(Uint8Array.of(r.levels.length));
  for (const [level, entries] of r.levels) {
    parts.push(Uint8Array.of(level), u32(entries.length));
    for (const e of entries) {
      parts.push(i32x3(e.cx, e.cy, e.cz));
      if ('uniform' in e) parts.push(Uint8Array.of(0), u32(e.uniform));
      else parts.push(Uint8Array.of(e.raw ? 1 : 2), u32(e.stored.length), e.stored);
    }
  }
  for (const list of [r.liquid.map((c) => ({ node: c.node, bytes: encodeFarLiquidChannel(c.channel) })), r.gas.map((c) => ({ node: c.node, bytes: encodeFarGasChannel(c.channel) }))]) {
    parts.push(u32(list.length));
    for (const c of list) parts.push(Uint8Array.of(c.node.level), i32x3(c.node.nx, c.node.ny, c.node.nz), u32(c.bytes.length), c.bytes);
  }
  const body = zstdCompress(concat(parts));
  const head = new Uint8Array(COLUMN_HEAD_BYTES);
  const v = new DataView(head.buffer);
  v.setUint32(0, COLUMN_MAGIC, true);
  head[4] = FAR_COLUMN_FILE_VERSION;
  head.set(hexToBytes(key), 8);
  v.setInt32(40, r.rx, true);
  v.setInt32(44, r.rz, true);
  return concat([head, body]);
}

/** A column file's key (null: not a column file of this version). */
export function farColumnFileKey(bytes: Uint8Array): string | null {
  if (bytes.length < COLUMN_HEAD_BYTES) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== COLUMN_MAGIC || bytes[4] !== FAR_COLUMN_FILE_VERSION) return null;
  return Buffer.from(bytes.subarray(8, 40)).toString('hex');
}

/** Reads a column file back (`edge`: its world's chunk edge, for the channels). Throws on one of another version. */
export function decodeFarColumn(bytes: Uint8Array, edge: number): FarColumnFile {
  const key = farColumnFileKey(bytes);
  if (key === null) throw new Error('not a far column file of this version');
  const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rx = head.getInt32(40, true);
  const rz = head.getInt32(44, true);
  const b = zstdDecompress(bytes.subarray(COLUMN_HEAD_BYTES));
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 0;
  const u8 = (): number => b[o++]!;
  const u32 = (): number => {
    const x = v.getUint32(o, true);
    o += 4;
    return x;
  };
  const i32 = (): number => {
    const x = v.getInt32(o, true);
    o += 4;
    return x;
  };
  const levels: Array<readonly [number, RegionEntry[]]> = [];
  for (let n = u8(); n > 0; n--) {
    const level = u8();
    const entries: RegionEntry[] = [];
    for (let k = u32(); k > 0; k--) {
      const cx = i32(), cy = i32(), cz = i32();
      const kind = u8();
      if (kind === 0) entries.push({ cx, cy, cz, uniform: u32() });
      else {
        const len = u32();
        entries.push({ cx, cy, cz, stored: b.slice(o, o + len), raw: kind === 1 });
        o += len;
      }
    }
    levels.push([level, entries]);
  }
  const channels = <C>(decode: (x: Uint8Array, edge: number) => C): Array<{ node: MipNode; channel: C }> => {
    const out: Array<{ node: MipNode; channel: C }> = [];
    for (let k = u32(); k > 0; k--) {
      const node = { level: u8(), nx: i32(), ny: i32(), nz: i32() };
      const len = u32();
      out.push({ node, channel: decode(b.subarray(o, o + len), edge) });
      o += len;
    }
    return out;
  };
  const liquid = channels(decodeFarLiquidChannel);
  const gas = channels(decodeFarGasChannel);
  return { key, rx, rz, levels, liquid, gas };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** The key a column file in `dir` was built from (null: none there, or not readable as one). */
function fileKey(dir: string, rx: number, rz: number): string | null {
  const path = join(dir, FAR_COLUMNS_FOLDER, farColumnFileName(rx, rz));
  if (!existsSync(path)) return null;
  try {
    return farColumnFileKey(new Uint8Array(readFileSync(path)));
  } catch {
    return null;
  }
}

/** Links (or, where a link is refused, copies) a file into place. */
function linkOrCopy(from: string, to: string): void {
  rmSync(to, { force: true });
  try {
    linkSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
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
  /** Region columns: built now, kept from a cut build in the same folder, taken from the cache in use. */
  readonly columns: { readonly built: number; readonly kept: number; readonly taken: number };
  /** Bricks files: baked now, kept from a cut build, taken from the cache in use. */
  readonly bricks: { readonly baked: number; readonly kept: number; readonly taken: number };
  /**
   * The most nodes held at once in this thread: a column's (the column pass) and a level file group's (the levels,
   * built from the files written). Never a level's or the world's.
   */
  readonly held: { readonly column: number; readonly group: number };
}

/** Runs a full build's region columns (in workers, or here one after another). */
export type FarColumnRunner = (columns: ReadonlyArray<readonly [number, number]>, minLevel: number) => AsyncIterable<FarColumnResult> | Iterable<FarColumnResult>;

/** How a full far cache build runs. */
export interface FarBuildOptions {
  readonly minLevel?: number;
  /** Where the world's structure grids stand (not stored with the voxels): resampled into the far levels (the {@link FarWorldSource} note). */
  readonly grids?: readonly GridPlacement[];
  /** The world's sea and its mask, composed into every chunk read (the {@link FarWorldSource} note). */
  readonly sea?: FarSea | null;
  /** Runs the region columns (default: here, one after another, each read by a source of its own). */
  readonly run?: FarColumnRunner;
  /** Runs the bake jobs (default: here, one after another, from the fresh cache's level files). */
  readonly bake?: FarBakeRunner;
  /** The cache in use (its folder): its column files and bricks files are taken where nothing they read changed. */
  readonly from?: string;
  /** Set to stop the build at its next column or file ({@link farBuildStop}). */
  readonly stop?: Int32Array;
}

/**
 * Builds a world's far cache into `cacheDir` (replacing what is there, taking from it what did not change): built
 * into a folder beside it ({@link buildFarCacheInto}) and moved into place last, so a cache folder is always whole.
 */
export async function buildFarCache(worldDir: string, cacheDir: string, opts: FarBuildOptions = {}): Promise<FarBuildReport> {
  const fresh = farCacheBuildDir(cacheDir);
  const report = await buildFarCacheInto(worldDir, fresh, { from: cacheDir, ...opts });
  swapFarCache(fresh, cacheDir);
  return report;
}

/** A region column's kept nodes in this thread, each column read by a source of its own (what it holds goes with it). */
export function inThreadFarColumns(worldDir: string, grids: readonly GridPlacement[] = [], sea: FarSea | null = null): (columns: ReadonlyArray<readonly [number, number]>, minLevel: number) => Iterable<FarColumnResult> {
  return function* run(columns, minLevel) {
    for (const [rx, rz] of columns) yield farColumnNodes(new FarWorldSource(worldDir, grids, true, sea), rx, rz, minLevel);
  };
}

/**
 * The region columns in this thread, one at a time, giving the event loop back between columns: what a backend that
 * serves other requests meanwhile runs (a column of a mountain world takes about a second).
 */
export function yieldingFarRunner(worldDir: string, grids: readonly GridPlacement[] = [], sea: FarSea | null = null): FarColumnRunner {
  return async function* run(columns, minLevel) {
    for (const [rx, rz] of columns) {
      yield farColumnNodes(new FarWorldSource(worldDir, grids, true, sea), rx, rz, minLevel);
      await new Promise<void>((ok) => setImmediate(ok));
    }
  };
}

/** The cache in use as a build may take from it: its manifest, when it is this format, of this world and levels. */
function usableFrom(from: string | undefined, world: FarWorldSource, minLevel: number, maxLevel: number): FarCacheManifest | null {
  if (from === undefined || !existsSync(join(from, FAR_CACHE_MANIFEST))) return null;
  try {
    const m = readFarCacheManifest(from);
    const w = world.manifest;
    return m.worldId === w.worldId && m.edge === w.edge && m.footprint === w.footprint && m.minLevel === minLevel && m.maxLevel === maxLevel ? m : null;
  } catch {
    return null;
  }
}

/**
 * Builds a world's whole far cache into `fresh`, going on from what a cut build left there and taking from the cache
 * in use (`opts.from`) what did not change; the cache in use is left untouched: what a worker thread runs while the
 * backend serves the old cache and commands go on. Throws {@link FarBuildStopped} when its stop flag is set.
 */
export async function buildFarCacheInto(worldDir: string, fresh: string, opts: FarBuildOptions = {}): Promise<FarBuildReport> {
  const t0 = performance.now();
  const world = new FarWorldSource(worldDir, opts.grids, true, opts.sea ?? null);
  const minLevel = opts.minLevel ?? FAR_MIN_LEVEL;
  const columns = world.columns();
  const columnLevel = world.columnLevel;
  const grid = world.grid;
  const footprint = world.manifest.footprint;
  const side = chunksPerRegionSide(grid, footprint);
  const xs = columns.map((c) => c[0]);
  const zs = columns.map((c) => c[1]);
  const span = columns.length === 0 ? 1 : Math.max(Math.max(...xs) - Math.min(...xs) + 1, Math.max(...zs) - Math.min(...zs) + 1) * side;
  const maxLevel = Math.max(columnLevel, farTopLevel(span, minLevel));
  const keys = farColumnKeys(world, minLevel);
  const from = usableFrom(opts.from, world, minLevel, maxLevel);
  const stop = (): void => {
    if (farBuildStopped(opts.stop)) throw new FarBuildStopped();
  };

  // 1. Columns: kept from a cut build, taken from the cache in use, or built now and written as they land.
  const colDir = join(fresh, FAR_COLUMNS_FOLDER);
  mkdirSync(colDir, { recursive: true });
  const wanted = new Set(columns.map(([rx, rz]) => farColumnFileName(rx, rz)));
  for (const f of readdirSync(colDir)) if (!wanted.has(f)) rmSync(join(colDir, f), { force: true });
  let kept = 0;
  let taken = 0;
  const todo: Array<readonly [number, number]> = [];
  /** Columns whose nodes differ from the cache in use's (or it holds no file of them): the bricks they reach are baked. */
  const changed = new Set<string>();
  for (const [rx, rz] of columns) {
    const key = keys.get(columnId(rx, rz))!;
    const old = opts.from === undefined ? null : fileKey(opts.from, rx, rz);
    if (old !== key) changed.add(columnId(rx, rz));
    if (fileKey(fresh, rx, rz) === key) kept++;
    else if (old === key) {
      linkOrCopy(join(opts.from!, FAR_COLUMNS_FOLDER, farColumnFileName(rx, rz)), join(colDir, farColumnFileName(rx, rz)));
      taken++;
    } else todo.push([rx, rz]);
  }
  let heldColumn = 0;
  let built = 0;
  stop();
  if (todo.length > 0) {
    const run = opts.run ?? inThreadFarColumns(worldDir, opts.grids, opts.sea ?? null);
    for await (const r of run(todo, minLevel)) {
      heldColumn = Math.max(heldColumn, r.levels.reduce((s, [, e]) => s + e.length, 0));
      writeFarCacheFile(colDir, farColumnFileName(r.rx, r.rz), encodeFarColumn(keys.get(columnId(r.rx, r.rz))!, r));
      built++;
      stop();
    }
  }
  if (built !== todo.length) throw new Error(`far build: ${built} of ${todo.length} region columns came back`);

  // 2. Levels: written from the column files, unless a cut build wrote them from the same columns already.
  const id = hexToBytes(world.manifest.worldId);
  const levelsKey = createHash('sha256').update(JSON.stringify({ minLevel, maxLevel, columns: [...keys].sort((a, b) => (a[0] < b[0] ? -1 : 1)) })).digest('hex');
  const marker = join(fresh, LEVELS_MARKER);
  let heldGroup = 0;
  let levels: FarCacheLevel[];
  if (existsSync(marker) && readFileSync(marker, 'utf8') === levelsKey && existsSync(join(fresh, FAR_CACHE_MANIFEST))) {
    levels = readFarCacheManifest(fresh).levels.map((l) => ({ ...l }));
  } else {
    rmSync(marker, { force: true });
    for (const e of readdirSync(fresh)) if (/^[LBQG]\d+$/.test(e)) rmSync(join(fresh, e), { recursive: true, force: true });
    levels = [];
    for (let l = minLevel; l <= columnLevel; l++) {
      const r = writeColumnLevel(fresh, grid, id, footprint, l, columns);
      heldGroup = Math.max(heldGroup, r.held);
      levels.push(r.level);
      stop();
    }
    for (let l = columnLevel + 1; l <= maxLevel; l++) {
      const r = writeUpperLevel(fresh, grid, id, footprint, l, levels[levels.length - 1]!);
      heldGroup = Math.max(heldGroup, r.held);
      levels.push(r.level);
      stop();
    }
  }
  const nodesOnly: FarCacheManifest = { format: FAR_CACHE_FORMAT, worldId: world.manifest.worldId, edge: world.manifest.edge, footprint, minLevel, maxLevel, revision: world.manifest.revision, levels };
  // The nodes' manifest first (the bake jobs read the fresh cache's level files through it), then the marker.
  writeFileSync(join(fresh, FAR_CACHE_MANIFEST), manifestBytes(nodesOnly));
  writeFileSync(marker, levelsKey);

  // 3. Bricks, each level file's written as it lands.
  const tb = performance.now();
  const baked = await bakeLevelFiles(fresh, grid, id, footprint, nodesOnly, takeFrom(fresh, opts.from, from, () => dirtyBricks(fresh, opts.from!, grid, minLevel, maxLevel, columnLevel, changed, columns)), opts.bake, opts.stop);
  const bakeMs = performance.now() - tb;
  writeFileSync(join(fresh, FAR_CACHE_MANIFEST), manifestBytes({ ...nodesOnly, bricks: baked.record }));

  // 4. The side channels from the columns' lowest nodes (held whole: as many as the nodes liquid or gas tops).
  const lowest: FarLiquidNodeChannel[] = [];
  const lowestGas: FarGasNodeChannel[] = [];
  for (const [rx, rz] of columns) {
    const c = decodeFarColumn(new Uint8Array(readFileSync(join(colDir, farColumnFileName(rx, rz)))), grid.edge);
    lowest.push(...c.liquid);
    lowestGas.push(...c.gas);
  }
  const liquid = writeFarLiquidChannels(fresh, farLiquidLevels(lowest, grid.edge, minLevel, maxLevel));
  const gas = writeFarGasChannels(fresh, farGasLevels(lowestGas, grid.edge, minLevel, maxLevel));
  rmSync(marker, { force: true });
  const manifest: FarCacheManifest = { ...nodesOnly, bricks: baked.record, liquid, gas };
  const nodes: number[] = [];
  for (let l = 0; l <= maxLevel; l++) nodes.push(levels.find((x) => x.level === l)?.nodes ?? 0);
  return {
    manifest,
    nodes,
    bytes: levels.reduce((s, l) => s + l.bytes, 0),
    brickBytes: baked.record.levels.reduce((s, l) => s + l.bytes, 0),
    ms: performance.now() - t0,
    bakeMs,
    columns: { built, kept, taken },
    bricks: { baked: baked.baked, kept: baked.kept, taken: baked.taken },
    held: { column: heldColumn, group: heldGroup },
  };
}

/** Merges a level's records of its file groups (regions sorted). */
function joinLevel(level: number, parts: readonly FarCacheLevel[]): FarCacheLevel {
  return { level, regions: parts.flatMap((p) => p.regions).sort(), nodes: parts.reduce((s, p) => s + p.nodes, 0), bytes: parts.reduce((s, p) => s + p.bytes, 0) };
}

/**
 * A kept level at or below the column level written from the column files, a level file group at a time: the
 * columns one level file spans (2^level a side), whose nodes at the level are read, written, and let go.
 */
function writeColumnLevel(fresh: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, level: number, columns: ReadonlyArray<readonly [number, number]>): { level: FarCacheLevel; held: number } {
  const groups = new Map<string, Array<readonly [number, number]>>();
  for (const c of columns) {
    const k = `${c[0] >> level},${c[1] >> level}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const dir = join(fresh, farLevelFolder(level));
  const parts: FarCacheLevel[] = [];
  let held = 0;
  for (const k of [...groups.keys()].sort()) {
    const entries: RegionEntry[] = [];
    for (const [rx, rz] of groups.get(k)!) {
      const c = decodeFarColumn(new Uint8Array(readFileSync(join(fresh, FAR_COLUMNS_FOLDER, farColumnFileName(rx, rz)))), grid.edge);
      entries.push(...(c.levels.find(([l]) => l === level)?.[1] ?? []));
    }
    held = Math.max(held, entries.length);
    parts.push(writeLevel(dir, grid, worldId, footprint, level, entries));
  }
  mkdirSync(dir, { recursive: true });
  return { level: joinLevel(level, parts), held };
}

/**
 * A level above the column level built from the level below's files as written: its nodes grouped by the level file
 * they go in, each group's built, written and let go. The children are read back from the files (the codec is
 * lossless: the same cells a build held in memory).
 */
function writeUpperLevel(fresh: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, level: number, below: FarCacheLevel): { level: FarCacheLevel; held: number } {
  const side = chunksPerRegionSide(grid, footprint);
  const belowFolder = new RegionFolder(join(fresh, farLevelFolder(level - 1)), grid, worldId, footprint, FAR_LAYOUT, new Set(below.regions));
  const groups = new Map<string, Map<string, MipNode>>();
  const c = { cx: 0, cy: 0, cz: 0 };
  for (const name of below.regions) {
    const at = parseRegionFileName(FAR_LAYOUT, name)!;
    const f = belowFolder.file(at.rx, at.ry, at.rz)!;
    for (let i = 0; i < f.index.size; i++) {
      f.index.coordOf(i, c);
      const p = { level, nx: c.cx >> 1, ny: c.cy >> 1, nz: c.cz >> 1 };
      const g = `${Math.floor(p.nx / side)},${Math.floor(p.nz / side)}`;
      if (!groups.has(g)) groups.set(g, new Map());
      groups.get(g)!.set(mipNodeKey(p), p);
    }
  }
  const store = pickStore(grid);
  const src: FarSource = {
    grid,
    chunk: () => {
      throw new Error('the far levels above a region are built from its nodes, never from chunks');
    },
    cached: (n) => {
      if (n.level !== level - 1) return undefined;
      const r = belowFolder.read(n.nx, n.ny, n.nz);
      if (r.kind === 'damaged') throw new Error(`far node ${mipNodeKey(n)}: ${r.reason}`);
      return readCells(grid, store, r);
    },
  };
  const dir = join(fresh, farLevelFolder(level));
  const parts: FarCacheLevel[] = [];
  let held = 0;
  for (const g of [...groups.keys()].sort()) {
    const entries: RegionEntry[] = [];
    for (const p of [...groups.get(g)!.values()].sort((a, b) => a.nx - b.nx || a.ny - b.ny || a.nz - b.nz)) {
      const e = cellsEntry(grid, store, p, buildFarNode(src, p));
      if (e !== null) entries.push(e);
    }
    held = Math.max(held, entries.length);
    parts.push(writeLevel(dir, grid, worldId, footprint, level, entries));
  }
  mkdirSync(dir, { recursive: true });
  return { level: joinLevel(level, parts), held };
}

/**
 * The bricks nodes a build must bake rather than take from the cache in use: those whose bricks read a node of a
 * column that changed (its key, or a column added or gone), by the edit rule (`farBrickDirty`) over one chunk a
 * lowest node of each such column's rows, in this build and in the cache in use.
 */
function dirtyBricks(fresh: string, from: string, grid: ChunkGrid, minLevel: number, maxLevel: number, columnLevel: number, changed: ReadonlySet<string>, columns: ReadonlyArray<readonly [number, number]>): Set<string> | null {
  // Most of the world changed: nothing is worth taking, and the rule's list would be the world's.
  if (changed.size * 2 > columns.length) return null;
  const now = new Set(columns.map(([rx, rz]) => columnId(rx, rz)));
  const gone: Array<readonly [number, number]> = [];
  if (existsSync(join(from, FAR_COLUMNS_FOLDER))) {
    for (const f of readdirSync(join(from, FAR_COLUMNS_FOLDER))) {
      const m = /^c\.(-?\d+)\.(-?\d+)\.far$/.exec(f);
      if (m !== null && !now.has(columnId(Number(m[1]), Number(m[2])))) gone.push([Number(m[1]), Number(m[2])]);
    }
  }
  const chunks: Array<{ cx: number; cy: number; cz: number }> = [];
  const per = 2 ** (columnLevel - minLevel);
  for (const [rx, rz] of [...columns.filter(([rx, rz]) => changed.has(columnId(rx, rz))), ...gone]) {
    const rows = new Set<number>();
    for (const dir of [fresh, from]) {
      const path = join(dir, FAR_COLUMNS_FOLDER, farColumnFileName(rx, rz));
      if (!existsSync(path)) continue;
      for (const e of decodeFarColumn(new Uint8Array(readFileSync(path)), grid.edge).levels.find(([l]) => l === columnLevel)?.[1] ?? []) rows.add(e.cy);
    }
    for (const ny of rows) for (let i = 0; i < per; i++) for (let j = 0; j < per; j++) for (let k = 0; k < per; k++) chunks.push({ cx: (rx * per + i) << minLevel, cy: (ny * per + j) << minLevel, cz: (rz * per + k) << minLevel });
  }
  return new Set(farBrickDirty(chunks, grid.edge, FAR_BRICK_BUILD, minLevel, maxLevel).map(mipNodeKey));
}

/** What a build may take of the cache in use's bricks (null: nothing). */
function takeFrom(fresh: string, dir: string | undefined, m: FarCacheManifest | null, dirty: () => Set<string> | null): { dir: string; manifest: FarCacheManifest; changed: ReadonlySet<string> } | null {
  if (dir === undefined || m === null || dir === fresh) return null;
  const changed = dirty();
  return changed === null ? null : { dir, manifest: m, changed };
}

/**
 * Bakes every level file's nodes into its bricks file, written as it lands: a file a cut build wrote is kept; one the
 * cache in use holds for the same level file bytes, none of whose nodes a changed column reaches, is taken.
 */
async function bakeLevelFiles(fresh: string, grid: ChunkGrid, worldId: Uint8Array, footprint: RegionFootprint, m: FarCacheManifest, from: { dir: string; manifest: FarCacheManifest; changed: ReadonlySet<string> } | null, run: FarBakeRunner | undefined, stopFlag: Int32Array | undefined): Promise<{ record: FarCacheBricks; baked: number; kept: number; taken: number }> {
  const canTake = from !== null && bricksStale(from.manifest.bricks) === null;
  const tasks: FarBakeTask[] = [];
  let kept = 0;
  let taken = 0;
  const c = { cx: 0, cy: 0, cz: 0 };
  for (const lv of m.levels) {
    const bdir = join(fresh, farBricksFolder(lv.level));
    mkdirSync(bdir, { recursive: true });
    const oldLevel = canTake ? new Set(from.manifest.levels.find((x) => x.level === lv.level)?.regions ?? []) : new Set<string>();
    const oldBricks = canTake ? new Set(from.manifest.bricks!.levels.find((x) => x.level === lv.level)?.regions ?? []) : new Set<string>();
    for (const region of lv.regions) {
      if (existsSync(join(bdir, region))) {
        kept++;
        continue;
      }
      const bytes = new Uint8Array(readFileSync(join(fresh, farLevelFolder(lv.level), region)));
      const at = parseRegionFileName(FAR_LAYOUT, region)!;
      const index = RegionIndex.parse(bytes, { expect: { worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint, ...at } });
      const nodes: Array<readonly [number, number, number]> = [];
      for (let i = 0; i < index.size; i++) {
        index.coordOf(i, c);
        nodes.push([c.cx, c.cy, c.cz]);
      }
      if (canTake && oldLevel.has(region) && oldBricks.has(region) && !nodes.some(([nx, ny, nz]) => from.changed.has(mipNodeKey({ level: lv.level, nx, ny, nz }))) && sameBytes(bytes, join(from.dir, farLevelFolder(lv.level), region))) {
        linkOrCopy(join(from.dir, farBricksFolder(lv.level), region), join(bdir, region));
        taken++;
        continue;
      }
      tasks.push({ cacheDir: fresh, level: lv.level, region, nodes });
    }
  }
  let baked = 0;
  if (tasks.length > 0) {
    let runner = run;
    if (runner === undefined) {
      const reader = new FarCacheReader(fresh);
      runner = inThreadFarBake(grid.edge, m.minLevel, (n) => reader.entry(n));
    }
    for await (const r of runner(tasks)) {
      const at = parseRegionFileName(FAR_LAYOUT, r.region)!;
      // Written whole through the durable write: a bricks file present is one a cut build may keep.
      writeFarCacheFile(join(fresh, farBricksFolder(r.level)), r.region, writeRegion({ worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint, rx: at.rx, ry: at.ry, rz: at.rz, compressor: 'zstd' }, r.entries));
      baked++;
      if (farBuildStopped(stopFlag)) throw new FarBuildStopped();
    }
  }
  const levels = m.levels.map((lv) => countFarLevel(join(fresh, farBricksFolder(lv.level)), grid, worldId, footprint, lv.level, [...lv.regions].filter((r) => existsSync(join(fresh, farBricksFolder(lv.level), r))).sort()));
  return { record: bricksRecord(levels), baked, kept, taken };
}

function sameBytes(a: Uint8Array, path: string): boolean {
  if (!existsSync(path)) return false;
  const b = readFileSync(path);
  return b.length === a.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), b) === 0;
}

/**
 * The column files of the region columns holding `chunks`, taken out of a cache: a change that landed while a build
 * read them may be in their nodes under the key from before it, so the next build makes them again.
 */
export function forgetFarColumns(cacheDir: string, grid: ChunkGrid, footprint: RegionFootprint, chunks: Iterable<{ readonly cx: number; readonly cz: number }>): void {
  const side = chunksPerRegionSide(grid, footprint);
  const seen = new Set<string>();
  for (const c of chunks) {
    const name = farColumnFileName(Math.floor(c.cx / side), Math.floor(c.cz / side));
    if (seen.has(name)) continue;
    seen.add(name);
    rmSync(join(cacheDir, FAR_COLUMNS_FOLDER, name), { force: true });
  }
}

/** Region column files a build folder holds now (its progress: a cut build goes on from them). */
export function farColumnsWritten(fresh: string): number {
  const dir = join(fresh, FAR_COLUMNS_FOLDER);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.far')).length : 0;
}
