/**
 * Ground behind a line that drops (real `worker_threads` workers, region files on disk; the shared world:
 * stream-fixture.ts). A chunk whose request was lost is a chunk not read yet: it comes once the line is back. Taken for
 * damaged, it stayed a hole in the ground until the player went away and came back.
 */
import { open as openFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UNREACHABLE_WAIT_MS, UnreachableError } from '@thirdlight/shared';
import { canonicalEditCommand, chunkOfKey, createWorldStore, jobRadius, RegionChunkSource, voxel, VoxelStreamer, WORLD_RULES, type WorkerPool } from '@thirdlight/voxel';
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

/** The test world as its writer keeps it on disk, and a streamer reading it over a line that loses every request past the first `carries` (in its workers' queue `maxQueued` jobs may wait). */
function overALine(name: string, maxQueued = 256): { writer: RegionWorld; s: VoxelStreamer; workers: WorkerPool; line: { carries: number; asked: number }; said: string[] } {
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
  const workers = pool(2, { maxQueued });
  const s = new VoxelStreamer({ store: createWorldStore(grid), source, pool: workers, ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, readBatch: 16 });
  const said: string[] = [];
  s.on((e) => {
    if (e.type === 'damaged' || e.type === 'unreached') said.push(e.type);
  });
  return { writer, s, workers, line, said };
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

describe('ground the workers have no room for', () => {
  it('shows an edit of more chunks than wait in their queue, and one whose worker was lost', async () => {
    const { writer, s, workers } = overALine('wide', 8);
    s.setFocus(0, 40, 0);
    await s.settle();
    const lay = (half: number, material: number): number => {
      const { chunks } = writer.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [-half, 39, -half], max: [half, 40, half], mode: 'place', voxel: { material, role: 3, wetness: 0 } }));
      writer.save();
      s.refresh(chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz })));
      return chunks.filter((u) => s.isResident(u.cx, u.cy, u.cz)).length;
    };
    const wide = lay(90, 40);
    expect(wide).toBeGreaterThan(3 * 8);
    await s.settle();
    expect(s.counters).toMatchObject({ refreshed: wide, refreshDropped: 0, retried: 0 });
    expect(expectChunksEqual(s, writer.store)).toBeGreaterThan(wide);

    vi.spyOn(workers, 'submit').mockResolvedValueOnce({ status: 'worker_lost' });
    const narrow = lay(1, 41);
    await s.settle();
    expect(s.counters).toMatchObject({ refreshed: wide + narrow, refreshDropped: 0, retried: 1 });
    expect(expectChunksEqual(s, writer.store)).toBeGreaterThan(wide);
  }, 60_000);

  it('is in a save made far from it, however many chunks of it were changed', async () => {
    const time = clock();
    const { s, workers, line } = overALine('away', 8);
    s.setFocus(0, 40, 0);
    await s.settle();
    // A cell changed in each chunk there is.
    const cells = [...s.store.chunkKeys()].flatMap((key) => {
      const c = chunkOfKey(grid, key);
      return [c.cx * grid.edge + 5, c.cy * grid.edge + 5, c.cz * grid.edge + 5];
    });
    s.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells, voxel: { material: 77, role: 5, shape: 15, wetness: 0 } }));
    const here = await s.saveChunks();
    expect(here.length).toBeGreaterThan(3 * 8);
    s.setFocus(0, 40, 4000);
    await s.settle();
    expect(s.overlay.changedChunks().some((c) => s.isResident(c.cx, c.cy, c.cz))).toBe(false);
    expect(await s.saveChunks()).toEqual(here);
    // The line down for a moment, a worker lost, no room at all once.
    line.carries = line.asked;
    setTimeout(() => (line.carries = Infinity), 100);
    const submit = vi.spyOn(workers, 'submit').mockResolvedValueOnce({ status: 'worker_lost' }).mockResolvedValueOnce({ status: 'queue_full' });
    expect(await s.saveChunks()).toEqual(here);
    // Never any room: the save is refused after a while, and says so.
    submit.mockResolvedValue({ status: 'queue_full' });
    const refused = expect(s.saveChunks()).rejects.toThrow(/did not load \(queue_full\)/);
    await sleep(4);
    time.ahead += 60_000;
    await refused;
  }, 60_000);
});
