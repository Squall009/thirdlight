/** The box round the land a voxel world's near field draws: what going to the ground and to the whole level frame. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { landTopsBox, VOXEL_CHUNK_KEY } from './voxel-chunk-view';

/** A chunk's draw at `at`: a surface of 8 m by `tall` by 8 m. */
function chunk(at: readonly [number, number, number], tall: number): THREE.Group {
  const surface = new THREE.Mesh(new THREE.BoxGeometry(8, tall, 8).translate(4, tall / 2, 4));
  surface.userData[VOXEL_CHUNK_KEY] = at.join();
  surface.userData['voxelLevel'] = 0;
  const group = new THREE.Group();
  group.position.set(...at);
  group.add(surface);
  group.updateMatrixWorld(true);
  return group;
}

const spans = (near: THREE.Object3D[]): number[][] => {
  const box = landTopsBox(near);
  return [box.min.toArray(), box.max.toArray()];
};

describe('the box round the land drawn', () => {
  it('holds every top where it stands, and nothing else drawn with them', () => {
    // The kit pieces' draw hangs beside the chunks with no surface of its own.
    const pieces = new THREE.Group();
    pieces.add(new THREE.Mesh(new THREE.BoxGeometry(500, 500, 500)));
    expect(spans([chunk([-32, -8, 0], 6), chunk([24, 0, 16], 3), pieces])).toEqual([[-32, -8, 0], [32, 3, 24]]);
  });

  it('does not count how deep the ground goes', () => {
    const side = [-8, -16, -24, -32].map((y) => chunk([0, y, 0], 8));
    expect(spans([...side.reverse(), chunk([8, -8, 0], 8)])).toEqual([[0, -8, 0], [16, 0, 8]]);
  });

  it('is empty where no surface is drawn', () => {
    expect(landTopsBox([]).isEmpty()).toBe(true);
    expect(landTopsBox([new THREE.Group()]).isEmpty()).toBe(true);
  });
});
