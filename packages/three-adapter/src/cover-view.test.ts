/**
 * Ground cover on meshes, through the one GPU renderer: a model object's
 * upward faces get point sets (made on the page
 * here, the worker's generator), drawn per ring, and are let go with their
 * objects. The vertex stage's WGSL builds.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { bakeCoverPoints, coverPointAt, type ScatterRule } from '@thirdlight/project-model';

import { chunksNear, COVER_DRAW_KEY, coverPointsPlacement, installCoverPlacement } from './cover-gpu';
import { planCover } from './cover-placement';
import { CoverView } from './cover-view';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';
import { EyeNodes } from './view-eyes';

const GRASS: ScatterRule = { id: 'grass', asset: { assetId: 'tuft' }, density: 2, cover: true, coverDistance: 40 };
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

describe('the chunks round several eyes', () => {
  it('are those round each, one that lies near two only once', () => {
    const one = chunksNear([[8, 8]], 10, 16, 16);
    expect(one).toHaveLength(9);
    expect(chunksNear([[8, 8], [8, 8]], 10, 16, 16)).toEqual(one);
    const two = chunksNear([[8, 8], [40, 8]], 10, 16, 16);
    expect(two).toHaveLength(15);
    expect(new Set(two.map(String)).size).toBe(15);
    expect(chunksNear([[8, 8], [808, 8]], 10, 16, 16)).toHaveLength(18);
  });
});

describe('ground cover on meshes', () => {

  it('grows on a model object\'s upward faces where it settles, and lets them go', async () => {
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
    const g = cover.diagnostics().gpu!;
    expect(g.pointsPending).toBe(0);
    expect(g.points / 128).toBeGreaterThan(0.85);
    expect(g.points / 128).toBeLessThan(1.15);
    // A level or a player that draws a share of the cover: each set thins to it, and comes back whole.
    cover.setDensity(0.5);
    await run(4);
    expect(cover.diagnostics().gpu!.points).toBeGreaterThanOrEqual(g.points / 2);
    expect(cover.diagnostics().gpu!.points).toBeLessThanOrEqual(g.points / 2 + g.pointSets);
    cover.setDensity(0);
    await run(4);
    expect(cover.diagnostics().gpu!.points).toBe(0);
    cover.setDensity(1);
    await run(4);
    expect(cover.diagnostics().gpu!.points).toBe(g.points);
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
    // All cover hidden (a GPU measurement's cover ring): nothing in the scene, its draws back where they were after.
    const shownBefore = drawsOf().length;
    cover.hideAll(true);
    expect(drawsOf().length).toBe(0);
    await run(2);
    expect(drawsOf().length).toBe(0);
    cover.hideAll(false);
    await run(1);
    expect(drawsOf().length).toBe(shownBefore);
    // The object let go (and not realized again): its cover goes.
    cover.setModel('rock', null);
    await run(2);
    expect(cover.diagnostics().sources).toBe(0);
    cover.dispose();
  });

  it('builds its vertex stage for a mesh of the model (the WGSL three makes from it, the same nodes WebGL 2 builds)', () => {
    installCoverPlacement();
    const plan = planCover(GRASS, 40, { distances: [0], culls: false, radius: 0.3 }, 16);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.8, 0.1), new MeshStandardNodeMaterial());
    const blocks = new THREE.DataTexture(new Float32Array(1024 * 4), 1024, 1, THREE.RGBAFormat, THREE.FloatType);
    const points = new THREE.DataTexture(new Float32Array(1024 * 4 * 16), 1024, 16, THREE.RGBAFormat, THREE.FloatType);
    mesh.userData[COVER_DRAW_KEY] = coverPointsPlacement({ ring: plan.rings[0]!, plan, rule: { ...GRASS, align: 1 }, blocks, points, chunk: [16, 16], eyes: new EyeNodes(true), local: new THREE.Matrix4() });
    (mesh as unknown as { count: number }).count = 512;
    const scene = litScene();
    scene.add(mesh);
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    expect(wgsl).toMatch(/instance_index/);
    expect(wgsl).toMatch(/textureLoad/);
  });
});
