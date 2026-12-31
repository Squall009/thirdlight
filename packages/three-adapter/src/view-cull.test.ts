/**
 * Culling inside one draw: a batch's members and a merged cell's objects in
 * view lead its draw, nearest first, and only the view's camera draws just
 * those; any other camera (a shadow map) draws everything. Pure three.js in
 * Node: the draw's count is read after its `onBeforeRender`, as the renderer
 * calls it per pass.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { BATCH_KEY, createAutoBatcher } from './batching';
import { hearObject, TELLS_KEY, type MoveHearer } from './object-news';
import { STATIC_KEY } from './static-merge';
import { acrossLight, bothMemberships, SphereSide, VIEW_CULL_KEY, VIEW_REST_TURNS, ViewCuller, type CullView, type ShadowCover, type ViewCullable } from './view-cull';

/** A camera at the origin looking down −Z. */
const viewCamera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  c.updateMatrixWorld();
  return c;
};

/** What `mesh` draws for `camera` (instances for a batch, index entries for a merged cell). */
function drawnFor(mesh: THREE.Mesh, camera: THREE.Camera): number {
  mesh.onBeforeRender(null as never, null as never, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
  const g = mesh.geometry as THREE.InstancedBufferGeometry;
  return g.isInstancedBufferGeometry === true ? g.instanceCount : g.drawRange.count;
}

const at = (x: number, z: number): THREE.Matrix4 => new THREE.Matrix4().makeTranslation(x, 0, z);

describe('view culling inside a draw', () => {
  it('instances in view lead the buffer nearest first; the view draws those, other cameras all', () => {
    const inst = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 8);
    // Slots: far ahead, behind the camera, near ahead, far to the side (out of view).
    [at(0, -50), at(0, 30), at(0, -5), at(200, -10)].forEach((m, i) => m.toArray(inst.array, i * 16));
    inst.count = 4;
    inst.markChanged();
    inst.mesh.updateMatrixWorld();
    const culler = new ViewCuller();
    culler.add(inst);
    const cam = viewCamera();
    culler.update(cam);
    expect(inst.inView).toBe(2);
    expect(drawnFor(inst.mesh, cam)).toBe(2);
    const drawn = (inst.mesh.geometry.getAttribute('tlInstanceMatrix3') as THREE.InterleavedBufferAttribute).data.array as Float32Array;
    // Nearest first (z −5, then −50), then the two out of view.
    expect([drawn[14], drawn[16 + 14]]).toEqual([-5, -50]);
    // A shadow camera, or the view camera moved since, draws all four.
    const shadow = new THREE.OrthographicCamera();
    expect(drawnFor(inst.mesh, shadow)).toBe(4);
    cam.position.x = 1;
    cam.updateMatrixWorld();
    expect(drawnFor(inst.mesh, cam)).toBe(4);
    // A still view culls nothing again: no reorder, no upload.
    culler.update(cam);
    const version = (inst.mesh.geometry.getAttribute('tlInstanceMatrix0') as THREE.InterleavedBufferAttribute).data.version;
    culler.update(cam);
    expect(culler.diagnostics().reorders).toBe(0);
    expect((inst.mesh.geometry.getAttribute('tlInstanceMatrix0') as THREE.InterleavedBufferAttribute).data.version).toBe(version);
    // A matrix written since the cull: all are drawn until the next cull.
    inst.markChanged();
    expect(drawnFor(inst.mesh, cam)).toBe(4);
  });

  it('a draw of many copies tells of itself when the view draws others of it, and only then', () => {
    const inst = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 8);
    [at(0, -50), at(0, -5), at(200, -10)].forEach((m, i) => m.toArray(inst.array, i * 16));
    inst.count = 3;
    inst.markChanged();
    inst.mesh.updateMatrixWorld();
    const culler = new ViewCuller();
    culler.add(inst);
    const cam = viewCamera();
    let told = 0;
    expect(inst.mesh.userData[TELLS_KEY]).toBe(true);
    let stirs = 0;
    hearObject(inst.mesh, { recounted: () => void (told += 1), stirred: () => void ((told += 1), (stirs += 1)), shifted: () => undefined });
    const columns = (inst.mesh.geometry.getAttribute('tlInstanceMatrix0') as THREE.InterleavedBufferAttribute).data;
    let drawn = -1;
    let version = -1;
    /** The view as it is now: whether another count or other copies than in the last picture were told of. */
    const picture = (): { told: boolean; other: boolean } => {
      told = 0;
      culler.update(cam);
      const n = drawnFor(inst.mesh, cam);
      const other = n !== drawn || columns.version !== version;
      drawn = n;
      ({ version } = columns);
      return { told: told > 0, other };
    };
    expect(picture()).toEqual({ told: true, other: true });
    // Still, then a small step, then a turn that no copy comes into view or leaves it by.
    expect(picture()).toEqual({ told: false, other: false });
    cam.position.x = 0.5;
    cam.updateMatrixWorld();
    expect(picture()).toEqual({ told: false, other: false });
    cam.rotation.y = 0.05;
    cam.updateMatrixWorld();
    expect(picture()).toEqual({ told: false, other: false });
    // Round to the one at the side, then to where none is.
    cam.rotation.y = -Math.PI / 2;
    cam.updateMatrixWorld();
    expect(picture()).toEqual({ told: true, other: true });
    cam.rotation.y = Math.PI;
    cam.updateMatrixWorld();
    expect(picture()).toEqual({ told: true, other: true });
    expect(drawn).toBe(0);
    expect(picture()).toEqual({ told: false, other: false });
    // (It is where it was, and what: that others are drawn is all it said.)
    expect(stirs).toBe(0);
    // A copy that is written where it stands.
    inst.markChanged();
    expect(told).toBe(1);
  });

  it('a draw the view had copies of draws none once its last copy is gone, though it is shown', () => {
    const inst = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
    at(0, -5).toArray(inst.array, 0);
    inst.count = 1;
    inst.markChanged();
    inst.mesh.updateMatrixWorld();
    const culler = new ViewCuller();
    culler.add(inst);
    const cam = viewCamera();
    culler.update(cam);
    expect(drawnFor(inst.mesh, cam)).toBe(1);
    inst.count = 0;
    inst.markChanged();
    culler.update(cam);
    expect(drawnFor(inst.mesh, cam)).toBe(0);
    expect(drawnFor(inst.mesh, new THREE.OrthographicCamera())).toBe(0);
    // A culler on the GPU reads how many the view holds from the same place.
    expect(inst.viewDraw()?.count).toBe(0);
  });

  it("a batch spread over the scene and a merged cell draw only what the view sees; the slots' order is the writers'", () => {
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry();
    const shared = new THREE.MeshLambertMaterial();
    // Four repeated boxes (a batch), two in view, two behind the camera (at z 32).
    const repeated = [at(0, -20), at(2, 40), at(-2, -30), at(0, 60)].map((m) => {
      const mesh = new THREE.Mesh(geometry, shared);
      mesh.applyMatrix4(m);
      mesh.userData[BATCH_KEY] = true;
      scene.add(mesh);
      return mesh;
    });
    // Two static objects of one material in one cell (the camera stands at z 32), one in view and one behind (merged).
    const cellMaterial = new THREE.MeshLambertMaterial();
    const statics = [at(1, 5), at(1, 60)].map((m) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), cellMaterial);
      mesh.applyMatrix4(m);
      mesh.userData[BATCH_KEY] = true;
      mesh.userData[STATIC_KEY] = 'scene-main';
      scene.add(mesh);
      return mesh;
    });
    const culler = new ViewCuller();
    const batcher = createAutoBatcher(scene, { viewCull: culler });
    for (const o of [...scene.children]) batcher.listed(o);
    const cam = viewCamera();
    cam.position.z = 32;
    cam.updateMatrixWorld();
    batcher.update(cam);
    culler.update(cam);
    const batch = scene.children.find((o) => o.name.startsWith('tl-batch')) as THREE.Mesh;
    const cell = scene.children.find((o) => o.name.startsWith('tl-merged')) as THREE.Mesh;
    expect(drawnFor(batch, cam)).toBe(2);
    expect(drawnFor(batch, new THREE.OrthographicCamera())).toBe(4);
    const boxIndices = geometry.index!.count;
    expect(drawnFor(cell, cam)).toBe(boxIndices);
    expect(drawnFor(cell, new THREE.OrthographicCamera())).toBe(2 * boxIndices);
    // A member moving behind the camera leaves the view's part on the next frame.
    repeated[0]!.position.z = 50;
    repeated[0]!.updateMatrixWorld();
    batcher.moved(repeated[0]!);
    batcher.update(cam);
    culler.update(cam);
    expect(drawnFor(batch, cam)).toBe(1);
    expect(statics).toHaveLength(2);
  });
});

