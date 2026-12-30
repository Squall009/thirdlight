import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRS_WINDOW_MS, DynamicResolution } from './dynamic-resolution';
import { createGpuTiming } from './gpu-timing';

/** three's own query pool: what a resolve answers is its contract, not this test's. */
interface QueryPool {
  readonly queryOffsets: ReadonlyMap<string, number>;
  readonly timestamps: ReadonlyMap<string, number>;
  allocateQueriesForContext(uid: string): number;
  resolveQueriesAsync(): Promise<number>;
}
type QueryPoolClass = new (device: unknown, type: string, maxQueries: number) => QueryPool;
const Pool = Object.values(import.meta.glob('../../../node_modules/three/src/renderers/webgpu/utils/WebGPUTimestampQueryPool.js', { eager: true, import: 'default' }))[0] as QueryPoolClass;

/** A renderer whose passes take the time the test says, over three's pool and a device that answers when it is let. */
function rig() {
  vi.stubGlobal('GPUBufferUsage', { QUERY_RESOLVE: 1, COPY_SRC: 2, COPY_DST: 4, MAP_READ: 8 });
  vi.stubGlobal('GPUMapMode', { READ: 1 });
  const ticks: bigint[] = [];
  let mapped: BigUint64Array = new BigUint64Array(0);
  let release: (() => void)[] = [];
  const buffer = {
    mapState: 'unmapped',
    mapAsync: () => new Promise<void>((done) => release.push(done)),
    getMappedRange: () => mapped.buffer,
    unmap: () => undefined,
    destroy: () => undefined,
  };
  const device = {
    createQuerySet: () => ({ destroy: () => undefined }),
    createBuffer: () => buffer,
    createCommandEncoder: () => ({
      resolveQuerySet: (_set: unknown, _first: number, count: number) => (mapped = BigUint64Array.from(ticks.slice(0, count))),
      copyBufferToBuffer: () => undefined,
      finish: () => ({}),
    }),
    queue: { submit: () => undefined },
  };
  const pool = new Pool(device, 'render', 64);
  let frame = 0;
  return {
    pool,
    renderer: { backend: { trackTimestamp: true, timestampQueryPool: { render: pool as object } }, resolveTimestampsAsync: (type?: string) => (type === 'render' ? pool.resolveQueriesAsync() : Promise.resolve(0)) },
    /** One frame of passes, in ms each. */
    draw(...passes: number[]) {
      frame += 1;
      passes.forEach((ms, i) => {
        const at = pool.allocateQueriesForContext(`r:${i}:${i}:f${frame}`);
        ticks[at] = 1_000n;
        ticks[at + 1] = 1_000n + BigInt(Math.round(ms * 1e6));
      });
    },
    /** The resolve under way comes back. */
    async answer() {
      await new Promise((r) => setTimeout(r, 0));
      const now = release;
      release = [];
      for (const done of now) done();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe('GPU timing', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads a frame that sums its passes', async () => {
    const r = rig();
    const timing = createGpuTiming();
    r.draw(3, 4);
    timing.afterFrame(r.renderer);
    await r.answer();
    expect(timing.lastPasses()?.renderMs).toBeCloseTo(7, 6);
    expect(timing.recent()).toBeCloseTo(7, 6);
  });

  it('reads the same time per frame when one resolve covers several frames', async () => {
    const r = rig();
    const timing = createGpuTiming();
    r.draw(30);
    timing.afterFrame(r.renderer);
    // The GPU is behind: five more frames are drawn before the first resolve is back.
    for (let i = 0; i < 5; i++) {
      r.draw(20, 10);
      timing.afterFrame(r.renderer);
    }
    await r.answer();
    r.draw(20, 10);
    timing.afterFrame(r.renderer);
    await r.answer();
    expect(timing.lastPasses()?.renderMs).toBeCloseTo(30, 6);
    expect(timing.recent()).toBeCloseTo(30, 6);
    const taken = timing.take()!;
    expect(taken.frames).toBe(7);
    expect(taken.ms).toBeCloseTo(210, 6);
    expect(taken.worst).toBeCloseTo(30, 6);
  });

  it('has three note the passes that follow a resolve in a Map of their own, and forgets none of them while that is on its way', async () => {
    const r = rig();
    const timing = createGpuTiming();
    r.draw(3);
    const first = r.pool.queryOffsets;
    timing.afterFrame(r.renderer);
    expect(r.pool.queryOffsets).not.toBe(first);
    r.draw(5);
    timing.afterFrame(r.renderer);
    expect([...r.pool.queryOffsets.keys()]).toEqual(['r:0:0:f2']);
    await r.answer();
    expect(r.pool.timestamps.get('r:0:0:f1')).toBeCloseTo(3, 6);
    const known = r.pool.timestamps;
    timing.afterFrame(r.renderer);
    expect(r.pool.timestamps).not.toBe(known);
    expect(r.pool.timestamps.get('r:0:0:f1')).toBeCloseTo(3, 6);
    await r.answer();
    expect([...r.pool.timestamps.keys()]).toEqual(['r:0:0:f2']);
    expect(timing.lastPasses()?.renderMs).toBeCloseTo(5, 6);
  });

  it('lets dynamic resolution step down on a GPU that falls behind', async () => {
    const r = rig();
    const timing = createGpuTiming();
    const drs = new DynamicResolution(0.5, 1);
    let now = 0;
    for (let i = 0; i < 24; i++) {
      r.draw(45);
      timing.afterFrame(r.renderer);
      // A resolve comes back every fourth frame.
      if (i % 4 === 3) await r.answer();
      now += DRS_WINDOW_MS / 4;
      drs.frame({ now, gpuMs: timing.recent(), measuresGpu: timing.measuring(), intervalMs: 50, cpuMs: 10, budgetMs: 1000 / 30 });
    }
    expect(drs.current()).toBeLessThan(1);
  });
});
