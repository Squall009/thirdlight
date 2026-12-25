/**
 * Ground behind a line that drops (real `worker_threads` workers, region files on disk; the shared world:
 * stream-fixture.ts). A chunk whose request was lost is a chunk not read yet: it comes once the line is back. Taken for
 * damaged, it stayed a hole in the ground until the player went away and came back.
 */
import { open as openFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UNREACHABLE_WAIT_MS, UnreachableError } from '@thirdlight/shared';
import { canonicalEditCommand, createWorldStore, jobRadius, RegionChunkSource, voxel, VoxelStreamer, WORLD_RULES } from '@thirdlight/voxel';
import { RegionWorld } from '@thirdlight/workspace';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_WORLD_ID } from './stream-node';
import { copyOracle, dir, expectChunksEqual, grid, pool, RING, sleep, useStreamWorld } from './stream-fixture';

useStreamWorld();
afterEach(() => vi.restoreAllMocks());

/** The clock the streamer waits by, which a test moves on. */
function clock(): { ahead: number } {
  const real = performance.now.bind(performance);
  const c = { ahead: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => real() + c.ahead);
  return c;
}

/** The test world as its writer keeps it on disk, and a streamer reading it over a line that loses every request past the first `carries`. */
function overALine(name: string): { writer: RegionWorld; s: VoxelStreamer; line: { carries: number; asked: number }; said: string[] } {
  const wdir = join(dir, name);
  const writer = RegionWorld.create(wdir, { grid, worldId: TEST_WORLD_ID, layout: 'stacked', footprint: 512 }, copyOracle());
  const line = { carries: Infinity, asked: 0 };
  const read = async (file: string, offset: number, length: number): Promise<Uint8Array> => {
    if (++line.asked > line.carries) throw new UnreachableError('no line');
    const h = await openFile(join(wdir, file), 'r');
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await h.read(buf, 0, length, offset);
      return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
    } finally {
      await h.close();
    }
  };
  const source = new RegionChunkSource({ worldId: TEST_WORLD_ID, gridId: 0, grid, layout: 'stacked', footprint: 512, maxOpen: 64, open: (file) => (writer.files.get(file)?.hash == null ? null : { read: (o, l) => read(file, o, l) }) });
  const s = new VoxelStreamer({ store: createWorldStore(grid), source, pool: pool(2), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, readBatch: 16 });
  const said: string[] = [];
  s.on((e) => {
    if (e.type === 'damaged' || e.type === 'unreached') said.push(e.type);
  });
  return { writer, s, line, said };
}

/** Updates the streamer as frames would, `n` times or until `done`. */
async function frames(s: VoxelStreamer, n: number, done: () => boolean = () => false): Promise<void> {
  for (let i = 0; i < n && !done(); i++) {
    s.update();
    await sleep(4);
  }
}

describe('ground behind a line that drops', () => {
  it('comes whole once the line is back, and the line is left alone meanwhile', async () => {
    const time = clock();
    // What a streamer holds from there on a line that carries all, and how many requests it takes.
    const calm = overALine('calm');
    calm.s.setFocus(0, 40, 0);
    await calm.s.settle();

    const { s, line, said } = overALine('drop');
    line.carries = Math.floor(calm.line.asked * 0.75);
    s.setFocus(0, 40, 0);
    // What was read before still lands; what was asked for since is not held as being read.
    const busy = (): number => s.metrics().reading + s.metrics().decoding;
    await frames(s, 5000, () => said.length > 0 && busy() === 0);
    expect(busy()).toBe(0);
    expect(said).toContain('unreached');
    expect(s.idle(), 'the ground is still to come').toBe(false);
    // Asked again only after the wait, and as often as before: no answer, no damage.
    const asked = line.asked;
    await frames(s, 20);
    expect(line.asked).toBe(asked);
    time.ahead += UNREACHABLE_WAIT_MS;
    await frames(s, 20);
    expect(line.asked).toBeGreaterThan(asked);
    const resident = s.metrics().resident;
    expect(resident).toBeGreaterThan(0);

    line.carries = Infinity;
    time.ahead += UNREACHABLE_WAIT_MS;
    await s.settle();
    expect(s.metrics().resident).toBeGreaterThan(resident);
    expect(said).not.toContain('damaged');
    expect(s.metrics().damaged).toBe(0);
    // The same chunks, cell for cell the world's.
    expect([...s.store.chunkKeys()].sort()).toEqual([...calm.s.store.chunkKeys()].sort());
    expect(expectChunksEqual(s, calm.writer.store)).toBeGreaterThan(resident);
  }, 60_000);

  it('brings an edit another writer made while the line was down', async () => {
    const time = clock();
    const { writer, s, line, said } = overALine('edit');
    s.setFocus(0, 40, 0);
    await s.settle();
    const out = writer.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [-1, 39, -1], max: [0, 40, 0], mode: 'place', voxel: { material: 40, role: 3, wetness: 0 } }));
    writer.save();
    line.carries = line.asked;
    s.refresh(out.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz })));
    await frames(s, 20);
    expect(said).toContain('unreached');
    expect(s.idle()).toBe(false);
    line.carries = Infinity;
    time.ahead += UNREACHABLE_WAIT_MS;
    await s.settle();
    expect(s.counters.refreshed).toBe(out.chunks.length);
    expect(s.counters.refreshDropped).toBe(0);
    const v = voxel();
    s.store.voxelAt(0, 40, 0, v);
    expect(v.material).toBe(40);
    expect(expectChunksEqual(s, writer.store)).toBeGreaterThan(30);
  }, 60_000);
});
