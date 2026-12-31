import { describe, expect, it, vi } from 'vitest';
import { chunkGrid, chunkKey, chunkOfKey } from './coords';
import { DirtyTracker } from './dirty-tracker';
import { chooseLevels, DrawnLevels } from './lod-select';
import { createWorldStore } from './palette-store';
import { ALL_DERIVED_PARTS, SHAPE_FULL, VOXEL_ROLE, voxel } from './record';
import { WORLD_RULES } from './rule-registry';
import { jobRadius } from './assembly';
import { StreamLod } from './stream-lod';
import { StreamMips } from './stream-mips';
import { DEFAULT_STREAM_RING, type Focus } from './stream-ring';
import { OrderStamp, SectionDerives, type DeriveView, type SectionHost } from './stream-sections';
import type { StreamSeams } from './stream-seams';
import type { JobLane } from './stream-job';
import { MipStaleSet } from './voxel-mips';
import { SampleRing, type JobOutcome, type PoolJob, type WorkerPool } from './worker-pool';

const grid = chunkGrid(32);

interface HarnessOptions {
  readonly poolRoom?: number;
  readonly poolSize?: number;
  readonly useRules?: boolean;
  readonly laneOf?: (cx: number, cy: number, cz: number) => JobLane;
  readonly deriveNow?: (cx: number) => boolean;
  /** Another number each time nothing of the order is left (a view that has moved a little since). */
  readonly driftsWhenDry?: boolean;
}

function makeSectionHarness(opts: HarnessOptions = {}) {
  const store = createWorldStore(grid, 'sched-test');
  const radius = opts.useRules ? jobRadius(WORLD_RULES) : 1;
  const resident = new Set<number>();
  const submitted: PoolJob[] = [];
  const resolvers = new Map<number, (o: JobOutcome) => void>();
  let room = opts.poolRoom ?? 8;
  let seq = 0;
  let stamp = 1;
  let focus: Focus = { x: 0, y: 0, z: 0 };

  const pool = {
    size: opts.poolSize ?? 4,
    room: () => room,
    nextJobId: () => ++seq,
    cancel: () => true,
    cancelQueued: () => true,
    submit<O>(job: PoolJob): Promise<JobOutcome<O>> {
      submitted.push(job);
      return new Promise<JobOutcome<O>>((resolve) => {
        resolvers.set(job.id, resolve as (o: JobOutcome) => void);
      });
    },
  } as unknown as WorkerPool;

  const view: DeriveView = {
    grid,
    voxelAt: (x, y, z, out) => store.voxelAt(x, y, z, out),
    chunkForm: (cx, cy, cz) => store.chunkForm(cx, cy, cz),
    chunkPayload: (cx, cy, cz) => store.chunkPayload(cx, cy, cz),
  };

  const host: SectionHost = {
    store: view,
    grid,
    gridId: 0,
    pool,
    tracker: new DirtyTracker(() => ++seq),
    radius,
    rules: opts.useRules ? WORLD_RULES : undefined,
    pieceTable: () => null,
    counters: { derives: 0, shaderDerives: 0, liquidDerives: 0, gasDerives: 0, staleRefused: 0, deriveChecks: 0, swaps: 0, airDerives: 0, oneValueDerives: 0, cancelledDerives: 0, cutDerives: 0, cutJobs: 0 },
    rings: { apronMs: new SampleRing(), apronBytes: new SampleRing(), deriveUs: new SampleRing(), joinUs: new SampleRing() },
    isResident: (cx, cy, cz) => resident.has(chunkKey(grid, cx, cy, cz)),
    coming: () => false,
    lane: (cx, cy, cz) => opts.laneOf?.(cx, cy, cz) ?? 'near',
    distance2: (cx, cy, cz) => {
      const dx = (cx << grid.shift) + grid.edge / 2 - focus.x;
      const dy = (cy << grid.shift) + grid.edge / 2 - focus.y;
      const dz = (cz << grid.shift) + grid.edge / 2 - focus.z;
      return dx * dx + dy * dy + dz * dz;
    },
    restOrderStamp: (dry) => (dry && opts.driftsWhenDry === true ? ++stamp : stamp),
    ...(opts.deriveNow === undefined ? {} : { deriveNow: opts.deriveNow }),
    setPart: () => true,
    emit: () => {},
    poke: () => {},
  };

  const derives = new SectionDerives(host, opts.useRules ? 16 : 32, () => 100);

  const landSolid = (cx: number, cy: number, cz: number, mixed = false): void => {
    const k = chunkKey(grid, cx, cy, cz);
    resident.add(k);
    if (mixed) {
      const x0 = cx << grid.shift;
      const y0 = cy << grid.shift;
      const z0 = cz << grid.shift;
      // Touch a cell in every 16^3 octant so every section estimates as non-uniform.
      for (const ox of [1, 17]) for (const oy of [1, 17]) for (const oz of [1, 17]) {
        store.setVoxel(x0 + ox, y0 + oy, z0 + oz, voxel(2, VOXEL_ROLE.terrain, SHAPE_FULL));
      }
    } else {
      const x0 = cx << grid.shift;
      const y0 = cy << grid.shift;
      const z0 = cz << grid.shift;
      store.setVoxel(x0 + 16, y0 + 16, z0 + 16, voxel(1, VOXEL_ROLE.terrain, SHAPE_FULL));
    }
    derives.chunkLanded(cx, cy, cz);
  };

  const landAir = (cx: number, cy: number, cz: number): void => {
    resident.add(chunkKey(grid, cx, cy, cz));
    derives.chunkLanded(cx, cy, cz);
  };

  return {
    derives,
    host,
    submitted,
    setRoom: (n: number) => { room = n; },
    setFocus: (x: number, y: number, z: number) => {
      focus = { x, y, z };
      stamp++;
    },
    landSolid,
    landAir,
  };
}

