import * as THREE from 'three';
import { StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { HiddenDispatch } from './hidden-things-dispatch';
import { HiddenThings, hiddenThingsOf } from './hidden-things';
import { GRADES, gradeNeeded, reachFor, REACH_MIN_M, surelyHidden, surelyHiddenFor, viewZOfDepth, wayFor, WAY_MAX_M } from './hidden-things-rule';
import { depthOfViewZ, type SphereTest } from './occlusion-instances-rule';
import type { DepthPyramid } from './occlusion-pyramid';
import { pyramidLayout, reducePyramid } from './occlusion-pyramid-rule';
import { PassDrawList } from './pass-draw-list';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { keepFromOcclusion } from './view-hidden';

const W = 160;
const H = 90;

function viewCamera(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, W / H, 0.1, 200);
  c.coordinateSystem = THREE.WebGPUCoordinateSystem;
  c.updateProjectionMatrix();
  c.updateMatrixWorld();
  return c;
}

/** What `camera` sees of `walls`: the depth of each pixel, reduced. */
function seen(camera: THREE.PerspectiveCamera, walls: readonly THREE.Box3[], reversed: boolean): SphereTest {
  const kind = { near: camera.near, far: camera.far, perspective: true, logarithmic: false, reversed };
  const depth = new Float32Array(W * H).fill(reversed ? 0 : 1);
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const ray = new THREE.Ray();
  const at = new THREE.Vector3();
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      at.set(((x + 0.5) / W) * 2 - 1, 1 - ((y + 0.5) / H) * 2, 0.5).unproject(camera);
      ray.set(eye, at.sub(eye).normalize());
      let z = -Infinity;
      for (const w of walls) if (ray.intersectBox(w, at) !== null) z = Math.max(z, at.applyMatrix4(camera.matrixWorldInverse).z);
      if (z > -camera.far) depth[y * W + x] = depthOfViewZ(z, kind);
    }
  }
  return { view: camera.matrixWorldInverse.elements, projection: camera.projectionMatrix.elements, ...kind, layout: pyramidLayout(W, H), pyramid: reducePyramid(depth, W, H, reversed) };
}

const boxAt = (x: number, y: number, z: number, w: number, h: number, d: number): THREE.Box3 => new THREE.Box3(new THREE.Vector3(x - w / 2, y - h / 2, z - d / 2), new THREE.Vector3(x + w / 2, y + h / 2, z + d / 2));
const sides = (b: THREE.Box3): number[] => [...b.min.toArray(), ...b.max.toArray()];

