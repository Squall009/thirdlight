/**
 * The near field against the far field's depth when the lens's far plane is short: the far draws' depth is the
 * camera's own only up to the split (far-depth.ts), so a near surface past it sorted behind the far hits that lie
 * behind it (the demo's 100 m lens: a far box's face 150 m away drawn over the ground 80 m away). The frame sets the
 * projection's far plane to at least the near cover's reach over the split (adapter-frame.ts), from the cover as sent.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, VOXEL_SIZE_M, type NearCoverWire } from '@thirdlight/voxel';
import { FAR_DEPTH_SPLIT, farNdcDepthCpu, farPlaneHolding, ViewFarPlane } from './far-depth';
import type { VoxelDrawnLevels } from './stamped-draw-cut';
import { FarCover } from './voxel-far-common';
import { nearReachOf } from './voxel-world-draws';

const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;

/** A cover of `size` chunks from `min`, hidden inside and its outer ring the edge. */
function cover(min: [number, number, number], size: [number, number, number]): FarCover {
  const c = new FarCover(grid, new FloatingOrigin({ grid }));
  const cells = new Uint8Array(size[0] * size[1] * size[2]);
  for (let z = 0; z < size[2]; z++) for (let y = 0; y < size[1]; y++) for (let x = 0; x < size[0]; x++) {
    const ring = x === 0 || z === 0 || x === size[0] - 1 || z === size[2] - 1;
    cells[x + size[0] * (y + size[1] * z)] = ring ? NEAR_COVER_EDGE : NEAR_COVER_HIDDEN;
  }
  const wire: NearCoverWire = { min, size, cells, levels: new Uint8Array(cells.length) };
  c.set(wire);
  return c;
}

/** The demo's cover at its cut camera (as dumped from a play at low): 22 × 10 × 22 chunks of 16 m. */
const DEMO_MIN: [number, number, number] = [164, -3, 10];
const DEMO_SIZE: [number, number, number] = [22, 10, 22];
const EYE: [number, number, number] = [2804.5, 39.05, 329.05];

/** A world's far view: its root at the page's origin, as the main world's stands. */
const page = (c: FarCover): { cover: FarCover; root: THREE.Group } => ({ cover: c, root: new THREE.Group() });

/** A structure grid's far view: its cover in the grid's frame, its root under the grid's root placed at `at`, turned by `yawRad`. */
function placed(c: FarCover, at: [number, number, number], yawRad: number): { cover: FarCover; root: THREE.Group } {
  const grid = new THREE.Group();
  grid.position.set(...at);
  grid.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;
  grid.add(root);
  return { cover: c, root };
}

/** Pairs (a near surface `d` metres along the view axis, a far hit behind it at `D`) where the far hit's depth is in front. */
function wrongOrder(far: number, nearUpTo: number): number {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, far);
  camera.updateProjectionMatrix();
  const e = camera.projectionMatrix.elements;
  const ndc = (x: number): number => -e[10]! + e[14]! / x;
  let wrong = 0;
  for (let d = 1; d <= Math.min(nearUpTo, far); d += 1) {
    for (let D = d + 1; D <= 64_000; D *= 1.07) if (farNdcDepthCpu(-D, e, far) < ndc(d)) wrong++;
  }
  return wrong;
}

