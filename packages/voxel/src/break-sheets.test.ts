/**
 * A hole in a wall of thin sheets (a material whose edge is `sheet`): what is
 * left of it are torn sheets with a hollow between them. Whoever looks at it
 * from the open air sees the front of something, its rims curl out of the
 * wall, two units that meet draw the same, and rays and bodies meet the
 * sheets and pass what is torn.
 */
import { describe, expect, it } from 'vitest';
import { mulberry32 } from '@thirdlight/shared';
import { BREAK_STEPS } from './carved-break';
import { COLLISION_STEPS_PER_CELL, type DerivedData } from './derived-data';
import { SURFACE_INSIDE } from './derived-mesh';
import { SHAPE_FULL } from './record';
import { breakOf, CONCRETE, EDGE, HI, hit, LO, LOOKS, meshOf, meshWhole, pointsOf, put, sections, STEPS, table, wall, whole, WOOD, Z, type Mesh, type Shape } from './test-broken-walls';
import type { PaletteStore } from './palette-store';

const SHEET = table('sheet');
/** A room's corner: the wall at {@link Z}, one that runs back from it and a roof over both, with a hole where they meet. */
function corner(): PaletteStore {
  const s = wall(() => 0);
  const inHole = (x: number, y: number, z: number, material: number): void => {
    const d = Math.hypot(x - 14, y - 16, z - 17);
    put(s, x, y, z, d < 2.3 ? 0 : d < 3 ? 2 : d < 3.8 ? 5 : d < 4.8 ? 9 : SHAPE_FULL, material);
  };
  for (let x = 10; x < 24; x++) for (let y = 8; y < 18; y++) inHole(x, y, Z, CONCRETE);
  for (let z = Z + 1; z < 24; z++) for (let y = 8; y < 18; y++) inHole(12, y, z, CONCRETE);
  for (let x = 12; x < 24; x++) for (let z = Z; z < 24; z++) inHole(x, 18, z, CONCRETE);
  return s;
}
const FRONT = hit(16, 15, 2.6), BACK = hit(16, 15, 1.2, 2);
const WALLS: readonly (readonly [string, PaletteStore])[] = [
  ['a wall one cell thick', wall(hit(15.6, 16.3, 2.2))],
  ['a wall two cells thick', wall((x, y, z) => (z === Z ? FRONT : BACK)(x, y, z), 2)],
  ['a room', corner()],
  ['a wall with carved cells in it', wall(hit(16, 16, 1.8, 2), 1, (x, y) => (x === 13 || y === 19 ? WOOD : CONCRETE))],
];

/** A mesh's triangles for rays: a corner, the two edges from it and the face's way each, in cells. */
function facesOf(m: Mesh): Float64Array {
  const out = new Float64Array(m.triangles.length * 12);
  m.triangles.forEach((t, k) => {
    const [a, b, c] = t.map((v) => m.at[v]!) as [number[], number[], number[]];
    const u = b.map((q, i) => (q - a[i]!) / STEPS), w = c.map((q, i) => (q - a[i]!) / STEPS);
    out.set([...a.map((q) => q / STEPS), ...u, ...w, u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!], k * 12);
  });
  return out;
}
/** How far along a ray (cells) the first triangle lies that faces it, and the first seen from behind. */
function firstFaces(f: Float64Array, [ox, oy, oz]: readonly [number, number, number], [dx, dy, dz]: readonly [number, number, number]): { front: number; back: number } {
  let front = Infinity, back = Infinity;
  for (let k = 0; k < f.length; k += 12) {
    const det = -(f[k + 9]! * dx + f[k + 10]! * dy + f[k + 11]! * dz);
    if (Math.abs(det) < 1e-9) continue;
    const x = ox - f[k]!, y = oy - f[k + 1]!, z = oz - f[k + 2]!;
    const far = (x * f[k + 9]! + y * f[k + 10]! + z * f[k + 11]!) / det;
    if (far < 0 || far >= (det > 0 ? front : back)) continue;
    const mx = y * dz - z * dy, my = z * dx - x * dz, mz = x * dy - y * dx;
    const p = (f[k + 6]! * mx + f[k + 7]! * my + f[k + 8]! * mz) / det, q = -(f[k + 3]! * mx + f[k + 4]! * my + f[k + 5]! * mz) / det;
    if (p < -1e-9 || q < -1e-9 || p + q > 1 + 1e-9) continue;
    if (det > 0) front = far;
    else back = far;
  }
  return { front, back };
}

