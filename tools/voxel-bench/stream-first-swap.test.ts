/**
 * A level swap's seams are built ahead of the ring's outer work (real `worker_threads` workers, region files on
 * disk; the shared world: stream-fixture.ts).
 *
 * A swap draws nothing new until every seam it adds is built (stream-seams.ts). At a start the first swap carries the
 * level-0 ring round the focus, and its seams waited in the mip lane behind the far lane's loads and derives of the
 * whole load ring and the far field's jobs: in Play the near chunks drew ten seconds and more after the far field, on
 * some starts and not others (which came first was the workers' timing). Here the levels are first drawn without
 * level 0 (level 1 where it would be), every chunk derived; then one worker is kept busy with far-lane jobs and
 * level 0 is let in: the swap that draws it, with the seams it adds, lands while far-lane jobs still wait.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorldStore, jobRadius, VoxelStreamer, WORLD_RULES, type StreamRing } from '@thirdlight/voxel';
import { DiskRegions } from './stream-node';
import { useStreamWorld, grid, dir, disks, pool, sleep } from './stream-fixture';

useStreamWorld();

/** Far-lane jobs kept waiting while level 0 is let in, and the updates the swap is given (each tops them up). */
const FAR_WAITING = 4;
const BUSY_UPDATES = 400;

describe('streamer: a swap waits for its seams, not for the far lane', () => {
  it('the swap that lets level 0 in lands, seams built, while far-lane jobs keep the one worker busy', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const ring: StreamRing = { loadRadius: 192, unloadRadius: 256, loadHeight: 160, unloadHeight: 192, nearRadius: 96 };
    const workers = pool(1);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: workers, ring, budgetBytes: 512 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 32, mips: [{ level: 1, radius: 192 }, { level: 2, radius: 192 }], levels: { radii: [48, 96], hysteresis: 16 } });
    const lod = s.mips!.lod;
    lod.setDetail(false);
    s.setFocus(0, 0, 0);
    await s.settle();
    // Level 1 drawn where level 0 would be (level 0 only stands in where a level-1 node is not ready).
    const before0 = lod.drawn.countAt(0);
    expect(lod.drawn.countAt(1)).toBeGreaterThan(0);

    let sleeper = 9e7;
    const farWaiting = (): number => workers.queuedKinds()['test-sleep/far'] ?? 0;
    let landed: { update: number; farWaiting: number; seamsBuilt: number } | null = null;
    const built0 = s.mips!.seams.counters.built;
    s.on((e) => {
      if (landed === null && e.type === 'levels' && e.reason === 'swap' && e.added.some((n) => n.level === 0)) landed = { update: -1, farWaiting: farWaiting(), seamsBuilt: s.mips!.seams.counters.built - built0 };
    });
    lod.setDetail(true);
    for (let i = 0; i < BUSY_UPDATES && landed === null; i++) {
      for (let n = FAR_WAITING - farWaiting(); n > 0; n--) void workers.submit({ id: sleeper++, kind: 'test-sleep', lane: 'far', distance: 0, input: { ms: 3 }, transfer: [] });
      s.update();
      await sleep(2);
    }
    expect(landed, `no swap drew level 0 in ${BUSY_UPDATES} updates with far-lane jobs waiting`).not.toBeNull();
    expect(landed!.seamsBuilt).toBeGreaterThan(0);
    expect(landed!.farWaiting).toBeGreaterThan(0);
    await s.settle();
    expect(lod.drawn.countAt(0)).toBeGreaterThan(before0);
  }, 120_000);
});
