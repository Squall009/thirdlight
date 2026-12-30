import { describe, expect, it } from 'vitest';

import * as THREE from 'three';

import { pictureSight } from './voxel-material-sight';
import type { WorldPicture } from './voxel-near-parts';
import { WorldPictures } from './voxel-world-pictures';

describe('the pictures voxel worlds are shown in', () => {
  const camera = (fov: number): THREE.PerspectiveCamera => new THREE.PerspectiveCamera(fov, 2, 0.1, 100);
  const of = (c: THREE.Camera, lines: number) => pictureSight(c.projectionMatrix.elements, lines)!;

  it('say how sharp they show what is near, by their lenses and lines, as sharp as the sharpest of them', () => {
    const pictures = new WorldPictures(new Map(), () => [0, 0, 0]);
    expect(pictures.sight()).toBeNull();
    const [wide, narrow] = [camera(60), camera(12)];
    const first: WorldPicture = { slot: 0, name: null, camera: wide, lines: 1440 };
    pictures.seen([first]);
    expect(pictures.sight()).toEqual(of(wide, 1440));
    pictures.seen([first, { slot: 1, name: null, camera: narrow, lines: 300 }]);
    expect(pictures.sight()!.first).toBe(Math.max(of(wide, 1440).first, of(narrow, 300).first));
    // The lens as it is now, the list of pictures being the same.
    wide.fov = 5;
    wide.updateProjectionMatrix();
    expect(pictures.sight()).toEqual(of(wide, 1440));
    pictures.seen([first, { slot: 1, name: null, camera: narrow }]);
    expect(pictures.sight()).toBeNull();
  });
});
