/**
 * What walls, openings and rooms do to a sound, in worlds of 0.5 m cells
 * walked cell by cell as the voxel worlds are.
 */
import { describe, expect, it } from 'vitest';

import { SoundPaths, type SoundHit, type SoundPoint, type SoundWorld } from './sound-paths';

type Cell = { readonly muffle: number; readonly echo: number } | null;
const BRICK = { muffle: 0.7, echo: 0.6 };
const WOOD = { muffle: 0.4, echo: 0.4 };
const TILES = { muffle: 0.8, echo: 0.95 };
const GROUND = { muffle: 0.6, echo: 0.2 };

/** A world whose cells are `at` (cell coordinates), and boxes as objects. */
function worldOf(at: (x: number, y: number, z: number) => Cell, boxes: { id: string; min: SoundPoint; max: SoundPoint; muffle: number }[] = []): SoundWorld {
  return {
    cell(from, along, far): SoundHit | null {
      for (let t = 0; t <= far; t += 0.02) {
        const p = [0, 1, 2].map((k) => Math.floor((from[k]! + along[k]! * t) / 0.5)) as [number, number, number];
        const c = at(...p);
        if (c === null) continue;
        let end = t;
        while ([0, 1, 2].every((k) => Math.floor((from[k]! + along[k]! * end) / 0.5) === p[k])) end += 0.02;
        return { distance: t, depth: end - t, ...c };
      }
      return null;
    },
    object(from, along, far, past, of) {
      let best: (SoundHit & { id: string }) | null = null;
      for (const b of boxes) {
        if (past.has(b.id) || b.id === of) continue;
        let enter = 0;
        let leave = far;
        for (let k = 0; k < 3; k += 1) {
          const u = along[k]! || 1e-12;
          const [a, z] = [(b.min[k]! - from[k]!) / u, (b.max[k]! - from[k]!) / u];
          enter = Math.max(enter, Math.min(a, z));
          leave = Math.min(leave, Math.max(a, z));
        }
        if (enter < leave && (best === null || enter < best.distance)) best = { id: b.id, distance: enter, depth: 0, muffle: b.muffle, echo: 0.4 };
      }
      if (best !== null) past.add(best.id);
      return best;
    },
  };
}

/** Ground below 0; a wall across the world at x = 5 m, one cell thick and 20 m high, but for `gap`. */
const walled = (wall: Cell, gap: (y: number, z: number) => boolean = () => false) => (x: number, y: number, z: number): Cell => (y < 0 ? GROUND : x === 10 && y < 40 && !gap(y * 0.5 + 0.25, z * 0.5 + 0.25) ? wall : null);
const ear: SoundPoint = [0, 1.7, 0];
const shot: SoundPoint = [10, 1.5, 0];
/** What it settles at when it is asked for again and again, as a sound that goes on is. */
const settled = (paths: SoundPaths, a: SoundPoint, b: SoundPoint, of?: string): number => {
  let least = 1;
  for (let i = 0; i < 6; i += 1) least = paths.muffled(a, b, of);
  return least;
};

