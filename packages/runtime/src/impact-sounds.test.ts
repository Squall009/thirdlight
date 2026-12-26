/**
 * The knocks of physics bodies as sounds: each plays its body's own, where it
 * hit, as loud as it was hard; of a pile that comes down only what is heard
 * loudest, a few times a second, and nothing out of earshot.
 */
import { describe, expect, it } from 'vitest';

import { ImpactSounds } from './impact-sounds';
import type { AudioPlayOptions, ImpactEventRecord } from './types-behavior';

const HZ = 60;
const knock = (entity: string, speed: number, point: [number, number, number] = [0, 0, 0]): ImpactEventRecord => ({ type: 'impact', entity, other: 'floor', speed, point, normal: [0, 1, 0], stepIndex: 0 });

function sounds(listeners: readonly (readonly number[])[] = [[0, 0, 0]]): { played: { assetId: string; options: AudioPlayOptions }[]; play(step: number, ...list: ImpactEventRecord[]): number; of: ImpactSounds } {
  const played: { assetId: string; options: AudioPlayOptions }[] = [];
  const of = new ImpactSounds({
    hz: HZ,
    soundOf: (id) => (id.startsWith('crate') ? { assetId: 'wood', volume: 0.8, fullSpeed: 8, range: 30 } : id.startsWith('pot') ? { assetId: 'clay', volume: 1, fullSpeed: 4, range: 10 } : null),
    listeners: () => listeners,
    play: (assetId, options) => void played.push({ assetId, options }),
  });
  return {
    played,
    of,
    play(step, ...list) {
      const before = played.length;
      of.play(step, list);
      return played.length - before;
    },
  };
}

describe('impact sounds', () => {
  it('are played where the body hit, louder the harder it was, up to its volume', () => {
    const s = sounds();
    s.play(0, knock('crate-1', 4, [1, 0, 0]));
    s.play(60, knock('crate-1', 50, [1, 0, 0]));
    expect(s.played).toEqual([
      { assetId: 'wood', options: { volume: 0.4, position: [1, 0, 0], maxDistance: 30 } },
      { assetId: 'wood', options: { volume: 0.8, position: [1, 0, 0], maxDistance: 30 } },
    ]);
    // What a body ran into makes no sound of its own.
    expect(s.play(120, knock('floor', 9))).toBe(0);
  });

  it('are one a sound and step, the one heard loudest', () => {
    const s = sounds([[10, 0, 0]]);
    // The harder one is farther off: at the listener the nearer one is louder.
    expect(s.play(0, knock('crate-1', 8, [-18, 0, 0]), knock('crate-2', 5, [9, 0, 0]), knock('pot-1', 4, [9, 0, 0]))).toBe(2);
    expect(s.played.map((p) => [p.assetId, p.options.position])).toEqual([['wood', [9, 0, 0]], ['clay', [9, 0, 0]]]);
  });

  it('are heard from the nearest of several pictures', () => {
    const s = sounds([[100, 0, 0], [0, 0, 0]]);
    // Far from the first, near the second; the other way round it is out of earshot of both.
    expect(s.play(0, knock('pot-1', 4, [2, 0, 0]))).toBe(1);
    expect(s.play(60, knock('pot-1', 4, [50, 0, 0]))).toBe(0);
  });

  it('leave one time to be heard, unless the next drowns it', () => {
    const s = sounds();
    const starts: number[] = [];
    for (let step = 0; step < HZ; step += 1) if (s.play(step, knock('crate-1', 3)) > 0) starts.push(step);
    // A crate that rattles for a second: 15 thuds, not 60.
    expect(starts).toHaveLength(15);
    expect(s.play(HZ + 1, knock('crate-1', 3))).toBe(1);
    expect(s.play(HZ + 2, knock('crate-2', 4))).toBe(0);
    expect(s.play(HZ + 2, knock('crate-2', 6))).toBe(1);
    // A run that starts over owes nothing to the one before.
    s.of.reset();
    expect(s.play(HZ + 2, knock('crate-1', 3))).toBe(1);
  });

  it('are not started out of earshot, and all heard while there is no view', () => {
    const far = sounds([[100, 0, 0]]);
    expect(far.play(0, knock('crate-1', 8), knock('pot-1', 8, [89, 0, 0]))).toBe(0);
    expect(far.play(1, knock('pot-1', 8, [91, 0, 0]))).toBe(1);
    expect(sounds([]).play(0, knock('crate-1', 8, [500, 0, 0]))).toBe(1);
  });
});
