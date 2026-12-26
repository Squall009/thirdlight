/** Where players who come stand: beside the others, also where the ground comes later than they do. */
import { describe, expect, it } from 'vitest';
import { PlayerArrivals } from './player-arrival';
import type { PlayersHost } from './runtime-players';

/** Flat ground at height 0 (once `ground` says so), with a wall at x > `wall`. */
function world(wall = Infinity) {
  const at = new Map<string, { position: number[]; rotation: number[] }>([
    ['one', { position: [0, 0.9, 0], rotation: [0, 0, 0, 1] }],
    ['two', { position: [5, 0.9, 5], rotation: [0, 0, 0, 1] }],
  ]);
  const w = { ground: true, placed: [] as string[] };
  const host = {
    controllers: { portId: (id: string) => id },
    physics3d: {
      characterSweep: (from: { x: number }, delta: { x: number }) => (from.x + delta.x > wall ? 0.5 : 1),
      raycast: (from: { y: number }) => (w.ground ? { distance: from.y } : null),
      characterClearance: () => ({ reason: 'free' }),
    },
    transform: (id: string) => at.get(id),
    document: () => undefined,
    going: () => null,
    grounded: () => w.ground,
    place: (id: string, position: readonly number[]) => {
      w.placed.push(id);
      at.get(id)!.position = [...position];
    },
  } as unknown as PlayersHost;
  return { w, at, arrivals: new PlayerArrivals(host), x: (id: string) => Math.round(at.get(id)!.position[0]! * 100) / 100 };
}

describe('where players who come stand', () => {
  it('to one side of the one they come to, the next on the other, never in a wall', () => {
    const open = world();
    const [right, left] = [open.arrivals.beside('one', 0)!, open.arrivals.beside('one', 1)!];
    expect(right[0]).toBeGreaterThan(0.6);
    expect(left[0]).toBeCloseTo(-right[0], 5);
    expect(world(0.3).arrivals.beside('one', 0)![0]).toBeCloseTo(left[0], 5);
    expect(open.arrivals.beside('gone', 0)).toBeNull();
  });

  it('in the one place while the ground is still to come, and beside the other once it has', () => {
    const { w, at, arrivals, x } = world();
    w.ground = false;
    const place = arrivals.beside('one', 0)!;
    expect(place).toEqual([0, 0.9, 0]);
    at.get('two')!.position = [...place];
    arrivals.came('two', place, 0);
    arrivals.settle();
    expect([x('two'), w.placed]).toEqual([0, []]);
    w.ground = true;
    arrivals.settle();
    expect(x('two')).toBeGreaterThan(0.6);
    arrivals.settle();
    expect(w.placed).toEqual(['two']);
  });

  it('who went away meanwhile is left alone, and so is who a new run forgot', () => {
    for (const change of [(k: ReturnType<typeof world>) => void (k.at.get('two')!.position = [3, 0.9, 0]), (k: ReturnType<typeof world>) => void k.at.delete('two'), (k: ReturnType<typeof world>) => k.arrivals.forget()]) {
      const k = world();
      k.w.ground = false;
      k.at.get('two')!.position = [0, 0.9, 0];
      k.arrivals.came('two', [0, 0.9, 0], 0);
      change(k);
      k.w.ground = true;
      k.arrivals.settle();
      expect(k.w.placed).toEqual([]);
    }
  });
});
