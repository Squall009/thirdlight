/**
 * The far bricks' shading normal and occlusion as the draw takes them (far-bricks-soft.ts): on a smooth hill made of
 * part-full tops the normal turns smoothly across sample planes and brick faces (an angle bound between points a
 * tenth of a cell apart, where the narrow in-brick normal jumps at every brick face and swings with every cell of
 * height), a building's edges stay sharp, and the hill's open slopes read open where their baked occlusion bands.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample } from './distance-brick-format';
import type { FarBricks } from './far-bricks';
import { farBricksFromFaces } from './far-bricks-faces';
import { farBrickGradient, farBrickOcclusion } from './far-bricks-shade';
import { farOpenOcclusion, farSoftNormal } from './far-bricks-soft';
import { createWorldStore, type PaletteStore } from './palette-store';
import { SHAPE_FULL, VOXEL_ROLE } from './record';

const grid = chunkGrid(32);
const C = DISTANCE_BRICK_CELLS;
const T = DISTANCE_BRICK_SIDE;

/** A round hill over finer x, z in [-24, 88) (finer cells, 30 high, its top at node (16, 15, 16) of node (0, 1, 0)): whole cells under a part-full top. */
function hill(): { store: PaletteStore; height: (x: number, z: number) => number } {
  const height = (x: number, z: number): number => 64 + 30 * Math.exp(-((x - 32) ** 2 + (z - 32) ** 2) / 1800);
  const store = createWorldStore(grid);
  for (let x = -24; x < 88; x++) for (let z = -24; z < 88; z++) {
    const top = height(x + 0.5, z + 0.5);
    const y0 = Math.floor(top);
    for (let y = y0 - 16; y < y0; y++) store.setVoxel(x, y, z, { material: 7, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    const fill = Math.round((top - y0) * SHAPE_FULL);
    if (fill > 0) store.setVoxel(x, y0, z, { material: 9, role: VOXEL_ROLE.terrain, shape: fill, wetness: 0 });
  }
  return { store, height };
}

/** The stored brick holding a node point (cells) and the point in it. */
function brickAt(b: FarBricks, p: readonly number[]): { cell: number[]; q: number[]; block: number } {
  const cell = p.map((c) => Math.min(b.side - 1, Math.max(0, Math.floor((c - 1e-6) / C))));
  return { cell, q: p.map((c, a) => c - cell[a]! * C), block: b.bricks[(cell[2]! * b.side + cell[1]!) * b.side + cell[0]!]! };
}

/** The draw's field at a node point (its brick's trilinear sample; the band where no brick is stored). */
function fieldAt(b: FarBricks, p: readonly number[]): number {
  const { q, block } = brickAt(b, p);
  if (block < 0) return block === -1 ? DISTANCE_BRICK_BAND_VOXELS : -DISTANCE_BRICK_BAND_VOXELS;
  const i = q.map((c) => Math.min(C - 1, Math.max(0, Math.floor(c))));
  const f = q.map((c, a) => Math.min(1, Math.max(0, c - i[a]!)));
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
    sum += (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!) * b.samples[block * DISTANCE_BRICK_SAMPLES + ((i[2]! + dz) * T + i[1]! + dy) * T + i[0]! + dx]!;
  }
  return distanceOfSample(sum, DISTANCE_BRICK_BAND_VOXELS);
}

/** Where a ray straight down at (x, z) meets the surface (node cells). */
function surfaceDown(b: FarBricks, x: number, z: number): number {
  for (let y = 31.99; y > 0; ) {
    const f = fieldAt(b, [x, y, z]);
    if (f < 0.01) return y;
    y -= Math.max(Math.min(f * 0.5, 0.05), 0.002);
  }
  return NaN;
}

const angle = (a: readonly number[], b: readonly number[]): number => (Math.acos(Math.min(1, (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / Math.hypot(a[0]!, a[1]!, a[2]!) / Math.hypot(b[0]!, b[1]!, b[2]!))) * 180) / Math.PI;

/** The narrow normal the draw had (a cell either side, inside the hit's brick). */
function narrowNormal(b: FarBricks, p: readonly number[]): number[] {
  const { q, block } = brickAt(b, p);
  return farBrickGradient(b.samples, block, q);
}

function softNormal(b: FarBricks, p: readonly number[]): number[] {
  const { cell, q } = brickAt(b, p);
  return farSoftNormal(b, cell, q);
}

/** The largest turn (degrees) between the normals of points a tenth of a cell apart along three lines over the hill's flank, and the hits. */
function turns(b: FarBricks, normal: (b: FarBricks, p: readonly number[]) => number[]): { step: number; across: number; points: number[][] } {
  let step = 0;
  let across = 0;
  const points: number[][] = [];
  for (const z of [6.3, 11.1, 16.3]) {
    let last: number[] | null = null;
    let lastX = 0;
    for (let x = 1; x < 31; x += 0.1) {
      const p = [x, surfaceDown(b, x, z), z];
      points.push(p);
      const n = normal(b, p);
      if (last !== null) {
        const a = angle(n, last);
        step = Math.max(step, a);
        // Across a brick face (x 8, 16, 24).
        if (Math.floor(x / C) !== Math.floor(lastX / C)) across = Math.max(across, a);
      }
      last = n;
      lastX = x;
    }
  }
  return { step, across, points };
}

describe('the far bricks\' soft shading', () => {
  it('turns the normal smoothly over a smooth hill: across sample planes and brick faces, a tenth of a cell apart, by under 2°', () => {
    const b = farBricksFromFaces(grid, hill().store, [0, 1, 0], 2);
    const soft = turns(b, softNormal);
    const narrow = turns(b, narrowNormal);
    // The hill's own curvature turns a tenth of a cell by well under half a degree; the narrow normal jumped at faces.
    expect(narrow.across, 'the narrow in-brick normal at a brick face').toBeGreaterThan(5);
    expect(soft.step, 'the soft normal, any two points a tenth of a cell apart').toBeLessThan(2);
    expect(soft.across, 'the soft normal across a brick face').toBeLessThan(2);
    // The swing with each cell of height: the soft normal's departure from its mean over ±1.5 cells, rms, about a
    // third of the narrow one's (contour bands).
    const swing = (normal: (b: FarBricks, p: readonly number[]) => number[]): number => {
      const ns = soft.points.map((p) => {
        const n = normal(b, p);
        const l = Math.hypot(n[0]!, n[1]!, n[2]!);
        return [n[0]! / l, n[1]! / l, n[2]! / l];
      });
      let sum = 0;
      for (let k = 0; k < ns.length; k++) {
        const m = [0, 0, 0];
        for (let j = k - 15; j <= k + 15; j++) if (j >= 0 && j < ns.length && Math.floor(j / 300) === Math.floor(k / 300)) for (let a = 0; a < 3; a++) m[a]! += ns[j]![a]!;
        sum += angle(m, ns[k]!) ** 2;
      }
      return Math.sqrt(sum / ns.length);
    };
    const softSwing = swing(softNormal);
    const narrowSwing = swing(narrowNormal);
    expect(narrowSwing, 'the narrow normal\'s swing (°)').toBeGreaterThan(2);
    expect(softSwing, 'the soft normal\'s swing (°)').toBeLessThan(narrowSwing / 2);
  });

  it('keeps a building\'s edges as the narrow normal draws them: a cell in from the roof\'s edge, and the wall under it', () => {
    // A 10 × 10 × 6 node-cell block of whole wall cells (finer 20 × 12 × 20) on flat ground at node y 8.
    const s = createWorldStore(grid);
    for (let x = -24; x < 88; x++) for (let z = -24; z < 88; z++) for (let y = 68; y < 80; y++) s.setVoxel(x, y, z, { material: 7, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    for (let x = 22; x < 42; x++) for (let z = 22; z < 42; z++) for (let y = 80; y < 92; y++) s.setVoxel(x, y, z, { material: 12, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
    const b = farBricksFromFaces(grid, s, [0, 1, 0], 2);
    // The block spans node x, z 11–21, y 8–14 (node (0, 1, 0) starts at finer y 64): its roof at y 14, its +x wall at x 21.
    for (const z of [13.3, 15.7, 18.2]) {
      for (const d of [0.5, 0.75, 1]) {
        const roof = [21 - d, 14, z];
        const wall = [21, 14 - d, z];
        // Within half a cell of the edge both normals round it alike; from there the narrow one turns to the face.
        expect(angle(softNormal(b, roof), narrowNormal(b, roof)), `roof ${d} in at z ${z}`).toBeLessThan(1);
        expect(angle(softNormal(b, wall), narrowNormal(b, wall)), `wall ${d} under at z ${z}`).toBeLessThan(1);
      }
      for (const d of [2, 3]) expect(angle(softNormal(b, [21 - d, 14, z]), [0, 1, 0]), `roof ${d} in at z ${z}`).toBeLessThan(2);
    }
  });

  it('reads the hill\'s open slopes open where their baked occlusion bands, and keeps a recess dark', () => {
    const b = farBricksFromFaces(grid, hill().store, [0, 1, 0], 2);
    const occ = farBrickOcclusion(b);
    let rawLow = 1;
    let drawnLow = 1;
    for (const z of [6.3, 11.1, 16.3]) for (let x = 1; x < 31; x += 0.25) {
      const p = [x, surfaceDown(b, x, z), z];
      const { q, block } = brickAt(b, p);
      const i = q.map((c) => Math.min(C - 1, Math.floor(c)));
      const f = q.map((c, a) => c - i[a]!);
      let a = 0;
      for (let k = 0; k < 8; k++) {
        const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
        a += (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!) * occ[block * DISTANCE_BRICK_SAMPLES + ((i[2]! + dz) * T + i[1]! + dy) * T + i[0]! + dx]!;
      }
      rawLow = Math.min(rawLow, a / 255);
      drawnLow = Math.min(drawnLow, farOpenOcclusion(a / 255));
    }
    expect(rawLow, 'the baked occlusion on open slopes').toBeLessThan(0.85);
    expect(drawnLow, 'as the draw reads it').toBeGreaterThan(0.99);
    expect(farOpenOcclusion(0.3)).toBeCloseTo(0.4, 5);
  });
});
