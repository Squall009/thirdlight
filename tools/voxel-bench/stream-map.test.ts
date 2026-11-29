/**
 * The streamer under a map eye (the editor's world map) against real boundaries: `worker_threads` workers running
 * the bundled worker module, region files on disk. While the eye is set no chunk is asked of the source, wherever
 * the focus goes, and every chunk held is let go; cleared, the near ring streams round the focus again, from
 * nothing, where the focus stands then.
 */
import { join } from 'node:path';
import { createWorldStore, jobRadius, VoxelStreamer, WORLD_RULES, type ChunkCoord, type ChunkSource } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { DiskRegions } from './stream-node';
import { dir, disks, grid, pool, RING, useStreamWorld } from './stream-fixture';

useStreamWorld();

/** The fixture's world on disk, counting every chunk the streamer asks of it. */
function countingSource(): { source: ChunkSource; asked: ChunkCoord[] } {
  const disk = new DiskRegions(join(dir, 'world'));
  disks.push(disk);
  const inner = disk.source(grid, 'stacked', 512);
  const asked: ChunkCoord[] = [];
  const source: ChunkSource = {
    read: (chunks) => {
      asked.push(...chunks);
      return inner.read(chunks);
    },
    memoryBytes: () => inner.memoryBytes(),
    ...(inner.rowAxis !== undefined ? { rowAxis: inner.rowAxis } : {}),
  };
  return { source, asked };
}

describe('the streamer under a map eye', () => {
  it('asks no chunk while the eye is set and lets every held chunk go; cleared, it streams round the focus again', async () => {
    const { source, asked } = countingSource();
    // Derived with the world's rules and a mesh level over level 0, as the Scene view streams: the levels drawn go too.
    const s = new VoxelStreamer({ store: createWorldStore(grid), source, pool: pool(4), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 32, deriveMsPerUpdate: 10_000, mips: [{ level: 1, radius: 64 }] });
    const unloaded: string[] = [];
    s.on((e) => void (e.type === 'unloaded' && unloaded.push(`${e.cx},${e.cy},${e.cz}`)));
    s.setFocus(0, 20, 0);
    await s.settle();
    const near = s.metrics().resident;
    expect(near).toBeGreaterThan(0);
    const askedBefore = asked.length;
    expect(askedBefore).toBeGreaterThan(0);

    // The map opens 6 km over the world: everything held goes, nothing more is read.
    s.setMap([0, 12_000, 0]);
    await s.settle();
    expect(s.metrics().resident).toBe(0);
    expect(unloaded.length).toBe(near);
    // Nothing of level 1 is left either: it went with the chunks under it.
    expect(s.mips!.nodeCount).toBe(0);
    expect(s.mips!.bytes).toBe(0);
    // The focus pans across the world under the map: still nothing asked.
    for (const [x, z] of [[200, 0], [-300, 150], [400, -400]] as const) {
      s.setFocus(x, 20, z);
      await s.settle();
    }
    expect(asked.length).toBe(askedBefore);
    expect(s.metrics().resident).toBe(0);

    // The map jumps and closes: the near ring streams round the focus where it is now.
    s.setFocus(-300, 20, 150);
    s.setMap(null);
    await s.settle();
    const fresh = asked.slice(askedBefore);
    expect(fresh.length).toBeGreaterThan(0);
    expect(s.metrics().resident).toBeGreaterThan(0);
    // Read round the new focus (chunk −10, 4 on the ground), not where the map opened.
    const reach = Math.ceil(RING.unloadRadius / grid.edge) + 1;
    for (const c of fresh) {
      expect(Math.abs(c.cx - Math.floor(-300 / grid.edge))).toBeLessThanOrEqual(reach);
      expect(Math.abs(c.cz - Math.floor(150 / grid.edge))).toBeLessThanOrEqual(reach);
    }
  }, 60_000);
});