describe('how muffled a sound is', () => {
  it('nothing in between: not at all, in two rays', () => {
    const paths = new SoundPaths(worldOf(walled(null)));
    expect(paths.muffled(ear, shot)).toBe(0);
    expect(paths.rays).toBe(2);
  });

  it('brick muffles more than wood, and two walls more than one', () => {
    const brick = settled(new SoundPaths(worldOf(walled(BRICK))), ear, shot);
    const wood = settled(new SoundPaths(worldOf(walled(WOOD))), ear, shot);
    const two = settled(new SoundPaths(worldOf((x, y, z) => walled(BRICK)(x, y, z) ?? walled(BRICK)(x + 4, y, z))), ear, shot);
    expect(brick).toBeCloseTo(0.7, 1);
    expect(wood).toBeCloseTo(0.4, 1);
    expect(two).toBeGreaterThan(brick + 0.15);
  });

  it('a closed door muffles, an open one does not', () => {
    const doorway = (y: number, z: number): boolean => y < 2 && Math.abs(z) < 0.6;
    const door = { id: 'door', min: [5, 0, -0.6], max: [5.1, 2, 0.6], muffle: 0.5 } as const;
    expect(settled(new SoundPaths(worldOf(walled(BRICK, doorway), [door])), ear, shot)).toBeCloseTo(0.5, 1);
    expect(settled(new SoundPaths(worldOf(walled(BRICK, doorway))), ear, shot)).toBe(0);
  });

  it('a hole beside the straight line opens a wall up, at once, and less the farther away it is', () => {
    const at = (z0: number) => (y: number, z: number): boolean => Math.abs(y - 1.5) < 0.8 && Math.abs(z - z0) < 0.8;
    const near = new SoundPaths(worldOf(walled(BRICK, at(1.5))));
    expect(near.muffled(ear, shot)).toBeLessThan(0.35);
    const aside = settled(new SoundPaths(worldOf(walled(BRICK, at(3.2)))), ear, shot);
    expect(aside).toBeGreaterThan(0.2);
    expect(aside).toBeLessThan(0.6);
  });

  it('a wall that is blown open while a sound goes on lets it through within a few asks, and a hole that is closed does not', () => {
    let open = false;
    const paths = new SoundPaths(worldOf((x, y, z) => walled(BRICK, (yy, zz) => open && Math.abs(yy - 1.5) < 0.8 && Math.abs(zz - 1.6) < 0.8)(x, y, z)));
    expect(settled(paths, ear, shot)).toBeCloseTo(0.7, 1);
    open = true;
    expect(settled(paths, ear, shot)).toBeLessThan(0.35);
    // It stays heard through it, whatever is looked at next.
    for (let i = 0; i < 20; i += 1) expect(paths.muffled(ear, shot)).toBeLessThan(0.4);
    open = false;
    expect(settled(paths, ear, shot)).toBeCloseTo(0.7, 1);
  });

  it('one ask looks at one more distance only, and all of them are looked at in turn', () => {
    const paths = new SoundPaths(worldOf(walled(BRICK, (y, z) => Math.abs(y - 1.5) < 0.8 && Math.abs(z - 1.6) < 0.8)));
    let most = 0;
    let least = 1;
    for (let i = 0; i < 12; i += 1) {
      const before = paths.rays;
      least = paths.muffled(ear, shot, undefined, 1);
      most = Math.max(most, paths.rays - before);
    }
    expect(least).toBeLessThan(0.35);
    expect(most).toBeLessThan(20);
  });

  it('a pillar hardly muffles, and what makes the sound is not in its own way', () => {
    const pillar = (x: number, y: number, z: number): Cell => (y < 0 ? GROUND : x === 10 && z === 0 ? BRICK : null);
    expect(settled(new SoundPaths(worldOf(pillar)), [0, 1.7, 0.25], [10, 1.5, 0.25])).toBeLessThan(0.25);
    const crate = { id: 'crate', min: [9, 0, -1], max: [11, 3, 1], muffle: 0.5 } as const;
    expect(new SoundPaths(worldOf(walled(null), [crate])).muffled(ear, shot, 'crate')).toBe(0);
  });
});

