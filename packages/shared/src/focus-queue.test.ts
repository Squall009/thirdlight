/** The moving-focus queue: nearest ring first, nearest within a ring, items placed again when the focus moves a ring. */
import { describe, expect, it } from 'vitest';
import { FocusQueue } from './focus-queue';

const at = (k: string): readonly number[] => k.split(',').map(Number);
const grid = (n: number): string[] => Array.from({ length: (2 * n + 1) ** 2 }, (_, i) => `${(i % (2 * n + 1)) - n},${Math.floor(i / (2 * n + 1)) - n}`);

describe('the moving-focus queue', () => {
  it('hands out the ring round the focus before any farther item, nearest first within a ring', () => {
    const q = new FocusQueue(at, 1);
    q.setFocus([0, 0]);
    for (const k of grid(6).reverse()) q.add(k);
    expect(q.size).toBe(169);
    const first = Array.from({ length: 81 }, () => q.take()!);
    // The 9 × 9 square round the focus (rings 0 … 4) comes first, whole.
    expect(first.every((k) => Math.max(...at(k).map(Math.abs)) <= 4)).toBe(true);
    expect(first[0]).toBe('0,0');
    const d2 = first.map((k) => at(k).reduce((s, v) => s + v * v, 0));
    // Within a ring by distance: the ring's corners after its edges' middles.
    expect(first.slice(1, 9).every((k) => Math.max(...at(k).map(Math.abs)) === 1)).toBe(true);
    expect(d2.slice(1, 5).every((d) => d === 1)).toBe(true);
    expect(q.nearestRing()).toBe(5);
    expect(q.size).toBe(88);
  });

  it('places what is left again once the focus moves a ring, and not for a smaller move', () => {
    const q = new FocusQueue(at, 4);
    q.setFocus([0, 0]);
    for (const k of grid(10)) q.add(k);
    q.take();
    expect(q.setFocus([3, 0])).toBe(false);
    expect(q.replaced).toBe(1);
    expect(q.setFocus([20, 20])).toBe(true);
    expect(q.replaced).toBe(2);
    // The corner nearest the new focus now comes first.
    expect(q.take()).toBe('10,10');
    expect(q.ringOf('-10,-10')).toBe(Math.floor(30 / 4));
  });

  it('with no focus hands items out in the order added; an item added twice is held once; delete and clear', () => {
    const q = new FocusQueue(at, 1);
    for (const k of ['5,5', '0,0', '9,1', '0,0']) q.add(k);
    expect(q.size).toBe(3);
    expect(q.delete('9,1')).toBe(true);
    expect(q.delete('9,1')).toBe(false);
    expect([q.take(), q.take(), q.take()]).toEqual(['5,5', '0,0', undefined]);
    q.add('1,1');
    q.clear();
    expect(q.size).toBe(0);
    expect(q.nearestRing()).toBeUndefined();
    expect(() => new FocusQueue(at, 0)).toThrow(/ring size/);
  });
});
