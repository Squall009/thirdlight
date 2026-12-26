/**
 * A flock on the WebGPU executor (no GPU: a stub renderer records the
 * passes, three's own node builder writes their WGSL): what a step
 * dispatches, over how much of the batch, and what each pass binds; and how
 * the turbulence it flies in is written. That it moves as the reference does
 * needs a GPU.
 */
import { describe, expect, it } from 'vitest';
import type * as THREE from 'three/webgpu';

import { flockCells, Rng } from '@thirdlight/effects';

import { GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';
import type { EffectDefLike } from './effects-player';
import { permutationTable } from './effects-tsl';
import { computeProgram, computeWgsl, wgslRenderer } from './test-wgsl';

type Pass = { count: number };
const COUNT = 100;

function flockEffect(update: { type: string; data?: Record<string, unknown> }[]): EffectDefLike {
  const chains: Record<string, { type: string; data?: Record<string, unknown> }[]> = { spawn: [{ type: 'spawn.burst', data: { count: COUNT } }], initialize: [{ type: 'init.lifetime', data: { hold: true } }], update, output: [{ type: 'output.billboard' }] };
  const nodes = Object.keys(chains).map((id) => ({ id, type: id, position: [0, 0], data: undefined as Record<string, unknown> | undefined }));
  const edges: unknown[] = [];
  for (const [context, blocks] of Object.entries(chains)) {
    let from = context;
    blocks.forEach((b, i) => {
      const id = `${context}-${i}`;
      nodes.push({ id, type: b.type, position: [0, 0], data: b.data });
      edges.push({ id: `e${edges.length}`, from: { node: from, port: 'then' }, to: { node: id, port: 'in' } });
      from = id;
    });
  }
  return { effectId: 'flock', name: 'Flock', duration: 1, loop: true, seed: 1, bounds: { center: [0, 0, 0], size: [10, 10, 10] }, systems: [{ systemId: 's', name: 'S', maxParticles: COUNT, space: 'world', graph: { nodes, edges } }] } as unknown as EffectDefLike;
}
const BIRDS = flockEffect([{ type: 'update.turbulence' }, { type: 'update.flock' }, { type: 'update.contain' }, { type: 'update.flee' }, { type: 'update.cruise' }]);
const LOOSE = flockEffect([{ type: 'update.turbulence' }]);

/** Each frame's passes, as `plays` plays of `def` step together in one batch. */
function step(def: EffectDefLike, plays: number): Pass[] {
  const passes: Pass[][] = [];
  const r = { compute: (node: Pass[]) => void passes.push(node) } as unknown as THREE.WebGPURenderer;
  const batches = new GpuEffectBatches();
  const all = Array.from({ length: plays }, () => new GpuEffectExecutor(def, { capacityLimit: 1000, sortedSystems: new Set(), batches }));
  for (const p of all) p.step(r, 1 / 60, { movers: [{ position: [0, 0, 0], radius: 1 }] });
  batches.flushStep(r);
  for (const p of all) p.dispose(r);
  expect(passes).toHaveLength(1);
  return passes[0]!;
}

describe('a flock\'s GPU passes', () => {
  it('clear the cells and add up the particles ahead of the update, over the plays there are; without the block there are none', () => {
    const cells = flockCells(COUNT);
    expect(step(BIRDS, 1).map((p) => p.count)).toEqual([cells, COUNT, COUNT, COUNT]);
    expect(step(BIRDS, 3).map((p) => p.count)).toEqual([3 * cells, 3 * COUNT, 3 * COUNT, 3 * COUNT]);
    expect(step(LOOSE, 3).map((p) => p.count)).toEqual([3 * COUNT, 3 * COUNT]);
  });

  it('bind no more storage buffers than every WebGPU device has (8), and only the adding is atomic', () => {
    const [clear, add, update, spawn] = step(BIRDS, 1).map((p) => computeWgsl(p));
    for (const wgsl of [clear!, add!, update!, spawn!]) expect((wgsl.match(/var<storage/g) ?? []).length).toBeLessThanOrEqual(8);
    expect(add).toMatch(/atomicAdd/);
    expect(clear).not.toMatch(/atomic/);
    // The update pushes the dead back on the free list, whose count is atomic; the cells it reads are plain numbers.
    expect(update!.match(/array< *atomic<i32>/g) ?? []).toHaveLength(1);
    expect(update).toMatch(/nearCell/);
    expect(update).toMatch(/mover/);
  });
});

describe('turbulence on the GPU', () => {
  it('writes its noise once in every program, a visit of it for each octave of each potential, over the effect\'s own table', () => {
    const windy = (seed: number): EffectDefLike => ({ ...flockEffect([{ type: 'update.turbulence', data: { octaves: 3 } }, { type: 'update.turbulence' }]), seed });
    const renderer = wgslRenderer();
    // Two effects of one game: the second program must not take over the first one's function, which reads another table.
    for (const seed of [1, 2]) {
      const { wgsl, buffers } = computeProgram(step(windy(seed), 1)[0], renderer);
      expect(wgsl.match(/fn tlNoiseSlope ?\(/g)).toHaveLength(1);
      expect(wgsl.match(/[=+(] ?tlNoiseSlope\(/g)).toHaveLength(3 * (3 + 1));
      const table = /fn tlNoiseSlope[^}]*?(\w+)\.value\[/.exec(wgsl)![1]!;
      expect(Array.from(buffers[table]!)).toEqual(Array.from(permutationTable(seed, (s) => { const rng = new Rng(s); return () => rng.next(); })));
    }
  });
});
