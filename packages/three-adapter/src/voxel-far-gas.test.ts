/**
 * The far fog on numbers (the shader's arithmetic, `farGasSpan` over `FogOps`): a ray's span through a box is taken
 * off where it lies inside the density window's box, so a bank wholly inside the window draws nothing far (the march
 * draws it), one wholly outside draws whole, and one across the window's edge draws exactly the part outside: the
 * window's part and the far part add up to the whole span, for rays from inside the window out in every direction
 * (no gap, no double at the hand-over). With no window every box draws whole. A face takes its box's span once: the
 * face toward the eye from outside, the face away from it from inside. The opacity is 1 − e^(−length × density ×
 * extinction). A node's boxes become one box each in its group's geometry (36 indices), at their heights in eighths of
 * the node's cell, with the run's density × the gas's full extinction a metre; nodes taken away leave nothing drawn.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, type FarNodeDraw } from '@thirdlight/voxel';
import { CPU_FOG_OPS, type FogSlotLook } from './fog-march';
import { farGasFaceCounts, farGasGeometry, farGasOpacity, farGasPixel, farGasSpan, FarGasView } from './voxel-far-gas';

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

  it('takes a box once a ray (the face toward the eye from outside, away from it from inside) and its opacity by length, density and extinction', () => {
    expect([farGasFaceCounts(true, 3), farGasFaceCounts(false, 3), farGasFaceCounts(true, 0), farGasFaceCounts(false, 0)]).toEqual([true, false, false, true]);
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
});
