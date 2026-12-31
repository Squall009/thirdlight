/**
 * The passes all effects share (no GPU: a stub renderer records them, three's
 * node builder writes their WGSL): which systems they run, what they are told
 * of each, and that nobody is stepped who has no particles. That they move a
 * particle as a system's own passes do needs a graphics card.
 */
import type * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { compileEffect } from '@thirdlight/effects';
import { EFFECT_GRAPH_KIND } from '@thirdlight/project-model';

import { fx, stubRenderer, type Block } from './effects-fixture';
import { longestLife } from './effects-gpu';
import { GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';
import { jointChains } from './effects-gpu-joint';
import type { EffectDefLike } from './effects-player';
import { computeProgram } from './test-wgsl';

const system = (def: EffectDefLike) => compileEffect(def, {}).systems[0]!;
const nothing = (): null => null;
type Pass = { name: string; count: number };

/** An effect whose size is what `from` gives, twice. */
function sized(from: { type: string; data?: Record<string, unknown> }): EffectDefLike {
  const def = fx('sized', { spawn: [{ type: 'spawn.burst', data: { count: 4 } }], initialize: [{ type: 'init.size', data: { min: 1, max: 1 } }] });
  const graph = def.systems[0]!.graph as unknown as { nodes: { id: string; type: string; position: number[]; data?: unknown }[]; edges: unknown[] };
  const size = graph.nodes.find((n) => n.type === 'init.size')!.id;
  graph.nodes.push({ id: 'from', ...from, position: [0, 0] }, { id: 'two', type: 'value.float', position: [0, 0], data: { value: 2 } }, { id: 'times', type: 'math.multiply', position: [0, 0] });
  graph.edges.push(
    { id: 'w1', from: { node: 'from', port: 'value' }, to: { node: 'times', port: 'a' } },
    { id: 'w2', from: { node: 'two', port: 'value' }, to: { node: 'times', port: 'b' } },
    { id: 'w3', from: { node: 'times', port: 'out' }, to: { node: size, port: 'max' } },
  );
  return { ...def, parameters: [{ key: 'big', name: 'Big', type: 'float', default: 3 }] } as unknown as EffectDefLike;
}

/** What each frame computes: `plays` effects, each step's passes. */
function playing(defs: readonly EffectDefLike[]): { step(): Pass[][]; batches: GpuEffectBatches; plays: GpuEffectExecutor[]; r: THREE.WebGPURenderer } {
  const { r, computes } = stubRenderer();
  const batches = new GpuEffectBatches(null, false, false, true);
  const plays = defs.map((def) => new GpuEffectExecutor(def, { capacityLimit: 1000, sortedSystems: new Set(), batches }));
  const step = (): Pass[][] => {
    computes.length = 0;
    for (const p of plays) p.step(r, 1 / 60, {});
    batches.flushStep(r);
    return computes.map((c) => c.node as Pass[]);
  };
  return { step, batches, plays, r };
}

const burst = (id: string, count: number, life: number, update: Block[] = []): EffectDefLike =>
  fx(id, { spawn: [{ type: 'spawn.burst', data: { count } }], initialize: [{ type: 'init.lifetime', data: { min: life / 2, max: life } }], update, output: [{ type: 'output.billboard' }] });

describe('the passes all effects share', () => {
  it('move every effect there is in one pass and give birth in another, and bind no more than any WebGPU device can (8)', () => {
    const p = playing([burst('sparks', 40, 1, [{ type: 'update.gravity' }]), burst('smoke', 200, 2, [{ type: 'update.turbulence' }, { type: 'update.size.curve' }]), burst('dust', 3, 1)]);
    const names = p.step().map((passes) => passes.map((q) => q.name));
    expect(names).toEqual([['tl-effects-move', 'tl-effects-birth']]);
    // (Nobody is born in the second.)
    const second = p.step();
    expect(second.map((passes) => passes.map((q) => q.name))).toEqual([['tl-effects-move']]);
    for (const pass of p.plays[0]!.passes()) expect((computeProgram(pass).wgsl.match(/var<storage/g) ?? []).length).toBeLessThanOrEqual(8);
    // Each of them can be run by these two alone.
    expect(new Set(p.plays.flatMap((q) => q.passes())).size).toBe(2);
    for (const q of p.plays) q.dispose(p.r);
  });

  it('take the systems whose blocks need no more than numbers; the others keep passes of their own', () => {
    expect(jointChains(system(burst('a', 1, 1, [{ type: 'update.wind' }, { type: 'update.kill.box' }])), nothing)).not.toBeNull();
    for (const type of ['update.flock', 'update.flee', 'update.cruise', 'update.collide.depth']) expect(jointChains(system(burst('a', 1, 1, [{ type }])), nothing), type).toBeNull();
    const p = playing([burst('sparks', 40, 1), burst('birds', 10, 1, [{ type: 'update.flock' }])]);
    const passes = p.step()[0]!;
    // Its flock's two, its update and its births, beside the two all others share.
    expect(passes.map((q) => q.name as string).sort()).toEqual(['tl-effects-birth', 'tl-effects-flock-add', 'tl-effects-flock-clear', 'tl-effects-move', 'tl-effects-own-birth', 'tl-effects-own-move']);
    for (const q of p.plays) q.dispose(p.r);
  });

  it('know every block there is, or it is one of those that need more', () => {
    const more = ['update.flock', 'update.flee', 'update.cruise', 'update.collide.depth', 'init.position.mesh'];
    const blocks = EFFECT_GRAPH_KIND.nodes.map((n) => n.type).filter((t) => /^(init|update)\./.test(t));
    expect(blocks.length).toBeGreaterThan(30);
    for (const type of blocks) {
      const def = fx('one', type.startsWith('init.') ? { initialize: [{ type }] } : { update: [{ type }] });
      expect(jointChains(system(def), nothing) === null, type).toBe(more.includes(type));
    }
  });

  it('are given what a play\'s parameters come to as numbers; what differs from particle to particle keeps the system out', () => {
    const byParameter = system(sized({ type: 'value.parameter', data: { key: 'big' } }));
    const initOf = (big: number): number[] => jointChains(byParameter, (k) => (k === 'big' ? [big] : null))!.init;
    // One block: its code, how far on the next is, the least and the largest size.
    expect(initOf(3).slice(-2)).toEqual([1, 6]);
    expect(initOf(0.1).slice(-1)).toEqual([Math.fround(Math.fround(0.1) * 2)]);
    expect(jointChains(system(sized({ type: 'value.random' })), nothing)).toBeNull();
  });

  it('leave out who has no particles: a burst that is over costs nothing more', () => {
    const p = playing([burst('sparks', 10, 0.2), burst('smoke', 10, 1)]);
    const [sparks, smoke] = p.plays;
    const systemOf = (q: GpuEffectExecutor) => (q as unknown as { batch: { systems: { mayLive(slot: number): boolean }[] } }).batch.systems[0]!;
    p.step();
    expect([systemOf(sparks!).mayLive(0), systemOf(smoke!).mayLive(0)]).toEqual([true, true]);
    for (let k = 0; k < 40; k++) p.step();
    expect([systemOf(sparks!).mayLive(0), systemOf(smoke!).mayLive(0)]).toEqual([false, true]);
    expect(p.step()).toHaveLength(1);
    for (let k = 0; k < 60; k++) p.step();
    expect(p.step()).toEqual([]);
    // Started again, it is cleared and born anew.
    sparks!.restart();
    expect(p.step().map((passes) => passes.map((q) => q.name))).toEqual([['tl-effects-move', 'tl-effects-birth']]);
    for (const q of p.plays) q.dispose(p.r);
  });

  it('take a particle to live as long as its blocks can make it, a second without one, and for ever when that is not known', () => {
    expect(longestLife(system(burst('a', 1, 3)), nothing)).toBe(3);
    expect(longestLife(system(fx('b', {})), nothing)).toBe(1);
    expect(longestLife(system(fx('c', { initialize: [{ type: 'init.lifetime', data: { min: 5, max: 2 } }] })), nothing)).toBe(5);
  });
});