describe('a view of several cameras', () => {
  /** A camera at x, z that looks down −Z, or up +Z. */
  const standing = (x: number, z: number, back = false): THREE.PerspectiveCamera => {
    const c = viewCamera();
    c.position.set(x, 0, z);
    if (back) c.rotation.y = Math.PI;
    c.updateMatrixWorld();
    return c;
  };

  it('has in view what any of them sees; how near and how far ahead something is counts from the nearest', () => {
    const culler = new ViewCuller();
    const a = standing(0, 0);
    const b = standing(100, 0, true);
    culler.update([a, b]);
    const { view } = culler;
    expect([view.count, view.viewOf(a), view.viewOf(b), view.is(viewCamera())]).toEqual([2, 0, 1, false]);
    // Ahead of the first alone, of the second alone, and of neither.
    expect(view.side(0, 0, -20, 1)).toBe(SphereSide.Inside);
    expect(view.side(100, 0, 20, 1)).toBe(SphereSide.Inside);
    expect(view.side(100, 0, -20, 1)).toBe(SphereSide.Outside);
    expect([view.sideOf(0, 100, 0, 20, 1), view.sideOf(1, 100, 0, 20, 1)]).toEqual([SphereSide.Outside, SphereSide.Inside]);
    expect([view.nearSq(100, 3, 4), view.nearSq(0, 3, 4), view.acrossSq(100, 4)]).toEqual([25, 25, 16]);
    expect(view.depth(100, 0, 20)).toBeCloseTo(20);
    // The same cameras again are the same view; one that moved, or went, is another.
    const { stamp } = view;
    culler.update([a, b]);
    expect(view.stamp).toBe(stamp);
    b.position.x = 90;
    b.updateMatrixWorld();
    expect(view.viewOf(b)).toBe(-1);
    culler.update([a, b]);
    expect(view.stamp).not.toBe(stamp);
    culler.update(a);
    expect([view.count, view.viewOf(b), view.side(90, 0, 20, 1)]).toEqual([1, -1, SphereSide.Outside]);
  });

  it('fills a shared draw once with what any of them sees, for the pass of each', () => {
    const inst = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 4);
    [at(0, -50), at(0, 30), at(100, 5), at(300, -10)].forEach((m, i) => m.toArray(inst.array, i * 16));
    inst.count = 4;
    inst.markChanged();
    inst.mesh.updateMatrixWorld();
    const culler = new ViewCuller();
    culler.add(inst);
    const a = standing(0, 0);
    const b = standing(100, 0, true);
    culler.update([a, b]);
    expect([inst.inView, drawnFor(inst.mesh, a), drawnFor(inst.mesh, b), drawnFor(inst.mesh, viewCamera())]).toEqual([2, 2, 2, 4]);
    const drawn = (inst.mesh.geometry.getAttribute('tlInstanceMatrix3') as THREE.InterleavedBufferAttribute).data.array as Float32Array;
    expect([drawn[12], drawn[16 + 12]]).toEqual([100, 0]);
    culler.update([a, b]);
    expect(culler.diagnostics().reorders).toBe(0);
  });

  it('is guarded for each of them: held while all stay in their bands, taken again when one leaves its own', () => {
    const culler = new ViewCuller();
    const a = standing(0, 0);
    const b = standing(100, 0, true);
    culler.update([a, b]);
    const guard = culler.view.guard!;
    const { stamp } = guard;
    b.position.x += 0.3;
    b.updateMatrixWorld();
    culler.update([a, b]);
    expect([guard.stamp, guard.viewOf(b)]).toEqual([stamp, 1]);
    b.position.x += 2;
    b.updateMatrixWorld();
    culler.update([a, b]);
    expect(guard.stamp).not.toBe(stamp);
  });
});