describe('MipStaleSet caching and numeric keys', () => {
  it('agrees between has and hasAt for normal and out-of-range coordinates', () => {
    const set = new MipStaleSet(3);
    set.markChanged([{ cx: 0, cy: 0, cz: 0 }, { cx: -8, cy: 4, cz: 12 }]);
    expect(set.has({ level: 1, nx: 0, ny: 0, nz: 0 })).toBe(true);
    expect(set.hasAt(1, 0, 0, 0)).toBe(true);
    expect(set.hasAt(2, -2, 1, 3)).toBe(true);
    expect(set.hasAt(1, 9, 9, 9)).toBe(false);
    expect(set.hasAt(0, 0, 0, 0)).toBe(false);
    expect(set.hasAt(4, 0, 0, 0)).toBe(false);

    const far = { level: 2, nx: 40000, ny: -40000, nz: 100 };
    expect(set.has(far)).toBe(false);
    set.mark(far);
    expect(set.has(far)).toBe(true);
    expect(set.hasAt(far.level, far.nx, far.ny, far.nz)).toBe(true);
    set.rebuilt(far);
    expect(set.has(far)).toBe(false);
  });

  it('keeps cached ordering exact across updates and isolates callers mutating nodes()', () => {
    const set = new MipStaleSet(2);
    set.markChanged([{ cx: 4, cy: 0, cz: 0 }, { cx: 0, cy: 2, cz: 0 }, { cx: 0, cy: 0, cz: 4 }]);
    const expected = (list: readonly { level: number; nx: number; ny: number; nz: number }[]) =>
      list.map((n) => `${n.level}:${n.nx},${n.ny},${n.nz}`);

    const first = set.nodes();
    const peek = set.peekNodes();
    expect(expected(first)).toEqual(expected(peek));
    expect(expected(first)).toEqual([
      '1:0,0,2',
      '1:0,1,0',
      '1:2,0,0',
      '2:0,0,0',
      '2:0,0,1',
      '2:1,0,0',
    ]);
    // Mutating the returned array must not corrupt the cached snapshot.
    first.pop();
    expect(set.peekNodes()).toHaveLength(6);
    expect(set.nodes(1)).toHaveLength(3);

    set.rebuilt({ level: 1, nx: 0, ny: 1, nz: 0 });
    expect(set.size).toBe(5);
    expect(expected(set.peekNodes())).toEqual([
      '1:0,0,2',
      '1:2,0,0',
      '2:0,0,0',
      '2:0,0,1',
      '2:1,0,0',
    ]);

    set.mark({ level: 1, nx: 0, ny: 1, nz: 0 });
    set.mark({ level: 1, nx: 0, ny: 1, nz: 0 });
    expect(set.size).toBe(6);
    expect(expected(set.peekNodes())).toHaveLength(6);

    set.clear();
    expect(set.size).toBe(0);
    expect(set.peekNodes()).toEqual([]);
  });
});

