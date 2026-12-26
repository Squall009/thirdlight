/**
 * A far cache's gas channel built from the world (`@thirdlight/voxel`
 * far-gas-build.ts): with the cache's nodes in a full build (the region
 * columns hand over their level-0 runs, the levels above are made from
 * those), and alone after a change that moved gas: the node columns over the
 * changed chunks read from the top down (a column's highest run may lie under
 * anything) until each chunk column's cell columns found their highest run,
 * closed below (a column with no gas is read to the bottom), their channels
 * and their ancestors' written into the `G<level>/` files, the nodes, their
 * bricks and the liquid channel left as they are. A change that only moved
 * gas (a fog stroke, a fog body regenerated) builds this and nothing else:
 * the far field draws fog from the channel only, the bricks skip media.
 *
 * Structure grids' gas is not in the channel (the world grid's own cells are
 * read), as the density window leaves it out near the eye.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeFarGasChannel, FAR_GAS_CHANNEL_VERSION, farGasParent, FarGasTops, mipNodeKey, type FarGasChannel, type MipNode } from '@thirdlight/voxel';
import { FAR_CACHE_MANIFEST, FarCacheReader, farGasFolder, FarWorldSource, manifestBytes, writeFarCacheFile, type FarRebuildPart, type FarSea } from './voxel-far-cache';
import { farWorldChunkRows, patchChannelFiles, type FarChannelRebuild } from './voxel-far-liquid-build';

/**
 * The gas channel over `chunks` built again (the cache's nodes, bricks and liquid channel untouched) and the manifest
 * moved to the world's revision. A cache without a gas channel is left alone (it is stale, built again whole). Called
 * for chunks whose change moved gas only (voxel-far-jobs.ts).
 */
export function rebuildFarGas(worldDir: string, cacheDir: string, chunks: ReadonlyArray<{ readonly cx: number; readonly cy: number; readonly cz: number }>, sea: FarSea | null = null, part: FarRebuildPart = {}): FarChannelRebuild | undefined {
  const t0 = performance.now();
  const reader = new FarCacheReader(cacheDir);
  const m = reader.manifest;
  if (m.gas === undefined) return undefined;
  const world = new FarWorldSource(worldDir, [], true, sea);
  const grid = world.grid;
  const e = grid.edge;
  const min = m.minLevel;
  const { lo, hi } = farWorldChunkRows(world);
  const puts = new Map<string, { node: MipNode; channel: FarGasChannel | null }>();
  let read = 0;
  let columns = new Map<string, readonly [number, number]>();
  for (const c of chunks) columns.set(`${c.cx >> min},${c.cz >> min}`, [c.cx >> min, c.cz >> min]);
  const side = 1 << min;
  for (const [nx, nz] of columns.values()) {
    part.goOn?.();
    const tops = new FarGasTops(grid, nx * side * e, nz * side * e, side * e);
    // From the top down; a chunk column whose cell columns each found their highest run, closed below, is done.
    for (let cy = hi; cy >= lo; cy--) {
      for (let cz = nz * side; cz < (nz + 1) * side; cz++) {
        for (let cx = nx * side; cx < (nx + 1) * side; cx++) {
          if (tops.closed(cx, cz, (cy + 1) * e)) continue;
          tops.add(cx, cy, cz, world.chunk(cx, cy, cz));
          read++;
        }
      }
    }
    for (let ny = lo >> min; ny <= hi >> min; ny++) puts.set(mipNodeKey({ level: min, nx, ny, nz }), { node: { level: min, nx, ny, nz }, channel: null });
    for (const c of tops.channels(min)) puts.set(mipNodeKey(c.node), { node: c.node, channel: c.channel });
  }
  const at = (n: MipNode): FarGasChannel | null => {
    const k = mipNodeKey(n);
    return puts.has(k) ? (puts.get(k)!.channel ?? null) : reader.gasChannel(n);
  };
  for (let l = min + 1; l <= m.maxLevel; l++) {
    const up = new Map<string, readonly [number, number]>();
    for (const [nx, nz] of columns.values()) up.set(`${nx >> 1},${nz >> 1}`, [nx >> 1, nz >> 1]);
    for (const [nx, nz] of up.values()) {
      for (let ny = lo >> l; ny <= hi >> l; ny++) {
        const p = { level: l, nx, ny, nz };
        puts.set(mipNodeKey(p), { node: p, channel: farGasParent(p, e, at) });
      }
    }
    columns = up;
  }
  const files = patchChannelFiles(cacheDir, grid, [...puts.values()], farGasFolder, m.gas.levels, encodeFarGasChannel);
  const manifest = JSON.parse(readFileSync(join(cacheDir, FAR_CACHE_MANIFEST), 'utf8')) as typeof m;
  const gas = { version: FAR_GAS_CHANNEL_VERSION, levels: files.levels };
  writeFarCacheFile(cacheDir, FAR_CACHE_MANIFEST, manifestBytes({ ...manifest, revision: part.revision ?? world.manifest.revision, gas }));
  return { nodes: [...puts.values()].filter((p) => p.channel !== null).length, files: files.written, chunks: read, ms: performance.now() - t0 };
}