describe('hidden for sure', () => {
  for (const reversed of [false, true]) {
    for (const [going, way] of [['nowhere', [0, 0, 0]], ['right', [0.8, 0, 0]], ['ahead', [0, 0, -1]], ['back and up', [-0.1, 0.4, 0.7]]] as const) it(`is only what no eye within reach of its way sees, going ${going}${reversed ? ' (reversed depth)' : ''}`, () => {
      const camera = viewCamera();
      const walls = [boxAt(-2, 0, -12, 7, 6, 1), boxAt(6, 0, -30, 8, 9, 1), boxAt(-1, 0, -4, 0.8, 5, 0.4)];
      const t = seen(camera, walls, reversed);
      let state = 7;
      const random = (): number => (state = (state * 16807) % 2147483647) / 2147483647;
      const reach = going === 'nowhere' ? 0.6 : 0.15;
      const at = new THREE.Vector3();
      const eye = new THREE.Vector3();
      const ray = new THREE.Ray();
      let hidden = 0;
      let strict = 0;
      for (let i = 0; i < 600; i += 1) {
        const z = -14 - random() * 60;
        const thing = boxAt((random() - 0.5) * 1.6 * -z, (random() - 0.5) * 0.6 * -z, z, 0.3 + random() * 2, 0.3 + random() * 2, 0.3 + random() * 2);
        const now = surelyHidden(t, sides(thing), 0);
        if (!surelyHidden(t, sides(thing), reach, way)) {
          if (now) strict += 1;
          continue;
        }
        hidden += 1;
        for (let k = 0; k < 60; k += 1) {
          eye.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize().multiplyScalar(reach).addScaledVector(new THREE.Vector3(...way), random());
          at.set(thing.min.x + random() * (thing.max.x - thing.min.x), thing.min.y + random() * (thing.max.y - thing.min.y), thing.min.z + random() * (thing.max.z - thing.min.z));
          const far = at.distanceTo(eye);
          ray.set(eye, at.sub(eye).normalize());
          const blocked = walls.some((w) => {
            const p = ray.intersectBox(w, new THREE.Vector3());
            return p !== null && p.distanceTo(eye) < far;
          });
          expect(blocked, `thing ${i} seen from ${eye.toArray().join()}`).toBe(true);
        }
      }
      expect(hidden, 'much is').toBeGreaterThan(20);
      expect(strict, 'some is hidden from here, not from all around').toBeGreaterThan(3);
    });
  }

  it('is graded by how much of the way it is hidden from, and the grade is needed that the eye has come to', () => {
    const t = seen(viewCamera(), [boxAt(-2, 0, -12, 7, 6, 1)], false);
    const grades = [-4, -3, -2, -1, 0, 1].map((x) => surelyHiddenFor(t, sides(boxAt(x, 0, -20, 0.4, 0.4, 0.4)), [2, 0, 0]));
    expect(grades).toEqual([...grades].sort((a, b) => b - a));
    expect(new Set(grades).size, 'some from a part of it').toBeGreaterThan(2);
    for (const [k, x] of [-4, -3, -2, -1, 0, 1].entries()) {
      const thing = sides(boxAt(x, 0, -20, 0.4, 0.4, 0.4));
      if (grades[k]! > 0) expect(surelyHidden(t, thing, 0.1, [(2 * grades[k]!) / GRADES, 0, 0])).toBe(true);
    }
    expect(gradeNeeded([0, 0, 0], [0, 0, 0])).toBe(1);
    expect(gradeNeeded([0.3, 0, 0], [0, 0, 0])).toBe(0);
    expect([0.1, 0.9, 1.4, 2, 2.6].map((x) => gradeNeeded([x, 0, 0], [2, 0, 0]))).toEqual([1, 2, 3, 4, 0]);
    expect(gradeNeeded([0.2, 0.3, 0], [2, 0, 0]), 'aside').toBe(3);
    expect(gradeNeeded([-0.6, 0, 0], [2, 0, 0]), 'back').toBe(0);
  });

  it('is nothing that reaches past the screen, nor before what is in front', () => {
    const t = seen(viewCamera(), [boxAt(0, 0, -5, 60, 60, 1)], false);
    expect(surelyHidden(t, sides(boxAt(0, 0, -20, 2, 2, 2)), 0.3)).toBe(true);
    expect(surelyHidden(t, sides(boxAt(20.5, 0, -20, 3, 2, 2)), 0.3), 'across the edge of the screen').toBe(false);
    expect(surelyHidden(t, sides(boxAt(0, 0, -3, 1, 1, 1)), 0.3), 'in front').toBe(false);
    expect(surelyHidden(t, sides(boxAt(0, 0, 0, 1, 1, 1)), 0.3), 'round the eye').toBe(false);
  });

  it('reads a distance back off a depth, and reaches as far as the eye goes', () => {
    for (const reversed of [false, true]) for (const logarithmic of [false, true]) {
      const kind = { near: 0.1, far: 300, perspective: true, reversed: reversed && !logarithmic, logarithmic };
      for (const z of [-0.5, -8, -120]) expect(viewZOfDepth(depthOfViewZ(z, kind), kind) / z).toBeCloseTo(1, 4);
    }
    expect(reachFor(0)).toBe(REACH_MIN_M);
    expect(reachFor(2)).toBe(0.5);
    expect(wayFor(0.2, 4)).toBeCloseTo(0.8);
    expect(wayFor(50, 4)).toBe(WAY_MAX_M);
  });
});

