import { describe, expect, it } from 'vitest';

import { nearestOn, piecesOf, type ConvexPiece, type Solid } from './solids';
import { at, body, box, clutter, ground, GROWN, Level, turned } from './test-helpers';
import { ROOMS, SIDE, STOPS, TileReader, type Tile } from './tile';
import { whole } from './work';

/** Reads the tile whose corner is at (0, 0). */
function read(solids: readonly Solid[], gait = GROWN): Tile {
  const up = Math.cos(gait.slope) - 1e-6;
  return whole(new TileReader().read(0, 0, solids.flatMap((s) => whole(piecesOf(s)).map((piece) => ({ piece, up, oneWay: s.oneWay === true }))), gait));
}

/** The heights of the floors at a place of the tile. */
const floorsAt = (t: Tile, x: number, z: number): number[] => {
  const c = Math.floor(z / 0.25) * SIDE + Math.floor(x / 0.25);
  return [...t.y.subarray(t.start[c]!, t.start[c + 1]!)].map((y) => Math.round(y * 1000) / 1000);
};

describe('the floors of a tile', () => {
  it('are the tops one fits on and can stand on', () => {
    const t = read([
      ground(),
      box('table', [2, 0, 2], [4, 0.8, 4]),
      box('low roof', [6, 1.5, 2], [8, 1.7, 4]),
      box('high roof', [10, 2, 2], [12, 2.2, 4]),
      body('ramp', { type: 'box', hx: 2, hy: 0.1, hz: 1 }, { x: 4, y: 0.9, z: 10 }, turned('z', 30)),
      body('too steep', { type: 'box', hx: 2, hy: 0.1, hz: 1 }, { x: 12, y: 1, z: 10 }, turned('z', 50)),
      body('ball', { type: 'sphere', radius: 1 }, { x: 14.6, y: 0.5, z: 3 }),
    ]);
    expect(floorsAt(t, 1, 1)).toEqual([0]);
    expect(floorsAt(t, 3, 3)).toEqual([0.8]);
    expect(floorsAt(t, 7, 3)).toEqual([1.7]);
    expect(floorsAt(t, 11, 3)).toEqual([0, 2.2]);
    // Half way up the ramp there is no room under it.
    expect(floorsAt(t, 4, 10)).toHaveLength(1);
    expect(floorsAt(t, 4, 10)[0]).toBeCloseTo(0.9 + 0.1 / Math.cos(Math.PI / 6) + 0.125 * Math.tan(Math.PI / 6), 2);
    expect(floorsAt(t, 12, 10)).toEqual([]);
    expect(floorsAt(t, 14.6, 3)).toEqual([]);
  });

  it('go on over a crack between two of them, and not over a gap', () => {
    const slabs = (gap: number): Tile => read([box('a', [-1, -1, -1], [6.125 - gap / 2, 0, 17]), box('b', [6.125 + gap / 2, -1, -1], [17, 0, 17])]);
    expect(floorsAt(slabs(0.05), 6.1, 5)).toEqual([0]);
    expect(floorsAt(slabs(0.3), 6.1, 5)).toEqual([]);
  });

  it('are the same whether a level is of boxes, of hulls, of triangles or one body of many parts', () => {
    const boxes = [ground(30), box('wall', [3, 0, 3], [3.2, 3, 9]), box('step', [5, 0, 5], [7, 0.25, 7]), box('beam', [8, 1.4, 1], [8.4, 1.8, 12]), body('ramp', { type: 'box', hx: 2, hy: 0.1, hz: 1 }, { x: 12, y: 0.9, z: 10 }, turned('z', 30))];
    const corners = [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1], [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]] as const;
    // Counter-clockwise seen from outside.
    const faces = [[0, 1, 2, 3], [7, 6, 5, 4], [4, 5, 1, 0], [6, 7, 3, 2], [5, 6, 2, 1], [7, 4, 0, 3]] as const;
    const pointsOf = (s: Solid): number[] => (s.shape.type === 'box' ? corners.flatMap(([x, y, z]) => [x * (s.shape as { hx: number }).hx, y * (s.shape as { hy: number }).hy, z * (s.shape as { hz: number }).hz]) : []);
    const indices = faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
    const levels = {
      hulls: boxes.map((s) => ({ ...s, shape: { type: 'convex' as const, points: pointsOf(s) } })),
      meshes: boxes.map((s) => ({ ...s, shape: { type: 'mesh' as const, vertices: pointsOf(s), indices, oriented: true } })),
      compound: [body('all', { type: 'compound', parts: boxes.map((s) => ({ shape: s.shape as never, position: s.position, rotation: s.rotation })) }, { x: 0, y: 0, z: 0 })],
    };
    const want = read(boxes);
    for (const [name, solids] of Object.entries(levels)) {
      const got = read(solids);
      let same = 0;
      let all = 0;
      for (let k = 0.125; k < 16; k += 0.25) {
        for (let i = 0.125; i < 16; i += 0.25) {
          all += 1;
          const [a, b] = [floorsAt(want, i, k), floorsAt(got, i, k)];
          if (a.length === b.length && a.every((y, n) => Math.abs(y - b[n]!) < 0.002)) same += 1;
        }
      }
      // Hulls and boxes agree everywhere; a mesh has no width to spare at its sides, so a column just beside one can differ.
      expect(same / all, name).toBeGreaterThan(name === 'meshes' ? 0.98 : 0.9999);
      let near = 0;
      for (let f = 0; f < want.y.length && got.y.length === want.y.length; f += 1) near = Math.max(near, Math.abs(want.room[f]! - got.room[f]!) / ROOMS);
      if (name !== 'meshes') expect(near, name).toBeLessThan(0.01);
    }
  });

  it('follow a ground, and are not where it is too steep', () => {
    const cells = 32;
    const heights = Float32Array.from({ length: (cells + 1) ** 2 }, (_, n) => {
      const x = Math.floor(n / (cells + 1)) / 2;
      return x < 6 ? 0 : x < 8 ? (x - 6) * 0.5 : x < 10 ? 1 : x < 11 ? 1 + (x - 10) * 3 : 4;
    });
    const t = read([body('hill', { type: 'heightfield', cellsX: cells, cellsZ: cells, cellX: 0.5, cellZ: 0.5, heights }, { x: 0, y: 0, z: 0 })]);
    expect(floorsAt(t, 3, 5)).toEqual([0]);
    expect(floorsAt(t, 7.125, 5)[0]).toBeCloseTo(0.5625, 3);
    expect(floorsAt(t, 9, 5)).toEqual([1]);
    expect(floorsAt(t, 10.5, 5)).toEqual([]);
    expect(floorsAt(t, 12, 5)).toEqual([4]);
    // The steep part stops who comes from below, where it is as high as a step.
    const c = 20 * SIDE + 38;
    expect(t.stopX[t.start[c]!]! / STOPS).toBeCloseTo(10.103 - 9.625, 1);
  });

  it('a body that only holds from above is a floor and stops nobody', () => {
    const platform: Solid = { ...box('platform', [4, 1, 4], [8, 1.2, 8]), oneWay: true };
    const t = read([ground(), platform]);
    expect(floorsAt(t, 6, 6)).toEqual([0, 1.2]);
    expect(floorsAt(t, 3.9, 6)).toEqual([0]);
    const c = 24 * SIDE + 15;
    expect(t.room[t.start[c]!]).toBe(255);
    expect(floorsAt(read([ground(), box('platform', [4, 1, 4], [8, 1.2, 8])]), 6, 6)).toEqual([1.2]);
  });
});

