/**
 * Archived in 48.7 (CoverView.setArchitecture removed with generated architecture): the case moved
 * out of cover-view.test.ts as it stood, cover on a model's upward faces and architecture's floors.
 * Kept as record; not run.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { ScatterRule } from '@thirdlight/project-model';

import { CoverView } from './cover-view';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';

function view(x: number, z: number): CullView {
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  cam.position.set(x, 2, z);
  cam.lookAt(x, 0, z + 10);
  cam.updateMatrixWorld();
  const v = new CullView();
  v.set(cam);
  return v;
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function tuft(): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5), new MeshStandardNodeMaterial()));
  return { glbRoot: root } as unknown as ModelInstance;
}

describe('ground cover on meshes', () => {
  it('grows on a model object\'s upward faces where it settles and on architecture\'s floors, and lets both go', async () => {
    const template = tuft();
    // An 8 × 8 m slab facing up (a plane turned flat inside the model), its object turned a quarter about up.
    const slab = new THREE.Group();
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new MeshStandardNodeMaterial());
    plane.rotation.x = -Math.PI / 2;
    slab.add(plane);
    const world = new THREE.Matrix4().compose(new THREE.Vector3(20, 1, 20), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(1, 1, 1));
    const placed = new Set<THREE.Object3D>();
    const cover = new CoverView({
      template: (id) => (id === 'slab' ? ({ glbRoot: slab } as unknown as ModelInstance) : template),
      place: (r, on) => void (on ? placed.add(r) : placed.delete(r)),
      worldMatrix: (id, out) => (id === 'rock' ? (out.copy(world), true) : false),
    });
    const moss: ScatterRule = { id: 'moss', asset: { assetId: 'tuft' }, density: 2, cover: true, coverDistance: 40 };
    cover.setModel('rock', { asset: { assetId: 'slab' }, scatter: [moss] });
    let eyeX = 20;
    const run = async (frames: number): Promise<void> => {
      for (let i = 0; i < frames; i++) {
        cover.update(view(eyeX, 10));
        await flush();
      }
    };
    // Baked once it has stood still a few frames: about 2 points a m² of its 64.
    await run(4);
    expect(cover.diagnostics().gpu?.pointSets ?? 0).toBe(0);
    await run(12);
    let g = cover.diagnostics().gpu!;
    expect(g.pointsPending).toBe(0);
    expect(g.points / 128).toBeGreaterThan(0.85);
    expect(g.points / 128).toBeLessThan(1.15);
    // Its draws stand where the object stands.
    const drawsOf = (): THREE.Object3D[] => [...placed].filter((r) => r.name.includes(':rock'));
    const at = (): number[][] => drawsOf().map((r) => new THREE.Vector3().setFromMatrixPosition(r.matrixWorld).toArray());
    expect(drawsOf().length).toBeGreaterThan(0);
    expect(at().every((p) => p[0] === 20 && p[2] === 20)).toBe(true);
    // Moved 40 m and settled: its cover is made again there and drawn there, not offset back by the move.
    world.setPosition(60, 1, 20);
    eyeX = 60;
    await run(16);
    expect(cover.diagnostics().gpu!.pointsPending).toBe(0);
    expect(drawsOf().length).toBeGreaterThan(0);
    expect(at()).toEqual(drawsOf().map(() => [60, 1, 20]));
    // A generated floor (6 × 4 m) beside it: its points join, in their own source.
    const floors = Float32Array.from([0, 0, 0, 0, 0, 4, 6, 0, 4, 0, 0, 0, 6, 0, 4, 6, 0, 0]);
    cover.setArchitecture('house', [moss], [10, 0, 10], floors);
    await run(3);
    g = cover.diagnostics().gpu!;
    expect(cover.diagnostics().sources).toBe(2);
    expect((g.points - 128) / 48).toBeGreaterThan(0.6);
    // The object let go (and not realized again): its cover goes; the floors' without rules too.
    cover.setModel('rock', null);
    cover.setArchitecture('house', undefined, [10, 0, 10], null);
    await run(2);
    expect(cover.diagnostics().sources).toBe(0);
    cover.dispose();
  });
});