describe('the sheets a break leaves', () => {
  it('turn a face to whoever looks at them from the open air: nothing of them is seen from behind, and nothing through them', () => {
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (const [name, s] of WALLS) {
      const faces = facesOf(meshWhole(s, table('sheet', [{ ...LOOKS, material: WOOD, edge: 'ragged' }])));
      const roll = mulberry32(3);
      let looks = 0, through = 0;
      while (looks < 400) {
        const from = [16, 16, Z + 0.5].map((q) => q + (roll() - 0.5) * 14) as [number, number, number];
        s.voxelAt(Math.floor(from[0]), Math.floor(from[1]), Math.floor(from[2]), v);
        // From the open air, and not from between two flaps.
        if (v.shape !== 0 || Math.abs(from[2] - Z - 0.5) < 1.5) continue;
        const to = [16, 16, Z + 0.5].map((q, k) => q + (roll() - 0.5) * (k === 2 ? 2 : 9) - from[k]!);
        const long = Math.hypot(...to);
        const { front, back } = firstFaces(faces, from, to.map((q) => q / long) as [number, number, number]);
        looks++;
        if (front === Infinity) through++;
        // The two sides of a sheet meet where it is torn, and a folded flap may touch itself: what faces is as near as the hand's breadth.
        expect(back, `${name}, from ${from.join()}`).toBeGreaterThan(Math.min(front, 1e9) - 0.08);
      }
      expect(through, name).toBeGreaterThan(10);
    }
  });

  it('are the same from a chunk\'s sections as from the whole chunk, on both their sides', () => {
    for (const [name, s] of WALLS) {
      const one = meshWhole(s, SHEET);
      const sides = [one.triangles.filter((t) => one.crack[t[0]!]! === SURFACE_INSIDE).length, one.triangles.length];
      expect(sides[0], name).toBeGreaterThan(200);
      expect(breakOf(meshOf(sections(s, SHEET))), name).toEqual(breakOf(one));
    }
  });

  it('curl out of the wall where they are torn, and nowhere else', () => {
    const m = meshWhole(WALLS[0]![1], SHEET);
    // To both sides of the wall, by up to a cell.
    const off = m.at.map(([, , z]) => z! / STEPS - Z);
    expect([Math.min(...off) < -0.3, Math.min(...off) > -1, Math.max(...off) > 1.3, Math.max(...off) < 2]).toEqual([true, true, true, true]);
    // What reaches out of it names a cell the hole has hurt, for nothing else says what it is made of there.
    m.at.forEach((_, v) => {
      if (off[v]! > -0.1 && off[v]! < 1.1) return;
      expect(m.owner[v]![2]).toBe(Z);
      expect(Math.hypot(m.owner[v]![0]! + 0.5 - 15.6, m.owner[v]![1]! + 0.5 - 16.3)).toBeLessThan(5);
    });
    // A flap has an outer side and, close behind it, an inner one.
    const outer = m.triangles.filter((t) => m.owner[t[0]!] !== null && m.crack[t[0]!]! < SURFACE_INSIDE), inner = m.triangles.filter((t) => m.crack[t[0]!] === SURFACE_INSIDE);
    expect(outer.length).toBeGreaterThan(100);
    const near = (p: number, q: number): boolean => m.at[p]!.every((c, k) => Math.abs(c - m.at[q]![k]!) < 0.04 * STEPS);
    expect(outer.filter(([p, q, r]) => !inner.some((t) => near(p!, t[0]!) && near(q!, t[2]!) && near(r!, t[1]!)))).toEqual([]);
  });

  it('have nothing between them, in a wall two cells thick a sheet on both sides of each layer', () => {
    const N = EDGE * BREAK_STEPS;
    const shape: Shape = hit(16, 16, 2);
    for (const deep of [1, 2]) {
      const points = pointsOf(whole(wall(shape, deep), SHEET));
      const stands = (x: number, y: number, z: number): number => points[(x * N + z) * N + y]!;
      // Cells beside a hurt one whose neighbours in the wall are all there: their points through the wall.
      const layers = Array.from({ length: deep * BREAK_STEPS }, () => 0);
      let cells = 0;
      for (let x = LO + 1; x < HI - 1; x++) for (let y = LO + 1; y < HI - 1; y++) {
        const round = [shape(x, y, Z), shape(x - 1, y, Z), shape(x + 1, y, Z), shape(x, y - 1, Z), shape(x, y + 1, Z)];
        if (round.includes(0) || Math.min(...round) === SHAPE_FULL || Math.min(...round) > 11) continue;
        cells++;
        for (let k = 0; k < 16; k++) layers.forEach((_, z) => (layers[z]! += stands(x * 4 + (k & 3), y * 4 + (k >> 2), Z * 4 + z)));
      }
      expect(cells).toBeGreaterThan(20);
      expect(layers.map((n) => n > cells * 4)).toEqual(layers.map((_, z) => z % 4 === 0 || z % 4 === 3));
      expect(layers.filter((_, z) => z % 4 === 1 || z % 4 === 2).every((n) => n === 0)).toBe(true);
    }
  });

  it('are torn cleanly: hardly a slit one point wide is left in them', () => {
    const N = EDGE * BREAK_STEPS;
    let slits = 0, torn = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const shape = hit(16, 16, 1 + (seed % 3), seed);
      const points = pointsOf(whole(wall(shape), SHEET));
      for (let x = LO * 4 + 1; x < HI * 4 - 1; x++) for (let y = LO * 4 + 1; y < HI * 4 - 1; y++) {
        if (shape(x >> 2, y >> 2, Z) === 0 || points[(x * N + Z * 4) * N + y] === 1) continue;
        torn++;
        let on = 0;
        for (let k = 0; k < 9; k++) if (k !== 4) on += points[((x + Math.floor(k / 3) - 1) * N + Z * 4) * N + y + (k % 3) - 1]!;
        if (on >= 6) slits++;
      }
    }
    expect(torn).toBeGreaterThan(2000);
    expect(slits / torn).toBeLessThan(0.01);
  });

  it('stop a body where they stand whole, and let it by where all of one is gone', () => {
    const boxesOf = (d: DerivedData): Set<number> => {
      const covered = new Set<number>();
      const { boxes } = d.collision;
      for (let o = 0; o < boxes.length; o += 6) {
        const b = Array.from(boxes.subarray(o, o + 6), (v) => (v * 2) / COLLISION_STEPS_PER_CELL);
        for (let x = b[0]!; x < b[3]!; x++) for (let y = b[1]!; y < b[4]!; y++) for (let z = b[2]!; z < b[5]!; z++) covered.add((x * 64 + z) * 64 + y);
      }
      return covered;
    };
    const d = whole(WALLS[0]![1], SHEET);
    const points = pointsOf(d), covered = boxesOf(d);
    const N = EDGE * BREAK_STEPS;
    let stopped = 0, open = 0;
    for (let x = LO * 2; x < HI * 2; x++) for (let y = LO * 2; y < HI * 2; y++) for (let z = Z * 2; z < (Z + 1) * 2; z++) {
      // The sheet's four points in this eighth.
      let on = 0;
      for (let k = 0; k < 4; k++) on += points[((x * 2 + (k & 1)) * N + (z % 2 === 0 ? Z * 4 : Z * 4 + 3)) * N + y * 2 + (k >> 1)]!;
      const met = covered.has((x * 64 + z) * 64 + y);
      if (on === 4) {
        expect(met, `eighth ${x}, ${y}, ${z}`).toBe(true);
        stopped++;
      } else if (on === 0 && !met) open++;
    }
    expect(stopped).toBeGreaterThan(1000);
    expect(open).toBeGreaterThan(100);
  });
});
