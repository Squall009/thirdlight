/** What a pick of the voxel worlds means in the Scene view: which building it met, and when there is none to wait for. */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { structureMet, structureOnRay } from './scene-voxels';

const hit = (world: string, grid: number): ScenePickHit => ({ world, grid, t: 4, cell: [0, 0, 0], normal: [0, 1, 0], record: 1 }) as unknown as ScenePickHit;

/** Two worlds with a building of grid 3 each, the ray's first stop given. */
function voxels(met: ScenePickHit | null, buildings = [{ id: 'inn', world: 'town' }, { id: 'hut', world: 'wood' }]) {
  const asked: number[] = [];
  const structures = buildings.map((b) => ({ ...b, box: null, place: { gridId: 3, position: [0, 0, 0] as const, yawRad: 0 } }));
  return {
    asked,
    mapInput: () => ({ extent: null, structures, plantTiles: [] }),
    pickHit: (_from: THREE.Vector3, _dir: THREE.Vector3, within: number) => {
      asked.push(within);
      return Promise.resolve(met);
    },
  };
}
const ray = [new THREE.Vector3(), new THREE.Vector3(0, -1, 0), 20] as const;

describe('the building a ray meets', () => {
  it('is the object whose grid, in its own world, it stops in first', async () => {
    const v = voxels(hit('wood', 3));
    expect(await structureOnRay(v, ...ray)).toBe('hut');
    expect(v.asked).toEqual([20]);
    expect(structureMet(v, hit('town', 3))?.id).toBe('inn');
  });

  it('is none where the ground is nearer, nothing is met, or its object is not drawn', async () => {
    expect(await structureOnRay(voxels(hit('town', 0)), ...ray)).toBeNull();
    expect(await structureOnRay(voxels(null), ...ray)).toBeNull();
    expect(await structureOnRay(voxels(hit('town', 9)), ...ray)).toBeNull();
  });

  it('is not asked for in a level without buildings: the click need not wait', () => {
    const v = voxels(hit('town', 0), []);
    expect(structureOnRay(v, ...ray)).toBeNull();
    expect(v.asked).toEqual([]);
  });
});