describe('the room on a floor', () => {
  it('is what there is, wherever things stand and however they are turned', () => {
    let more = 0;
    let all = 0;
    for (let seed = 1; seed <= 6; seed += 1) {
      const solids = clutter(seed, 40, 12);
      const outlines = solids.map((s) => (whole(piecesOf(s))[0] as ConvexPiece).outline);
      const exact = (x: number, z: number): number => Math.sqrt(Math.min(...outlines.map((o) => nearestOn(o, o.length / 2, x, z))));
      const t = read([ground(30), ...solids]);
      for (let c = 0; c < SIDE * SIDE; c += 1) {
        const f = t.start[c]!;
        if (f === t.start[c + 1]! || t.y[f]! > 0.1) continue;
        const [x, z] = [((c % SIDE) + 0.5) / 4, (Math.floor(c / SIDE) + 0.5) / 4];
        const there = exact(x + t.atX[f]! / 1000, z + t.atZ[f]! / 1000);
        if (there > 1.3) continue;
        all += 1;
        if (t.room[f]! / ROOMS > there + 0.05) more += 1;
        expect(t.room[f]! / ROOMS).toBeGreaterThan(there - 0.05);
      }
    }
    expect(all).toBeGreaterThan(5000);
    expect(more / all).toBeLessThan(0.01);
  });

  it('is measured where the head is too: a beam stops who is taller', () => {
    const level = [ground(), box('beam', [-20, 1.4, 7.9], [20, 1.6, 8.1])];
    const grown = new Level(level);
    expect(grown.way(at(4, 4), at(4, 12)).status).toBe('partial');
    const small = new Level(level, { ...GROWN, height: 1.3 });
    expect(small.way(at(4, 4), at(4, 12)).length).toBeCloseTo(8, 1);
  });

  it('lets one through a gap as wide as one is, wherever it is, and through none that is narrower', () => {
    for (let n = 0; n < 20; n += 1) {
      const middle = 4 + n * 0.031;
      const wall = (gap: number): Level => new Level([ground(), box('left', [-20, 0, 7.9], [middle - gap / 2, 2, 8.1]), box('right', [middle + gap / 2, 0, 7.9], [20, 2, 8.1])]);
      for (const radius of [0.3, 0.5]) {
        expect(wall(radius * 2 + 0.03).way(at(4, 4), at(5, 12), { radius }).status).toBe('found');
        expect(wall(radius * 2 - 0.06).way(at(4, 4), at(5, 12), { radius }).status).toBe('partial');
      }
    }
  });

  it('nobody, however narrow, goes through a thin wall, whichever way it runs', () => {
    for (let n = 0; n < 24; n += 1) {
      const wall = body('wall', { type: 'box', hx: 40, hy: 1, hz: 0.01 }, { x: 8 + n * 0.017, y: 1, z: 8 }, turned('y', n * 7.7));
      const level = new Level([ground(), wall]);
      const [s, c] = [Math.sin((n * 7.7 * Math.PI) / 180), Math.cos((n * 7.7 * Math.PI) / 180)];
      for (const radius of [0.15, 0.2, 0.26, 0.27, 0.3]) expect(level.way(at(8 + s * 3, 8 + c * 3), at(8 - s * 3, 8 - c * 3), { radius }).status).toBe('partial');
    }
  });
});

