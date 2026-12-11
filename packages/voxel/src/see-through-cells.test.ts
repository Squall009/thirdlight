/**
 * See-through's thinned cells on neutral fixtures under a steep follow camera (52°, and 25° of yaw off the walls):
 * every cell between the eye and the body thins however many walls stand there, the wall the subject stands against
 * among them; nothing past the subject across the ground is chosen, a tall wall right behind it under a steeper
 * camera included; a hallway behind a tall outer wall opens.
 */
import { describe, expect, it } from 'vitest';

import { VOXEL_SIZE_M } from './coords';
import { SEE_THROUGH_MASK_EDGE, seeThroughCells, seeThroughMaskOrigin, seeThroughPastSubject, type SeeThroughCellReader, type SeeThroughFocus } from './see-through-cells';

const M = VOXEL_SIZE_M;
const E = SEE_THROUGH_MASK_EDGE;
const HEIGHT = 1.8;
const RADIUS = 0.3;

type Cell = [number, number, number];

const cellsOf = (origin: readonly number[], list: Uint32Array): Cell[] => [...list].map((i) => [origin[0]! + (i % E), origin[1]! + (Math.floor(i / E) % E), origin[2]! + Math.floor(i / (E * E))]);
const reader = (solid: (x: number, y: number, z: number) => boolean): SeeThroughCellReader => ({ solidAt: solid, regionIdAt: () => 0, region: () => null });

/** A subject standing on cell (0, 0, 0) seen by a follow camera `distance` m off, pitched down `pitch`° and turned `yaw`° off −z. */
function follow(pitch: number, yaw: number, distance: number, circle = 2.6): SeeThroughFocus {
  const centre: Cell = [0.5 * M, HEIGHT / 2, 0.5 * M];
  const p = (pitch * Math.PI) / 180;
  const w = (yaw * Math.PI) / 180;
  const off: Cell = [-distance * Math.cos(p) * Math.sin(w), distance * Math.sin(p), -distance * Math.cos(p) * Math.cos(w)];
  return { eye: [centre[0] + off[0], centre[1] + off[1], centre[2] + off[2]], centre, feet: 0, height: HEIGHT, radius: RADIUS, circle, padding: 0.3, perspective: true, cut: false, forward: [-off[0] / distance, -off[1] / distance, -off[2] / distance] };
}

/**
 * The solid cells that hide the body, found apart from the selection: sampled finely along the lines from the eye to
 * points over the body (its upright plane facing the eye) as far as the body's surface, above half its height and in
 * the selection's box.
 */
function hiding(f: SeeThroughFocus, solid: (x: number, y: number, z: number) => boolean): Set<string> {
  const out = new Set<string>();
  const o = seeThroughMaskOrigin(f);
  const dx = f.centre[0] - f.eye[0];
  const dz = f.centre[2] - f.eye[2];
  const l = Math.hypot(dx, dz);
  const side = [-dz / l, dx / l];
  for (let u = -RADIUS * 0.9; u <= RADIUS * 0.9; u += 0.1) for (let v = -HEIGHT * 0.45; v <= HEIGHT * 0.45; v += 0.1) {
    const q = [f.centre[0] + side[0]! * u, f.centre[1] + v, f.centre[2] + side[1]! * u];
    const d = Math.hypot(q[0]! - f.eye[0], q[1]! - f.eye[1], q[2]! - f.eye[2]);
    for (let t = 0; t < d - RADIUS; t += 0.02) {
      const p = [0, 1, 2].map((a) => f.eye[a]! + ((q[a]! - f.eye[a]!) * t) / d);
      const c = p.map((m) => Math.floor(m / M)) as Cell;
      if ((c[1] + 1) * M <= f.feet + HEIGHT / 2 || c.some((x, a) => x < o[a]! || x >= o[a]! + E) || !solid(...c)) continue;
      out.add(c.join(','));
    }
  }
  return out;
}

/** The solid cells of a wall across the view at row `z` whose middles lie in the inner half of the circle (projected to the subject's distance) and above half the subject's height. */
function innerCells(f: SeeThroughFocus, solid: (x: number, y: number) => boolean, z: number): Cell[] {
  const d = [f.centre[0] - f.eye[0], f.centre[1] - f.eye[1], f.centre[2] - f.eye[2]];
  const dist = Math.hypot(d[0]!, d[1]!, d[2]!);
  const a = d.map((v) => v / dist);
  const out: Cell[] = [];
  for (let x = -30; x <= 30; x++) for (let y = 0; y < 40; y++) {
    if ((y + 1) * M <= f.feet + HEIGHT / 2 || !solid(x, y)) continue;
    const v = [(x + 0.5) * M - f.eye[0], (y + 0.5) * M - f.eye[1], (z + 0.5) * M - f.eye[2]];
    const depth = v[0]! * a[0]! + v[1]! * a[1]! + v[2]! * a[2]!;
    const perp = Math.hypot(v[0]! - a[0]! * depth, v[1]! - a[1]! * depth, v[2]! - a[2]! * depth);
    if ((perp * dist) / depth <= f.circle / 2) out.push([x, y, z]);
  }
  return out;
}