describe('SectionDerives incremental wanted scheduling', () => {
  it('short-circuits request() when pool room is zero while still releasing blocked sections', () => {
    const h = makeSectionHarness({ poolRoom: 0 });
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landSolid(x, y, z);
    h.derives.request(100);
    expect(h.submitted).toHaveLength(0);
    expect(h.host.counters.deriveChecks).toBe(0);

    // Once room opens, the nearest blocked chunks are checked and the first derivable chunk dispatches.
    h.setRoom(1);
    h.derives.request(100);
    expect(h.submitted).toHaveLength(1);
    expect(h.host.counters.deriveChecks).toBeGreaterThanOrEqual(1);
  });

  it('dispatches nearest chunks first, reorders when restOrderStamp bumps, and promotes streaming chunks to edits', () => {
    const h = makeSectionHarness({ poolRoom: 1 });
    // Build a 3x3x3 apron around three x-separated centres so each can derive.
    for (let x = -1; x <= 7; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    for (const cx of [0, 3, 6]) h.landSolid(cx, 0, 0);
    h.setFocus(0, 0, 0);
    h.derives.request(100);
    expect(h.submitted).toHaveLength(1);
    expect((h.submitted[0]!.input as { chunk: { cx: number } }).chunk.cx).toBe(0);

    // Move focus near chunk 6 and bump stamp: chunk 6 goes before chunk 3.
    h.setFocus(6 * 32 + 16, 16, 16);
    h.setRoom(1);
    h.derives.request(100);
    expect((h.submitted[1]!.input as { chunk: { cx: number } }).chunk.cx).toBe(6);

    // Promote chunk 3 from streaming to edit: it leaves in the edit lane.
    h.derives.invalidate({ minX: 3 * 32 + 10, minY: 10, minZ: 10, maxX: 3 * 32 + 10, maxY: 10, maxZ: 10 }, 'edit', ALL_DERIVED_PARTS, null);
    h.setRoom(1);
    h.derives.request(100);
    expect(h.submitted[2]!.lane).toBe('edit');
    expect((h.submitted[2]!.input as { chunk: { cx: number } }).chunk.cx).toBe(3);
  });

  it('sends a chunk in an update whose time is out before the first', () => {
    const h = makeSectionHarness({ poolRoom: 8 });
    for (let x = -1; x <= 7; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    for (const cx of [0, 3, 6]) h.landSolid(cx, 0, 0);
    h.setFocus(0, 0, 0);
    // No time at all, and an order to work out again each time: the chunks still go out one by one, the nearest first.
    for (const cx of [0, 3, 6]) {
      const sent = h.submitted.length;
      h.setFocus(0, 0, 0);
      for (let update = 0; update < 200 && h.submitted.length === sent; update++) h.derives.request(-1);
      expect(h.submitted).toHaveLength(sent + 1);
      expect((h.submitted[sent]!.input as { chunk: { cx: number } }).chunk.cx).toBe(cx);
    }
  });

  it('orders the chunks again once the order is used up, for those that may go out only since', () => {
    let reach = 1;
    const h = makeSectionHarness({ poolRoom: 8, deriveNow: (cx) => cx <= reach, driftsWhenDry: true });
    for (let x = -1; x <= 4; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    for (const cx of [0, 3]) h.landSolid(cx, 0, 0);
    h.setFocus(0, 0, 0);
    h.derives.request(100);
    expect(h.submitted.map((j) => (j.input as { chunk: { cx: number } }).chunk.cx)).toEqual([0]);

    // The view moved too little for a new order, yet chunk 3 may go out now.
    reach = 4;
    h.derives.request(100);
    expect(h.submitted.map((j) => (j.input as { chunk: { cx: number } }).chunk.cx)).toEqual([0, 3]);
  });

  it('re-enqueues leftover sections from a cut streaming derive when parts exceed room', () => {
    const h = makeSectionHarness({ poolRoom: 1, useRules: true });
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    h.landSolid(0, 0, 0, true);
    h.setFocus(16, 16, 16);

    h.derives.request(100);
    expect(h.submitted).toHaveLength(1);
    const firstInput = h.submitted[0]!.input as { sections: { ids: number[] } };
    // Eight non-uniform 16^3 sections exceed one job's cost budget, so the first send leaves sections wanted.
    expect(firstInput.sections.ids.length).toBeLessThan(8);
    expect(h.derives.pending(false)).toBe(true);

    // Opening more room sends the remaining sections of the same chunk on the next request.
    h.setRoom(8);
    h.derives.request(100);
    expect(h.submitted.length).toBeGreaterThan(1);
    const sentIds = new Set<number>();
    for (const job of h.submitted) for (const id of (job.input as { sections: { ids: number[] } }).sections.ids) sentIds.add(id);
    expect(sentIds.size).toBe(8);
  });

  it('holds far-lane derives behind farRoomFloor while still dispatching near-lane derives', () => {
    const h = makeSectionHarness({ poolRoom: 2, laneOf: (cx) => (cx >= 5 ? 'mip' : 'near') });
    for (let x = -1; x <= 7; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    h.landSolid(0, 0, 0);
    h.landSolid(6, 0, 0);
    h.setFocus(0, 0, 0);

    // Room is 2 and farRoomFloor is 2: near chunk (0) dispatches, far chunk (6) stays queued.
    h.derives.request(100, false, 2);
    expect(h.submitted).toHaveLength(1);
    expect((h.submitted[0]!.input as { chunk: { cx: number } }).chunk.cx).toBe(0);
    expect(h.derives.pending(false)).toBe(true);

    // Room rises above farRoomFloor: far chunk (6) dispatches cleanly.
    h.setRoom(3);
    h.derives.request(100, false, 2);
    expect(h.submitted).toHaveLength(2);
    expect((h.submitted[1]!.input as { chunk: { cx: number } }).chunk.cx).toBe(6);
    expect(h.submitted[1]!.lane).toBe('mip');
  });

  it('holds all far-lane derives when farRoomFloor is Infinity until visible work ends', () => {
    const h = makeSectionHarness({ poolRoom: 10, laneOf: (cx) => (cx >= 5 ? 'mip' : 'near') });
    for (let x = -1; x <= 7; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) h.landAir(x, y, z);
    h.landSolid(0, 0, 0);
    h.landSolid(6, 0, 0);
    h.setFocus(0, 0, 0);

    h.derives.request(100, false, Infinity);
    expect(h.submitted).toHaveLength(1);
    expect((h.submitted[0]!.input as { chunk: { cx: number } }).chunk.cx).toBe(0);
    expect(h.derives.pending(false)).toBe(true);

    h.derives.request(100, false, 0);
    expect(h.submitted).toHaveLength(2);
    expect((h.submitted[1]!.input as { chunk: { cx: number } }).chunk.cx).toBe(6);
  });
});

describe('OrderStamp', () => {
  it('keeps its number while places drift within the slack, and changes it past that or for anything else', () => {
    const order = new OrderStamp();
    const first = order.of([1], [0, 0, 0, 50, 0, 0], 16);
    expect(order.of([1], [16, 0, 0, 50, -16, 0], 16)).toBe(first);
    // Measured from where the places stood when the number changed, not from the last ask: a slow walk counts too.
    const second = order.of([1], [17, 0, 0, 50, -16, 0], 16);
    expect(second).not.toBe(first);
    expect(order.of([1], [17, 0, 0, 50, 0, 0], 16)).toBe(second);
    expect(order.of([1], [17, 0, 0, 50, 0, 0], 0)).not.toBe(second);

    const third = order.of([1], [17, 0, 0, 50, 0, 0], 16);
    const fewer = order.of([1], [17, 0, 0], 16);
    expect(fewer).not.toBe(third);
    expect(order.of([2], [17, 0, 0], 16)).not.toBe(fewer);
  });
});

describe('StreamMips level-1 coming deferral', () => {
  it('defers incomplete level-1 mip downsamples while a sibling is coming, unless urgent', () => {
    const store = createWorldStore(grid, 'mips-coming-test');
    const resident = new Set<number>();
    const coming = new Set<number>();
    const submitted: PoolJob[] = [];
    let seq = 0;
    const pool = {
      size: 4,
      room: () => 8,
      nextJobId: () => ++seq,
      cancel: () => true,
      cancelQueued: () => true,
      submit<O>(job: PoolJob): Promise<JobOutcome<O>> {
        submitted.push(job);
        return new Promise<JobOutcome<O>>(() => {});
      },
    } as unknown as WorkerPool;

    const mips = new StreamMips(
      {
        grid,
        gridId: 0,
        pool,
        tracker: new DirtyTracker(() => ++seq),
        rules: WORLD_RULES,
        pieceTable: () => null,
        radius: jobRadius(WORLD_RULES),
        isResident: (cx, cy, cz) => resident.has(chunkKey(grid, cx, cy, cz)),
        coming: (cx, cy, cz) => coming.has(chunkKey(grid, cx, cy, cz)),
        *residentChunks() {
          for (const k of resident) yield { cx: k, cy: 0, cz: 0 };
        },
        chunkPayload: (cx, cy, cz) => store.chunkPayload(cx, cy, cz),
        views: () => [{ at: { x: 16, y: 16, z: 16 }, ring: DEFAULT_STREAM_RING }],
        chunkSurfaces: () => undefined,
        chunkReady: () => true,
        emit: () => {},
        poke: () => {},
      },
      [{ level: 1, radius: 256 }],
      { radii: [128], hysteresis: 16 },
    );

    const setSolid = (cx: number, cy: number, cz: number): void => {
      store.setVoxel((cx << grid.shift) + 1, (cy << grid.shift) + 1, (cz << grid.shift) + 1, voxel(1, VOXEL_ROLE.terrain, SHAPE_FULL));
      resident.add(chunkKey(grid, cx, cy, cz));
      coming.delete(chunkKey(grid, cx, cy, cz));
      mips.chunkLanded(cx, cy, cz);
    };

    // Child (0,0,0) lands while sibling (1,0,0) is still coming: defer level-1 downsample.
    coming.add(chunkKey(grid, 1, 0, 0));
    setSolid(0, 0, 0);
    mips.request(100);
    expect(submitted).toHaveLength(0);

    // Once sibling (1,0,0) lands, exactly one mip job goes out with both children populated.
    setSolid(1, 0, 0);
    mips.request(100);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.kind).toBe('mip');
    const children = (submitted[0]!.input as { children: Array<unknown | null> }).children;
    expect(children[0]).not.toBeNull();
    expect(children[1]).not.toBeNull();

    // An urgent edit on an existing level-1 node rebuilds immediately even while another sibling is coming.
    coming.add(chunkKey(grid, 0, 1, 0));
    mips.changed([{ cx: 0, cy: 0, cz: 0 }], { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }, 42);
    mips.request(100);
    expect(submitted).toHaveLength(2);
    expect(submitted[1]!.kind).toBe('mip');
    expect(submitted[1]!.lane).toBe('edit');
  });
});

describe('chooseLevels and StreamLod swap dirtiness', () => {
  it('enforces 2:1 balancing across faces and keeps stand-ins within bounds', () => {
    const { drawn, stats } = chooseLevels({
      grid,
      maxLevel: 2,
      rings: { radii: [32, 96], hysteresis: 16 },
      foci: [{ x: 120, y: 16, z: 16 }],
      roots: [
        { level: 2, nx: 0, ny: 0, nz: 0 },
        { level: 2, nx: 1, ny: 0, nz: 0 },
      ],
      ready: () => true,
      previous: null,
    });
    expect(stats.unbalanced).toBe(0);
    // Focus near x=120 puts level-0 chunk (3, 0, 0) against root (2, 1, 0, 0), so it must split to at least level 1.
    expect(drawn.drawn(2, 1, 0, 0)).toBe(false);
    expect(drawn.drawn(0, 3, 0, 0)).toBe(true);
  });

  it('clears dirty after a clean swap and re-dirties when a swapped node drops out', () => {
    let swapped: (() => void) | null = null;
    const ready = new Set<string>(['2:0,0,0', '1:0,0,0', '1:1,0,0', '1:0,1,0', '1:1,1,0', '1:0,0,1', '1:1,0,1', '1:0,1,1', '1:1,1,1']);
    const seams = {
      setSelection: (_sel: DrawnLevels, cb: () => void) => { swapped = cb; },
      nodeChanged: () => {},
    } as unknown as StreamSeams;
    const lod = new StreamLod(
      {
        grid,
        maxLevel: 2,
        seams,
        views: () => [{ at: { x: 16, y: 16, z: 16 }, ring: { ...DEFAULT_STREAM_RING, unloadRadius: 128, unloadHeight: 128 } }],
        ready: (l, nx, ny, nz) => ready.has(`${l}:${nx},${ny},${nz}`),
        emit: () => {},
      },
      { radii: [0, 256], hysteresis: 16 },
    );

    // Clean swap: dirty clears and pending(false) is false.
    lod.update();
    expect(swapped).not.toBeNull();
    swapped!();
    swapped = null;
    expect(lod.pending(false)).toBe(false);

    // Drop a node before swap completes: swap marks dirty again.
    lod.setRings({ radii: [0, 0], hysteresis: 0 });
    lod.update();
    expect(swapped).not.toBeNull();
    ready.delete('2:0,0,0');
    swapped!();
    expect(lod.pending(false)).toBe(true);
  });

  it('chooses again for what became ready bit by bit ten times a second at most, at once for much of it, and always for the last of it', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const seams = { setSelection: (_sel: DrawnLevels, cb: () => void) => cb(), nodeChanged: () => {} } as unknown as StreamSeams;
      const ready = new Set<number>();
      let at = { x: 16, y: 16, z: 16 };
      const lod = new StreamLod(
        {
          grid,
          maxLevel: 1,
          seams,
          views: () => [{ at, ring: { ...DEFAULT_STREAM_RING, unloadRadius: 1024, unloadHeight: 32 } }],
          ready: (l, nx, ny, nz) => l === 0 && ny === 0 && ready.has(chunkKey(grid, nx, ny, nz)),
          emit: () => {},
        },
        { radii: [1024], hysteresis: 16 },
      );
      lod.update();
      const before = lod.counters.choices;
      // A chunk in every fourth update of a second, 5 ms apart.
      for (let i = 0; i < 200; i++) {
        if (i % 4 === 3) {
          ready.add(chunkKey(grid, (i % 20) - 10, 0, Math.floor(i / 20) - 5));
          lod.changed();
        }
        lod.update();
        vi.advanceTimersByTime(5);
      }
      const made = lod.counters.choices - before;
      expect(made).toBeGreaterThan(5);
      expect(made).toBeLessThanOrEqual(11);
      // The last ones are waited for (the streamer is not idle), then drawn.
      expect(lod.pending()).toBe(true);
      vi.advanceTimersByTime(100);
      lod.update();
      expect(lod.pending()).toBe(false);
      for (const k of ready) {
        const c = chunkOfKey(grid, k, { cx: 0, cy: 0, cz: 0 });
        expect(lod.drawn.drawn(0, c.cx, c.cy, c.cz)).toBe(true);
      }
      // Eight at a time are drawn as they come (a swap of all that a tenth of a second brings would be one long picture).
      const some = lod.counters.choices;
      for (let i = 0; i < 80; i++) {
        lod.changed();
        lod.update();
        vi.advanceTimersByTime(1);
      }
      expect(lod.counters.choices - some).toBe(10);
      // Characters that go on, and a view at a walk, are followed ten times a second (a cell every 80 ms).
      vi.advanceTimersByTime(100);
      const go = (cells: number): number => {
        const from = lod.counters.choices;
        const x = at.x;
        for (let i = 1; i <= 200; i++) {
          at = { ...at, x: x + (i * cells) / 200 };
          lod.setFoci([{ x: 80 - i / 4, y: 16, z: 16 }]);
          lod.update();
          vi.advanceTimersByTime(5);
        }
        return lod.counters.choices - from;
      };
      const walking = go(12.5);
      expect(walking).toBeGreaterThan(5);
      expect(walking).toBeLessThanOrEqual(11);
      // The last of the way is waited for, too.
      vi.advanceTimersByTime(100);
      lod.update();
      expect(lod.pending()).toBe(false);
      // A view that falls is followed every two cells, one that is put elsewhere at once.
      expect(go(56)).toBeGreaterThanOrEqual(25);
      vi.advanceTimersByTime(100);
      lod.update();
      const still = lod.counters.choices;
      at = { ...at, x: 200 };
      lod.update();
      expect(lod.counters.choices).toBe(still + 1);
      at = { ...at, x: 201 };
      lod.update();
      expect(lod.counters.choices).toBe(still + 1);
      expect(lod.pending()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('matches inDetailReach in nearOnly mode and includes extra foci in inLevel0Reach', () => {
    const seams = { setSelection: () => {}, nodeChanged: () => {} } as unknown as StreamSeams;
    const lod = new StreamLod(
      {
        grid,
        maxLevel: 2,
        seams,
        views: () => [{ at: { x: 16, y: 16, z: 16 }, ring: { ...DEFAULT_STREAM_RING, unloadRadius: 512, unloadHeight: 128 } }],
        ready: () => true,
        emit: () => {},
      },
      { radii: [64, 192], hysteresis: 16 },
    );
    // Limit is 64 + 16 + 32 = 112 cells around (16, 16, 16) for level-1 node boxes (64 cells wide).
    expect(lod.inLevel0Reach(0, 0, 0)).toBe(true);
    expect(lod.inLevel0Reach(4, 0, 0)).toBe(false);
    lod.setNearOnly(true);
    expect(lod.inDetailReach(0, 0, 0)).toBe(lod.inLevel0Reach(0, 0, 0));
    expect(lod.inDetailReach(4, 0, 0)).toBe(lod.inLevel0Reach(4, 0, 0));
    lod.setFoci([{ x: 400, y: 16, z: 16 }]);
    expect(lod.inLevel0Reach(12, 0, 0)).toBe(true);
    expect(lod.inDetailReach(12, 0, 0)).toBe(true);
  });

  it('chooses the levels round every view, and holds level 0 back only round the one that is fast', () => {
    const seams = { setSelection: (_sel: DrawnLevels, cb: () => void) => cb(), nodeChanged: () => {} } as unknown as StreamSeams;
    const ring = { ...DEFAULT_STREAM_RING, unloadRadius: 256, unloadHeight: 64 };
    const near = { x: 16, y: 16, z: 16 };
    const far = { x: 2064, y: 16, z: 16 };
    let views = [{ at: near, ring }];
    const lod = new StreamLod({ grid, maxLevel: 2, seams, views: () => views, ready: () => true, emit: () => {} }, { radii: [80, 144], hysteresis: 16 });
    /** The level drawn at each chunk of the row east of a place, a digit each. */
    const row = (at: Focus): string => Array.from({ length: 8 }, (_, i) => [0, 1, 2].find((l) => lod.drawn.drawn(l, ((at.x >> 5) + i) >> l, 0, 0)) ?? '-').join('');
    lod.update();
    expect([row(near), row(far)]).toEqual(['00001111', '--------']);
    views = [{ at: near, ring }, { at: far, ring }];
    lod.update();
    expect([row(near), row(far)]).toEqual(['00001111', '00001111']);
    // The second is fast: what is drawn round the first stays, and round it only the node under it, split before, does.
    lod.setDetail(true, false);
    lod.update();
    expect([row(near), row(far)]).toEqual(['00001111', '00111111']);
    expect([lod.detailRound(near), lod.detailRound(far)]).toEqual([true, false]);
    lod.setDetail(true, true);
    lod.update();
    expect(row(far)).toBe('00001111');
    // It leaves: nothing is drawn there any more.
    views = [{ at: near, ring }];
    lod.update();
    expect([row(near), row(far)]).toEqual(['00001111', '--------']);
  });
});