describe('the near field sorts in front of the far field behind it', () => {
  it('reaches the farthest corner of the cover from the eye, null before a cover is sent, the most of every world', () => {
    const none = new FarCover(grid, new FloatingOrigin({ grid }));
    expect(none.reachFrom(0, 0, 0)).toBeNull();
    const c = cover(DEMO_MIN, DEMO_SIZE);
    const reach = c.reachFrom(...EYE)!;
    let corners = 0;
    let farthest = 0;
    for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) {
      const p = [DEMO_MIN[0] + i * DEMO_SIZE[0], DEMO_MIN[1] + j * DEMO_SIZE[1], DEMO_MIN[2] + k * DEMO_SIZE[2]].map((v) => v * CHUNK_M);
      const d = Math.hypot(p[0]! - EYE[0], p[1]! - EYE[1], p[2]! - EYE[2]);
      farthest = Math.max(farthest, d);
      if (d <= reach + 1e-9) corners++;
    }
    expect(corners).toBe(8);
    expect(reach).toBeCloseTo(farthest, 6);
    // A second, smaller world near the first: the farthest of the two.
    const small = cover([170, 0, 18], [2, 2, 2]);
    expect(nearReachOf([page(small)], ...EYE)).toBeLessThan(reach);
    expect(nearReachOf([page(c), page(small)], ...EYE)).toBe(reach);
    expect(nearReachOf([page(none)], ...EYE)).toBeNull();
    expect(nearReachOf([], ...EYE)).toBeNull();
  });

  it('measures a structure grid\'s cover where the grid stands, not from the page\'s origin', () => {
    // A grid at 2,800 m with a cover of 2 × 1 × 2 chunks from its own origin; the eye 10 m off its corner.
    const at: [number, number, number] = [2800, 0, 0];
    const own = cover([0, 0, 0], [2, 1, 2]);
    const eye: [number, number, number] = [2790, 5, -10];
    // Its placed corners, counted: the reach is the farthest of them from the eye, within a cell.
    const side = 2 * CHUNK_M;
    let farthest = 0;
    for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) farthest = Math.max(farthest, Math.hypot(at[0] + i * side - eye[0], j * CHUNK_M - eye[1], k * side - eye[2]));
    const reach = nearReachOf([placed(own, at, 0)], ...eye)!;
    expect(Math.abs(reach - farthest)).toBeLessThan(VOXEL_SIZE_M);
    expect(reach).toBeLessThan(100);
    // Measured in the page's frame as if unplaced it would be about the eye's distance from the origin.
    expect(nearReachOf([page(own)], ...eye)!).toBeGreaterThan(2700);
    // Turned a quarter: the cover lies along -x from the grid's place; the reach follows it.
    const turned = nearReachOf([placed(own, at, Math.PI / 2)], 2800 - side / 2, 0, -side / 2)!;
    expect(Math.abs(turned - Math.hypot(side / 2, CHUNK_M, side * 1.5))).toBeLessThan(VOXEL_SIZE_M);
  });

  it('the demo: the world\'s cover and two grids placed near the eye far from the origin hold the far plane at twice the world\'s reach', () => {
    const world = cover(DEMO_MIN, DEMO_SIZE);
    const worldReach = world.reachFrom(...EYE)!;
    const store = placed(cover([0, 0, 0], [2, 1, 2]), [2790, 30, 300], 0.4);
    const pump = placed(cover([0, 0, 0], [1, 1, 1]), [2850, 30, 380], -1.1);
    const reach = nearReachOf([page(world), store, pump], ...EYE)!;
    expect(reach).toBe(worldReach);
    expect(Math.round(worldReach)).toBe(271);
    expect(Math.floor(Math.max(100, farPlaneHolding(reach)))).toBe(542);
  });

  it('with the lens 100 m far plane far hits behind near surfaces past 50 m sort in front; with the far plane the reach asks, none', () => {
    const reach = cover(DEMO_MIN, DEMO_SIZE).reachFrom(...EYE)!;
    // The lens alone: the split at 50 m, inside the near field.
    expect(wrongOrder(100, reach)).toBeGreaterThan(0);
    expect(wrongOrder(100, 100 * FAR_DEPTH_SPLIT)).toBe(0);
    // The frame's far plane: every near surface out to the cover's reach (and the lens's own) in front of what lies behind it.
    const far = Math.max(100, farPlaneHolding(reach));
    expect(far * FAR_DEPTH_SPLIT).toBeCloseTo(reach, 9);
    expect(wrongOrder(far, reach)).toBe(0);
    // A lens already past it is kept.
    expect(Math.max(1500, farPlaneHolding(reach))).toBe(1500);
  });

  it('sets the far plane from the lens each frame, never from last frame\'s raised one', () => {
    // The world's near reach as the page's drawn levels answer it (a fake: the reach the frame reads next).
    let reach: number | null = 271;
    const levels: Pick<VoxelDrawnLevels, 'nearReach'> = { nearReach: () => reach };
    const frame = (plane: ViewFarPlane, camera: THREE.PerspectiveCamera, lensFar: number | null): number => {
      if (lensFar !== null) {
        plane.setLens(camera, lensFar);
        camera.far = lensFar;
      }
      return plane.apply(camera, levels.nearReach!(0, 0, 0));
    };
    // A lens of 100 m: raised to twice the reach, back to the lens's own once no world draws near.
    const lensed = new ViewFarPlane();
    const a = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    expect(frame(lensed, a, 100)).toBe(542);
    reach = null;
    expect(frame(lensed, a, 100)).toBe(100);
    // A lens past it is kept.
    reach = 271;
    expect(frame(lensed, a, 1500)).toBe(1500);
    // No lens: from the camera's first far (100 m), down as the reach shrinks, back to it when none (no ratchet).
    const bare = new ViewFarPlane();
    const b = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const fars: number[] = [];
    for (const r of [271, 100, null]) {
      reach = r;
      fars.push(frame(bare, b, null));
    }
    expect(fars).toEqual([542, 200, 100]);
    // A far plane its host sets between frames is the one raised from then on.
    b.far = 1000;
    reach = 271;
    expect(frame(bare, b, null)).toBe(1000);
    reach = 600;
    expect(frame(bare, b, null)).toBe(1200);
    reach = null;
    expect(frame(bare, b, null)).toBe(1000);
  });

  it('keeps each camera\'s lens far apart: a swap from A to B and back finds A\'s own lens, not the far it raised', () => {
    let reach: number | null = 271;
    const plane = new ViewFarPlane();
    const a = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const b = new THREE.PerspectiveCamera(60, 1, 0.1, 300);
    // No lens from a brain: each camera's own far plane is its lens (the editor's view camera, a scene camera).
    expect(plane.apply(a, reach)).toBe(542);
    expect(a.far).toBe(542);
    expect(plane.apply(b, reach)).toBe(542);
    // Back to A, its far still the raised 542: its lens stays 100, so the plane comes down with the reach.
    reach = 100;
    expect(plane.apply(a, reach)).toBe(200);
    reach = null;
    expect(plane.apply(a, reach)).toBe(100);
    expect(plane.apply(b, reach)).toBe(300);
    // Many swaps never ratchet either camera.
    for (let i = 0; i < 5; i += 1) {
      plane.apply(a, 271);
      plane.apply(b, 271);
    }
    expect([plane.apply(a, null), plane.apply(b, null)]).toEqual([100, 300]);
  });
});