describe('the guarded view', () => {
  it('is held while the camera stays in its band, never calls outside what the view sees, and is taken again past it', () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    culler.update(cam);
    const guard = culler.view.guard!;
    const taken = guard.stamp;
    let seen = 0;
    let outside = 0;
    const random = ((s) => () => (s = (s * 16807) % 2147483647) / 2147483647)(7);
    for (let step = 0; step < 40; step += 1) {
      cam.position.set((random() - 0.5) * 0.8, (random() - 0.5) * 0.4, (random() - 0.5) * 0.8);
      cam.rotation.set(0, (random() - 0.5) * 0.1, 0);
      cam.updateMatrixWorld();
      culler.update(cam);
      for (let i = 0; i < 50; i += 1) {
        const p = [(random() - 0.5) * 300, (random() - 0.5) * 100, (random() - 0.5) * 300, random() * 3] as const;
        const exact = culler.view.side(...p);
        const held = guard.side(...p);
        if (exact !== SphereSide.Outside) {
          seen += 1;
          expect(held).not.toBe(SphereSide.Outside);
        }
        if (held === SphereSide.Outside) outside += 1;
        if (held === SphereSide.Inside) expect(exact).toBe(SphereSide.Inside);
      }
    }
    expect(guard.stamp).toBe(taken);
    expect(seen).toBeGreaterThan(50);
    expect(outside, 'it still culls').toBeGreaterThan(500);
    for (const leave of [() => cam.position.set(2, 0, 0), () => cam.rotation.set(0, 0.5, 0)]) {
      const was = guard.stamp;
      leave();
      cam.updateMatrixWorld();
      culler.update(cam);
      expect(guard.stamp).not.toBe(was);
    }
  });

  it('is held while the far plane follows the near field round a walking eye, and is taken again when it jumps', () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    cam.far = 120;
    const at = (x: number, far: number): void => {
      cam.position.set(x, 0, 0);
      cam.far = far;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      culler.update(cam);
    };
    at(0, 120);
    const guard = culler.view.guard!;
    const taken = guard.stamp;
    let exactStamp = culler.view.stamp;
    let near = 0;
    let outside = 0;
    for (const x of [0.1, -0.2, 0.4, -0.5, 0.7, -0.7]) {
      at(x, 120 + 2 * x);
      expect(culler.view.stamp, 'the exact view is each frame its own').not.toBe(exactStamp);
      exactStamp = culler.view.stamp;
      expect(guard.stamp).toBe(taken);
      // Straight ahead, round the far plane: the one plane that moved by itself.
      for (let z = -100; z >= -160; z -= 0.25) {
        const exact = culler.view.side(x, 0, z, 0.5);
        const held = guard.side(x, 0, z, 0.5);
        if (exact !== SphereSide.Outside) expect(held).not.toBe(SphereSide.Outside);
        if (held === SphereSide.Inside) expect(exact).toBe(SphereSide.Inside);
        if (held === SphereSide.Inside) near += 1;
        if (held === SphereSide.Outside) outside += 1;
      }
    }
    expect(near).toBeGreaterThan(20);
    expect(outside, 'the far plane still culls').toBeGreaterThan(20);
    for (const far of [130, 100]) {
      const was = guard.stamp;
      at(0, far);
      expect(guard.stamp).not.toBe(was);
      expect(guard.side(0, 0, -(far - 1), 0.1)).not.toBe(SphereSide.Outside);
    }
    const was = guard.stamp;
    cam.near = 0.5;
    at(0, 100);
    expect(guard.stamp, 'another near plane is another lens').not.toBe(was);
  });

  it('is kept once for each part of what rests, and no two are taken again in one picture of a walk', () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    culler.update(cam);
    const views = [...culler.view.parts, culler.view.guard!];
    const walk = (pictures: number, go: (i: number) => void): { most: number; taken: number } => {
      let stamps = views.map((v) => v.stamp);
      let most = 0;
      let taken = 0;
      for (let i = 1; i <= pictures; i += 1) {
        go(i);
        cam.updateMatrixWorld();
        culler.update(cam);
        const now = views.map((v) => v.stamp);
        const again = now.filter((stamp, k) => stamp !== stamps[k]).length;
        stamps = now;
        most = Math.max(most, again);
        taken += again;
        for (const v of views) {
          expect(Math.hypot(v.eyes[0]! - cam.position.x, v.eyes[2]! - cam.position.z)).toBeLessThanOrEqual(0.75);
          expect(v.side(cam.position.x - 40 * Math.sin(cam.rotation.y), 0, cam.position.z - 40 * Math.cos(cam.rotation.y), 0.1)).not.toBe(SphereSide.Outside);
        }
      }
      return { most, taken };
    };
    expect(views.length).toBeGreaterThan(3);
    expect(new Set(views).size).toBe(views.length);
    // Ten metres in bands of 0.75 m: hardly more often than one that is taken only once it is left.
    const straight = walk(200, (i) => void (cam.position.x = i * 0.05));
    expect(straight.most).toBe(1);
    expect(straight.taken).toBeGreaterThanOrEqual(views.length * 12);
    expect(straight.taken).toBeLessThanOrEqual(views.length * 15);
    // A band of 0.06 rad is turned through in three pictures, then in two: more than one leaves its own in some, never all.
    const turned = walk(300, (i) => void (cam.rotation.y = i * 0.018));
    expect(turned.most).toBeLessThanOrEqual(2);
    const from = cam.rotation.y;
    const fast = walk(300, (i) => void (cam.rotation.y = from + i * 0.035));
    expect(fast.most).toBeLessThanOrEqual(3);
    expect(fast.taken).toBeLessThanOrEqual((300 * views.length) / 2 + views.length);
    // Standing takes none.
    expect(walk(20, () => undefined).taken).toBe(0);
  });

  it('is taken again evenly in a fast turn, though all its parts were taken in one picture before it', () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    culler.update(cam);
    const views = [...culler.view.parts, culler.view.guard!];
    let stamps = views.map((v) => v.stamp);
    const again: number[] = [];
    for (let i = 1; i <= 60; i += 1) {
      cam.rotation.y = i * 0.035;
      cam.updateMatrixWorld();
      culler.update(cam);
      const now = views.map((v) => v.stamp);
      again.push(now.filter((stamp, k) => stamp !== stamps[k]).length);
      stamps = now;
    }
    expect(Math.max(...again)).toBeLessThanOrEqual(3);
    expect(Math.min(...again.slice(2))).toBeGreaterThanOrEqual(2);
  });

  it('is asked again of a draw in the picture in which its own part is taken again', () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    const culled: number[] = [];
    [0, 1, 2, 3].forEach((part) => {
      const draw: ViewCullable = { cull: () => (culled.push(part), (draw.rest!.still = true), false), rest: { still: false, visited: false, news: 0, part } };
      const o = new THREE.Object3D();
      o.userData[VIEW_CULL_KEY] = draw;
      culler.listed(o);
    });
    culler.update(cam);
    expect(culled).toEqual([0, 1, 2, 3]);
    let stamps = culler.view.parts.map((v) => v.stamp);
    let apart = 0;
    for (let i = 1; i <= 80; i += 1) {
      cam.position.x = i * 0.05;
      cam.updateMatrixWorld();
      culled.length = 0;
      culler.update(cam);
      const now = culler.view.parts.map((v) => v.stamp);
      const again = [0, 1, 2, 3].filter((part) => now[part] !== stamps[part]);
      stamps = now;
      for (const part of again) expect(culled).toContain(part);
      // (Beside those whose turn it is, one in so many pictures.)
      if (again.length > 0 && culled.length <= again.length + 1) apart += 1;
    }
    expect(apart).toBeGreaterThan(10);
  });

  it("is taken again once the key light's cover moved past the band, its point and its direction together", () => {
    const culler = new ViewCuller();
    const cam = viewCamera();
    const cover = (x: number, tilt: number, across = 50): ShadowCover => ({ point: [x, 0, 0], direction: [Math.sin(tilt), -Math.cos(tilt), 0], across });
    const frame = (c: ShadowCover): number => {
      culler.view.setShadowCover(c);
      culler.update(cam);
      return culler.view.guard!.stamp;
    };
    const taken = frame(cover(0, 0));
    expect(frame(cover(0.7, 0))).toBe(taken);
    expect(frame(cover(0.3, 0.008))).toBe(taken);
    const past = frame(cover(0.7, 0.008));
    expect(past).not.toBe(taken);
    expect(frame(cover(0.7, 0.008, 60)), 'and once it is another size').not.toBe(past);
  });

  it("asks of the nearest of the key light's maps, and is taken again when one of them moved past the band or came", () => {
    const down: ShadowCover = { point: [0, 0, 0], direction: [0, -1, 0], across: 20, beside: [[100, 0, 0], [0, 0, 60]] };
    expect([acrossLight(down, 3, 50, 4), acrossLight(down, 97, 0, 4), acrossLight(down, 0, -9, 70)]).toEqual([5, 5, 10]);
    const culler = new ViewCuller();
    const cam = viewCamera();
    const frame = (beside?: ShadowCover['beside']): number => {
      culler.view.setShadowCover({ point: [0, 0, 0], direction: [0, -1, 0], across: 20, ...(beside === undefined ? {} : { beside }) });
      culler.update(cam);
      return culler.view.guard!.stamp;
    };
    const alone = frame();
    const came = frame([[100, 0, 0]]);
    expect(came).not.toBe(alone);
    expect(frame([[100.5, 0, 0]])).toBe(came);
    const moved = frame([[102, 0, 0]]);
    expect(moved).not.toBe(came);
    expect(frame()).not.toBe(moved);
  });

  it('leaves a draw at rest to its turn while the camera walks within the band', () => {
    const culler = new ViewCuller();
    const o = new THREE.Object3D();
    let culls = 0;
    const draw: ViewCullable = { cull: () => ((culls += 1), (draw.rest!.still = true), false), rest: { still: false, visited: false, news: 0 } };
    o.userData[VIEW_CULL_KEY] = draw;
    culler.listed(o);
    const cam = viewCamera();
    const frames = 60;
    for (let i = 0; i < frames; i += 1) {
      cam.position.x = i * 0.08;
      cam.far = 120 + 2 * cam.position.x;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      culler.update(cam);
    }
    // Six bands of 0.75 m walked through, and one frame in VIEW_REST_TURNS between.
    expect(culls).toBeGreaterThanOrEqual(6);
    expect(culls).toBeLessThan(frames / 2);
  });

  it('leaves a draw at rest to its turn, and culls it at once when it moved or the band was left', () => {
    const culler = new ViewCuller();
    const o = new THREE.Object3D();
    let culls = 0;
    const draw: ViewCullable = { cull: (_v: CullView) => ((culls += 1), (draw.rest!.still = true), false), rest: { still: false, visited: false, news: 0 } };
    o.userData['__tlViewCull'] = draw;
    culler.listed(o);
    const cam = viewCamera();
    culler.update(cam);
    expect(culls).toBe(1);
    for (let i = 0; i < 2 * VIEW_REST_TURNS; i += 1) culler.update(cam);
    expect(culls, 'two turns came round').toBe(3);
    while (culls === 3) culler.update(cam);
    culler.moved(o);
    culler.update(cam);
    expect(culls).toBe(5);
    cam.position.x = 5;
    cam.updateMatrixWorld();
    culler.update(cam);
    expect(culls).toBe(6);
    // Whoever places it time and again says so to what is kept of it.
    const kept: MoveHearer[] = [];
    culler.hears(o, kept);
    culler.hears(new THREE.Object3D(), kept);
    expect(kept.length).toBe(1);
    for (const k of kept) k.moved();
    culler.update(cam);
    expect(culls).toBe(7);
  });

  it('of two that are told of what the scene holds, each is told of a move once, whether it hands out what it keeps or not', () => {
    const heard: string[] = [];
    const none = { listed: () => undefined, unlisted: () => undefined, dropped: () => undefined };
    const both = bothMemberships(
      { ...none, moved: () => void heard.push('looked for'), hears: (_, into) => void into.push({ moved: () => void heard.push('kept') }) },
      { ...none, moved: (o) => void heard.push(o.name) },
    )!;
    const o = new THREE.Object3D();
    o.name = 'o';
    const kept: MoveHearer[] = [];
    both.hears!(o, kept);
    for (const k of kept) k.moved();
    expect(heard).toEqual(['kept', 'o']);
    heard.length = 0;
    both.moved(o);
    expect(heard).toEqual(['looked for', 'o']);
  });
});
