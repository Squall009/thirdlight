/**
 * The far fog on numbers (the shader's arithmetic, `farGasSpan` over `FogOps`): a ray's span through a box is taken
 * off where it lies inside the density window's box, so a bank wholly inside the window draws nothing far (the march
 * draws it), one wholly outside draws whole, and one across the window's edge draws exactly the part outside: the
 * window's part and the far part add up to the whole span, for rays from inside the window out in every direction
 * (no gap, no double at the hand-over). With no window every box draws whole; a box wholly inside it is not drawn at
 * all. A ray meets one face turned toward the eye of every box it goes through, whether the eye stands outside the box
 * or in it. The opacity is 1 − e^(−length × density ×
 * extinction). A node's boxes become one box each in its group's geometry (36 indices), at their heights in eighths of
 * the node's cell, with the run's density × the gas's full extinction a metre; nodes taken away leave nothing drawn.
 *
 * A bank is soft, not a slab: drawn by the view from two nodes side by side, its opacity falls toward its outer
 * columns and toward its top, and is the same either side of the two nodes' seam (a face toward gas blends to the
 * neighbours' mean, a face toward none to none). A node arriving beside a drawn one makes the drawn one's face blend
 * again. The sun's part is dimmed by the box's fog above a point toward the sun (through its top alone, so no seam): more at its foot than its top.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, type FarNodeDraw } from '@thirdlight/voxel';
import { CPU_FOG_OPS, type FogSlotLook } from './fog-march';
import * as THREE from 'three/webgpu';
import { farGasCornerX, farGasGeometry, farGasInside, farGasNearOnly, farGasOpacity, farGasPixel, farGasSpan, farGasSunDepth, FarGasView, type FarGasShape } from './voxel-far-gas';

const grid = chunkGrid(32);
const MIST = 31;
const LOOK: FogSlotLook = { colour: [0.8, 0.8, 0.85], perMetre: 0.4, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 };

/** The span's length through `box` from `eye` along `dir` with no window. */
function whole(eye: number[], dir: number[], box: { lo: number[]; hi: number[] }): number {
  return farGasPixel(eye, dir, box, 1, 1, null).length;
}

/** The span's length inside the window's box alone (what the march draws of it). */
function inWindow(eye: number[], dir: number[], box: { lo: number[]; hi: number[] }, win: { lo: number[]; hi: number[] }): number {
  const meet = { lo: box.lo.map((v, i) => Math.max(v, win.lo[i]!)), hi: box.hi.map((v, i) => Math.min(v, win.hi[i]!)) };
  return meet.lo.some((v, i) => v >= meet.hi[i]!) ? 0 : whole(eye, dir, meet);
}

const norm = (v: number[]): number[] => {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
};

