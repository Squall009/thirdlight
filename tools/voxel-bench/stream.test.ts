/**
 * The streaming core against real boundaries: `worker_threads` workers
 * running the bundled worker module (fzstd inside, as in a browser), region
 * files on disk, a test world, and the world store as the oracle.
 */
import { readFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveVoxelWorld, type VoxelWorldComponent } from '@thirdlight/project-model';
import {
  applyEdit,
  applySaveChunk,
  canonicalEditCommand,
  chunkKey,
  chunkOfKey,
  CollisionRing,
  collisionRingBounds,
  createDenseChunk,
  createWorldStore,
  DEFAULT_SECTION_EDGE,
  dependentChunks,
  deriveFromStore,
  deriveSectionFromStore,
  DERIVED_PART,
  editBounds,
  INSTANCE_BYTES,
  DAMAGE_STAGES,
  encodeDerived,
  encodeShader,
  exportOrAir,
  FloatingOrigin,
  jobRadius,
  WORLD_RULES,
  PLANE_BIT,
  RegionChunkSource,
  RESIDENT_CHUNK_OVERHEAD_BYTES,
  sameDenseChunk,
  saveChunkOf,
  SHADER_BORDER_CELLS,
  sectionsOfChunk,
  SHADER_CONSTRUCTION_BIT,
  shaderEntryAt,
  voxel,
  VOXEL_ROLE,
  VoxelStreamer,
  worldStreamer,
  liquidValue,
  MATERIAL_BITS,
  writeCells,
  SHAPE_FULL,
  type FarNodeSource,
  type ChunkSource,
  buildPieceTable,
  payloadHolds,
  type PieceTable,
  type ChunkCoord,
  type CollisionSource,
  type JobOutcome,
  type LoadOutput,
  type PaletteStore,
  type SaveChunk,
  type StreamEvent,
  type SwapReport,
  type VoxelEditCommand,
  type VoxelStoreCandidate,
} from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { scanExportFiles } from '../../packages/exporter/src/scan';
import { VoxelCollision } from '../../packages/editor/src/voxel-world/collision';
import { RegionWorld } from '@thirdlight/workspace';
import { instanceList, triangleList } from './mesh-compare';
import { pickStore, surfaceY } from './regions';
import { bundleWorker, DiskRegions, TEST_WORLD_ID } from './stream-node';
import { fullTestKit } from './test-kits';
import {
  useStreamWorld,
  grid,
  RING,
  dir,
  oracle,
  disks,
  pool,
  streamer,
  sleep,
  expectChunksEqual,
  expectStoreEqual,
  expectDerivedEqual,
  copyOracle,
  fill,
} from './stream-fixture';

useStreamWorld();

describe('worker pool (real module workers)', () => {
  it('round-trips a load job with transferred buffers, decoding to the oracle chunk', async () => {
    const p = pool(1);
    // A stored surface chunk: read its bytes from the region file through the same source the streamer uses.
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const src = disk.source(grid, 'stacked', 512);
    let cy = -4;
    while (oracle.chunkForm(0, cy, 0) !== 'stored') cy++;
    const c = { cx: 0, cy, cz: 0 };
    const [read] = await src.read([c]);
    if (read?.kind !== 'stored') throw new Error('expected a stored chunk');
    const bytes = read.bytes.slice();
    const outcome = p.submit<LoadOutput>({ id: 1, kind: 'load', lane: 'near', distance: 0, input: { edge: 32, chunk: { grid: 0, ...c }, bytes: { stored: bytes, raw: read.raw }, hash: true }, transfer: [bytes.buffer] });
    // Sent at once (an idle worker): the buffer moved, nothing was copied.
    expect(bytes.byteLength).toBe(0);
    const o = await outcome;
    if (o.status !== 'done') throw new Error(o.status);
    const store = createWorldStore(grid);
    store.adoptPayload(c.cx, c.cy, c.cz, o.output.payload);
    const a = createDenseChunk(grid);
    const b = createDenseChunk(grid);
    store.exportChunk(c.cx, c.cy, c.cz, a);
    oracle.exportChunk(c.cx, c.cy, c.cz, b);
    expect(sameDenseChunk(a, b)).toBe(true);
    expect(o.output.hash?.length).toBe(16);
    expect(o.output.decodeUs).toBeGreaterThan(0);
    // A buffer moved to a worker and back arrives intact.
    const buf = new Uint8Array(1 << 16).map((_, i) => i * 7);
    const echoed = await p.submit<{ buf: ArrayBuffer }>({ id: 2, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0, buf: buf.buffer }, transfer: [buf.buffer] });
    expect(buf.byteLength).toBe(0);
    if (echoed.status !== 'done') throw new Error(echoed.status);
    expect(new Uint8Array(echoed.output.buf)[1000]).toBe((1000 * 7) & 0xff);
  });

  it('runs queued jobs edit lane first, then near, then far, then mip, nearest first', async () => {
    const p = pool(1);
    const order: number[] = [];
    const blocker = p.submit({ id: 100, kind: 'test-sleep', lane: 'far', distance: 0, input: { ms: 80 }, transfer: [] });
    const jobs: Array<[number, 'edit' | 'near' | 'far' | 'mip', number]> = [
      [107, 'mip', 0],
      [101, 'far', 5],
      [102, 'near', 50],
      [103, 'edit', 900],
      [104, 'near', 10],
      [105, 'far', 1],
      [106, 'edit', 3],
    ];
    const done = jobs.map(([id, lane, d]) => p.submit({ id, kind: 'test-sleep', lane, distance: d, input: { ms: 0 }, transfer: [] }).then(() => order.push(id)));
    await Promise.all([blocker, ...done]);
    expect(order).toEqual([106, 103, 104, 102, 105, 101, 107]);
  });

  it('keeps a share of the workers for background jobs under a steady stream of others, and gives them every idle worker', async () => {
    const p = pool(4, { backgroundWorkers: 1 });
    const sleep = (id: number, ms: number, background = false) => p.submit({ id, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms }, transfer: [], ...(background ? { background } : {}) });
    // 40 near jobs of 30 ms fill the queue for ~300 ms; 6 background jobs of 30 ms run meanwhile on the one kept worker.
    const ends: Array<{ id: number; at: number }> = [];
    const t0 = performance.now();
    const near = Array.from({ length: 40 }, (_, i) => sleep(i, 30).then(() => ends.push({ id: i, at: performance.now() - t0 })));
    const back = Array.from({ length: 6 }, (_, i) => sleep(1000 + i, 30, true).then(() => ends.push({ id: 1000 + i, at: performance.now() - t0 })));
    expect(p.backgroundQueued + p.queued).toBeGreaterThan(30);
    expect(p.room()).toBe(256 - p.queued);
    await Promise.all([...near, ...back]);
    const lastNear = Math.max(...ends.filter((e) => e.id < 1000).map((e) => e.at));
    // Every background job ended before the near stream did (a strict priority would have run them all after it).
    for (const e of ends.filter((x) => x.id >= 1000)) expect(e.at).toBeLessThan(lastNear);
    // With the near work gone, background jobs take every worker: of 8, 4 are sent at once and 4 wait.
    const eight = Array.from({ length: 8 }, (_, i) => sleep(2000 + i, 40, true));
    expect(p.inFlight).toBe(4);
    expect(p.backgroundQueued).toBe(4);
    await Promise.all(eight);
    // A background job cancelled while queued never runs.
    const blockers = Array.from({ length: 4 }, (_, i) => sleep(3000 + i, 60));
    const c = sleep(3100, 0, true);
    expect(p.cancel(3100)).toBe(true);
    expect((await c).status).toBe('cancelled');
    await Promise.all(blockers);
  });

  it('cancels a queued job unsent and a sent one at once (its late reply ignored); back-pressure answers queue_full', async () => {
    const p = pool(1, { maxQueued: 2 });
    const sent = p.submit({ id: 1, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 100 }, transfer: [] });
    const queued = p.submit({ id: 2, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0 }, transfer: [] });
    const third = p.submit({ id: 3, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0 }, transfer: [] });
    expect(p.room()).toBe(0);
    expect((await p.submit({ id: 4, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0 }, transfer: [] })).status).toBe('queue_full');
    expect(p.cancel(2)).toBe(true);
    expect(p.cancel(1)).toBe(true);
    expect((await queued).status).toBe('cancelled');
    expect((await sent).status).toBe('cancelled');
    expect((await third).status).toBe('done');
    expect(p.stats.cancelledQueued).toBe(1);
    expect(p.stats.cancelledSent).toBe(1);
    expect(p.stats.lateReplies).toBe(1);
  });

  it('times out a slow job, ignores its late reply, and replaces a hung or crashed worker', async () => {
    // Times far apart (a job on time answers in well under the timeout even on a loaded host; a slow one replies
    // between the timeout and the hang; a hung one never before the hang): a worker started under the gate's load
    // took longer than a 60 ms timeout to answer its first job.
    const p = pool(1, { timeoutMs: 1000, hangMs: 3000 });
    const slow = await p.submit({ id: 1, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 2000 }, transfer: [] });
    expect(slow.status).toBe('timeout');
    // The worker is still busy with it: the next job waits, then runs once the late reply is ignored.
    const next = await p.submit({ id: 2, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0 }, transfer: [] });
    expect(next.status).toBe('done');
    expect(p.stats.lateReplies).toBe(1);
    expect(p.stats.replaced).toBe(0);
    const hung = await p.submit({ id: 3, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 60_000 }, transfer: [] });
    expect(hung.status).toBe('timeout');
    for (let i = 0; i < 100 && p.stats.replaced === 0; i++) await sleep(50);
    expect(p.stats.replaced).toBe(1);
    expect((await p.submit({ id: 4, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 0 }, transfer: [] })).status).toBe('done');
    const crash = p.submit({ id: 5, kind: 'test-crash', lane: 'near', distance: 0, input: null, transfer: [] });
    expect((await crash).status).toBe('done');
    const after: JobOutcome = await p.submit({ id: 6, kind: 'test-sleep', lane: 'near', distance: 0, input: { ms: 20 }, transfer: [] });
    expect(['done', 'worker_lost']).toContain(after.status);
    for (let i = 0; i < 100 && p.stats.replaced < 2; i++) await sleep(50);
    expect(p.stats.replaced).toBe(2);
    expect((await p.submit({ id: 7, kind: 'load', lane: 'near', distance: 0, input: { edge: 32, chunk: { grid: 0, cx: 0, cy: 0, cz: 0 }, bytes: { stored: new Uint8Array([1, 2, 3]), raw: false }, hash: false }, transfer: [] })).status).toBe('refused');
    expect((await p.submit({ id: 8, kind: 'nope', lane: 'near', distance: 0, input: null, transfer: [] })).status).toBe('unknown_kind');
  });
});

