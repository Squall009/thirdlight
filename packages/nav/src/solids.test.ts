import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { hullPiece, nearestOn, nearestPoint, piecesOf, planBoxOf, type ConvexPiece, type SolidShape } from './solids';
import { body, turned } from './test-helpers';
import { whole } from './work';

/** The sides of a hull by trying every three points, in some order. */
function everySide(p: ArrayLike<number>): number[][] {
  const n = p.length / 3;
  const out: number[][] = [];
  const at = (i: number): [number, number, number] => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
  for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) for (let c = b + 1; c < n; c += 1) {
    const [A, B, C] = [at(a), at(b), at(c)];
    const u = B.map((v, i) => v - A[i]!);
    const v = C.map((w, i) => w - A[i]!);
    const m = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const len = Math.hypot(...m);
    if (len < 1e-9) continue;
    const unit = m.map((x) => x / len);
    const off = Array.from({ length: n }, (_, i) => at(i).reduce((s, x, k) => s + (x - A[k]!) * unit[k]!, 0));
    const way = off.every((o) => o < 1e-5) ? 1 : off.every((o) => o > -1e-5) ? -1 : 0;
    if (way === 0) continue;
    const side = [...unit.map((x) => x * way), way * unit.reduce((s, x, k) => s + x * A[k]!, 0)];
    if (!out.some((o) => o.every((x, i) => Math.abs(x - side[i]!) < 1e-3))) out.push(side);
  }
  return out;
}

const sides = (h: ConvexPiece): number[][] => Array.from({ length: h.planes.length / 4 }, (_, i) => [...h.planes.subarray(i * 4, i * 4 + 4)]);
const sorted = (s: number[][]): string[] => s.map((x) => x.map((v) => (Math.round(v * 200) / 200 + 0).toFixed(3)).join(' ')).sort();

describe('hulls', () => {
  it('has the sides that trying every three of its points gives', () => {
    const r = mulberry32(3);
    for (let round = 0; round < 60; round += 1) {
      const n = 4 + Math.floor(r() * 20);
      const points = Float64Array.from({ length: n * 3 }, (_, i) => (r() - 0.5) * (i % 3 === 1 ? 1 : 3) + 200);
      const hull = hullPiece(points)!;
      const tried = everySide(points);
      expect(hull.planes.length / 4).toBe(tried.length);
      for (const s of sides(hull)) expect(tried.some((t) => t.every((x, i) => Math.abs(x - s[i]!) < 1e-3))).toBe(true);
      // Euler: corners on the hull and sides, less edges, make two.
      const used = new Set(hull.edges);
      expect(used.size + hull.planes.length / 4 - hull.edges.length / 2).toBe(2);
    }
  });

  it('takes a box whose sides hold more points than their corners as six sides', () => {
    const points: number[] = [];
    for (const x of [0, 1, 2]) for (const y of [0, 0.5, 1]) for (const z of [0, 2, 4]) points.push(x, y, z);
    const hull = hullPiece(Float64Array.from(points))!;
    expect(sorted(sides(hull))).toEqual(sorted([[1, 0, 0, 2], [-1, 0, 0, 0], [0, 1, 0, 1], [0, -1, 0, 0], [0, 0, 1, 4], [0, 0, -1, 0]]));
    expect(hull.edges.length / 2).toBe(12);
    expect(hull.straight).toBe(true);
  });

  it('is nothing for points in a plane', () => {
    expect(hullPiece(Float64Array.from([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]))).toBeNull();
    expect(hullPiece(Float64Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]))).toBeNull();
  });
});

