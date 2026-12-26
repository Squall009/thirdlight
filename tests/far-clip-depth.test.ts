/**
 * A far face with corners on both sides of the camera (the open sea beside the view, a long side of far ground): its
 * clip depth, worked out node by node as the GPU does, keeps all of the face that lies in front of the camera and gives
 * up what lies behind it, whatever the corners' distances. The clipping works on the straight line between two corners'
 * clip coordinates, so a corner whose depth goes off that line takes the face's visible part along (white gaps in the
 * sea at the horizon, left and right of the view).
 */
import * as THREE from 'three';
import { float } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { FAR_DEPTH_PUSH, farClipZOf, farNdcDepthCpu, pushedClipZ } from '../packages/three-adapter/src/far-depth';
import { evaluate } from './support/tsl-cpu';

const NEAR = 0.1;
const FAR = 1000;
const camera = new THREE.PerspectiveCamera(60, 16 / 9, NEAR, FAR);
camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
camera.updateProjectionMatrix();
const P = camera.projectionMatrix.elements;
const [A, B] = [P[10]!, P[14]!];

const num = (v: number): N => float(v) as unknown as N;
/** The clip z of a corner `w` metres in front of the camera (negative: behind it), in the GPU's 32 bits. */
const clipZ = (w: number): number => evaluate(farClipZOf(num(-w), num(w), num(A), num(B), num(FAR)), Math.fround) as number;
const ownClipZ = (w: number, push: number): number => evaluate(pushedClipZ(num(w), num(A), num(B), push), Math.fround) as number;

describe('a far face with corners on both sides of the camera', () => {
  it.each([[60, 40], [518, 506], [4000, 300], [300, 4000], [64_000, 64_000]])('keeps what lies in front of it, a corner %d m ahead and one %d m behind', (ahead, behind) => {
    const [z0, z1] = [clipZ(ahead), clipZ(-behind)];
    // (The nearest metres of a face kilometres long may go: its far corner's depth is a logarithm's.)
    for (const w of [ahead, ahead * 0.7, ahead * 0.3, ahead * 0.05, 10, ahead > 1000 ? 4 : 0.3]) {
      const t = (ahead - w) / (ahead + behind);
      const z = z0 + (z1 - z0) * t;
      expect(z, `${w} m ahead: past the far plane`).toBeLessThanOrEqual(w);
      expect(z, `${w} m ahead: before the near plane`).toBeGreaterThanOrEqual(0);
    }
    // Its part behind the camera goes, at the near plane.
    const t = (ahead - NEAR / 2) / (ahead + behind);
    expect(z0 + (z1 - z0) * t).toBeLessThan(0);
  });

  it('is the far draws\' depth in front of the camera, and one line through the camera\'s plane', () => {
    for (const w of [0.5, 10, 400, 2000, 30_000]) expect(clipZ(w) / w).toBeCloseTo(farNdcDepthCpu(-w, P, FAR), 6);
    const step = clipZ(2) - clipZ(1);
    expect(clipZ(-1) - clipZ(-2)).toBeCloseTo(step, 4);
    expect(clipZ(1) - clipZ(-1)).toBeCloseTo(2 * step, 4);
    expect(ownClipZ(-3, FAR_DEPTH_PUSH)).toBeCloseTo(clipZ(-3), 6);
  });
});
