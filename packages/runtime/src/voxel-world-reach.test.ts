/**
 * Opening a voxel world whose files the network does not reach: the world is asked for until it answers, said once
 * meanwhile; one that answers with a refusal is told and left, and one the game let go is asked for no more.
 */
import { UNREACHABLE_WAIT_MS, UnreachableError } from '@thirdlight/shared';
import { chunkGrid, WorkerPool, type ChunkSource, type RegionChunkRead } from '@thirdlight/voxel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoxelWorldHost, type VoxelHostEvents } from './voxel-world-host';

const air: ChunkSource = { read: async (cs) => cs.map((c): RegionChunkRead => ({ cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' })), memoryBytes: () => 0 };

/** A world that answers its next asks with `answers`, then opens. */
function rig(answers: readonly Error[]) {
  let asked = 0;
  const lines: string[] = [];
  const pool = new WorkerPool({ size: 1, create: () => ({ post: () => undefined, listen: () => undefined, terminate: () => undefined }), timeoutMs: 1000, maxQueued: 8 });
  const events = { changed: () => undefined, warn: (m: string) => lines.push(m), problem: () => undefined } as unknown as VoxelHostEvents;
  const open = () => {
    const e = answers[asked++];
    return e === undefined ? Promise.resolve({ grid: chunkGrid(32), worldId: new Uint8Array(16).fill(7), source: air, pool }) : Promise.reject(e);
  };
  const host = new VoxelWorldHost({ world: 'w', ring: { loadRadius: 16, loadHeight: 16 } } as never, null as never, { open }, undefined, events, () => 0);
  return { host, lines, asked: () => asked, close: () => (host.dispose(), pool.close()) };
}

describe('a voxel world out of reach', () => {
  afterEach(() => vi.useRealTimers());
  const fake = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const drop = new UnreachableError('no answer for w (Failed to fetch)');

  it('opens once it answers, and says once that it does not', async () => {
    fake();
    const r = rig([drop, drop, drop]);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.host.stats().open).toBe(false);
    await vi.advanceTimersByTimeAsync(UNREACHABLE_WAIT_MS * 5);
    expect(r.asked()).toBe(4);
    expect(r.host.stats().open).toBe(true);
    expect(r.lines).toEqual(['voxel world "w": its ground cannot be read just now (no answer for w (Failed to fetch)); it is asked for again until it comes']);
    r.close();
  });

  it('is told and left when it answers that it cannot be opened', async () => {
    fake();
    const r = rig([new Error('world w was made by a newer engine')]);
    await vi.advanceTimersByTimeAsync(UNREACHABLE_WAIT_MS * 3);
    expect(r.asked()).toBe(1);
    expect(r.lines).toEqual(['voxel world "w" could not be opened: world w was made by a newer engine']);
    r.close();
  });

  it('is asked for no more once its game let it go', async () => {
    fake();
    const r = rig([drop, drop, drop, drop, drop]);
    await vi.advanceTimersByTimeAsync(0);
    r.close();
    await vi.advanceTimersByTimeAsync(UNREACHABLE_WAIT_MS * 5);
    expect(r.asked()).toBeLessThanOrEqual(2);
    expect(r.lines).toHaveLength(1);
  });
});