/** The page's side, with a card whose answers the test gives. */
function page() {
  const renderer = wgslRenderer();
  const reads: ((hidden: (slot: number) => boolean) => Promise<void>)[] = [];
  Object.assign(renderer, {
    compute: () => undefined,
    getArrayBufferAsync: (_a: unknown, target: { buffer: ArrayBuffer | null }, _o: number, bytes: number) => new Promise<void>((done) => {
      reads.push(async (hidden) => {
        target.buffer = Uint32Array.from({ length: bytes / 4 }, (_, i) => (hidden(i) ? GRADES : 0)).buffer;
        done();
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      });
    }),
  });
  const things = new HiddenThings(renderer as WebGPURenderer);
  const storage = new StorageBufferAttribute(new Float32Array(64), 1);
  const pyramid = { layout: () => pyramidLayout(16, 16), storage: () => storage, reversed: false } as unknown as DepthPyramid;
  const scene = new THREE.Scene();
  const camera = viewCamera();
  const list = new PassDrawList();
  const drawn = { take: () => false, takeResting: () => undefined, hides: things.hides.bind(things), hidesResting: things.hidesResting.bind(things) };
  /** A frame: what is listed, in view and see-through, and what casts. */
  const frame = (): { listed: THREE.Object3D[]; casters: THREE.Object3D[] } => {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    things.begin(scene, camera);
    list.collect(scene, camera, drawn);
    const out = { listed: [...list.inView, ...list.transparent], casters: [...list.casters] };
    things.ask(pyramid, camera);
    things.asked();
    list.clear();
    return out;
  };
  const answer = (hidden: (slot: number) => boolean): Promise<void> => reads.shift()!(hidden);
  return { things, scene, camera, frame, answer, reads };
}

function box(z: number, material: THREE.Material = new THREE.MeshStandardMaterial()): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
  m.position.z = z;
  m.castShadow = true;
  return m;
}

