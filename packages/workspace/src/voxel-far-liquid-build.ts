/**
 * A far cache's liquid channel built from the world (`@thirdlight/voxel`
 * far-liquid-build.ts): with the cache's nodes in a full build (the region
 * columns hand over their tops at the lowest kept level, the levels above
 * are made from those), and alone after a change: the node columns over the
 * changed chunks read from their top down until every cell column found its
 * top, their channels and their ancestors' written into the `Q<level>/`
 * files, the nodes and their bricks left as they are. A change that only
 * moved liquid (a stroke of water, a body regenerated, the sea set again)
 * builds this and nothing else: the far field draws liquid from the channel
 * only, so the nodes' and bricks' bytes do not depend on it. The gas channel
 * (voxel-far-gas-build.ts) is built again the same way, through the files'
 * patch and the world's rows here.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  chunksPerRegionSide,
  encodeFarLiquidChannel,
  FAR_LIQUID_CHANNEL_VERSION,
  farLiquidParent,
  FarLiquidTops,
  mipNodeKey,
  RegionIndex,
  regionFileName,
  WORLD_GRID_ID,
  writeRegion,
  type ChunkGrid,
  type FarLiquidChannel,
  type GridPlacement,
  type MipNode,
  type RegionEntry,
} from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { bakedEntry } from './voxel-far-bake';
import { countFarLevel, FAR_CACHE_MANIFEST, FAR_LAYOUT, FarCacheReader, farLiquidFolder, FarWorldSource, manifestBytes, readFarCacheManifest, writeFarCacheFile, type FarCacheLevel, type FarRebuildPart, type FarSea } from './voxel-far-cache';

/** What a rebuild of a side channel (liquid or gas) did: the nodes it wrote a channel for, the files it wrote, the chunks it read. */
export interface FarChannelRebuild {
  readonly nodes: number;
  readonly files: readonly string[];
  /** Chunks read for the tops. */
  readonly chunks: number;
  readonly ms: number;
}

/**
 * The channel over `chunks` built again (the cache's nodes and bricks untouched) and the manifest moved to the
 * world's revision. A cache without a channel, or with one of another version, is left alone (it is stale, built again
 * whole).
 */
export function rebuildFarLiquid(worldDir: string, cacheDir: string, chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, grids: readonly GridPlacement[] = [], sea: FarSea | null = null, part: FarRebuildPart = {}): FarChannelRebuild | undefined {
  const t0 = performance.now();
  const reader = new FarCacheReader(cacheDir);
  const m = reader.manifest;
  if (m.liquid === undefined || m.liquid.version !== FAR_LIQUID_CHANNEL_VERSION) return undefined;
  const world = new FarWorldSource(worldDir, grids, true, sea);
  const grid = world.grid;
  const e = grid.edge;
  const min = m.minLevel;
  const { lo, hi } = farWorldChunkRows(world);
  const puts = new Map<string, { node: MipNode; channel: FarLiquidChannel | null }>();
  let read = 0;
  // The lowest level: each node column over a changed chunk, its tops read from the top down.
  let columns = new Map<string, readonly [number, number]>();
  for (const c of chunks) columns.set(`${c.cx >> min},${c.cz >> min}`, [c.cx >> min, c.cz >> min]);
  const side = 1 << min;
  for (const [nx, nz] of columns.values()) {
    part.goOn?.();
    const tops = new FarLiquidTops(grid, nx * side * e, nz * side * e, side * e);
    for (let cy = hi; cy >= lo && !tops.complete(); cy--) {
      for (let cz = nz * side; cz < (nz + 1) * side; cz++) {
        for (let cx = nx * side; cx < (nx + 1) * side; cx++) {
          tops.add(cx, cy, cz, world.chunk(cx, cy, cz));
          read++;
        }
      }
    }
    for (let ny = lo >> min; ny <= hi >> min; ny++) puts.set(mipNodeKey({ level: min, nx, ny, nz }), { node: { level: min, nx, ny, nz }, channel: null });
    for (const c of tops.channels(min)) {
      puts.set(mipNodeKey(c.node), { node: c.node, channel: c.channel });
    }
  }
  const at = (n: MipNode): FarLiquidChannel | null => {
    const k = mipNodeKey(n);
    return puts.has(k) ? (puts.get(k)!.channel ?? null) : reader.liquidChannel(n);
  };
  for (let l = min + 1; l <= m.maxLevel; l++) {
    const up = new Map<string, readonly [number, number]>();
    for (const [nx, nz] of columns.values()) up.set(`${nx >> 1},${nz >> 1}`, [nx >> 1, nz >> 1]);
    for (const [nx, nz] of up.values()) {
      for (let ny = lo >> l; ny <= hi >> l; ny++) {
        const p = { level: l, nx, ny, nz };
        puts.set(mipNodeKey(p), { node: p, channel: farLiquidParent(p, e, at) });
      }
    }
    columns = up;
  }
  const files = patchChannelFiles(cacheDir, grid, [...puts.values()], farLiquidFolder, m.liquid.levels, encodeFarLiquidChannel);
  const manifest = JSON.parse(readFileSync(join(cacheDir, FAR_CACHE_MANIFEST), 'utf8')) as typeof m;
  const liquid = { version: FAR_LIQUID_CHANNEL_VERSION, levels: files.levels };
  writeFarCacheFile(cacheDir, FAR_CACHE_MANIFEST, manifestBytes({ ...manifest, revision: part.revision ?? world.manifest.revision, liquid }));
  return { nodes: [...puts.values()].filter((p) => p.channel !== null).length, files: files.written, chunks: read, ms: performance.now() - t0 };
}

