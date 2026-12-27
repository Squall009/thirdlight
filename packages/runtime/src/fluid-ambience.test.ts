/**
 * Ambient water sound's pooling (fluid-ambience.ts; placed on a real world by tools/voxel-bench/fluid-physics.test.ts):
 * one emitter for each kind and liquid in a grid cell at the middle of what it pools, the nearest to the bound, only
 * where the liquid names a sound; the loops started and stopped as the chosen set changes, with handles of their own.
 */
import type { FallPoint, SurfaceSoundPoint } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { AudioMixer } from './audio-mixer';
import { AMBIENT_MAX_EMITTERS, AMBIENT_MIN_DROP_M, AMBIENT_POOL_M, FluidAmbience, poolAmbient } from './fluid-ambience';

const SOUNDS = (id: number) => (id === 5 ? { still: 'lap', flowing: 'stream', falling: 'fall' } : id === 6 ? { falling: 'lava-fall' } : undefined);
const fall = (at: [number, number, number], height: number, material = 5): FallPoint => ({ at, normal: [1, 0], width: 1, height, speed: 4, material });
const surface = (at: [number, number, number], kind: 'flowing' | 'shore', material = 5): SurfaceSoundPoint => ({ at, kind, material, speed: kind === 'flowing' ? 1 : 0 });

describe('ambient water sound', () => {
  it('pools a kind of a liquid by grid cell at the middle of what it pools; the nearest to the bound; only liquids naming a sound', () => {
    const falls = [fall([1, 4, 1], 3), fall([3, 4, 1], 3), fall([20, 4, 1], 0.5), fall([1, 4, 30], 3, 6), fall([1, 4, 60], 3, 7)];
    const surfaces = [surface([2, 0, 2], 'flowing'), surface([4, 0, 2], 'flowing'), surface([2, 0, 3], 'shore'), surface([2, 0, 4], 'shore', 6)];
    const e = poolAmbient([[0, 0, 0]], falls, surfaces, SOUNDS);
    // Nearest first (a tie in the order pooled: falls, then surfaces as found): the flowing pair, the shore, two water
    // falls in one cell (their middle), lava's fall (its own set); the lava's shore (no `still` in its set), a fall
    // under the least drop and a liquid naming no sound: none.
    expect(e.map((x) => [x.kind, x.assetId, x.at, x.count])).toEqual([
      ['flowing', 'stream', [3, 0, 2], 2],
      ['shore', 'lap', [2, 0, 3], 1],
      ['falling', 'fall', [2, 4, 1], 2],
      ['falling', 'lava-fall', [1, 4, 30], 1],
    ]);
    expect(AMBIENT_MIN_DROP_M).toBeGreaterThan(0.5);
    // Many pools: the nearest AMBIENT_MAX_EMITTERS, nearest first.
    const many = Array.from({ length: 20 }, (_, i) => surface([i * AMBIENT_POOL_M + 1, 0, 1], 'shore'));
    const near = poolAmbient([[0, 0, 0]], [], many, SOUNDS);
    expect(near.map((x) => x.at[0])).toEqual(Array.from({ length: AMBIENT_MAX_EMITTERS }, (_, i) => i * AMBIENT_POOL_M + 1));
  });

  it('starts a loop for each chosen emitter and stops those no longer chosen, with engine handles outside the scripts\' audio state', () => {
    const mixer = new AudioMixer(60, {}, () => 0);
    let listeners: number[][] = [[0, 0, 0]];
    let found: SurfaceSoundPoint[] = [surface([2, 0, 2], 'shore'), surface([12, 0, 2], 'flowing')];
    const a = new FluidAmbience({ listeners: () => listeners, fallsIn: () => [], surfacesIn: (box) => (box.minY === box.maxY && box.minY === 0 ? found : []), sounds: SOUNDS, anySound: true });
    const sweep = (): void => {
      for (let i = 0; i < 49; i++) a.step(mixer);
    };
    sweep();
    const first = mixer.take();
    expect(first.map((c) => [c.op, (c as { assetId?: string }).assetId, (c as { handle: number }).handle])).toEqual([
      ['play', 'lap', -1],
      ['play', 'stream', -2],
    ]);
    expect(mixer.state()).toBeNull();
    // The shore dries up: its loop stops, the stream's stays.
    found = [surface([12, 0, 2], 'flowing')];
    sweep();
    expect(mixer.take().map((c) => [c.op, (c as { handle: number }).handle])).toEqual([['stop', -1]]);
    // No listener: everything stops; a new run stops what plays.
    listeners = [];
    a.step(mixer);
    expect(mixer.take().map((c) => [c.op, (c as { handle: number }).handle])).toEqual([['stop', -2]]);
    listeners = [[0, 0, 0]];
    sweep();
    expect(a.emitters()).toHaveLength(1);
    mixer.take();
    a.reset();
    expect(mixer.take().map((c) => c.op)).toEqual(['stop']);
    // A script's first handle is still 1.
    expect(mixer.play('click')).toBe(1);
  });

  it('sounds round every player with a view of their own, what lies round two of them once', () => {
    const mixer = new AudioMixer(60, {}, () => 0);
    // The brook runs past both; the shore is by the second alone.
    const all = [surface([2, 0, 2], 'flowing'), surface([42, 0, 2], 'shore')];
    const inside = (b: { readonly minX: number; readonly maxX: number }, x: number): boolean => x >= b.minX * 0.5 && x < (b.maxX + 1) * 0.5;
    const a = new FluidAmbience({ listeners: () => [[0, 0, 0], [20, 0, 0]], fallsIn: () => [], surfacesIn: (box) => (box.minY === 0 ? all.filter((s) => inside(box, s.at[0])) : []), sounds: SOUNDS, anySound: true });
    for (let i = 0; i < 2 * 49; i++) a.step(mixer);
    expect(a.emitters().map((e) => [e.kind, e.at[0], e.count])).toEqual([
      ['flowing', 2, 1],
      ['shore', 42, 1],
    ]);
  });

  it('sweeps no cells when no liquid of the build names a sound, and a row a step when one does', () => {
    const mixer = new AudioMixer(60, {}, () => 0);
    const rows = { falls: 0, surfaces: 0 };
    const source = (anySound: boolean) => ({ listeners: () => [[0, 0, 0]], fallsIn: () => (rows.falls++, []), surfacesIn: () => (rows.surfaces++, []), sounds: SOUNDS, anySound });
    const silent = new FluidAmbience(source(false));
    for (let i = 0; i < 100; i++) silent.step(mixer);
    expect(rows).toEqual({ falls: 0, surfaces: 0 });
    expect(mixer.take()).toEqual([]);
    const audible = new FluidAmbience(source(true));
    for (let i = 0; i < 100; i++) audible.step(mixer);
    expect(rows).toEqual({ falls: 100, surfaces: 100 });
  });
});