describe('streamer (workers, region files on disk)', () => {
  it('streams the ring around a region corner, every chunk and derive result equal to the oracle', async () => {
    const s = streamer(pool(2), { derive: true });
    const events: StreamEvent['type'][] = [];
    s.on((e) => events.push(e.type));
    s.setFocus(0, 40, 0);
    await s.settle();
    const m = s.metrics();
    expect(m.resident).toBeGreaterThan(150);
    expect(m.residentStored).toBeGreaterThan(30);
    expect(expectChunksEqual(s, oracle)).toBeGreaterThan(30);
    expect(expectDerivedEqual(s, oracle)).toBeGreaterThan(30);
    // The derived chunks around the origin straddle four region columns and two stacks.
    expect(s.derivedOf(-1, -1, -1)).not.toBeNull();
    expect(s.derivedOf(0, 0, 0)).not.toBeNull();
    expect(m.bytes.chunks).toBe(m.storeBytes + RESIDENT_CHUNK_OVERHEAD_BYTES * m.resident);
    expect(m.bytes.total).toBeLessThan(m.bytes.budget);
    expect(m.counters.damaged).toBe(0);
    expect(events.filter((e) => e === 'loaded').length).toBe(m.counters.loads);
  });

  it('reads the ring in whole columns: fewer requests than stored columns, bytes within 2x of the stored bytes, every chunk equal to the oracle', async () => {
    // A pool queue far smaller than the ring's stored chunks: read chunks wait for room instead of being read again.
    const s = streamer(pool(2, { maxQueued: 4 }));
    const disk = disks.at(-1)!;
    s.setFocus(0, 40, 0);
    await s.settle();
    const m = s.metrics();
    expect(expectChunksEqual(s, oracle)).toBeGreaterThan(m.residentStored);
    expect(m.counters.retried).toBe(0);
    expect(m.counters.damaged).toBe(0);
    // The oracle: the same chunks read one request a stored chunk (no joining) from the same files.
    const exact = new DiskRegions(join(dir, 'world'));
    disks.push(exact);
    const one = new RegionChunkSource({ worldId: TEST_WORLD_ID, gridId: 0, grid, layout: 'stacked', footprint: 512, open: (n) => exact.open(n), maxOpen: 64, maxGap: -1 });
    const ring: ChunkCoord[] = [];
    const c: ChunkCoord = { cx: 0, cy: 0, cz: 0 };
    for (const key of s.store.chunkKeys()) ring.push({ ...chunkOfKey(grid, key, c) });
    const reads = await one.read(ring);
    const stored = reads.filter((r) => r.kind === 'stored');
    // Columns per region file (a stacked region splits a column at its floor).
    const columns = new Set(stored.map((r) => `${r.cx},${Math.floor(r.cy / 16)},${r.cz}`));
    const tableRequests = exact.requests - stored.length;
    const storedBytes = exact.bytes;
    expect(stored.length).toBe(m.residentStored);
    expect(columns.size).toBeLessThan(stored.length);
    expect(disk.requests - tableRequests).toBeLessThanOrEqual(columns.size);
    expect(disk.bytes).toBeGreaterThanOrEqual(storedBytes);
    expect(disk.bytes).toBeLessThanOrEqual(2 * storedBytes);
    console.log(`ring reads: ${stored.length} stored chunks in ${columns.size} columns; ${disk.requests - tableRequests} chunk requests (one a chunk: ${stored.length}); ${disk.bytes} bytes fetched of ${storedBytes} (tables ${tableRequests} requests)`);
  });

  it('looks at a chunk waiting for neighbours again only when one lands, and derives it then', async () => {
    const s = streamer(pool(2), { derive: true });
    s.setFocus(0, 40, 0);
    await s.settle();
    // Settled: chunks at the ring's edge wait for neighbours that are never loaded; updates do not look at them again.
    const checks = s.counters.deriveChecks;
    for (let i = 0; i < 20; i++) s.update();
    expect(s.counters.deriveChecks).toBe(checks);
    // One chunk east: the new edge loads, and every chunk whose neighbours are now all known is derived, as the oracle derives it.
    s.setFocus(32, 40, 0);
    await s.settle();
    expect(s.counters.deriveChecks).toBeGreaterThan(checks);
    const resident = (cx: number, cy: number, cz: number): boolean => s.isResident(cx, cy, cz);
    let complete = 0;
    for (const key of s.store.chunkKeys()) {
      const c = chunkOfKey(grid, key);
      let known = true;
      for (let dx = -1; dx <= 1 && known; dx++) for (let dy = -1; dy <= 1 && known; dy++) for (let dz = -1; dz <= 1 && known; dz++) known = resident(c.cx + dx, c.cy + dy, c.cz + dz);
      if (!known) continue;
      expect(s.derivedOf(c.cx, c.cy, c.cz), `chunk (${c.cx}, ${c.cy}, ${c.cz})`).not.toBeNull();
      complete++;
    }
    expect(complete).toBeGreaterThan(30);
    expect(expectDerivedEqual(s, oracle)).toBeGreaterThanOrEqual(complete);
  });

  it('rebuilds every derived result within R of an edit at a chunk corner, across chunk and region boundaries; refuses stale results', async () => {
    // No time cap on aprons: every rebuild is sent in the one update, so what comes after it finds them all in flight.
    const s = streamer(pool(2), { derive: true, deriveMs: 10_000 });
    const truth = copyOracle();
    s.setFocus(0, 40, 0);
    await s.settle();
    const before = new Map([...s.derivedChunks()].map((d) => [chunkKey(grid, d.cx, d.cy, d.cz), d.result.hash]));
    // A 3-cell box at the corner where 8 chunks meet (and four regions, and two stacks): R = 2 reaches all 8.
    s.edit(fill([-1, -1, -1], [1, 1, 1], 40));
    // Start the rebuilds, then drop the edit before they answer: every section in flight is one the clear reaches, so
    // each answer comes back stale whichever ones the pool sent first.
    s.update();
    expect(s.metrics().deriving).toBeGreaterThan(0);
    s.clearOverlay();
    for (let i = 0; i < 500 && s.metrics().deriving > 0; i++) await sleep(10);
    await s.settle();
    expect(s.counters.staleRefused).toBeGreaterThan(0);
    expect(expectDerivedEqual(s, oracle)).toBeGreaterThan(30);
    const rebuilt = new Set<string>();
    s.on((e) => {
      if (e.type === 'derived') rebuilt.add(`${e.cx},${e.cy},${e.cz}`);
    });
    const again = fill([-1, -1, -1], [0, 0, 0], 41);
    s.edit(again);
    applyEdit({ store: () => truth }, again);
    await s.settle();
    for (const dx of [-1, 0]) for (const dy of [-1, 0]) for (const dz of [-1, 0]) expect(rebuilt.has(`${dx},${dy},${dz}`)).toBe(true);
    expect(expectChunksEqual(s, truth)).toBeGreaterThan(30);
    expect(expectDerivedEqual(s, truth)).toBeGreaterThan(30);
    // Chunks far from the edits kept their results.
    const after = new Map([...s.derivedChunks()].map((d) => [chunkKey(grid, d.cx, d.cy, d.cz), d.result.hash]));
    expect(after.get(chunkKey(grid, 2, 1, 2))).toBe(before.get(chunkKey(grid, 2, 1, 2)));
    // The edit is in the overlay: the base still holds the files' content, so no chunk is dirty.
    expect(expectStoreEqual(s, s.store, oracle)).toBeGreaterThan(30);
    expect(s.tracker.isDirty({ grid: 0, key: chunkKey(grid, -1, -1, -1) })).toBe(false);
  });

  it('derives with assembly rules in real workers, equal to the in-thread derive; an edit at a chunk corner rebuilds what depends on it', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(2), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, deriveMsPerUpdate: 10_000, sectionEdge: 32 });
    const truth = copyOracle();
    const expectAssemblyEqual = (): number => {
      let n = 0;
      for (const d of s.derivedChunks()) {
        if (d.result.assembly === null) continue;
        const want = encodeDerived(deriveFromStore(truth, d.cx, d.cy, d.cz, WORLD_RULES));
        if (Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(want)) !== 0) throw new Error(`derived (${d.cx}, ${d.cy}, ${d.cz}) differs from the in-thread derive`);
        n++;
      }
      return n;
    };
    s.setFocus(0, 40, 0);
    await s.settle();
    expect(expectAssemblyEqual()).toBeGreaterThan(30);
    const m = s.metrics();
    expect(m.bytes.derived).toBeGreaterThan(0);
    const before = new Map([...s.derivedChunks()].map((d) => [chunkKey(grid, d.cx, d.cy, d.cz), d.result.hash]));
    const rebuilt = new Set<string>();
    s.on((e) => {
      if (e.type === 'derived') rebuilt.add(`${e.cx},${e.cy},${e.cz}`);
    });
    const corner = fill([-1, -1, -1], [0, 0, 0], 40);
    s.edit(corner);
    applyEdit({ store: () => truth }, corner);
    await s.settle();
    for (const dx of [-1, 0]) for (const dy of [-1, 0]) for (const dz of [-1, 0]) expect(rebuilt.has(`${dx},${dy},${dz}`)).toBe(true);
    expect(rebuilt.size).toBe(8);
    expect(expectAssemblyEqual()).toBeGreaterThan(30);
    const after = new Map([...s.derivedChunks()].map((d) => [chunkKey(grid, d.cx, d.cy, d.cz), d.result.hash]));
    expect(after.get(chunkKey(grid, 2, 1, 2))).toBe(before.get(chunkKey(grid, 2, 1, 2)));
  });

  it('settles a ring of air with the default derive time an update: work no worker answers goes on without a wake', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    // A world's streamer as the editor and the runtime build it (the default ring in metres, 16³ sections, 2 ms of
    // derives an update), focused far from every region file: thousands of air chunks, each derived around air on
    // this thread (no job sent), more than one update's derive time takes.
    const s = worldStreamer({ grid, source: disk.source(grid, 'stacked', 512), pool: pool(2) }, { ring: { loadRadius: 192, unloadRadius: 224, loadHeight: 96, unloadHeight: 128 }, sectionEdge: 16 });
    s.setFocus(4096, 40, 0);
    await s.settle();
    const m = s.metrics();
    expect(m.resident).toBeGreaterThan(4000);
    expect(m.residentStored).toBe(0);
    expect(m.reading + m.decoding + m.deriving).toBe(0);
  }, 30_000);

  it("builds a world's fine far bricks while playing only where its voxelWorld asks it (fineBuild compute) and the connection does not say otherwise (a page that cannot build: off; a bench's switch: on)", () => {
    const far: FarNodeSource = { grid, minLevel: 2, maxLevel: 3, index: () => new Promise<never>(() => undefined), read: () => Promise.resolve([]), invalidate: () => undefined, memoryBytes: () => 0 };
    const wanted = (conn: { fineBricks?: boolean }, c: Partial<VoxelWorldComponent>): boolean => {
      const settings = resolveVoxelWorld({ world: 'w', ...c });
      const s = worldStreamer({ grid, source: { read: () => Promise.resolve([]) } as unknown as ChunkSource, pool: pool(1), far, ...conn }, { ...settings, far: { ...settings.far, mode: 'bricks' } });
      return s.far!.fineNodes.wanted;
    };
    expect(wanted({}, {})).toBe(false);
    expect(wanted({}, { bakeLevel: 1 })).toBe(false);
    expect(wanted({}, { fineBuild: 'compute' })).toBe(true);
    expect(wanted({}, { bakeLevel: 1, fineBuild: 'compute' })).toBe(true);
    expect(wanted({ fineBricks: false }, { fineBuild: 'compute' })).toBe(false);
    expect(wanted({ fineBricks: true }, { fineBuild: 'off' })).toBe(true);
  });

  it('derives 16³ and 8³ sections in real workers equal to the in-thread section derive; a blast re-derives only the sections within R and swaps them in one go', async () => {
    for (const edge of [16, 8] as const) {
      const disk = new DiskRegions(join(dir, 'world'));
      disks.push(disk);
      const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(4), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: edge });
      const sections = s.sections;
      expect(sections.edge).toBe(edge);
      const truth = copyOracle();
      // What a renderer shows: the newest result each section's events delivered.
      const shown = new Map<number, number>();
      const swaps: SwapReport[] = [];
      // Storage chunks announced since the last swap (a renderer drawing per chunk joins them).
      const announced: string[] = [];
      let announcedAtSwap: string[] = [];
      s.on((e) => {
        if (e.type === 'swap') {
          swaps.push(e.report);
          announcedAtSwap = announced.splice(0);
        } else if (e.type === 'chunk') announced.push(`${e.cx},${e.cy},${e.cz}`);
        else if (e.type === 'derived') shown.set(chunkKey(sections, e.cx, e.cy, e.cz), s.derivedOf(e.cx, e.cy, e.cz)!.hash);
      });
      // A chunk's joined draw equals the whole 32³ chunk derived in this thread from the oracle: triangles, instances, shader grid.
      const joinedLikeWhole = (store: PaletteStore, cx: number, cy: number, cz: number): void => {
        const joined = s.joinedChunk(cx, cy, cz);
        const whole = deriveFromStore(store, cx, cy, cz, WORLD_RULES);
        const at = `${edge}³ chunk (${cx}, ${cy}, ${cz})`;
        if (joined === null) {
          // Nothing derived with rules (air with air around): the whole chunk draws nothing either.
          expect(whole.ground.indices.length + whole.base.indices.length + whole.instances.count, at).toBe(0);
          return;
        }
        expect(triangleList(joined!.ground), at).toEqual(triangleList(whole.ground));
        expect(triangleList(joined!.base), at).toEqual(triangleList(whole.base));
        expect(instanceList(joined!.instances), at).toEqual(instanceList(whole.instances));
        expect(Buffer.from(encodeShader(joined!.shader)).equals(Buffer.from(encodeShader(whole.shader))), `${at} shader grid`).toBe(true);
      };
      s.setFocus(0, 40, 0);
      await s.settle();
      // Every section near the region corner equals the section derived in this thread cell by cell from the oracle.
      const sameAsFresh = (store: PaletteStore): number => {
        let n = 0;
        for (const d of s.derivedChunks()) {
          if (d.result.assembly === null || Math.abs(d.cx * edge) > 64 || Math.abs(d.cz * edge) > 64 || Math.abs(d.cy * edge - 40) > 64) continue;
          const want = encodeDerived(deriveSectionFromStore(store, sections, d.cx, d.cy, d.cz, WORLD_RULES));
          if (Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(want)) !== 0) throw new Error(`section ${edge}³ (${d.cx}, ${d.cy}, ${d.cz}) differs from the in-thread derive`);
          n++;
        }
        return n;
      };
      expect(sameAsFresh(truth)).toBeGreaterThan(40);
      // Every section of a chunk whose neighbours are all resident has its result (none left waiting).
      let complete = 0;
      for (const key of s.store.chunkKeys()) {
        const c = chunkOfKey(grid, key);
        let known = true;
        for (let dx = -1; dx <= 1 && known; dx++) for (let dy = -1; dy <= 1 && known; dy++) for (let dz = -1; dz <= 1 && known; dz++) known = s.isResident(c.cx + dx, c.cy + dy, c.cz + dz);
        if (!known) continue;
        for (const sec of sectionsOfChunk(grid, sections, c.cx, c.cy, c.cz)) expect(s.derivedOf(sec.sx, sec.sy, sec.sz), `section (${sec.sx}, ${sec.sy}, ${sec.sz})`).not.toBeNull();
        complete++;
      }
      expect(complete).toBeGreaterThan(30);
      for (let cx = -1; cx <= 0; cx++) for (let cy = 0; cy <= 1; cy++) for (let cz = -1; cz <= 0; cz++) joinedLikeWhole(truth, cx, cy, cz);
      expect([...s.derivedChunks()].every((d) => d.result.assembly === null || d.result.assembly.edge === edge)).toBe(true);

      // A 2 m blast where 4 chunks meet (x and z faces): only the sections within R of the cells it can change are derived again.
      const blast = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [4, 4, 4], points: [0, 40, 0], mode: 'place', voxel: { material: 40, role: 5, wetness: 0 }, smooth: false });
      const box = editBounds(grid, blast);
      const want = dependentChunks(sections, box, s.radius).map((c) => chunkKey(sections, c.cx, c.cy, c.cz));
      const before = new Map(want.map((k) => [k, shown.get(k)]));
      const derived0 = s.counters.derives;
      announced.length = 0;
      const out = s.edit(blast);
      applyEdit({ store: () => truth }, blast);
      // Reads see the blast at once, before anything is rebuilt.
      expect(s.voxelAt(0, 40, 0, voxel()).material).toBe(40);
      expect(swaps).toHaveLength(0);
      // Sampled at every task boundary until the swap: either none of the sections shows its new result, or all do.
      const changed = (): number => want.filter((k) => shown.get(k) !== before.get(k)).length;
      let partial = 0;
      let samples = 0;
      // Each turn is a frame: the streamer's update sends what the edit's jobs could not send at once (a full pool),
      // so the swap never depends on the pool room left by whatever ran before.
      while (swaps.length === 0) {
        const n = changed();
        if (n !== 0) partial++;
        samples++;
        await new Promise((r) => setImmediate(r));
        s.update();
      }
      expect(samples).toBeGreaterThan(1);
      expect(partial).toBe(0);
      expect(swaps[0]!.groups).toEqual([out.group]);
      expect(swaps[0]!.sections).toBe(want.length);
      // The swap names the storage chunks holding its sections, each announced once just before it; their joins equal whole-chunk derives.
      const wantChunks = [...new Set(dependentChunks(sections, box, s.radius).map((c) => `${Math.floor((c.cx * edge) / 32)},${Math.floor((c.cy * edge) / 32)},${Math.floor((c.cz * edge) / 32)}`))].sort();
      expect(swaps[0]!.chunks.map((c) => c.join(',')).sort()).toEqual(wantChunks);
      expect([...announcedAtSwap].sort()).toEqual(wantChunks);
      expect(wantChunks.length).toBeGreaterThanOrEqual(4);
      for (const c of swaps[0]!.chunks) joinedLikeWhole(truth, c[0]!, c[1]!, c[2]!);
      expect(s.joinUs.count).toBeGreaterThanOrEqual(wantChunks.length);
      expect(s.counters.derives - derived0).toBe(want.length);
      expect(swaps[0]!.meshUs).toHaveLength(want.length);
      // The blast's jobs went out per chunk (at least one each of the 4), spread over the workers.
      expect(swaps[0]!.jobs).toBeGreaterThanOrEqual(4);
      await s.settle();
      expect(sameAsFresh(truth)).toBeGreaterThan(40);
      // Fewer cells than the 4 whole chunks a whole-chunk derive rebuilds (4 · (32 / edge)³ sections).
      expect(want.length).toBeLessThan(4 * (32 / edge) ** 3);

      // Two blasts of one task that share sections: asked for together, they swap as one.
      const b1 = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [20, 40, 20], mode: 'place', voxel: { material: 41, role: 5, wetness: 0 }, smooth: false });
      const b2 = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [22, 40, 20], mode: 'place', voxel: { material: 42, role: 5, wetness: 0 }, smooth: false });
      swaps.length = 0;
      const g1 = s.edit(b1).group;
      const g2 = s.edit(b2).group;
      applyEdit({ store: () => truth }, b1);
      applyEdit({ store: () => truth }, b2);
      await s.settle();
      expect(swaps).toHaveLength(1);
      expect([...swaps[0]!.groups].sort()).toEqual([g1, g2].sort());
      expect(sameAsFresh(truth)).toBeGreaterThan(40);
    }
    // Two section edges, each a cold fill of the ring in real workers plus whole-chunk oracle derives: past vitest's 5 s default on a loaded host.
  }, 180_000);

  it('re-derives exactly the chunks holding a changed kit\'s materials when the piece table changes (real workers); a paint moving cells to another kit rebuilds their pieces', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(4), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, mips: [] });
    const truth = copyOracle();
    // Level with the hill tops here, so the walls' chunks and all their neighbours are resident.
    s.setFocus(0, 100, 0);
    await s.settle();
    // Two walls of materials no terrain uses, in different chunks: the log kit binds 91, the stone kit 92.
    const [LOG, STONE, PLAIN] = [91, 92, 93];
    // Standing on the hills (a cell above the highest ground under them), so their faces show.
    const wallY = (x: number, z: number): number => Math.max(...[0, 8].map((dx) => surfaceY(truth, x + dx, z, 200, -100)!)) + 1;
    const [logY, stoneY] = [wallY(4, 4), wallY(-44, -40)];
    const wall = (x: number, z: number, material: number, y: number): VoxelEditCommand => canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [x, y, z], max: [x + 8, y + 6, z], mode: 'place', voxel: { material, role: VOXEL_ROLE.wall, wetness: 0 } });
    for (const cmd of [wall(4, 4, LOG, logY), wall(-44, -40, STONE, stoneY)]) {
      s.edit(cmd);
      applyEdit({ store: () => truth }, cmd);
    }
    await s.settle();
    const holding = (m: number): string[] => {
      const out: string[] = [];
      for (let cx = -4; cx < 4; cx++) for (let cy = -2; cy < 7; cy++) for (let cz = -4; cz < 4; cz++) {
        if (s.isResident(cx, cy, cz) && payloadHolds(truth.chunkPayload(cx, cy, cz, true), (v) => (v & 0xfff) === m)) out.push(`${cx},${cy},${cz}`);
      }
      return out.sort();
    };
    const derivedChunks: string[] = [];
    s.on((e) => {
      if (e.type === 'derived') derivedChunks.push(`${Math.floor((e.cx * s.sections.edge) / 32)},${Math.floor((e.cy * s.sections.edge) / 32)},${Math.floor((e.cz * s.sections.edge) / 32)}`);
    });
    const perChunk = (32 / s.sections.edge) ** 3;
    // The pieces each changed chunk now draws equal the in-thread derive with the table, and the kit's own pieces are among them.
    const drawsLike = (table: PieceTable | null, chunks: readonly string[]): number => {
      let own = 0;
      for (const k of chunks) {
        const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
        const whole = deriveFromStore(truth, cx, cy, cz, WORLD_RULES, undefined, table);
        expect(instanceList(s.joinedChunk(cx, cy, cz)!.instances), k).toEqual(instanceList(whole.instances));
        own += whole.instances.count;
      }
      return own;
    };
    const log = buildPieceTable([fullTestKit('log', [LOG], 2)], WORLD_RULES, 0).table;
    const r1 = s.pieces.set(log);
    expect(r1.chunks.map((c) => `${c.cx},${c.cy},${c.cz}`).sort()).toEqual(holding(LOG));
    expect(r1.chunks.length).toBeGreaterThan(0);
    await s.settle();
    // Only the sections of those chunks were derived again, each once.
    expect([...new Set(derivedChunks)].sort()).toEqual(holding(LOG));
    expect(derivedChunks).toHaveLength(r1.chunks.length * perChunk);
    expect(drawsLike(log, holding(LOG))).toBeGreaterThan(10);
    // Every section result is timed (the page reports these); those drawing pieces are among them.
    const ev = s.metrics().evaluateUs!;
    expect(ev.all.n).toBeGreaterThanOrEqual(derivedChunks.length);
    expect(ev.pieces.n).toBeGreaterThan(0);
    expect(ev.pieces.n).toBeLessThanOrEqual(ev.all.n);
    // Adding the stone kit touches the stone wall's chunks only; the same table again touches nothing.
    derivedChunks.length = 0;
    const both = buildPieceTable([fullTestKit('log', [LOG], 2), fullTestKit('stone', [STONE], 1)], WORLD_RULES, 0).table;
    expect(s.pieces.set(both).chunks.map((c) => `${c.cx},${c.cy},${c.cz}`).sort()).toEqual(holding(STONE));
    await s.settle();
    expect([...new Set(derivedChunks)].sort()).toEqual(holding(STONE));
    expect(drawsLike(both, holding(STONE))).toBeGreaterThan(10);
    derivedChunks.length = 0;
    expect(s.pieces.set(buildPieceTable([fullTestKit('stone', [STONE], 1), fullTestKit('log', [LOG], 2)], WORLD_RULES, 0).table)).toEqual({ group: 0, chunks: [] });
    await s.settle();
    expect(derivedChunks).toHaveLength(0);
    // Paints with the kits bound (the feeds mask: material and wetness are shader data). Sections derived whole, and shader-only.
    const whole: string[] = [];
    const shaded: string[] = [];
    s.on((e) => {
      if (e.type === 'derived') whole.push(`${e.cx},${e.cy},${e.cz}`);
      else if (e.type === 'shader') shaded.push(`${e.cx},${e.cy},${e.cz}`);
    });
    const paintLog = async (material: number, wetness: number, table: PieceTable): Promise<VoxelEditCommand> => {
      const cmd = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [4, logY, 4], max: [8, logY + 6, 4], mode: 'paint', voxel: { material, role: VOXEL_ROLE.wall, wetness } });
      whole.length = 0;
      shaded.length = 0;
      s.edit(cmd);
      applyEdit({ store: () => truth }, cmd);
      await s.settle();
      drawsLike(table, holding(material));
      return cmd;
    };
    // Rain on half the log wall: no section derives its meshes or instances again, only shader data.
    await paintLog(LOG, 4, both);
    expect(whole).toEqual([]);
    expect(shaded.length).toBeGreaterThan(0);
    // A second timber (94) bound to the log kit, held by no chunk: nothing to derive. Log to it is a paint within the kit: shader data only.
    const LOG2 = 94;
    const kits2 = buildPieceTable([fullTestKit('log', [LOG, LOG2], 2), fullTestKit('stone', [STONE], 1)], WORLD_RULES, 0).table;
    expect(s.pieces.set(kits2).chunks).toEqual([]);
    await paintLog(LOG2, 4, kits2);
    expect(whole).toEqual([]);
    expect(shaded.length).toBeGreaterThan(0);
    // To an unbound material (another kit's pieces: the engine's): exactly the sections holding the painted cells derive whole.
    const cross = await paintLog(PLAIN, 4, kits2);
    expect([...new Set(whole)].sort()).toEqual(dependentChunks(s.sections, editBounds(grid, cross), 0).map((c) => `${c.cx},${c.cy},${c.cz}`).sort());
    expect(whole.length).toBe(new Set(whole).size);
    expect(whole.length).toBeGreaterThan(0);
    drawsLike(kits2, holding(LOG));
    // Damage (integrity 15 → 7) on a stone wall cell at a section corner (x 0, z −1): exactly the sections within the
    // rule radius derive again, each once, and swap together; the swapped chunk draws the cell as a hole (stage 2)
    // like the in-thread derive, and the intact neighbours facing it gain their damage pieces.
    const cornerY = Math.max(...[-3, 0, 3].map((x) => surfaceY(truth, x, -1, 200, -100)!)) + 1;
    const corner = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [-3, cornerY, -1], max: [3, cornerY + 5, -1], mode: 'place', voxel: { material: STONE, role: VOXEL_ROLE.wall, wetness: 0 } });
    s.edit(corner);
    applyEdit({ store: () => truth }, corner);
    await s.settle();
    const [dx, dy, dz] = [0, cornerY + 2, -1];
    /** The flags of the instances the drawn chunk holding world cell (x, y, z) lists on it. */
    const at = (x: number, y: number, z: number): number[] => {
      const d = s.joinedChunk(x >> 5, y >> 5, z >> 5)!;
      const out: number[] = [];
      for (let i = 0; i < d.instances.count; i++) {
        const o = i * INSTANCE_BYTES;
        if (d.instances.data[o] === (x & 31) && d.instances.data[o + 1] === (y & 31) && d.instances.data[o + 2] === (z & 31)) out.push(d.instances.data[o + 3]!);
      }
      return out;
    };
    const sides: Array<[number, number, number]> = [[dx - 1, dy, dz], [dx + 1, dy, dz], [dx, dy - 1, dz], [dx, dy + 1, dz]];
    const intactSides = sides.map((c) => at(...c).length);
    const damage = canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells: [dx, dy, dz], voxel: { material: STONE, role: VOXEL_ROLE.wall, shape: 7, wetness: 0 } });
    const damageSwaps: SwapReport[] = [];
    s.on((e) => {
      if (e.type === 'swap') damageSwaps.push(e.report);
    });
    whole.length = 0;
    const group = s.edit(damage).group;
    applyEdit({ store: () => truth }, damage);
    await s.settle();
    const within = dependentChunks(s.sections, editBounds(grid, damage), s.radius).map((c) => `${c.cx},${c.cy},${c.cz}`).sort();
    expect(within.length).toBeGreaterThanOrEqual(4);
    expect([...whole].sort()).toEqual(within);
    expect(damageSwaps.map((r) => [r.groups, r.sections])).toEqual([[[group], within.length]]);
    for (const c of damageSwaps[0]!.chunks) expect(instanceList(s.joinedChunk(c[0]!, c[1]!, c[2]!)!.instances), c.join(',')).toEqual(instanceList(deriveFromStore(truth, c[0]!, c[1]!, c[2]!, WORLD_RULES, undefined, kits2).instances));
    // Integrity 7 is a hole (stage 2): the cell owns no piece; each intact face toward it in the wall's plane gains
    // its kit's stage-2 damage pieces.
    expect(at(dx, dy, dz)).toEqual([]);
    expect(sides.map((c) => at(...c).length)).toEqual(intactSides.map((n) => n + DAMAGE_STAGES.pieces[2]!));
    // Stone that breaks through a look of its own: binding it derives the stone wall's chunks alone, and the damaged
    // cell is drawn in the look, its neighbours' damage pieces gone.
    const BROKEN = 95;
    const looks = buildPieceTable([fullTestKit('log', [LOG, LOG2], 2), fullTestKit('stone', [STONE], 1)], WORLD_RULES, 0, [{ material: STONE, looks: [{ material: BROKEN, from: 11 }] }]).table;
    const hitChunk = [dx >> 5, dy >> 5, dz >> 5] as const;
    /** What the shader reads at world cell (x, y, z) in the drawn chunk that holds the hit, against the in-thread derive's grid. */
    const worn = (): number => {
      const drawn = s.joinedChunk(...hitChunk)!;
      expect(encodeShader(drawn.shader)).toEqual(encodeShader(deriveFromStore(truth, ...hitChunk, WORLD_RULES, undefined, looks).shader));
      const i = [dx & 31, dz & 31, dy & 31].reduce((o, v) => o * drawn.shader.side + v + SHADER_BORDER_CELLS, 0);
      return shaderEntryAt(drawn.shader, i);
    };
    expect(s.pieces.set(looks).chunks.map((c) => `${c.cx},${c.cy},${c.cz}`).sort()).toEqual(holding(STONE));
    await s.settle();
    drawsLike(looks, holding(STONE));
    expect(worn()).toBe(BROKEN | SHADER_CONSTRUCTION_BIT);
    expect(sides.map((c) => at(...c).length)).toEqual(intactSides);
    // Rain on it reads the shader data alone, and the cell keeps its look.
    whole.length = 0;
    const rain = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [dx, dy, dz], max: [dx, dy, dz], mode: 'paint', voxel: { material: STONE, role: VOXEL_ROLE.wall, wetness: 6 } });
    s.edit(rain);
    applyEdit({ store: () => truth }, rain);
    await s.settle();
    expect(whole).toEqual([]);
    expect(worn()).toBe(BROKEN | (6 << MATERIAL_BITS) | SHADER_CONSTRUCTION_BIT);
  }, 30_000);

  it('reads through the runtime overlay: the base never written, every derive a fresh derive of the merged view, digs kept over unload and reload, paints rebuild shader data only, saves keep the saved fields', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    // The engine default: 16-cell sections with assembly rules.
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(4), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES });
    const sections = s.sections;
    expect(sections.edge).toBe(DEFAULT_SECTION_EDGE);
    const truth = copyOracle();
    const swaps: SwapReport[] = [];
    /** `chunk` events since the last edit: whether each said only shader data changed. */
    const chunkEvents: boolean[] = [];
    s.on((e) => {
      if (e.type === 'swap') swaps.push(e.report);
      else if (e.type === 'chunk') chunkEvents.push(e.shaderOnly);
    });
    const surface = (x: number, z: number): number => {
      const v = voxel();
      for (let y = 160; y > -160; y--) if (s.voxelAt(x, y, z, v).material !== 0) return y;
      throw new Error(`no ground at ${x}, ${z}`);
    };
    // Centred on the ground at the origin, so every section near the edits has its neighbours resident.
    s.setFocus(0, 40, 0);
    await s.settle();
    const y0 = surface(0, 0);
    s.setFocus(0, y0, 0);
    await s.settle();
    /** Sections near the edits: each equals a fresh in-thread derive of `store` (the streamer's own merged view, or the oracle). */
    const sameAsFresh = (store: VoxelStoreCandidate): number => {
      let n = 0;
      for (const d of s.derivedChunks()) {
        if (d.result.assembly === null || Math.abs(d.cx * 16) > 64 || Math.abs(d.cz * 16) > 64 || Math.abs(d.cy * 16 - y0) > 64) continue;
        const want = encodeDerived(deriveSectionFromStore(store, sections, d.cx, d.cy, d.cz, WORLD_RULES));
        if (Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(want)) !== 0) throw new Error(`section (${d.cx}, ${d.cy}, ${d.cz}) differs from a fresh derive`);
        n++;
      }
      return n;
    };
    const kinds: Record<string, unknown> = {};
    /** Applies an edit to the streamer and the oracle; waits for its swap; what it derived. */
    const run = async (what: string, cmd: VoxelEditCommand): Promise<{ derives: number; shaderDerives: number; fields: number; parts: number }> => {
      const d0 = s.counters.derives;
      const sh0 = s.counters.shaderDerives;
      swaps.length = 0;
      chunkEvents.length = 0;
      const out = s.edit(cmd);
      applyEdit({ store: () => truth }, cmd);
      await s.settle();
      const r = { derives: s.counters.derives - d0, shaderDerives: s.counters.shaderDerives - sh0, fields: out.fields, parts: out.parts };
      kinds[what] = { cells: out.cells, chunks: out.chunks.length, ...r, swaps: swaps.length, swapMs: swaps[0]?.ms ?? null, sections: swaps[0]?.sections ?? 0, overlayCells: s.overlay.changedCells, overlayChunks: s.overlay.changedChunks().length, overlayBytes: s.overlay.memoryBytes() };
      return r;
    };

    // A 1.5 m dig where four chunks meet: every section within R of it derived again, nothing else.
    const dig = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [3, 3, 3], points: [0, y0, 0], mode: 'dig', smooth: false });
    const digged = await run('dig 1.5 m', dig);
    expect(digged.derives).toBe(dependentChunks(sections, editBounds(grid, dig), s.radius).length);
    // One `chunk` event a storage chunk of the swap, geometry included.
    expect(chunkEvents).toEqual(swaps[0]!.chunks.map(() => false));
    expect(s.voxelAt(0, y0, 0, voxel()).material).toBe(0);
    // A 4 m dig beside it.
    const big = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [8, 8, 8], points: [24, surface(24, 8), 8], mode: 'dig', smooth: false });
    await run('dig 4 m', big);
    // The base still holds the files' content; reads and derives see the edits.
    expect(expectStoreEqual(s, s.store, oracle)).toBeGreaterThan(30);
    expect(expectChunksEqual(s, truth)).toBeGreaterThan(30);
    expect(sameAsFresh(s.overlay)).toBeGreaterThan(40);
    expect(sameAsFresh(truth)).toBeGreaterThan(40);

    // A material paint, then a wetness paint of the same cells: shader data only, no mesh, collision, nav or light.
    // Kept well inside the ring: a section derives only once every chunk around its chunk is resident.
    const px = 12;
    const pz = -20;
    const py = surface(px, pz);
    const paintBox = { min: [px - 3, py - 2, pz - 3] as [number, number, number], max: [px + 3, py, pz + 3] as [number, number, number] };
    const material = await run('material paint', canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', ...paintBox, mode: 'paint', voxel: { material: 77, role: VOXEL_ROLE.terrain, wetness: 0 } }));
    expect(material.fields & PLANE_BIT.material).not.toBe(0);
    expect(material.parts).toBe(DERIVED_PART.shader);
    expect(material.derives).toBe(0);
    expect(material.shaderDerives).toBeGreaterThan(0);
    // Its chunks are announced as shader data only: a renderer uploads their grids and keeps their surfaces.
    expect(chunkEvents.length).toBe(swaps[0]!.chunks.length);
    expect(chunkEvents.length).toBeGreaterThan(0);
    expect(chunkEvents.every((only) => only)).toBe(true);
    const wetCmd = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', ...paintBox, mode: 'paint', voxel: { material: 77, role: VOXEL_ROLE.terrain, wetness: 6 } });
    const wet = await run('wetness paint', wetCmd);
    expect(wet.fields).toBe(PLANE_BIT.wetness);
    expect(wet.derives).toBe(0);
    expect(wet.shaderDerives).toBe(dependentChunks(sections, editBounds(grid, wetCmd), SHADER_BORDER_CELLS).length);
    // Rain alone, on a chunk nothing else changed: one cell wetted with its own material and role.
    const rx = -20;
    const rz = 40;
    const ry = surface(rx, rz);
    const rv = s.voxelAt(rx, ry, rz, voxel());
    const rain = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [rx, ry, rz], max: [rx, ry, rz], mode: 'paint', voxel: { material: rv.material, role: rv.role, wetness: 7 } });
    const rained = await run('rain (one cell)', rain);
    expect(rained.fields).toBe(PLANE_BIT.wetness);
    expect(rained.derives).toBe(0);
    expect(sameAsFresh(s.overlay)).toBeGreaterThan(40);
    expect(sameAsFresh(truth)).toBeGreaterThan(40);
    expect(expectStoreEqual(s, s.store, oracle)).toBeGreaterThan(30);
    const m = s.metrics();
    expect(m.bytes.overlay).toBe(s.overlay.memoryBytes());
    expect(m.bytes.total).toBe(m.bytes.chunks + m.bytes.derived + m.bytes.overlay + m.bytes.tables + m.bytes.mips + m.bytes.kits);
    expect(m.bytes.mips).toBe(s.mips!.bytes);
    // The page's kit meshes and textures (reported with the draws) count whole.
    s.pieces.gpuBytes = 1 << 20;
    expect(s.metrics().bytes.total - m.bytes.total).toBe(1 << 20);
    s.pieces.gpuBytes = 0;

    /** What a save of the edits restores onto the shipped world: the saved fields of the edits, the base's wetness. */
    const expectSaved = (entries: readonly SaveChunk[]): void => {
      const restored = copyOracle();
      for (const e of entries) applySaveChunk(restored, e, true);
      const a = createDenseChunk(grid);
      const b = createDenseChunk(grid);
      const w = createDenseChunk(grid);
      for (const c of s.overlay.changedChunks()) {
        exportOrAir(restored, c.cx, c.cy, c.cz, a);
        exportOrAir(truth, c.cx, c.cy, c.cz, b);
        exportOrAir(oracle, c.cx, c.cy, c.cz, w);
        for (let i = 0; i < grid.cellsPerChunk; i++) {
          if (a.material[i] !== b.material[i] || a.role[i] !== b.role[i] || a.shape[i] !== b.shape[i]) throw new Error(`saved chunk (${c.cx}, ${c.cy}, ${c.cz}) lost an edit at cell ${i}`);
          // Air is whole (a dug cell keeps no wetness); every other cell keeps the base's wetness.
          if (a.wetness[i] !== (a.material[i] === 0 ? 0 : w.material[i] === 0 ? b.wetness[i] : w.wetness[i])) throw new Error(`saved chunk (${c.cx}, ${c.cy}, ${c.cz}) kept wetness at cell ${i}`);
        }
      }
    };
    const rainChunk = chunkKey(grid, rx >> 5, ry >> 5, rz >> 5);
    const saved = await s.saveChunks();
    expectSaved(saved);
    // The chunk only rain touched gives no entry; a save keeping wetness too has it.
    expect(saved.some((e) => chunkKey(grid, e.cx, e.cy, e.cz) === rainChunk)).toBe(false);
    expect((await s.saveChunks(PLANE_BIT.material | PLANE_BIT.role | PLANE_BIT.shape | PLANE_BIT.wetness)).some((e) => chunkKey(grid, e.cx, e.cy, e.cz) === rainChunk)).toBe(true);

    // Away: every edited chunk unloads, the overlay stays (counted), and a save reads their bases from the files again.
    const overlayBytes = s.overlay.memoryBytes();
    const changedCells = s.overlay.changedCells;
    s.setFocus(0, y0, 600);
    await s.settle();
    for (const c of s.overlay.changedChunks()) expect(s.isResident(c.cx, c.cy, c.cz)).toBe(false);
    expect(s.overlay.changedCells).toBe(changedCells);
    expect(s.metrics().bytes.overlay).toBe(overlayBytes);
    const away = await s.saveChunks();
    expect(away).toEqual(saved);
    // Back: the dig is still there, and every section derives as the edited world does.
    s.setFocus(0, y0, 0);
    await s.settle();
    expect(s.voxelAt(0, y0, 0, voxel()).material).toBe(0);
    expect(expectChunksEqual(s, truth)).toBeGreaterThan(30);
    expect(expectStoreEqual(s, s.store, oracle)).toBeGreaterThan(30);
    expect(sameAsFresh(truth)).toBeGreaterThan(40);
    expect(await s.saveChunks()).toEqual(saved);

    // Quit: the overlay goes, the edited sections derive as the shipped world again, in one swap.
    swaps.length = 0;
    const group = s.clearOverlay();
    expect(s.voxelAt(0, y0, 0, voxel()).material).not.toBe(0);
    await s.settle();
    expect(swaps.map((w) => w.groups)).toEqual([[group]]);
    expect(s.metrics().bytes.overlay).toBe(0);
    expect(sameAsFresh(oracle)).toBeGreaterThan(40);
    expect(await s.saveChunks()).toEqual([]);
    console.log(`overlay measure ${JSON.stringify({ perCell: Number((overlayBytes / changedCells).toFixed(2)), cells: changedCells, kinds })}`);
    // One scenario in order (edits, a trip away and back, a quit): about 4 s alone, more under a gate's load.
  }, 120_000);

  it('refreshes chunks another writer changed and saved: tables read again, content swapped, everything within R rebuilt', async () => {
    // The writer is the backend's world folder; the reader opens each file per read, as an HTTP range request does.
    const wdir = join(dir, 'written');
    const writer = RegionWorld.create(wdir, { grid, worldId: TEST_WORLD_ID, layout: 'stacked', footprint: 512 }, copyOracle());
    const reader = (): RegionChunkSource =>
      new RegionChunkSource({
        worldId: TEST_WORLD_ID,
        gridId: 0,
        grid,
        layout: 'stacked',
        footprint: 512,
        maxOpen: 64,
        open: (name) =>
          writer.files.get(name)?.hash == null
            ? null
            : {
                read: async (offset, length) => {
                  const h = await openFile(join(wdir, name), 'r');
                  try {
                    const buf = Buffer.alloc(length);
                    const { bytesRead } = await h.read(buf, 0, length, offset);
                    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
                  } finally {
                    await h.close();
                  }
                },
              },
      });
    const source = reader();
    const s = new VoxelStreamer({ store: createWorldStore(grid), source, pool: pool(2), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, deriveMsPerUpdate: 10_000, sectionEdge: 32 });
    s.setFocus(0, 40, 0);
    await s.settle();
    // A stale reader (tables opened before the write) of every stored chunk of the files the edit rewrites.
    const stale = reader();
    const storedNear: ChunkCoord[] = [];
    for (const key of writer.store.chunkKeys()) {
      const c = chunkOfKey(grid, key);
      if (Math.abs(c.cx) <= 2 && Math.abs(c.cz) <= 2 && writer.store.chunkForm(c.cx, c.cy, c.cz) === 'stored') storedNear.push(c);
    }
    await stale.read(storedNear);

    const out = writer.edit(fill([-1, -1, -1], [0, 0, 0], 40));
    expect(writer.save().files).toBeGreaterThan(0);
    const changed = out.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz }));
    expect(changed.length).toBe(8);

    // Read through the stale tables: the replaced files' chunks fail their checks, the tables are read again once, and the bytes are the new ones.
    const reads = await stale.read(storedNear);
    expect(stale.retries).toBeGreaterThan(0);
    expect(reads.every((r) => r.kind !== 'damaged')).toBe(true);

    const rebuilt = new Set<string>();
    s.on((e) => {
      if (e.type === 'derived') rebuilt.add(`${e.cx},${e.cy},${e.cz}`);
    });
    s.refresh(changed);
    await s.settle();
    expect(s.counters.refreshed).toBe(8);
    expect(s.counters.refreshDropped).toBe(0);
    for (const c of changed) expect(rebuilt.has(`${c.cx},${c.cy},${c.cz}`)).toBe(true);
    expect(expectChunksEqual(s, writer.store)).toBeGreaterThan(30);
    let n = 0;
    for (const d of s.derivedChunks()) {
      if (d.result.assembly === null) continue;
      const want = encodeDerived(deriveFromStore(writer.store, d.cx, d.cy, d.cz, WORLD_RULES));
      expect(Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(want))).toBe(0);
      n++;
    }
    expect(n).toBeGreaterThan(30);
    // Refreshed chunks are not dirty here: the writer saved them, nothing holds them past the ring.
    expect(s.tracker.dirty().length).toBe(0);

    // Given the edit's cell box, a refresh rebuilds only the chunks within R of the cells it can change (a cell on
    // the x and z chunk faces: 4 chunks, not the 27 around the changed chunk), and none is left stale.
    const one = canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells: [0, 40, 0], voxel: { material: 41, role: 3, wetness: 0, shape: 15 } });
    const out2 = writer.edit(one);
    writer.save();
    rebuilt.clear();
    const box = editBounds(grid, one);
    s.refresh(out2.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz })), box);
    await s.settle();
    const want = dependentChunks(grid, box, jobRadius(WORLD_RULES)).map((c) => `${c.cx},${c.cy},${c.cz}`);
    expect(want).toHaveLength(4);
    expect([...rebuilt].sort()).toEqual(want.sort());
    for (const d of s.derivedChunks()) {
      if (d.result.assembly === null) continue;
      const fresh = encodeDerived(deriveFromStore(writer.store, d.cx, d.cy, d.cz, WORLD_RULES));
      expect(Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(fresh))).toBe(0);
    }

    // A wetness-only change (rain on the wall cell and its neighbours, across the x and z chunk faces) feeds only the
    // shader data: the shader data of the chunks within its border of the change is derived again and nothing else,
    // and every result still equals a fresh full derive.
    const wet = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [-1, 38, -1], max: [0, 40, 0], mode: 'paint', voxel: { material: 41, role: 3, wetness: 5 } });
    const out3 = writer.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [-1, 38, -1], max: [0, 40, 0], mode: 'place', voxel: { material: 41, role: 3, wetness: 0 } }));
    writer.save();
    s.refresh(out3.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz })), editBounds(grid, wet), out3.parts);
    await s.settle();
    const wetOut = writer.edit(wet);
    expect(wetOut.fields).toBe(PLANE_BIT.wetness);
    expect(wetOut.parts).toBe(DERIVED_PART.shader);
    writer.save();
    rebuilt.clear();
    const derivesBefore = s.counters.derives;
    const shaderBefore = s.counters.shaderDerives;
    const shaderOnly = new Set<string>();
    s.on((e) => {
      if (e.type === 'shader') shaderOnly.add(`${e.cx},${e.cy},${e.cz}`);
    });
    const wetChunks = wetOut.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz }));
    expect(wetChunks.length).toBe(4);
    s.refresh(wetChunks, editBounds(grid, wet), wetOut.parts);
    await s.settle();
    expect([...rebuilt]).toEqual([]);
    expect(s.counters.derives).toBe(derivesBefore);
    expect(s.counters.shaderDerives - shaderBefore).toBe(4);
    expect([...shaderOnly].sort()).toEqual(wetChunks.map((c) => `${c.cx},${c.cy},${c.cz}`).sort());
    for (const d of s.derivedChunks()) {
      if (d.result.assembly === null) continue;
      const fresh = encodeDerived(deriveFromStore(writer.store, d.cx, d.cy, d.cz, WORLD_RULES));
      expect(Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(fresh))).toBe(0);
    }
    expect(s.derivedOf(-1, 1, -1)?.assembly?.shader.palette).toContain(41 | (5 << 12) | SHADER_CONSTRUCTION_BIT);

    // A material-only change of one cell on a chunk face (x 0, z 0: chunk 0,1,0 alone holds it) re-derives the
    // shader data of the four chunks whose border reaches it, three of them with no changed cell, and no mesh,
    // collision, navigation or light: those outputs carry no material.
    const paint = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [0, 40, 0], max: [0, 40, 0], mode: 'paint', voxel: { material: 42, role: 3, wetness: 5 } });
    const paintOut = writer.edit(paint);
    expect(paintOut.fields).toBe(PLANE_BIT.material);
    expect(paintOut.parts).toBe(DERIVED_PART.shader);
    expect(paintOut.chunks.map((u) => `${u.cx},${u.cy},${u.cz}`)).toEqual(['0,1,0']);
    writer.save();
    shaderOnly.clear();
    const derives2 = s.counters.derives;
    const shader2 = s.counters.shaderDerives;
    s.refresh([{ cx: 0, cy: 1, cz: 0 }], editBounds(grid, paint), paintOut.parts);
    await s.settle();
    expect([...rebuilt]).toEqual([]);
    expect(s.counters.derives).toBe(derives2);
    expect(s.counters.shaderDerives - shader2).toBe(4);
    expect([...shaderOnly].sort()).toEqual(dependentChunks(grid, editBounds(grid, paint), SHADER_BORDER_CELLS).map((c) => `${c.cx},${c.cy},${c.cz}`).sort());
    for (const d of s.derivedChunks()) {
      if (d.result.assembly === null) continue;
      const fresh = encodeDerived(deriveFromStore(writer.store, d.cx, d.cy, d.cz, WORLD_RULES));
      expect(Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(fresh))).toBe(0);
    }
    // The neighbour across both faces holds the painted cell in its border (grid cell 32 + 1 on x and z).
    const nb = s.derivedOf(-1, 1, -1)!.assembly!.shader;
    expect(shaderEntryAt(nb, ((33 * nb.side + 33) * nb.side) + (40 - 32 + 1))).toBe(42 | (5 << 12) | SHADER_CONSTRUCTION_BIT);

    // A dig and the water a body wrote after it in the same answer (the backend's stroke, `water`): the dig's chunks
    // derive whole round the dig; a chunk only the water reached derives its liquid part alone, round the water's own
    // cells; every result still equals a fresh derive, the liquid's faces too.
    // Round the hill's top a chunk east (its ground at rows 96…127 there), every chunk round it derived.
    s.setFocus(32, 100, 12);
    await s.settle();
    const r = voxel();
    let top = 96;
    while (writer.store.voxelAt(16, top, 8, r).material !== 0) top++;
    const dig = canonicalEditCommand({ v: 2, grid: 0, kind: 'fill', min: [16, top - 2, 8], max: [17, top - 1, 9], mode: 'dig' });
    const dug = writer.edit(dig);
    const cells: number[] = [];
    // Water on the ground of the next chunk along x (the hill's surface there, its faces against the air drawn).
    for (let x = 40; x < 44; x++) for (let z = 8; z < 16; z++) {
      let y = 32;
      while (y < 128 && writer.store.voxelAt(x, y, z, r).material !== 0) y++;
      cells.push(x, y, z);
    }
    const water = writeCells(writer.store, 0, { cells: Int32Array.from(cells), values: new Uint32Array(cells.length / 3).fill(liquidValue(5, SHAPE_FULL)) });
    expect(water.parts).toBe(DERIVED_PART.liquid);
    writer.markEdited(water.chunks);
    writer.save();
    const digChunks = dug.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz }));
    const waterChunks = water.chunks.map((u) => ({ cx: u.cx, cy: u.cy, cz: u.cz }));
    const onlyWater = waterChunks.filter((c) => !digChunks.some((d) => d.cx === c.cx && d.cy === c.cy && d.cz === c.cz)).map((c) => `${c.cx},${c.cy},${c.cz}`);
    expect(onlyWater.length).toBeGreaterThan(0);
    rebuilt.clear();
    const liquidOnly = new Set<string>();
    s.on((e) => {
      if (e.type === 'liquid') liquidOnly.add(`${e.cx},${e.cy},${e.cz}`);
    });
    const digBox = editBounds(grid, dig);
    s.refresh([...digChunks, ...waterChunks], digBox, dug.parts, dug.materialSwaps, { chunks: waterChunks, box: water.box!, parts: water.parts });
    await s.settle();
    expect([...rebuilt].sort()).toEqual(dependentChunks(grid, digBox, jobRadius(WORLD_RULES)).map((c) => `${c.cx},${c.cy},${c.cz}`).sort());
    for (const c of onlyWater) {
      expect(rebuilt.has(c), `${c} took the water alone: no full derive`).toBe(false);
      expect(liquidOnly.has(c), `${c} derived its liquid part`).toBe(true);
    }
    for (const d of s.derivedChunks()) {
      if (d.result.assembly === null) continue;
      const fresh = deriveFromStore(writer.store, d.cx, d.cy, d.cz, WORLD_RULES);
      expect(Buffer.compare(Buffer.from(encodeDerived(d.result.assembly)), Buffer.from(encodeDerived(fresh)))).toBe(0);
      expect(Buffer.from(d.result.assembly.liquid?.quads ?? []).equals(Buffer.from(fresh.liquid?.quads ?? [])), `liquid of ${d.cx},${d.cy},${d.cz}`).toBe(true);
    }
    expect(onlyWater.some((c) => (s.derivedOf(...(c.split(',').map(Number) as [number, number, number]))?.assembly?.liquid?.quads.length ?? 0) > 0)).toBe(true);
  });

  it('cancels loads the focus left before they landed, and adopts nothing from them', async () => {
    const s = streamer(pool(1));
    s.setFocus(-160, 40, -160);
    s.update();
    s.setFocus(200, 40, 200);
    s.update();
    await s.settle();
    expect(s.counters.cancelledLoads).toBeGreaterThan(0);
    for (const key of s.store.chunkKeys()) {
      const c = chunkOfKey(grid, key);
      expect(c.cx).toBeGreaterThanOrEqual(Math.floor((200 - RING.unloadRadius) / 32) - 1);
    }
    expect(expectChunksEqual(s, oracle)).toBeGreaterThan(10);
  });

  it('refuses a worker edit whose chunks changed while it ran; the main edit stands, the retry lands', async () => {
    const s = streamer(pool(1));
    const truth = copyOracle();
    s.setFocus(0, 40, 0);
    await s.settle();
    const big = fill([-8, 0, -8], [8, 8, 8], 50);
    const pending = s.editInWorker(big);
    const dab = fill([0, 4, 0], [0, 4, 0], 51);
    s.edit(dab);
    const first = await pending;
    expect(first.status).toBe('superseded');
    applyEdit({ store: () => truth }, dab);
    expectChunksEqual(s, truth);
    const retry = await s.editInWorker(big);
    if (retry.status !== 'done') throw new Error(retry.status);
    applyEdit({ store: () => truth }, big);
    expect(retry.cells).toBeGreaterThan(1000);
    expect(retry.undo.length).toBeGreaterThan(0);
    expectChunksEqual(s, truth);
    // A worker edit lands in the overlay too: the base is the files'.
    expectStoreEqual(s, s.store, oracle);
    // The dab's cell lies in the fill and was filled over: every changed cell is one override.
    expect(s.overlay.changedCells).toBe(retry.cells);
  });

  it('keeps chunk bodies in the collision ring of a moving focus (real workers, real Rapier): an edit swaps them with the draws, they count in the budget and leave with evicted chunks', async () => {
    const disk = new DiskRegions(join(dir, 'world'));
    disks.push(disk);
    const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool: pool(4), ring: RING, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES });
    const physics = await VoxelCollision.create(grid, new FloatingOrigin({ grid, origin: { x: 0, y: 0, z: 0 } }));
    // 24 m around, 16 m up and down, 8 m kept: half the stream ring's radius.
    const feed = { isResident: s.isResident.bind(s), setPart: s.setPart.bind(s), collisionOf: (cx: number, cy: number, cz: number) => s.joinedChunk(cx, cy, cz) };
    const ring = new CollisionRing<CollisionSource>({ grid, bodies: physics, feed, bounds: collisionRingBounds({ radius: 48, height: 32 }, 16) });
    /** Chunks whose body was replaced in the task of their `chunk` event, since the last swap. */
    let replaced: string[] = [];
    const swaps: Array<{ chunks: string[]; replaced: string[]; together: string[] }> = [];
    /** The chunks told of together, up to the one marked the last of them. */
    let together: string[] = [];
    let ended = true;
    s.on((e) => {
      if (e.type === 'chunk') {
        together = [...(ended ? [] : together), `${e.cx},${e.cy},${e.cz}`];
        ended = e.last === true;
      }
      if (e.type === 'chunk' && !e.shaderOnly) {
        if (ring.changed(e.cx, e.cy, e.cz)) replaced.push(`${e.cx},${e.cy},${e.cz}`);
      } else if (e.type === 'loaded') ring.loaded(e.cx, e.cy, e.cz);
      else if (e.type === 'unloaded') ring.unloaded(e.cx, e.cy, e.cz);
      else if (e.type === 'swap') {
        swaps.push({ chunks: e.report.chunks.map((c) => c.join(',')), replaced, together: ended ? together : [] });
        replaced = [];
      }
    });
    const ground = (x: number, z: number): number => {
      const v = voxel();
      for (let y = 300; y > -160; y--) if (oracle.voxelAt(x, y, z, v).material !== 0) return y + 1;
      throw new Error(`no ground at ${x}, ${z}`);
    };
    const E = grid.edge;
    const gap = (p: number, lo: number): number => (p < lo ? lo - p : p > lo + E ? p - lo - E : 0);
    let focus = { x: 0, y: 0, z: 0 };
    const within = (cx: number, cy: number, cz: number, r: number, h: number): boolean => Math.hypot(gap(focus.x, cx * E), gap(focus.z, cz * E)) < r && gap(focus.y, cy * E) < h;
    const go = async (x: number, z: number): Promise<void> => {
      focus = { x, y: ground(x, z) + 4, z };
      s.setFocus(focus.x, focus.y, focus.z);
      ring.setFoci([focus]);
      await s.settle();
      while (ring.update().waiting > 0);
    };
    /** Bodies only within the keep bounds and only on resident chunks; every resident chunk within the add bounds with something to collide has one. */
    const check = (): number => {
      let n = 0;
      for (let cx = Math.floor((focus.x - 64) / E); cx <= Math.floor((focus.x + 64) / E); cx++) for (let cz = Math.floor((focus.z - 64) / E); cz <= Math.floor((focus.z + 64) / E); cz++) for (let cy = Math.floor((focus.y - 48) / E); cy <= Math.floor((focus.y + 48) / E); cy++) {
        const at = `(${cx}, ${cy}, ${cz}) from ${focus.x}, ${focus.z}`;
        if (ring.has(cx, cy, cz)) {
          expect(within(cx, cy, cz, 64, 48), at).toBe(true);
          expect(s.isResident(cx, cy, cz), at).toBe(true);
          n++;
        }
        if (!within(cx, cy, cz, 48, 32) || !s.isResident(cx, cy, cz)) continue;
        const j = s.joinedChunk(cx, cy, cz);
        expect(ring.has(cx, cy, cz), at).toBe(j !== null && (j.ground.indices.length > 0 || j.collision.boxes.length > 0));
      }
      expect(n).toBe(ring.count);
      expect(physics.count).toBe(ring.count);
      expect(physics.bytes).toBe(ring.bytes);
      // Counted once: an unloaded chunk's part goes with it, not a second time with its body.
      expect(s.metrics().bytes.derived).toBeGreaterThanOrEqual(ring.bytes);
      return n;
    };

    await go(0, 0);
    const first = check();
    expect(first).toBeGreaterThan(8);
    // The bodies are a part of the budget: every one removed (no focus) takes exactly its bytes off the total.
    const withBodies = s.metrics().bytes;
    const bodyBytes = ring.bytes;
    ring.setFoci([]);
    expect(ring.update().removed).toBe(first);
    expect(withBodies.derived - s.metrics().bytes.derived).toBe(bodyBytes);
    expect(withBodies.total - s.metrics().bytes.total).toBe(bodyBytes);
    ring.setFoci([focus]);
    while (ring.update().waiting > 0);
    expect(check()).toBe(first);
    expect(s.metrics().bytes.derived).toBe(withBodies.derived);

    // A flight of 64 m along x, 8 m a step: bodies follow the focus as chunks stream in and out.
    const adds0 = ring.adds;
    for (let x = 16; x <= 128; x += 16) {
      await go(x, 0);
      check();
    }
    expect(ring.adds - adds0).toBeGreaterThan(first / 2);
    expect(ring.removes).toBeGreaterThan(first);
    // Steps that come faster than a settle's pause read as travel and may have narrowed the load ring: it widens once
    // the focus has stood a while, and the chunks that refill it would land in the dig's swap below. The dig is
    // checked against a still ring.
    while (s.ring.loadRadius !== RING.loadRadius) {
      await new Promise((ok) => setTimeout(ok, 50));
      s.update();
    }
    await go(128, 0);

    // A dig at the focus: the chunks of its swap inside the ring had their bodies replaced in the swap's own task.
    // Bodies replaced by streaming results before the dig are not the swap's (the list counts since the last swap,
    // and no swap came since the flight began): they are left out.
    swaps.length = 0;
    replaced = [];
    const dig = canonicalEditCommand({ v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [6, 6, 6], points: [128, ground(128, 0) - 1, 0], mode: 'dig', smooth: false });
    s.edit(dig);
    await s.settle();
    expect(swaps).toHaveLength(1);
    const inRing = swaps[0]!.chunks.filter((k) => {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      return ring.has(cx, cy, cz);
    });
    expect(inRing.length).toBeGreaterThan(0);
    expect(swaps[0]!.replaced.filter((k) => inRing.includes(k)).sort()).toEqual(inRing.sort());
    // The swap's chunks are told of together, only the last marked so: what goes with all of them knows when they are in.
    expect(swaps[0]!.chunks.length).toBeGreaterThan(1);
    expect(swaps[0]!.together.sort()).toEqual(swaps[0]!.chunks.sort());
    check();

    // Over budget: the farthest chunks go first, far beyond the ring; the bodies' chunks near the focus stay, and a
    // body never outlives its chunk.
    const full = s.metrics().bytes.total;
    s.budgetBytes = Math.floor(full / 4);
    s.update();
    await s.settle();
    while (ring.update().waiting > 0);
    const m = s.metrics();
    expect(m.counters.evictions).toBeGreaterThan(0);
    expect(m.bytes.total).toBeLessThanOrEqual(s.budgetBytes);
    expect(check()).toBeGreaterThan(0);
    // Tighter still, below what the ring's own chunks cost: their bodies leave with them, farthest first.
    const before = ring.count;
    s.budgetBytes = Math.floor(ring.bytes / 2);
    s.update();
    await s.settle();
    while (ring.update().waiting > 0);
    expect(ring.count).toBeLessThan(before);
    expect(s.metrics().bytes.total).toBeLessThanOrEqual(s.budgetBytes);
    check();
  }, 60_000);

  it('evicts the farthest clean chunks to stay in budget, never a dirty one before it is saved, and never the overlay', async () => {
    const s = streamer(pool(2));
    s.setFocus(0, 40, 0);
    await s.settle();
    const full = s.metrics().bytes.total;
    const dab = fill([5, 30, 5], [6, 31, 6], 60);
    s.edit(dab);
    const edited = { grid: 0, key: chunkKey(grid, 0, 0, 0) };
    // A runtime edit is in the overlay, not the chunk: the chunk stays clean.
    expect(s.tracker.isDirty(edited)).toBe(false);
    const overlay = s.metrics().bytes.overlay;
    expect(overlay).toBe(s.overlay.memoryBytes());
    expect(overlay).toBeGreaterThan(0);
    // A writer sharing the tracker (a save of the base in progress) holds another chunk dirty.
    const dirty = { grid: 0, key: chunkKey(grid, 1, 0, 1) };
    s.tracker.edited(dirty);
    // A third of the bytes: evictions start with the farthest chunks.
    s.budgetBytes = Math.floor(full / 3);
    s.update();
    await s.settle();
    const m = s.metrics();
    expect(m.counters.evictions).toBeGreaterThan(0);
    expect(m.bytes.total).toBeLessThanOrEqual(s.budgetBytes);
    expect(m.bytes.overlay).toBe(overlay);
    // Move away: the dirty chunk is past the unload bounds but stays; the edited one unloads, its edit kept.
    s.budgetBytes = 1024 * 1024 * 1024;
    s.setFocus(200, 40, 200);
    await s.settle();
    expect(s.isResident(1, 0, 1)).toBe(true);
    expect(s.isResident(0, 0, 0)).toBe(false);
    expect(s.counters.heldDirty).toBeGreaterThan(0);
    expect(s.metrics().bytes.overlay).toBe(overlay);
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(s.voxelAt(5, 30, 5, v).material).toBe(60);
    // Saved (the writer's save job commits), it unloads on the next update.
    const job = s.tracker.beginSave('save', [dirty])!;
    expect(s.tracker.commitSave(job.id, () => true)).toEqual({ ok: true });
    s.update();
    expect(s.isResident(1, 0, 1)).toBe(false);
  });

  it('restores a save into the overlay, never the base: loaded chunks at once, the rest as they land; saves again equal; a changed base is the game\'s choice', async () => {
    let cy = -4;
    while (oracle.chunkForm(0, cy, 0) !== 'stored') cy++;
    const c = { cx: 0, cy, cz: 0 };
    const base = oracle.encodeChunk(c.cx, c.cy, c.cz);
    const now = createDenseChunk(grid);
    exportOrAir(oracle, c.cx, c.cy, c.cz, now);
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    // Twelve cells of the chunk dug and one set: the player's cells.
    for (let i = 0; i < 12; i++) {
      const at = 2000 + i * 7;
      now.material[at] = 0;
      now.role[at] = 0;
      now.shape[at] = 0;
      now.wetness[at] = 0;
    }
    now.material[100] = 77;
    now.role[100] = 5;
    now.shape[100] = 15;
    now.wetness[100] = 0;
    const entry = saveChunkOf(grid, 0, c.cx, c.cy, c.cz, base, now)!;
    expect(entry).not.toBeNull();
    // The truth: the oracle with the entry laid over it.
    const truth = pickStore(grid);
    for (const key of oracle.chunkKeys()) {
      const k = chunkOfKey(grid, key);
      const b = oracle.encodeChunk(k.cx, k.cy, k.cz);
      if (b !== null) truth.decodeChunk(k.cx, k.cy, k.cz, b);
    }
    applySaveChunk(truth, entry, true);
    const cell100 = { x: (c.cx << 5) | (100 >>> 10), y: (c.cy << 5) | (100 & 31), z: (c.cz << 5) | ((100 >>> 5) & 31) };

    // Restored before the chunk loads: it waits (in the budget, and in a save made now), then lands in the overlay.
    const a = streamer(pool(2), { derive: true });
    a.restoreSave([entry], 'save');
    expect(a.metrics().bytes.overlay).toBeGreaterThan(0);
    expect(await a.saveChunks()).toEqual([entry]);
    a.setFocus(0, 40, 0);
    await a.settle();
    expect(a.voxelAt(cell100.x, cell100.y, cell100.z, v)).toMatchObject({ material: 77, role: 5 });
    expect(expectStoreEqual(a, a.store, oracle)).toBeGreaterThan(0);
    expectChunksEqual(a, truth);
    expectDerivedEqual(a, truth);
    const content = entry.content;
    const playerCells = content.kind === 'delta' ? content.delta.count : content.mask.reduce((n, byte) => n + [...byte.toString(2)].filter((d) => d === '1').length, 0);
    expect(playerCells).toBeGreaterThan(1);
    // Only the player's cells are overrides.
    expect(a.overlay.changedCells).toBe(playerCells);
    expect(await a.saveChunks()).toEqual([entry]);

    // Restored after: read at once, rebuilt in one group, the base untouched; the game's own edits before it are gone.
    const b = streamer(pool(2), { derive: true });
    b.setFocus(0, 40, 0);
    await b.settle();
    const edited = b.edit(canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells: [cell100.x + 1, cell100.y, cell100.z + 1], voxel: { material: 9, role: 1, shape: 15, wetness: 0 } }));
    expect(edited.cells).toBe(1);
    await b.settle();
    const swaps: SwapReport[] = [];
    b.on((e) => {
      if (e.type === 'swap') swaps.push(e.report);
    });
    const group = b.restoreSave([entry], 'save');
    expect(group).toBeGreaterThan(0);
    expect(b.voxelAt(cell100.x, cell100.y, cell100.z, v)).toMatchObject({ material: 77, role: 5 });
    await b.settle();
    expect(swaps.some((r) => r.groups.includes(group))).toBe(true);
    expect(expectStoreEqual(b, b.store, oracle)).toBeGreaterThan(0);
    expectChunksEqual(b, truth);
    expectDerivedEqual(b, truth);
    expect(await b.saveChunks()).toEqual([entry]);

    // Made against other files: the game chooses; either way the chunk is reported.
    const other = { ...entry, base: new Uint8Array(16).fill(9) };
    for (const choice of ['base', 'save'] as const) {
      const m = streamer(pool(1));
      const seen: StreamEvent[] = [];
      m.on((e) => seen.push(e));
      m.restoreSave([other], choice);
      m.setFocus(0, 40, 0);
      await m.settle();
      expect(seen.filter((e) => e.type === 'mismatch')).toEqual([{ type: 'mismatch', cx: 0, cy, cz: 0, applied: choice === 'save' }]);
      expect(expectStoreEqual(m, m.store, oracle)).toBeGreaterThan(0);
      expectChunksEqual(m, choice === 'save' ? truth : oracle);
      // A kept entry saves again against the files it now lies on.
      expect(await m.saveChunks()).toEqual(choice === 'save' ? [entry] : []);
    }
  }, 60_000);


  it('builds the worker module for browsers with no Node built-ins, passing the export scan', async () => {
    const out = join(dir, 'browser-worker.mjs');
    await expect(bundleWorker('stream-worker-browser', out)).resolves.toBe(out);
    const scan = scanExportFiles([{ name: 'voxel-stream-worker.js', bytes: new Uint8Array(readFileSync(out)) }], { authoringOrigin: '', previewOrigin: '', tokenValues: [] }, 'js/main.js', { version: '', integrity: null }, null);
    expect(scan.hits).toEqual([]);
    expect(scan.ok).toBe(true);
  });
});