describe('the far fog', () => {
  it('is hidden inside the density window: none of a bank inside it, all of one outside, the outside part of one across its edge', () => {
    const win = { lo: [-32, -16, -32], hi: [32, 16, 32] };
    const eye = [0, 2, 0];
    // A bank inside the window, one outside it, one across its +x edge (x 20 … 60).
    const inside = { lo: [5, 0, -4], hi: [15, 4, 4] };
    const outside = { lo: [100, 0, -4], hi: [140, 4, 4] };
    const across = { lo: [20, 0, -4], hi: [60, 4, 4] };
    const dir = norm([1, -0.02, 0]);
    expect(farGasPixel(eye, dir, inside, 1, 1, win).length, 'inside: the march draws it').toBe(0);
    expect(farGasPixel(eye, dir, inside, 1, 1, null).length, 'with no window it draws whole').toBeGreaterThan(9);
    expect(farGasPixel(eye, dir, outside, 1, 1, win).length).toBeCloseTo(whole(eye, dir, outside), 9);
    const far = farGasPixel(eye, dir, across, 1, 1, win).length;
    expect(far, 'the part past x 32').toBeCloseTo((60 - 32) / dir[0]!, 6);
    expect(far + inWindow(eye, dir, across, win), 'no gap, no double').toBeCloseTo(whole(eye, dir, across), 9);
    // Every direction from the eye, and banks across every face of the window: the two parts make the whole.
    const banks = [across, { lo: [-60, -2, -10], hi: [-20, 3, 10] }, { lo: [-5, 10, -5], hi: [5, 40, 5] }, { lo: [-40, -30, 25], hi: [40, -10, 50] }];
    let crossed = 0;
    for (let i = 0; i < 400; i++) {
      const a = (i * 2.399) % (2 * Math.PI);
      const y = ((i % 41) / 20 - 1) * 0.9;
      const d = norm([Math.cos(a), y, Math.sin(a)]);
      for (const b of banks) {
        const w = whole(eye, d, b);
        const f = farGasPixel(eye, d, b, 1, 1, win).length;
        expect(f + inWindow(eye, d, b, win)).toBeCloseTo(w, 6);
        if (f > 0 && f < w - 1e-6) crossed++;
      }
    }
    expect(crossed, 'rays handed over at the edge').toBeGreaterThan(20);
  });

  it('shows a ray one face of each box it goes through, from outside the box and from inside it', () => {
    const node = { level: 2, nx: 1, ny: 0, nz: 2 };
    const geo = farGasGeometry(grid, { level: 2, cell: [0, 0, 0] }, [{ node, boxes: Uint16Array.of(3, 7, 6, 9, 8, 40, 128, MIST) }], () => LOOK);
    const [at, index] = [geo.getAttribute('position'), geo.index!];
    const [lo, hi] = [[70, 2, 142], [76, 10, 146]];
    let s = 11;
    const next = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
    const between = (a: number[], b: number[], over: number): number[] => a.map((v, k) => v - over + (b[k]! - v + 2 * over) * next());
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const met = { inside: 0, outside: 0 };
    for (let k = 0; k < 400; k++) {
      const eye = k % 2 === 0 ? between(lo, hi, -0.01) : between(lo, hi, 9);
      const inside = farGasInside(CPU_FOG_OPS, eye, lo, hi);
      expect(inside).toBe(eye.every((v, i) => v > lo[i]! && v < hi[i]!) ? 1 : 0);
      const dir = norm(between(lo, hi, -0.5).map((v, i) => v - eye[i]! + (inside === 1 ? next() - 0.5 : 0)));
      const ray = new THREE.Ray(new THREE.Vector3(...eye), new THREE.Vector3(...dir));
      const corner = (i: number, out: THREE.Vector3): THREE.Vector3 => {
        const v = index.getX(i);
        return out.set(farGasCornerX(CPU_FOG_OPS, at.getX(v), lo[0]!, hi[0]!, inside), at.getY(v), at.getZ(v));
      };
      // (Three's own test of a ray: the faces turned toward it alone.)
      let faces = 0;
      for (let t = 0; t < index.count; t += 3) if (ray.intersectTriangle(corner(t, a), corner(t + 1, b), corner(t + 2, c), true, new THREE.Vector3()) !== null) faces++;
      expect(faces, `ray ${k}, ${inside === 1 ? 'inside' : 'outside'}`).toBe(1);
      met[inside === 1 ? 'inside' : 'outside']++;
    }
    expect(Math.min(met.inside, met.outside)).toBeGreaterThan(100);
  });

  it('draws nothing of a box wholly inside the window', () => {
    const near = (lo: number[], hi: number[], on = 1): number => farGasNearOnly(CPU_FOG_OPS, lo, hi, [-32, -16, -32], [32, 16, 32], on);
    expect(near([5, 0, -4], [15, 4, 4])).toBe(1);
    expect(near([-32, -16, -32], [32, 16, 32])).toBe(1);
    expect(near([5, 0, -4], [15, 4, 4], 0), 'no window').toBe(0);
    for (const k of [0, 1, 2]) {
      const [lo, hi] = [[-5, -5, -5], [5, 5, 5]];
      lo[k] = -40;
      expect(near(lo, [5, 5, 5]), `past its low side on ${k}`).toBe(0);
      hi[k] = 40;
      expect(near([-5, -5, -5], hi), `past its high side on ${k}`).toBe(0);
    }
  });

  it('takes a box\'s opacity by length, density and extinction, from where the ray meets it or from the eye', () => {
    // The eye inside a box: the span starts at the eye.
    const s = farGasSpan(CPU_FOG_OPS, [0, 0, 0], [1, 0, 0], [-5, -5, -5], [10, 5, 5], [0, 0, 0], [0, 0, 0], 0);
    expect([s.t0, s.t1, s.length]).toEqual([0, 10, 10]);
    expect(farGasOpacity(CPU_FOG_OPS, 10, 0.5, 0.4)).toBeCloseTo(1 - Math.exp(-2), 12);
    expect(farGasPixel([0, 0, 0], [1, 0, 0], { lo: [5, -1, -1], hi: [15, 1, 1] }, 0.5, 0.4, null).opacity).toBeCloseTo(1 - Math.exp(-2), 12);
  });

  it("draws a node's boxes at their heights with the run's extinction, one box each, and nothing once the node goes", () => {
    // Node (1, 0, 2) at level 2 (2 m columns, 64 m a node): a box over columns 3–5 × 7–8, eighths 8 … 40 (2 … 10 m), density 128.
    const node: FarNodeDraw = { level: 2, nx: 1, ny: 0, nz: 2, gas: Uint16Array.of(3, 7, 6, 9, 8, 40, 128, MIST) };
    const geo = farGasGeometry(grid, { level: 2, cell: [0, 0, 0] }, [{ node: { level: 2, nx: 1, ny: 0, nz: 2 }, boxes: node.gas! }], () => LOOK);
    expect(geo.index!.count).toBe(36);
    const lo = geo.getAttribute('farGasLo');
    const hi = geo.getAttribute('farGasHi');
    // Node x starts at cell 128 (64 m): column 3 is 64 + 6 m; z at cell 256 (128 m): column 7 is 128 + 14 m.
    expect([lo.getX(0), lo.getY(0), lo.getZ(0)]).toEqual([70, 2, 142]);
    expect([hi.getX(0), hi.getY(0), hi.getZ(0)]).toEqual([76, 10, 146]);
    expect(lo.getW(0)).toBeCloseTo((128 / 255) * LOOK.perMetre, 6);
    const view = new FarGasView(grid, new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), () => LOOK);
    view.apply([node, { level: 2, nx: 1, ny: 0, nz: 3 }], []);
    expect([view.nodes, view.boxes]).toEqual([1, 1]);
    view.apply([], [{ level: 2, nx: 1, ny: 0, nz: 2 }]);
    expect([view.nodes, view.boxes, view.root.children.length]).toEqual([0, 0, 0]);
    view.dispose();
  });

  it('keeps its boxes through a table sent again for something else, and makes them again when its gas looks different', () => {
    let look: FogSlotLook = LOOK;
    const view = new FarGasView(grid, new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), () => look);
    const boxes = Uint16Array.of(0, 0, 32, 32, 0, 40, 200, MIST);
    view.frame(null, 1);
    view.apply([{ level: 2, nx: 0, ny: 0, nz: 0, gas: boxes }], []);
    const drawn = (): THREE.BufferGeometry => (view.root.children[0] as THREE.Mesh).geometry;
    const first = drawn();
    // One face of a box for each ray: both would lay its fog over the picture twice.
    expect(((view.root.children[0] as THREE.Mesh).material as THREE.Material).side).toBe(THREE.FrontSide);
    for (let t = 2; t < 6; t++) view.frame(null, t);
    expect(drawn()).toBe(first);
    look = { ...LOOK, glow: 3 };
    view.frame(null, 6);
    expect(drawn()).not.toBe(first);
    expect(drawn().getAttribute('farGasLook').getW(0)).toBe(3);
    // A node far off arrives with a newer look before the table's count is told: the first group follows it then.
    look = { ...LOOK, glow: 5 };
    view.apply([{ level: 2, nx: 40, ny: 0, nz: 0, gas: boxes }], []);
    view.frame(null, 7);
    for (const c of view.root.children) expect((c as THREE.Mesh).geometry.getAttribute('farGasLook').getW(0)).toBe(5);
    view.dispose();
  });

  it('draws a bank soft: thinner toward its outer columns and its top, no seam between its nodes, and shaped again when a neighbour comes', () => {
    // Two level-2 nodes side by side on x (64 m each), every column gas 0 … 10 m (eighths 0 … 40) at density 200.
    const full = Uint16Array.of(0, 0, 32, 32, 0, 40, 200, MIST);
    const a: FarNodeDraw = { level: 2, nx: 0, ny: 0, nz: 0, gas: full };
    const b: FarNodeDraw = { level: 2, nx: 1, ny: 0, nz: 0, gas: full };
    const view = new FarGasView(grid, new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), () => LOOK);
    const shapes = (): FarGasShape<number>[] => {
      const geo = (view.root.children[0] as THREE.Mesh).geometry;
      const side = geo.getAttribute('farGasSide');
      const fade = geo.getAttribute('farGasFade');
      const out: FarGasShape<number>[] = [];
      for (let v = 0; v < side.count; v += 8) out.push({ side: [side.getX(v), side.getY(v), side.getZ(v), side.getW(v)], fade: [fade.getX(v), fade.getY(v), fade.getZ(v)] });
      return out;
    };
    view.apply([a], []);
    expect(shapes()[0]!.side, 'alone: open all round').toEqual([0, 0, 0, 0]);
    view.apply([b], []);
    const [sa, sb] = shapes();
    expect(sa!.side, "a's x+ face meets b's gas").toEqual([0, 1, 0, 0]);
    expect(sb!.side).toEqual([1, 0, 0, 0]);
    expect(sa!.fade).toEqual([6, 6, 6]);
    const boxA = { lo: [0, 0, 0], hi: [64, 10, 64] };
    const boxB = { lo: [64, 0, 0], hi: [128, 10, 64] };
    const sigma = (200 / 255) * LOOK.perMetre;
    // Straight down through the bank at x along its middle row.
    const down = (x: number): number => {
      const [box, shape] = x < 64 ? [boxA, sa!] : [boxB, sb!];
      return farGasPixel([x, 50, 32], [0, -1, 0], box, 1, sigma, null, shape).opacity;
    };
    const edge = [0.25, 1.5, 3, 4.5, 5.5, 20].map(down);
    for (let i = 1; i < edge.length; i++) expect(edge[i]!, `thicker ${i} in from the rim`).toBeGreaterThan(edge[i - 1]! + 1e-6);
    expect(edge[0]!, 'the rim lets the ground show').toBeLessThan(0.1 * edge[5]!);
    expect(down(63.9), 'no seam at the nodes').toBeCloseTo(down(64.1), 6);
    expect(down(63.9)).toBeCloseTo(down(40), 6);
    expect(down(127.75)).toBeLessThan(0.1 * down(100));
    // Level through the bank along z, at heights: thinner toward the top, the run's amount kept.
    const level = (y: number): number => farGasPixel([32, y, -50], [0, 0, 1], boxA, 1, sigma, null, sa!).depth;
    const heights = [9.8, 8, 6, 4, 2].map(level);
    for (let i = 1; i < heights.length; i++) expect(heights[i]!).toBeGreaterThanOrEqual(heights[i - 1]!);
    expect(heights[0]!).toBeLessThan(0.05 * heights[4]!);
    let column = 0;
    for (let y = 0.05; y < 10; y += 0.1) column += 0.1 * farGasPixel([32, y, -50], [0, 0, 1], boxA, 1, sigma, null, { side: [1, 1, 1, 1], fade: sa!.fade }).depth / 64;
    expect(column / 10, "a column's mean through its height is its run's density").toBeCloseTo(1, 2);
    // The sun overhead: the bank's foot is under its whole height of fog, its top under none.
    expect([farGasSunDepth(CPU_FOG_OPS, [32, 1, 32], [0, 1, 0], boxA.hi), farGasSunDepth(CPU_FOG_OPS, [32, 9, 32], [0, 1, 0], boxA.hi)]).toEqual([9, 1]);
    // Toward a sun half up the fog above is twice as long, whichever box's side the way crosses: no seam drawn.
    expect(farGasSunDepth(CPU_FOG_OPS, [63.5, 1, 32], [Math.sqrt(0.75), 0.5, 0], boxA.hi)).toBeCloseTo(18, 9);
    view.apply([], [b]);
    expect(shapes()[0]!.side, 'open again once b goes').toEqual([0, 0, 0, 0]);
    view.dispose();
  });
});
