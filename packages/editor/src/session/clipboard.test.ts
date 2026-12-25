/** Where copies go: never exactly on an object like it, in step with one another, whatever they stand under. */
import type { PastedObject } from '@thirdlight/commands';
import { describe, expect, it } from 'vitest';

import { COPY_STEP_M, copyAction, footOf, freeOffset, namedForPaste, standing, standingOf, type Placed } from './clipboard';
import type { ProjectedEntity } from './projection';

const UPRIGHT = [0, 0, 0, 1];
/** A quarter turn about +y: +x becomes -z. */
const QUARTER = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

function object(id: string, position: number[], more: { parentId?: string; kind?: ProjectedEntity['kind']; rotation?: number[]; scale?: number[] } = {}): ProjectedEntity {
  const { parentId = null, kind = 'box', rotation = UPRIGHT, scale = [1, 1, 1] } = more;
  return { id, name: id, parentId, kind, position, rotation, scale, components: kind === 'folder' ? { folder: {} } : { transform: { position, rotation, scale } } } as unknown as ProjectedEntity;
}
const box = (x: number, y = 0, z = 0): Placed => ({ kind: 'box', at: [x, y, z] });

describe('where an object stands in the world', () => {
  it('is its place through every object above it, a folder changing nothing', () => {
    const at = standing([
      object('table', [10, 0, 5], { rotation: QUARTER, scale: [2, 2, 2] }),
      object('things', [0, 0, 0], { kind: 'folder', parentId: 'table' }),
      object('cup', [1, 0.5, 0], { parentId: 'things' }),
      object('spoon', [0, 0, 1], { parentId: 'cup' }),
    ]);
    const place = (id: string): number[] => (at.get(id) as Placed).at.map((v) => Math.round(v * 1e6) / 1e6 + 0);
    expect(place('table')).toEqual([10, 0, 5]);
    expect(place('cup')).toEqual([10, 1, 3]);
    expect(place('spoon')).toEqual([12, 1, 3]);
    expect(at.has('things')).toBe(false);
  });

  it('of a folder is where the things in it stand, however deep its folders go', () => {
    const all = [
      object('trees', [0, 0, 0], { kind: 'folder' }),
      object('old', [0, 0, 0], { kind: 'folder', parentId: 'trees' }),
      object('oak', [1, 0, 0], { parentId: 'old' }),
      object('nest', [0, 3, 0], { parentId: 'oak' }),
      object('elm', [2, 0, 0], { parentId: 'trees' }),
      object('rock', [3, 0, 0]),
    ];
    const at = standing(all);
    expect(standingOf(['trees'], all, at)).toEqual([box(2), box(1)]);
    expect(standingOf(['rock', 'oak'], all, at)).toEqual([box(3), box(1)]);
    expect(standingOf(['gone'], all, at)).toEqual([]);
  });
});

describe('the way copies are moved', () => {
  it('is the first one, where nothing like them stands there', () => {
    expect(freeOffset([box(1)], [box(1)], [COPY_STEP_M, 0, 0])).toEqual([0.5, 0, 0]);
    expect(freeOffset([box(1)], [], [0, 0, 0])).toEqual([0, 0, 0]);
    expect(freeOffset([], [box(1)], [0, 2, 0])).toEqual([0, 2, 0]);
  });

  it('goes on to the right until each of them has a place of its own', () => {
    // The original, and the copies made of it before.
    expect(freeOffset([box(1)], [box(1), box(1.5), box(2)], [0, 0, 0])).toEqual([1.5, 0, 0]);
    // The second of two would land on something at the first step, the first of them at the third.
    expect(freeOffset([box(0), box(10)], [box(0), box(10), box(10.5), box(1)], [0, 0, 0])).toEqual([1.5, 0, 0]);
  });

  it('takes only an object of the same kind for one it would hide on, to the millimetre', () => {
    expect(freeOffset([box(1)], [{ kind: 'light', at: [1, 0, 0] }], [0, 0, 0])).toEqual([0, 0, 0]);
    expect(freeOffset([box(1)], [box(1.002)], [0, 0, 0])).toEqual([0, 0, 0]);
    // A place carried through a turned parent comes back a hair off.
    expect(freeOffset([box(0.1 + 0.2)], [box(0.3)], [0, 0, 0])).toEqual([0.5, 0, 0]);
    expect(freeOffset([box(1.0005)], [box(1.0005 - 1e-12)], [0, 0, 0])).toEqual([0.5, 0, 0]);
  });
});

describe('the point that is put where the copies are pasted', () => {
  it('is the middle under what they draw, or where the first of them stands', () => {
    expect(footOf({ min: [0, 1, 0], max: [4, 9, 2] }, [box(7)])).toEqual([2, 1, 1]);
    expect(footOf(null, [box(7), box(8)])).toEqual([7, 0, 0]);
    expect(footOf(null, [])).toEqual([0, 0, 0]);
  });
});

describe('the names of what is pasted', () => {
  const clip = {
    entities: [{ id: 'a', name: 'Crate', components: {} }, { id: 'b', name: 'Lid', parentId: 'a', components: {} }, { id: 'c', components: {} }] as PastedObject[],
    roots: [{ id: 'a', name: 'Crate' }, { id: 'c', name: 'c' }],
  };

  it('stay as they are where they are free', () => {
    expect(namedForPaste(clip, ['Lid', 'Barrel'])).toEqual(clip.entities);
  });

  it('become a copy where they are taken; what is under a copy keeps its own', () => {
    expect(namedForPaste(clip, ['Crate', 'Crate copy', 'Lid', 'c']).map((e) => e['name'])).toEqual(['Crate copy 2', 'Lid', 'c copy']);
  });
});

describe('the keys', () => {
  const key = (k: string, held: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => copyAction({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held });

  it('are Ctrl or Cmd with D, C and V; with Shift or Alt they are the browser\'s', () => {
    expect([key('d', { ctrlKey: true }), key('c', { metaKey: true }), key('V', { ctrlKey: true })]).toEqual(['duplicate', 'copy', 'paste']);
    expect([key('d'), key('x', { ctrlKey: true }), key('c', { ctrlKey: true, shiftKey: true }), key('v', { ctrlKey: true, altKey: true })]).toEqual([null, null, null, null]);
  });
});
