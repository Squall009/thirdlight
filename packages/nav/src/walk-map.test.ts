import { describe, expect, it } from 'vitest';

import { at, body, box, clutter, ground, GROWN, Level, turned } from './test-helpers';
import { WalkMap } from './walk-map';

describe('a level that changes', () => {
  const walls = [box('left', [-0.1, 0, -20], [0.1, 2, -0.6]), box('right', [-0.1, 0, 0.6], [0.1, 2, 20])];
  const door = box('door', [-0.05, 0, -0.6], [0.05, 2, 0.6]);

  it('a door that shuts closes the way, and opens it again', () => {
    const level = new Level([ground(), ...walls]);
    expect(level.way(at(-5, 0), at(5, 0)).status).toBe('found');
    level.map.put(door);
    level.settle();
    expect(level.way(at(-5, 0), at(5, 0)).status).toBe('partial');
    level.map.take('door');
    level.settle();
    expect(level.way(at(-5, 0), at(5, 0)).status).toBe('found');
  });

  it('a body put down again elsewhere is there and no longer where it was', () => {
    const level = new Level([ground(), ...walls, door]);
    expect(level.way(at(-5, 0), at(5, 0)).status).toBe('partial');
    level.map.put({ ...door, position: { x: 9, y: 1, z: 9 } });
    level.settle();
    expect(level.way(at(-5, 0), at(5, 0)).status).toBe('found');
    expect(level.map.nearest(level.map.floors(GROWN), at(9, 9), 0.3)!.x).not.toBeCloseTo(9, 1);
  });

  it('what keeps moving is not read again at every move', () => {
    const level = new Level([ground()]);
    level.way(at(-5, 0), at(5, 5));
    level.settle();
    let work = 0;
    for (let step = 0; step < 300; step += 1) {
      level.map.put({ ...door, position: { x: 3 + step * 0.01, y: 1, z: 3 } });
      work += level.map.update(1e9).read;
    }
    const once = new Level([ground()]);
    once.map.ask(once.map.floors(GROWN), { from: at(3, 3), to: at(3, 3), radius: 0.3 });
    const tile = once.map.update(1e9).read;
    // Four tiles meet there; each is read at most every thirtieth step.
    expect(work).toBeGreaterThan(tile);
    expect(work).toBeLessThan(tile * 4 * 11);
  });

  it('nothing at all is empty, and costs nothing', () => {
    const level = new Level();
    expect(level.map.nearest(level.map.floors(GROWN), at(0, 0), 0.3)).toBeNull();
    expect(level.way(at(0, 0), at(5, 5)).status).toBe('unreachable');
    level.map.put(ground());
    level.settle();
    expect(level.way(at(0, 0), at(5, 5)).status).toBe('found');
    level.map.clear();
    level.settle();
    expect(level.way(at(0, 0), at(5, 5)).status).toBe('unreachable');
  });

  it('nothing is known of a level whose bodies are still coming', () => {
    const level = new Level();
    level.map.complete = false;
    const floors = level.map.floors(GROWN);
    expect(level.map.nearest(floors, at(0, 0), 0.3)).toBeUndefined();
    level.map.put(ground());
    level.map.complete = true;
    // Asked for before anything stood there, it is no empty place meanwhile.
    for (let step = 0; step < 100 && !floors.has(0, 0); step += 1) {
      expect(level.map.nearest(floors, at(1, 1), 0.3)).toBeUndefined();
      level.map.update(500);
    }
    level.settle();
    expect(level.map.nearest(floors, at(1, 1), 0.3)).toMatchObject(at(1, 1));
  });

  it('is read in pieces: a step does what it is asked for and little more', () => {
    const cells = 40;
    const heights = Float32Array.from({ length: (cells + 1) ** 2 }, (_, n) => Math.sin(n / 7) * 0.6);
    const mesh = body('rocks', { type: 'mesh', vertices: Float32Array.from({ length: 33 * 33 * 3 }, (_, i) => { const v = Math.floor(i / 3); return i % 3 === 0 ? Math.floor(v / 33) * 0.5 : i % 3 === 2 ? (v % 33) * 0.5 : Math.sin(v * 1.7) * 0.2; }), indices: Uint32Array.from({ length: 32 * 32 * 6 }, (_, i) => { const q = Math.floor(i / 6); const a = Math.floor(q / 32) * 33 + (q % 32); return [a, a + 1, a + 33, a + 33, a + 1, a + 34][i % 6]!; }), oriented: true }, at(-20, -20, 0.1));
    const level = new Level([ground(30), body('hills', { type: 'heightfield', cellsX: cells, cellsZ: cells, cellX: 0.5, cellZ: 0.5, heights }, at(2, 2)), mesh, ...clutter(9, 200, 28), body('slab', { type: 'box', hx: 9, hy: 0.1, hz: 9 }, at(-8, 9, 2.5), turned('x', 12))]);
    const id = level.map.ask(level.map.floors(GROWN), { from: at(-27, -27), to: at(27, 27), radius: 0.3 });
    let [most, steps] = [0, 0];
    while (!level.ways.has(id)) {
      const { read, find } = level.map.update(10_000);
      most = Math.max(most, read + find);
      steps += 1;
    }
    expect(steps).toBeGreaterThan(50);
    expect(most).toBeLessThan(10_000 + 5_000);
  });

  it('keeps so many tiles and no more', () => {
    const map = new WalkMap(() => undefined);
    map.put(box('plain', [-2000, -1, -2000], [2000, 0, 2000]));
    const floors = map.floors(GROWN);
    for (let i = 0; i < 450; i += 1) {
      map.nearest(floors, at((i % 30) * 16 + 8, Math.floor(i / 30) * 16 + 8), 0.3);
      map.update(1e9);
    }
    expect(floors.size).toBeLessThanOrEqual(401);
    expect(floors.size).toBeGreaterThan(390);
    // The first one went; asked for, it is read again.
    expect(map.nearest(floors, at(8, 8), 0.3)).toBeUndefined();
    map.update(1e9);
    expect(map.nearest(floors, at(8, 8), 0.3)).toMatchObject({ x: 8, y: 0, z: 8 });
  });

  it('keeps the tiles somebody goes on asking about', () => {
    const map = new WalkMap(() => undefined);
    map.put(box('plain', [-2000, -1, -2000], [2000, 0, 2000]));
    const floors = map.floors(GROWN);
    let missing = 0;
    for (let i = 1; i < 900; i += 1) {
      map.nearest(floors, at((i % 40) * 16 + 8, Math.floor(i / 40) * 16 + 8), 0.3);
      map.update(1e9);
      if (map.nearest(floors, at(24, 8), 0.3) === undefined) missing += 1;
    }
    expect(missing).toBe(0);
    expect(floors.size).toBeLessThanOrEqual(401);
  });

  it('asks for a body again when it is read again, and keeps no more of the large ones than it says', () => {
    // Forty sheets of rock beside each other, each some 115,000 numbers of triangles.
    const cells = 80;
    const vertices = Float32Array.from({ length: (cells + 1) ** 2 * 3 }, (_, i) => { const v = Math.floor(i / 3); return i % 3 === 0 ? Math.floor(v / (cells + 1)) * 0.2 : i % 3 === 2 ? (v % (cells + 1)) * 0.2 : 0; });
    const indices = Uint32Array.from({ length: cells * cells * 6 }, (_, i) => { const q = Math.floor(i / 6); const a = Math.floor(q / cells) * (cells + 1) + (q % cells); return [a, a + 1, a + cells + 1, a + cells + 1, a + 1, a + cells + 2][i % 6]!; });
    const asked = new Map<string, number>();
    const map = new WalkMap(() => undefined);
    for (let i = 0; i < 40; i += 1) {
      const sheet = body(`sheet-${i}`, { type: 'mesh', vertices, indices, oriented: true }, at(i * 16, 0));
      map.put(sheet, () => {
        asked.set(sheet.id, (asked.get(sheet.id) ?? 0) + 1);
        return sheet;
      });
    }
    const floors = map.floors(GROWN);
    const visit = (i: number): void => {
      map.nearest(floors, at(i * 16 + 8, 8), 0.3);
      map.update(1e9);
      expect(map.nearest(floors, at(i * 16 + 8, 8), 0.3)).toMatchObject({ y: 0 });
    };
    for (let i = 0; i < 40; i += 1) visit(i);
    // The tiles beside it read the same pieces.
    expect([...asked.values()]).toEqual(Array(40).fill(1));
    const tall = map.floors({ ...GROWN, height: 3 });
    map.nearest(tall, at(8, 8), 0.3);
    map.update(1e9);
    expect(asked.get('sheet-0')).toBe(2);
    expect(asked.get('sheet-39')).toBe(1);
  });

  it('starts over when the floors under either end are read anew while a way is looked for', () => {
    const [from, to] = [at(-1.5, 3), at(2, 0)];
    for (const [before, read] of [[0, 20_000], [10, 20_000], [25, 20_000], [0, 3000], [15, 3000]] as const) {
      const level = new Level([ground(), box('a', [-0.1, 0, -20], [0.1, 2, -7]), box('b', [-0.1, 0, -5.8], [0.1, 2, -0.6]), walls[1]!]);
      // Straight through the door that is open: what the way round it needs is all still to be done.
      expect(level.way(at(-1.5, 0), to).length).toBeCloseTo(3.5, 1);
      level.settle();
      const id = level.map.ask(level.map.floors(level.gait), { from, to, radius: 0.3 });
      const step = (): unknown => level.map.update(read + 300, read, 300);
      for (let i = 0; i < before; i += 1) step();
      expect(level.ways.has(id)).toBe(false);
      level.map.put(door);
      for (let steps = 0; !level.ways.has(id) && steps < 1000; steps += 1) step();
      // By the other door, and all the way.
      const way = level.ways.get(id)!;
      expect(way.status, `${before}, ${read}`).toBe('found');
      expect(way.length, `${before}, ${read}`).toBeGreaterThan(14);
      expect(way.points.at(-1), `${before}, ${read}`).toEqual({ x: 2, y: 0, z: 0 });
    }
  });
});
