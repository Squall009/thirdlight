/**
 * The page's wrapper of a play's world ports: a world opens with its structures, which are asked for again over a
 * line that drops; a world that does not open after all leaves no worker behind.
 */
import { UnreachableError } from '@thirdlight/shared';
import { chunkGrid, WorkerPool, type ChunkSource, type PlacedGrid } from '@thirdlight/voxel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { presentVoxelWorlds, voxelReliefFromUrl, type FollowedVoxelPorts } from './voxel-play';

const air: ChunkSource = { read: async (cs) => cs.map((c) => ({ cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' as const })), memoryBytes: () => 0 };
const house: PlacedGrid = { gridId: 1, position: [4, 0, 4], yawRad: 0, box: { minX: 0, minY: 0, minZ: 0, maxX: 8, maxY: 8, maxZ: 8 } };

/** A world with one house, whose files answer their next asks with `answers`, then come. */
function world(answers: readonly Error[]) {
  let asked = 0;
  let ended = 0;
  const pool = new WorkerPool({ size: 1, create: () => ({ post: () => undefined, listen: () => undefined, terminate: () => void ended++ }), timeoutMs: 1000, maxQueued: 8 });
  const ports = {
    open: async () => ({
      grid: chunkGrid(32),
      worldId: new Uint8Array(16).fill(7),
      source: air,
      pool,
      placements: [house],
      openGrid: () => {
        const e = answers[asked++];
        return e === undefined ? Promise.resolve({ source: air, extent: null }) : Promise.reject(e);
      },
    }),
    changed: () => undefined,
  } as unknown as FollowedVoxelPorts;
  return { opening: presentVoxelWorlds(ports, () => undefined, [], 0).ports.open('w'), asked: () => asked, ended: () => ended, pool };
}

describe('a world with structures', () => {
  afterEach(() => vi.useRealTimers());

  it('opens with them after the line dropped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const drop = new UnreachableError('no answer for the house (Failed to fetch)');
    const w = world([drop, drop]);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await w.opening).grids?.map((g) => g.place.gridId)).toEqual([1]);
    expect(w.asked()).toBe(3);
    expect(w.pool.open).toBe(true);
    w.pool.close();
  });

  it('that cannot be opened ends the workers it had started', async () => {
    const w = world([new Error('the house was made by a newer engine')]);
    await expect(w.opening).rejects.toThrow('a newer engine');
    expect(w.pool.open).toBe(false);
    expect(w.ended()).toBe(1);
  });
});

describe('the relief a page asks for', () => {
  it('goes over every quality level\'s own, and where there is none of the kind over nothing', () => {
    const levels = [{ id: 'low' }, { id: 'high', voxelRelief: 8 }];
    const asked = (search: string): unknown[] => voxelReliefFromUrl(levels, search).map((l) => l.voxelRelief);
    expect(asked('?quality=high&voxelRelief=2')).toEqual([2, 2]);
    expect(asked('?voxelRelief=0')).toEqual([0, 0]);
    for (const search of ['', '?voxelRelief=', '?voxelRelief=3', '?voxelRelief=high']) expect(voxelReliefFromUrl(levels, search)).toBe(levels);
  });
});