describe('pieces', () => {
  const shapes: SolidShape[] = [
    { type: 'box', hx: 1, hy: 0.4, hz: 2 },
    { type: 'sphere', radius: 0.7 },
    { type: 'capsule', radius: 0.3, halfHeight: 0.6 },
    { type: 'cylinder', radius: 0.5, halfHeight: 1 },
    { type: 'convex', points: [0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0] },
    { type: 'mesh', vertices: [0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0], indices: [0, 1, 2, 0, 1, 3] },
    { type: 'heightfield', cellsX: 2, cellsZ: 1, cellX: 1, cellZ: 2, heights: [0, 1, 0.5, 0.2, 2, 1] },
  ];
  const all: SolidShape[] = [...shapes, { type: 'compound', parts: shapes.map((shape, i) => ({ shape: shape as never, position: { x: i, y: 0, z: -i }, rotation: turned('z', 20 * i) })) }];

  it('stand inside the box their body is looked for by, and fill it', () => {
    for (const shape of all) {
      for (const rotation of [turned('y', 0), turned('y', 33), turned('x', 90), turned('z', -61)]) {
        const solid = body('b', shape, { x: 5, y: 2, z: -3 }, rotation);
        const pieces = whole(piecesOf(solid));
        const plan = planBoxOf(solid);
        const [minX, maxX] = [Math.min(...pieces.map((p) => p.minX)), Math.max(...pieces.map((p) => p.maxX))];
        const [minZ, maxZ] = [Math.min(...pieces.map((p) => p.minZ)), Math.max(...pieces.map((p) => p.maxZ))];
        expect(plan.minX).toBeLessThanOrEqual(minX + 1e-6);
        expect(plan.maxX).toBeGreaterThanOrEqual(maxX - 1e-6);
        expect(plan.minZ).toBeLessThanOrEqual(minZ + 1e-6);
        expect(plan.maxZ).toBeGreaterThanOrEqual(maxZ - 1e-6);
        // Not much larger than what is in it (a round body's box is that of the round).
        expect(maxX - minX).toBeGreaterThan((plan.maxX - plan.minX) * 0.6);
        expect(maxZ - minZ).toBeGreaterThan((plan.maxZ - plan.minZ) * 0.6);
      }
    }
  });

  it('are as round as what they stand for, within a fiftieth', () => {
    const [p] = whole(piecesOf(body('c', { type: 'cylinder', radius: 1, halfHeight: 1 }, { x: 0, y: 0, z: 0 }))) as ConvexPiece[];
    for (let a = 0; a < 360; a += 5) {
      const x = 3 * Math.cos((a * Math.PI) / 180);
      const z = 3 * Math.sin((a * Math.PI) / 180);
      expect(Math.abs(Math.sqrt(nearestOn(p!.outline, p!.outline.length / 2, x, z)) - 2)).toBeLessThan(0.02);
    }
    expect(p!.straight).toBe(true);
  });

  it('a ground that is tilted is made of triangles with the same corners', () => {
    const field: SolidShape = { type: 'heightfield', cellsX: 1, cellsZ: 1, cellX: 2, cellZ: 2, heights: [0, 1, 2, 3] };
    const [flat] = whole(piecesOf(body('f', field, { x: 0, y: 0, z: 0 })));
    expect(flat!.kind).toBe('field');
    const [tilted] = whole(piecesOf(body('f', field, { x: 0, y: 0, z: 0 }, turned('y', 90))));
    expect(tilted!.kind).toBe('triangles');
    // A quarter round the upright: x goes to −z.
    expect([tilted!.minX, tilted!.maxX, tilted!.minZ, tilted!.maxZ, tilted!.minY, tilted!.maxY].map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 2, -2, 0, 0, 3]);
  });
});

describe('the nearest place on an outline', () => {
  const square = [0, 0, 2, 0, 2, 2, 0, 2];
  it('is on its side, at its corner, or where one is inside, whichever way round it is listed', () => {
    for (const outline of [square, [0, 0, 0, 2, 2, 2, 2, 0]]) {
      expect(nearestOn(outline, 4, 1, -3)).toBeCloseTo(9);
      expect(nearestPoint).toEqual({ x: 1, z: 0 });
      expect(nearestOn(outline, 4, 5, 6)).toBeCloseTo(25);
      expect(nearestPoint).toEqual({ x: 2, z: 2 });
      expect(nearestOn(outline, 4, 1, 0.5)).toBe(0);
    }
    expect(nearestOn([], 0, 1, 1)).toBe(Infinity);
    expect(nearestOn([1, 1, 3, 1], 2, 2, 3)).toBeCloseTo(4);
  });
});