/** How far a cell's nearest corner lies past the subject across the ground (metres; the selection's own allowance is the radius). */
const pastSubject = (f: SeeThroughFocus, c: Cell): number => {
  const d = [f.centre[0] - f.eye[0], f.centre[1] - f.eye[1], f.centre[2] - f.eye[2]];
  const n = Math.hypot(d[0]!, d[1]!, d[2]!);
  const a: Cell = [d[0]! / n, d[1]! / n, d[2]! / n];
  return seeThroughPastSubject([(a[0] > 0 ? c[0] : c[0] + 1) * M, 0, (a[2] > 0 ? c[2] : c[2] + 1) * M], f.centre, a);
};

describe('see-through cells: every layer between the eye and the subject', () => {
  // Walls across the view, 10 m (20 cells) tall: one the subject stands against (its face 0.25 m in front of the body's
  // middle), one 2.5 m and one 5 m in front of it, 30 m long.
  const across = (zs: readonly number[]) => (x: number, y: number, z: number): boolean => y < 0 || (y < 20 && zs.includes(z) && Math.abs(x) <= 30);

  for (const [name, zs] of [['two walls', [-1, -5]], ['three walls', [-1, -5, -10]]] as const) {
    for (const yaw of [0, 25]) {
      it(`${name}, 52° pitch, ${yaw}° yaw: every cell hiding the body thins, in every wall, the one the subject stands against too`, () => {
        const solid = across(zs);
        const f = follow(52, yaw, 14);
        const out = seeThroughCells(f, reader(solid));
        expect(out.truncated).toBe(false);
        const chosen = new Set(cellsOf(out.origin, out.see).map((c) => c.join(',')));
        const hide = hiding(f, solid);
        for (const z of zs) expect([...hide].filter((k) => k.endsWith(`,${z}`)).length).toBeGreaterThan(0);
        const missed = [...hide].filter((k) => !chosen.has(k));
        expect(missed).toEqual([]);
        // Each wall thins as a run round the hiding cells, not only on the rays: every one of its cells in the inner half
        // of the circle and above half the subject's height, the wall the subject stands against as whole as the others.
        for (const z of zs) {
          const inner = innerCells(f, (x, y) => solid(x, y, z), z);
          expect(inner.length).toBeGreaterThan(4);
          expect(inner.filter((c) => !chosen.has(c.join(',')))).toEqual([]);
        }
      });
    }
  }

  it('a hallway behind a tall outer wall: the 4 m wall between a steep camera and the subject 0.75 m behind it thins over the body', () => {
    // The outer wall at z −2 (its face 0.75 m before the body's middle), a hallway 2 m wide, the inner wall at z 3.
    const solid = (x: number, y: number, z: number): boolean => y < 0 || (y < 8 && (z === -2 || z === 3) && Math.abs(x) <= 30);
    const f = follow(52, 25, 10.5);
    const out = seeThroughCells(f, reader(solid));
    const hide = hiding(f, solid);
    expect(hide.size).toBeGreaterThan(0);
    const chosen = new Set(cellsOf(out.origin, out.see).map((c) => c.join(',')));
    expect([...hide].filter((k) => !chosen.has(k))).toEqual([]);
    // The inner wall behind the subject stays.
    expect(cellsOf(out.origin, out.see).filter((c) => c[2] === 3)).toEqual([]);
  });
});

describe('see-through cells: nothing behind the subject', () => {
  // A closed room round the subject: walls at z −2 (in front), z 1 (its face 0.25 m behind the body's middle, against
  // its back), x ±8; all 6 m tall, so the run across the front wall's top and the side walls reaches round to the back.
  const room = (x: number, y: number, z: number): boolean => y < 0 || (y < 12 && (((z === -2 || z === 1) && Math.abs(x) <= 8) || (Math.abs(x) === 8 && z >= -2 && z <= 1)));

  for (const pitch of [35, 52, 70]) {
    it(`${pitch}° pitch: no cell past the subject across the ground, the wall at its back among them; the front wall thins`, () => {
      const f = follow(pitch, 0, 10.5);
      const out = seeThroughCells(f, reader(room));
      const cells = cellsOf(out.origin, out.see);
      expect(cells.filter((c) => c[2] === -2).length).toBeGreaterThan(0);
      expect(cells.filter((c) => c[2] === 1)).toEqual([]);
      for (const c of cells) expect(pastSubject(f, c)).toBeLessThanOrEqual(RADIUS + 1e-9);
    });
  }

  it('a camera straight above: the slab over the head thins on both sides of the subject (no ground direction to be behind along)', () => {
    const slab = (x: number, y: number, z: number): boolean => y < 0 || (y === 8 && Math.abs(x) <= 20 && Math.abs(z) <= 20);
    const f = follow(90, 0, 12);
    const out = seeThroughCells(f, reader(slab));
    const cells = cellsOf(out.origin, out.see);
    expect(cells.some((c) => c[2] >= 2)).toBe(true);
    expect(cells.some((c) => c[2] <= -2)).toBe(true);
  });
});