describe('the echo of a place', () => {
  /** A closed box w × h × d metres from 0 up, of `wall`, with `hole` in it. */
  const box = (w: number, h: number, d: number, wall: Cell, hole: (x: number, y: number, z: number) => boolean = () => false) => (x: number, y: number, z: number): Cell => {
    const outside = x < 0 || y < 0 || z < 0 || x >= w * 2 || y >= h * 2 || z >= d * 2;
    return outside && !hole(x * 0.5, y * 0.5, z * 0.5) ? wall : null;
  };
  const roomOf = (at: (x: number, y: number, z: number) => Cell, from: SoundPoint) => new SoundPaths(worldOf(at)).room('main', from, 2);

  it('a tiled bathroom rings longer than a wooden room of its size, a hall longer than both; a field is silent', () => {
    const bath = roomOf(box(3, 2.5, 3, TILES), [1.5, 1.6, 1.5]);
    const hut = roomOf(box(3, 2.5, 3, WOOD), [1.5, 1.6, 1.5]);
    const hall = roomOf(box(25, 10, 18, BRICK), [9, 1.7, 8]);
    const field = roomOf((_x, y) => (y < 0 ? GROUND : null), [0, 1.7, 0]);
    expect(bath.seconds).toBeGreaterThan(hut.seconds * 2);
    expect(hall.seconds).toBeGreaterThan(hut.seconds * 4);
    expect(hall.level).toBeGreaterThan(0.1);
    expect(field.level).toBeLessThan(0.01);
  });

  it('a room with a hole in its wall still sounds like a room, and a street like neither', () => {
    const whole = roomOf(box(5, 3, 5, BRICK), [2.5, 1.6, 2.5]);
    const holed = roomOf(box(5, 3, 5, BRICK, (x, y, z) => x < 0 && y > 0.4 && y < 2 && z > 1.5 && z < 3), [2.5, 1.6, 2.5]);
    const street = roomOf((x, y) => (y < 0 ? GROUND : (x < -10 || x > 14) && y < 24 ? BRICK : null), [0, 1.7, 0]);
    expect(holed.level).toBeGreaterThan(whole.level * 0.6);
    expect(street.level).toBeLessThan(holed.level * 0.5);
    expect(street.level).toBeGreaterThan(0.005);
  });

  it('looks in every direction at once where it was not before, then in a few at a time', () => {
    const paths = new SoundPaths(worldOf(box(5, 3, 5, BRICK)));
    paths.room('main', [2.5, 1.6, 2.5], 2);
    const first = paths.rays;
    paths.room('main', [2.6, 1.6, 2.5], 2);
    expect(paths.rays - first).toBe(4);
    paths.room('main', [40, 1.6, 2.5], 2);
    expect(paths.rays - first).toBe(4 + first);
  });

  it('leaves zero-muffle objects out of echo so walls behind them still respond and open air stays silent', () => {
    const fence = { id: 'fence', min: [1, 0, -5], max: [1.05, 3, 5], muffle: 0 } as const;
    const open = roomOf((_x, y) => (y < 0 ? GROUND : null), [0, 1.7, 0]);
    const withFence = new SoundPaths(worldOf((_x, y) => (y < 0 ? GROUND : null), [fence])).room('main', [0, 1.7, 0], 2);
    expect(withFence).toEqual(open);

    const whole = roomOf(box(5, 3, 5, TILES), [2.5, 1.6, 2.5]);
    const capsule = { id: 'npc', min: [3.2, 0, 1.2], max: [3.8, 1.8, 1.8], muffle: 0 } as const;
    const withNpc = new SoundPaths(worldOf(box(5, 3, 5, TILES), [capsule])).room('main', [2.5, 1.6, 2.5], 2);
    expect(withNpc).toEqual(whole);
  });
});

describe('adjacent seam deduplication', () => {
  it('does not double-muffle two object hits at the same surface distance', () => {
    const leafL = { id: 'leaf-l', min: [5, 0, -0.6], max: [5.1, 2, 0.6], muffle: 0.5 } as const;
    const leafR = { id: 'leaf-r', min: [5, 0, -0.6], max: [5.1, 2, 0.6], muffle: 0.5 } as const;
    const doorway = (y: number, z: number): boolean => y < 2 && Math.abs(z) < 0.6;
    expect(settled(new SoundPaths(worldOf(walled(BRICK, doorway), [leafL, leafR])), ear, shot)).toBeCloseTo(0.5, 1);
  });
});
