/**
 * Static props in Play: Static models of several parts in one material, merged at load (`merging: 'load'`, as
 * Play's page asks), culled by the real view culler for a Play camera, frame after frame in the order the adapter's
 * frame runs them (the camera brain's pose, the projection, the batcher, the view's cull, then the draw with the
 * renderer's own camera update and the temporal upscale's sub-pixel jitter). The view's draw of each merged cell
 * must cover its members in view and the shadow cameras' all of them; the diagnostics count the cells the view draws.
 * Pure three.js in Node: a draw's count is read after its `onBeforeRender`, as the renderer calls it per pass.
 *
 * What it rules out: a merged cell whose view draw holds nothing while its members stand in view, from the merger's
 * index or the view's cull (a game reported Static props drawing only their shadows in Play; with the merger and the
 * cull as here they draw), nor from a Static model's authored levels of detail switching under that cull.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, createAutoBatcher } from './batching';
import { LOD_OWNER_KEY } from './lod-switch';
import { markStatic } from './static-merge';
import { ViewCuller } from './view-cull';

/** What `mesh` draws for `camera` this pass (index entries). */
function drawnFor(mesh: THREE.Mesh, camera: THREE.Camera): number {
  mesh.onBeforeRender(null as never, null as never, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
  return mesh.visible ? Math.min(mesh.geometry.drawRange.count, mesh.geometry.index!.count) : 0;
}

/** A Static model as a scene holds one: a root at its place, its parts children in one material, marked as the host marks them. */
function staticModel(at: readonly [number, number, number], yaw: number, parts: readonly THREE.BufferGeometry[], material: THREE.Material): { root: THREE.Group; meshes: THREE.Mesh[] } {
  const root = new THREE.Group();
  root.position.set(...at);
  root.rotation.y = yaw;
  const meshes = parts.map((g, k) => {
    const m = new THREE.Mesh(g, material);
    m.position.set(k * 0.6 - 0.6, 0.5, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData[BATCH_KEY] = true;
    root.add(m);
    return m;
  });
  markStatic(root, 'scene-main');
  return { root, meshes };
}

const indices = (meshes: readonly THREE.Mesh[]): number => meshes.reduce((n, m) => n + m.geometry.index!.count, 0);

describe('Static props merged at load and culled for a Play camera', () => {
  it("the view's draw of each merged cell covers its members in view, frame after frame; shadows draw all; the count follows", () => {
    const scene = new THREE.Scene();
    // A stall and a crate stack (the picture set's Static props), each its own material; a third model behind the eye.
    const stall = staticModel([-18, 0, 1], 0.26, [new THREE.BoxGeometry(0.2, 2.4, 0.2), new THREE.CylinderGeometry(0.08, 0.08, 2.4), new THREE.BoxGeometry(3, 0.15, 1.6)], new THREE.MeshStandardMaterial());
    const crates = staticModel([-15, 0, 3.5], 3.5, [new THREE.BoxGeometry(1, 1, 1), new THREE.BoxGeometry(0.9, 0.9, 0.9), new THREE.BoxGeometry(0.8, 0.8, 0.8)], new THREE.MeshStandardMaterial());
    const behind = staticModel([-6, 0, 12], 0, [new THREE.BoxGeometry(1, 2, 1), new THREE.SphereGeometry(0.5)], new THREE.MeshStandardMaterial());
    for (const m of [stall, crates, behind]) scene.add(m.root);
    const culler = new ViewCuller();
    const batcher = createAutoBatcher(scene, { merging: 'load', viewCull: culler });
    for (const m of [stall, crates, behind]) batcher.listed(m.root);
    // The Play camera as the adapter makes it, posed by the camera brain (position and rotation; matrices left to the frame).
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const look = (eye: readonly [number, number, number], at: readonly [number, number, number]): void => {
      cam.position.set(...eye);
      cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(...eye), new THREE.Vector3(...at), new THREE.Vector3(0, 1, 0)));
      cam.near = 0.1;
      cam.far = 2000;
    };
    const shadow = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 200);
    const cellOf = (m: THREE.Mesh): THREE.Mesh => batcher.drawOf(m) as THREE.Mesh;
    let jitter = 0;
    /** One frame: the adapter's prepareView and cullView, then the draw's passes (the renderer's own camera update and the jitter). */
    const frame = (eye: readonly [number, number, number], at: readonly [number, number, number]): { view: Map<THREE.Mesh, number>; shadow: Map<THREE.Mesh, number> } => {
      look(eye, at);
      cam.aspect = 1280 / 720;
      cam.updateProjectionMatrix();
      batcher.update(cam);
      culler.update(cam);
      cam.updateMatrixWorld();
      jitter += 1;
      cam.setViewOffset(1280, 720, (jitter % 2) * 0.5 - 0.25, ((jitter >> 1) % 2) * 0.5 - 0.25, 1280, 720);
      const cells = new Set([...stall.meshes, ...crates.meshes, ...behind.meshes].map(cellOf).filter((c) => c !== null));
      const out = { view: new Map<THREE.Mesh, number>(), shadow: new Map<THREE.Mesh, number>() };
      for (const c of cells) out.shadow.set(c, drawnFor(c, shadow));
      for (const c of cells) out.view.set(c, drawnFor(c, cam));
      cam.clearViewOffset();
      return out;
    };
    // The picture's camera: 5 m off, the stall and the crates ahead, the third model behind the eye.
    const eye: [number, number, number] = [-12.5, 1.9, 6.5];
    const at: [number, number, number] = [-16.5, 0.8, 3];
    for (let f = 0; f < 4; f += 1) {
      const drawn = frame(eye, at);
      // Every part is drawn through its model's merged cell, one cell a model.
      for (const m of [stall, crates, behind]) expect(new Set(m.meshes.map(cellOf)).size).toBe(1);
      expect(drawn.view.get(cellOf(stall.meshes[0]!))).toBe(indices(stall.meshes));
      expect(drawn.view.get(cellOf(crates.meshes[0]!))).toBe(indices(crates.meshes));
      expect(drawn.view.get(cellOf(behind.meshes[0]!))).toBe(0);
      for (const m of [stall, crates, behind]) expect(drawn.shadow.get(cellOf(m.meshes[0]!))).toBe(indices(m.meshes));
      expect(batcher.diagnostics().merging).toMatchObject({ cells: 3, viewDrawn: 2, merged: 8 });
    }
    // Turned round: the third model in view, the stall and the crates behind.
    const back = frame(eye, [-6, 1, 12]);
    expect(back.view.get(cellOf(behind.meshes[0]!))).toBe(indices(behind.meshes));
    expect(back.view.get(cellOf(stall.meshes[0]!))).toBe(0);
    expect(batcher.diagnostics().merging).toMatchObject({ cells: 3, viewDrawn: 1 });
    // And back: the first two drawn again.
    const again = frame(eye, at);
    expect(again.view.get(cellOf(stall.meshes[0]!))).toBe(indices(stall.meshes));
    expect(again.view.get(cellOf(crates.meshes[0]!))).toBe(indices(crates.meshes));
  });

  it("a Static model's authored levels of detail, switched under the view's cull: the view draws the level attached, never nothing", () => {
    const scene = new THREE.Scene();
    const material = new THREE.MeshStandardMaterial();
    // A model of two parts at each of two authored levels (the far level coarser), the host's LOD owning every level.
    const levels = [[new THREE.SphereGeometry(0.5, 16, 12), new THREE.CylinderGeometry(0.1, 0.1, 2, 12)], [new THREE.BoxGeometry(1, 1, 1), new THREE.BoxGeometry(0.2, 2, 0.2)]];
    const lod = new THREE.LOD();
    const parts = levels.map((geoms) => geoms.map((g, k) => {
      const m = new THREE.Mesh(g, material);
      m.position.set(-16 + k * 0.8, 0.5, 2);
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData[BATCH_KEY] = true;
      m.userData[LOD_OWNER_KEY] = lod;
      return m;
    }));
    parts.forEach((ms, level) => lod.addLevel(new THREE.Group().add(...ms), level * 25));
    // Every level marked Static (the host marks the model's whole tree).
    markStatic(lod, 'scene-main');
    lod.updateMatrixWorld(true);
    /** In the scene's children without leaving its level (as the host's render graph lists a part). */
    const attach = (m: THREE.Mesh): void => void scene.children.push(m);
    const detach = (m: THREE.Mesh): void => void scene.children.splice(scene.children.indexOf(m), 1);
    for (const m of parts[0]!) attach(m);
    const culler = new ViewCuller();
    const batcher = createAutoBatcher(scene, { merging: 'load', viewCull: culler });
    // The host lists each part of a level on its own (its render graph's gate).
    for (const m of parts[0]!) batcher.listed(m);
    const cam = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000);
    const view = (eye: readonly [number, number, number]): number => {
      cam.position.set(...eye);
      cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(...eye), new THREE.Vector3(-16, 0.8, 2), new THREE.Vector3(0, 1, 0)));
      cam.updateProjectionMatrix();
      batcher.update(cam);
      culler.update(cam);
      cam.updateMatrixWorld();
      const cell = batcher.drawOf(parts[0]![0]!) ?? batcher.drawOf(parts[1]![0]!);
      return cell === null ? -1 : drawnFor(cell as THREE.Mesh, cam);
    };
    /** The level switch as the host makes it: one level's parts leave the model, the other's come in. */
    const show = (level: number): void => {
      for (const m of parts[1 - level]!) {
        detach(m);
        batcher.unlisted(m);
      }
      for (const m of parts[level]!) {
        attach(m);
        batcher.listed(m);
      }
    };
    expect(view([-12, 1.9, 6])).toBe(indices(parts[0]!));
    // Far off: the coarse level drawn through the same cell, its index rewritten, nothing built again.
    const builds = batcher.diagnostics().merging!.buildsTotal;
    show(1);
    expect(view([-16, 20, 60])).toBe(indices(parts[1]!));
    expect(batcher.drawOf(parts[1]![0]!)).toBe(batcher.drawOf(parts[0]![0]!) ?? batcher.drawOf(parts[1]![0]!));
    expect(batcher.diagnostics().merging).toMatchObject({ viewDrawn: 1 });
    // And near again, frame after frame.
    show(0);
    for (let f = 0; f < 3; f += 1) expect(view([-12, 1.9, 6])).toBe(indices(parts[0]!));
    expect(batcher.diagnostics().merging!.buildsTotal).toBe(builds);
  });
});