describe('hidden things on the page', () => {
  it('are left out of the view after two answers running, and are back with the first that sees them; they cast all the while', async () => {
    const p = page();
    const [a, b] = [box(-10), box(-20, new THREE.MeshStandardMaterial({ transparent: true }))];
    p.scene.add(a, b);
    expect(p.frame().listed).toEqual([a, b]);
    await p.answer((slot) => slot === 1);
    expect(p.frame().listed, 'one answer is not enough').toEqual([a, b]);
    await p.answer((slot) => slot === 1);
    const { listed, casters } = p.frame();
    expect(listed).toEqual([a]);
    expect(casters).toEqual([a, b]);
    expect(p.things.leftOut).toBe(1);
    await p.answer(() => false);
    expect(p.frame().listed).toEqual([a, b]);
  });

  it('are drawn when the eye outran the answer, the answer is old, another camera looks, or what is there is another or somewhere else', async () => {
    const p = page();
    const a = box(-10);
    p.scene.add(a);
    const hide = async (): Promise<void> => {
      for (let i = 0; i < 4; i += 1) {
        p.frame();
        while (p.reads.length > 0) await p.answer(() => true);
      }
      expect(p.frame().listed).toEqual([]);
      while (p.reads.length > 0) await p.answer(() => true);
    };
    await hide();
    p.camera.position.x = REACH_MIN_M * 0.8;
    expect(p.frame().listed, 'within reach').toEqual([]);
    p.camera.position.x = 2;
    expect(p.frame().listed, 'out of reach').toEqual([a]);
    while (p.reads.length > 0) await p.answer(() => true);
    await hide();
    a.position.x = 2;
    expect(p.frame().listed, 'moved').toEqual([a]);
    while (p.reads.length > 0) await p.answer(() => true);
    await hide();
    for (let i = 0; i < 8; i += 1) p.frame();
    expect(p.frame().listed, 'an old answer').toEqual([a]);
    while (p.reads.length > 0) await p.answer(() => true);
    await hide();
    keepFromOcclusion(a, true);
    expect(p.frame().listed, 'an editor holds it').toEqual([a]);
    keepFromOcclusion(a, false);
    expect(p.frame().listed).toEqual([]);
    (a.material as THREE.Material).depthTest = false;
    expect(p.frame().listed, 'it shows through walls').toEqual([a]);
  });

  it('are never what shows through walls, what moves its vertices anywhere, or copies', async () => {
    const p = page();
    const through = box(-10, new THREE.MeshBasicMaterial({ depthTest: false }));
    const waves = box(-11);
    (waves.material as unknown as { positionNode: unknown }).positionNode = {};
    const copies = box(-12);
    copies.geometry = new THREE.InstancedBufferGeometry().copy(copies.geometry as THREE.InstancedBufferGeometry);
    const all = [through, waves, copies, box(-13)];
    p.scene.add(...all);
    for (let i = 0; i < 4; i += 1) {
      p.frame();
      while (p.reads.length > 0) await p.answer(() => true);
    }
    expect(p.frame().listed).toEqual(all.slice(0, 3));
    expect(p.things.diagnostics()).toEqual({ asked: 1, leftOut: 1 });
  });

  it('are measured a few a frame when many come at once', () => {
    const p = page();
    for (let i = 0; i < 6; i += 1) {
      const m = box(-10 - i);
      m.geometry = new THREE.PlaneGeometry(1, 1, 70, 70);
      p.scene.add(m);
    }
    const asked = [0, 1, 2, 3].map(() => (p.frame(), p.things.diagnostics().asked));
    expect(asked).toEqual([2, 4, 6, 6]);
  });

  it('one that moves is asked for where it is going', () => {
    const p = page();
    const a = box(-10);
    p.scene.add(a);
    p.frame();
    const sideways = (): number[] => {
      const { array } = (p.things as unknown as { boxes: { array: Float32Array } }).boxes;
      return [array[0]!, array[4]!];
    };
    expect(sideways()).toEqual([-0.5, 0.5]);
    a.position.x = 0.1;
    p.frame();
    a.position.x = 0.2;
    p.frame();
    const [from, to] = sideways();
    expect(from).toBeLessThanOrEqual(0.2 - 0.5);
    expect(to, 'four frames on').toBeGreaterThanOrEqual(0.6 + 0.5);
    p.frame();
    expect(sideways()[1], 'it stands').toBeCloseTo(0.7, 5);
  });

  it('a ball anyone puts somewhere is asked for too', async () => {
    const p = page();
    expect(hiddenThingsOf(p.scene)).toBeNull();
    p.frame();
    const things = hiddenThingsOf(p.scene)!;
    const ball = things.ball();
    expect(ball.hidden(p.camera), 'nowhere yet').toBe(false);
    ball.put(0, 0, -20, 2);
    for (let i = 0; i < 4; i += 1) {
      p.frame();
      while (p.reads.length > 0) await p.answer(() => true);
    }
    expect(ball.hidden(p.camera)).toBe(true);
    expect(ball.hidden(viewCamera()), 'from another view').toBe(false);
    ball.put(0, 0, -40, 2);
    expect(ball.hidden(p.camera), 'it jumped').toBe(false);
    p.frame();
    while (p.reads.length > 0) await p.answer(() => true);
    p.frame();
    while (p.reads.length > 0) await p.answer(() => true);
    expect(ball.hidden(p.camera)).toBe(true);
    p.camera.position.x = 9;
    p.camera.updateMatrixWorld();
    expect(ball.hidden(p.camera), 'the eye jumped').toBe(false);
    ball.release();
    expect(things.diagnostics().asked).toBe(0);
  });

  it('asks by the rule: the program reads the pyramid twice and builds', () => {
    const boxes = new StorageBufferAttribute(new Float32Array(16), 4);
    const answers = new StorageBufferAttribute(new Uint32Array(2), 1);
    const d = new HiddenDispatch(wgslRenderer(), boxes, answers);
    const depth = new StorageBufferAttribute(new Float32Array(64), 1);
    const node = d.node({ layout: () => pyramidLayout(16, 16), storage: () => depth, reversed: true } as unknown as DepthPyramid, viewCamera(), 2, new THREE.Vector3());
    expect(node?.fresh).toBe(true);
    expect(computeWgsl(node!.node)).toContain('fn main');
    d.dispose();
  });
});