describe('stairs and ledges', () => {
  const stair = (rise: number, tread: number, from: number, whole: boolean): Solid[] => {
    const n = Math.round(2 / rise);
    const top = box('top', [2, 0, from + n * tread], [4, n * rise, from + n * tread + 3]);
    return [...Array.from({ length: n }, (_, i) => box(`step-${i}`, [2, whole ? 0 : i * rise, from + i * tread], [4, (i + 1) * rise, whole ? from + n * tread : from + (i + 1) * tread])), top];
  };

  it('are walked up and down, whatever their treads and wherever they start', () => {
    for (const [rise, tread] of [[0.15, 0.3], [0.2, 0.3], [0.25, 0.25], [0.2, 0.2], [0.3, 0.3], [0.25, 0.24], [0.17, 0.29]] as const) {
      for (const from of [2, 2.06, 2.125, 2.19]) {
        for (const whole of [true, false]) {
          const n = Math.round(2 / rise);
          const level = new Level([ground(), ...stair(rise, tread, from, whole)]);
          const top = at(3, from + n * tread + 1.5, n * rise);
          const up = level.way(at(3, 0.5), top);
          expect(up.status, `rise ${rise} tread ${tread} from ${from}`).toBe('found');
          expect(up.length).toBeLessThan(Math.hypot(top.z - 0.5, n * rise) + 1.5);
          expect(up.points.at(-1)!.y).toBeCloseTo(n * rise, 2);
          expect(level.way(top, at(3, 0.5)).status).toBe('found');
        }
      }
    }
  });

  it('a step too high is no stair', () => {
    for (const high of [0.35, 0.45, 0.55, 0.7]) {
      const level = new Level([ground(), box('crate', [2, 0, 2], [6, high, 6])]);
      expect(level.way(at(0, 0), at(4, 4, high)).status, `${high}`).not.toBe('found');
    }
    expect(new Level([ground(), box('kerb', [2, 0, 2], [6, 0.3, 6])]).way(at(0, 0), at(4, 4, 0.3)).status).toBe('found');
  });

  it('who is wide keeps further from the end of a floor', () => {
    const bridge = [box('one side', [0, -1, 0], [6, 0, 4]), box('other side', [0, -1, 8], [6, 0, 12]), box('bridge', [2.5, -0.2, 3.9], [3.3, 0, 8.1])];
    const level = new Level(bridge);
    // Four fifths of a metre wide: half a metre each way still has both feet on it, more has not.
    expect(level.way(at(3, 2), at(3, 10), { radius: 0.5 }).status).toBe('found');
    expect(level.way(at(3, 2), at(3, 10), { radius: 0.62 }).status).toBe('partial');
  });
});
