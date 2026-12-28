/**
 * Where the far field's work goes first under the near field: the near field draws over the nodes wholly inside its
 * load cylinder, so they come last, but those a node with water stands in for come with the rest: past its detail
 * ring the near field draws ground alone, and the far water over it is what the eye sees.
 */
import { describe, expect, it, vi } from 'vitest';
import { chunkGrid } from './coords';
import { DISTANCE_BRICK_OUTSIDE } from './distance-brick-format';
import { FAR_LIQUID_LEVELS, FarField, type FarNodeSource } from './far-field';
import { FarNodeIndex } from './far-tree';
import { WORLD_RULES } from './rule-registry';
import { mipNodeKey, type MipNode } from './voxel-mips';
import type { WorkerPool } from './worker-pool';

const grid = chunkGrid(32);

/** Two coarse nodes side by side along x (128 m each), all their children under them. */
function index(): FarNodeIndex {
  const idx = new FarNodeIndex(grid, 2, 3);
  for (const nx of [0, 1]) idx.add({ level: 3, nx, ny: 0, nz: 0 }, 1000);
  for (let nx = 0; nx < 4; nx++) for (let ny = 0; ny < 2; ny++) for (let nz = 0; nz < 2; nz++) idx.add({ level: 2, nx, ny, nz }, 1000);
  return idx;
}

/** The children in the order they are made, the eye over the east node, with water in the nodes `wet` says. */
async function order(wet: (n: MipNode) => boolean, near: { radius: number; height: number; drawn: () => boolean } | null): Promise<MipNode[]> {
  const kept = index();
  const source: FarNodeSource = {
    grid,
    minLevel: 2,
    maxLevel: 3,
    index: () => Promise.resolve(kept),
    liquid: () => true,
    // Every node holds something, its channel as well.
    read: (level, nodes) => Promise.resolve(nodes.map((c) => ({ ...c, kind: 'uniform' as const, value: level >= FAR_LIQUID_LEVELS ? 2 : 1 }))),
    invalidate: () => undefined,
    memoryBytes: () => 0,
  };
  const made: MipNode[] = [];
  const pool = {
    submit: (job: { readonly input: { readonly level: number; readonly node: readonly [number, number, number] } }) => {
      const [nx, ny, nz] = job.input.node;
      const n = { level: job.input.level, nx, ny, nz };
      made.push(n);
      const bricks = { side: 4, bricks: new Int32Array(64).fill(DISTANCE_BRICK_OUTSIDE), samples: new Uint8Array(0), looks: new Uint16Array(0), blocks: new Uint8Array(0), bounds: new Uint8Array(0) };
      return Promise.resolve({ status: 'done', output: { ...bricks, ...(wet(n) ? { liquid: Uint16Array.of(0, 0, 32, 32, 8, 5, 0x0404, 0x0404) } : {}) }, workerUs: 0, queueMs: 0, runMs: 0 });
    },
    cancel: () => true,
    size: 2,
    backgroundRoom: () => 1,
    onClose: () => undefined,
  } as unknown as WorkerPool;
  let ids = 0;
  const far = new FarField({ source, errorPixels: 1e6, pixelsPerRadian: 300, draw: 'bricks' }, { grid, pool, jobId: () => ++ids, rules: WORLD_RULES });
  far.setEyes([{ at: [400, 64, 128], near }]);
  far.update();
  await far.settle();
  expect(made.map(mipNodeKey).sort(), 'the two coarse nodes alone').toEqual(['3:0,0,0', '3:1,0,0']);
  made.length = 0;
  far.setView({ errorPixels: 1 });
  await far.settle();
  expect(far.metrics().problem).toBeNull();
  far.close();
  return made;
}

const west = (n: MipNode): boolean => n.nx >> (3 - n.level) === 0;
const everywhere = { radius: 4000, height: 4000, drawn: () => true };

describe("the far field's work under the near field", () => {
  it('makes first the nodes water stands in for, though dry ones lie nearer the eye', async () => {
    const made = await order(west, everywhere);
    expect(made.length).toBe(16);
    expect(made.map(west)).toEqual(Array.from({ length: 16 }, (_, i) => i < 8));
  });

  it('goes by the error on screen among nodes alike: all dry under the near field, or none of them under it', async () => {
    for (const made of [await order(() => false, everywhere), await order(west, null)]) {
      expect(made.length).toBe(16);
      expect(west(made[0]!), 'the nearest first').toBe(false);
    }
  });
});

describe('the order of the far field\'s work', () => {
  it('is made again a few times a second while nodes come in, not for each that lands', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    try {
      // A floor of 16 × 16 coarse nodes, each with its eight children.
      const kept = new FarNodeIndex(grid, 2, 3);
      for (let nx = 0; nx < 16; nx++) for (let nz = 0; nz < 16; nz++) kept.add({ level: 3, nx, ny: 0, nz }, 1000);
      for (let nx = 0; nx < 32; nx++) for (let ny = 0; ny < 2; ny++) for (let nz = 0; nz < 32; nz++) kept.add({ level: 2, nx, ny, nz }, 1000);
      const source: FarNodeSource = {
        grid,
        minLevel: 2,
        maxLevel: 3,
        index: () => Promise.resolve(kept),
        read: (_level, nodes) => Promise.resolve(nodes.map((c) => ({ ...c, kind: 'uniform' as const, value: 1 }))),
        invalidate: () => undefined,
        memoryBytes: () => 0,
      };
      const answers: (() => void)[] = [];
      const pool = {
        submit: () => {
          const bricks = { side: 4, bricks: new Int32Array(64).fill(DISTANCE_BRICK_OUTSIDE), samples: new Uint8Array(0), looks: new Uint16Array(0), blocks: new Uint8Array(0), bounds: new Uint8Array(0) };
          return new Promise((done) => answers.push(() => done({ status: 'done', output: bricks, workerUs: 0, queueMs: 0, runMs: 0 })));
        },
        cancel: () => true,
        size: 2,
        backgroundRoom: () => 1,
        onClose: () => undefined,
      } as unknown as WorkerPool;
      let ids = 0;
      const far = new FarField({ source, errorPixels: 1, pixelsPerRadian: 300, draw: 'bricks' }, { grid, pool, jobId: () => ++ids, rules: WORLD_RULES });
      far.setEyes([{ at: [512, 64, 512], near: null }]);
      far.update();
      let ms = 0;
      for (; ms < 4000; ms += 5) {
        await vi.advanceTimersByTimeAsync(5);
        answers.shift()?.();
        far.update();
      }
      expect(far.counters.meshes).toBeGreaterThan(400);
      expect(far.metrics().drawn).toBeGreaterThan(100);
      // Four a second, and one at each selection.
      expect(far.counters.orders).toBeLessThanOrEqual(1 + ms / 250 + far.counters.selections);
      far.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