/** The world's chunk rows, lowest and highest (every region column's, the sea's included). */
export function farWorldChunkRows(world: FarWorldSource): { readonly lo: number; readonly hi: number } {
  const shift = world.columnLevel;
  let lo = Infinity;
  let hi = -Infinity;
  for (const [rx, rz] of world.columns()) {
    for (const ry of world.columnRows(rx, rz)) {
      lo = Math.min(lo, ry << shift);
      hi = Math.max(hi, ((ry + 1) << shift) - 1);
    }
  }
  return { lo, hi };
}

/**
 * Writes each node's channel (null or holding none: no entry) into its level's file in `folder`, the files' other
 * entries carried over; the levels' records after (`had`: the channel's levels as the manifest lists them).
 */
export function patchChannelFiles<C extends { readonly material: Uint16Array }>(cacheDir: string, grid: ChunkGrid, puts: ReadonlyArray<{ readonly node: MipNode; readonly channel: C | null }>, folder: (level: number) => string, had: readonly FarCacheLevel[], encode: (c: C) => Uint8Array): { written: string[]; levels: FarCacheLevel[] } {
  const m = readFarCacheManifest(cacheDir);
  const worldId = hexToBytes(m.worldId);
  const side = chunksPerRegionSide(grid, m.footprint);
  const byFile = new Map<string, { level: number; rx: number; ry: number; rz: number; put: Map<string, RegionEntry | null> }>();
  for (const { node: n, channel } of puts) {
    const rx = Math.floor(n.nx / side), ry = Math.floor(n.ny / side), rz = Math.floor(n.nz / side);
    const path = `${folder(n.level)}/${regionFileName(FAR_LAYOUT, rx, ry, rz)}`;
    let f = byFile.get(path);
    if (f === undefined) byFile.set(path, (f = { level: n.level, rx, ry, rz, put: new Map() }));
    f.put.set(mipNodeKey(n), channel === null || !channel.material.some((x) => x !== 0) ? null : bakedEntry(n, encode(channel)));
  }
  const levels = new Map(had.map((l) => [l.level, new Set(l.regions)]));
  const written: string[] = [];
  for (const [path, f] of [...byFile].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const regions = levels.get(f.level);
    if (regions === undefined) continue;
    const dir = join(cacheDir, folder(f.level));
    const name = regionFileName(FAR_LAYOUT, f.rx, f.ry, f.rz);
    const entries = new Map<string, RegionEntry>();
    if (regions.has(name)) {
      const bytes = new Uint8Array(readFileSync(join(dir, name)));
      const index = RegionIndex.parse(bytes, { expect: { worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint: m.footprint, rx: f.rx, ry: f.ry, rz: f.rz } });
      for (let i = 0; i < index.size; i++) {
        const e = index.entry(i, bytes)!;
        entries.set(mipNodeKey({ level: f.level, nx: e.cx, ny: e.cy, nz: e.cz }), e);
      }
    }
    let changed = false;
    for (const [key, e] of f.put) {
      if (e === null) changed = entries.delete(key) || changed;
      else {
        entries.set(key, e);
        changed = true;
      }
    }
    if (!changed) continue;
    mkdirSync(dir, { recursive: true });
    const bytes = entries.size === 0 ? null : writeRegion({ worldId, gridId: WORLD_GRID_ID, layout: FAR_LAYOUT, grid, footprint: m.footprint, rx: f.rx, ry: f.ry, rz: f.rz, compressor: 'zstd' }, entries.values());
    writeFarCacheFile(dir, name, bytes);
    if (bytes === null) regions.delete(name);
    else regions.add(name);
    written.push(path);
  }
  const counted = [...levels].sort((a, b) => a[0] - b[0]).map(([level, regions]) => countFarLevel(join(cacheDir, folder(level)), grid, worldId, m.footprint, level, [...regions].sort()));
  return { written, levels: counted };
}
