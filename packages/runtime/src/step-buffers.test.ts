/** The step's copies of all transforms: what a copy holds after the world changed, and that what stayed keeps its copy. */
import { describe, expect, it } from 'vitest';

import { TransformMirror } from './step-buffers';
import type { TransformState } from './types';

const at = (x: number): TransformState => ({ position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

/** A world whose objects come and go, and copies of it: of one the keys are changed along with the world, as the runtime does with the step before, and one is told of each that comes and goes too. */
function world(ids: readonly string[]) {
  const live = new Map(ids.map((id, i) => [id, at(i)]));
  const beside = new TransformMirror();
  const along = new TransformMirror();
  const told = new TransformMirror();
  let shape = 0;
  let next = 100;
  return {
    live,
    beside,
    along,
    told,
    add(id: string): void {
      const t = at(next++);
      live.set(id, t);
      along.map.set(id, { position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] });
      told.map.set(id, at(-1));
      shape += 1;
      told.came(live, [id], shape - 1, shape);
    },
    remove(id: string): void {
      live.delete(id);
      along.map.delete(id);
      told.map.delete(id);
      shape += 1;
      told.went(live, new Set([id]), shape - 1, shape);
    },
    copy(): void {
      beside.copyFrom(live, shape);
      along.copyFrom(live, shape);
      told.copyFrom(live, shape);
    },
  };
}

/** `m` holds what `live` does, in its order, in objects of its own that a steady copy overwrites. */
function expectCopy(m: TransformMirror, live: ReadonlyMap<string, TransformState>): void {
  expect([...m.map]).toEqual([...live]);
  expect(m.ids).toEqual([...live.keys()]);
  expect(m.src.every((t, i) => t === live.get(m.ids[i]!))).toBe(true);
  expect(m.dst.every((t, i) => t === m.map.get(m.ids[i]!) && t !== m.src[i])).toBe(true);
  expect([m.src.length, m.dst.length]).toEqual([live.size, live.size]);
}

describe("the step's copies of all transforms", () => {
  it('hold the world in its order whatever came, went or came back, and whoever told a copy of it', () => {
    const w = world(['a', 'b', 'c', 'd', 'e']);
    w.copy();
    const changes: ReadonlyArray<() => void> = [
      () => w.add('f'),
      () => w.remove('b'),
      () => (w.remove('a'), w.add('g'), w.add('a')),
      // The last one goes and comes again: it stands where it did, and is another object.
      () => (w.remove('a'), w.add('a')),
      () => (w.remove('g'), w.remove('a')),
      () => (w.remove('c'), w.remove('d'), w.remove('e'), w.remove('f')),
      () => (w.add('x'), w.add('y')),
    ];
    for (const change of changes) {
      change();
      w.copy();
      expectCopy(w.beside, w.live);
      expectCopy(w.along, w.live);
      expectCopy(w.told, w.live);
      // And the next copy, nothing having come or gone, writes over the same objects.
      for (const t of w.live.values()) (t.position as number[])[1] = 7;
      w.copy();
      expectCopy(w.beside, w.live);
      expectCopy(w.along, w.live);
      expectCopy(w.told, w.live);
    }
  });

  it('that are told of each that comes and goes hold the world at once, and look through none of it', () => {
    const w = world(Array.from({ length: 200 }, (_, i) => `e${i}`));
    w.copy();
    const kept = [...w.told.map.values()];
    w.add('shot');
    w.add('shell');
    w.remove('shot');
    expectCopy(w.told, w.live);
    const made = w.told.generation;
    w.copy();
    expect(w.told.generation).toBe(made);
    expect([...w.told.map.values()].slice(0, 200).every((t, i) => t === kept[i])).toBe(true);
    // Too many at once, or one it was not told of: it finds out by itself at the next copy, and goes on being told.
    const all = new Set([...w.live.keys()].slice(0, 150));
    for (const id of all) w.live.delete(id);
    w.told.went(w.live, all, 3, 4);
    w.remove('e190');
    w.copy();
    expectCopy(w.told, w.live);
    w.add('last');
    expectCopy(w.told, w.live);
  });

  it('leave nothing behind but the copy of what went: all that stayed keeps its own', () => {
    const w = world(['a', 'b', 'c', 'd']);
    w.copy();
    const kept = ['a', 'c', 'd'].map((id) => w.beside.map.get(id));
    w.remove('b');
    w.add('e');
    w.copy();
    expect(['a', 'c', 'd'].every((id, i) => w.beside.map.get(id) === kept[i])).toBe(true);
    // The last ones too.
    w.remove('d');
    w.remove('e');
    w.copy();
    expect(['a', 'c'].every((id, i) => w.beside.map.get(id) === kept[i])).toBe(true);
    expectCopy(w.beside, w.live);
  });

  it('are made from the start where the keys are not those of the world', () => {
    const w = world(['a', 'b', 'c']);
    w.copy();
    w.along.map.set('nobody', at(1));
    w.add('d');
    w.copy();
    expectCopy(w.along, w.live);
    // Told of two in another order than they came in.
    w.along.map.set('f', at(1));
    w.add('e');
    w.add('f');
    w.copy();
    expectCopy(w.along, w.live);
    // Another world altogether.
    const other = new Map([['c', at(1)], ['z', at(2)], ['a', at(3)]]);
    w.beside.copyFrom(other, 1);
    expectCopy(w.beside, other);
  });
});
