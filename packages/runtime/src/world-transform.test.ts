import { describe, expect, it } from 'vitest';
import type { TransformState } from './types';
import { WorldPlace, worldTransformOf } from './world-transform';

const at = (x: number, y: number, z: number): TransformState => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }) as unknown as TransformState;

describe('a world place asked at every step', () => {
  it('answers with the very same object while nothing of its chain moves, and as asked anew when anything does', () => {
    const curr = new Map<string, TransformState>([['yard', at(10, 0, 0)], ['cart', at(1, 0, 0)], ['wheel', at(0, 2, 0)]]);
    const parents = new Map<string, string | null>([['yard', null], ['cart', 'yard'], ['wheel', 'cart']]);
    const parentOf = (id: string): string | null | undefined => parents.get(id);
    const place = new WorldPlace('wheel');
    const now = () => place.now(curr, parentOf);
    const anew = () => worldTransformOf('wheel', curr, parentOf);
    let last = now();
    expect(last?.position).toEqual([11, 2, 0]);
    expect(now()).toBe(last);
    // The steps' transforms are written over in place, and copied from one map to the other.
    const changes: [string, () => void][] = [
      ['itself', () => void ((curr.get('wheel')!.position as number[])[1] = 3)],
      ['its parent turned', () => void curr.set('cart', { position: [1, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1] } as unknown as TransformState)],
      ['the topmost scaled', () => void ((curr.get('yard')!.scale as number[])[2] = 2)],
      ['another parent', () => void parents.set('wheel', 'yard')],
      ['none', () => void parents.set('wheel', null)],
      ['one that is not loaded', () => void parents.set('wheel', 'barn')],
    ];
    for (const [what, change] of changes) {
      change();
      const next = now();
      expect(next, what).toEqual(anew());
      if (what !== 'one that is not loaded') expect(next, what).not.toBe(last);
      expect(now(), what).toBe(next);
      last = next;
    }
    // The parent that was not loaded comes.
    curr.set('barn', at(100, 0, 0));
    parents.set('barn', null);
    expect(now()?.position).toEqual([100, 3, 0]);
    // Out of the game it is nowhere, and back it is where it is.
    const own = curr.get('wheel')!;
    curr.delete('wheel');
    expect(now()).toBeUndefined();
    curr.set('wheel', own);
    expect(now()).toEqual(anew());
  });
});
