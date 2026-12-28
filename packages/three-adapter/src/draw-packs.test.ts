/**
 * Draw packs: what comes out of a recording, with which numbers, and what sends a draw or a whole recording back to
 * the way each draw goes by itself. three's own renderer, programs and records; the graphics card only notes.
 */
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as THREE from 'three';
import { uniform, vec3 } from 'three/tsl';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { rendererWithoutCard } from './cardless-renderer-fixture';
import { choosesWhatIsDrawn } from './draw-hooks';
import { DrawPacks } from './draw-packs';
import { flatSceneOf } from './flat-scene';
import { installKeptDraws, keptDrawsOf } from './kept-draws';
import { setInputRefresh } from './node-inputs';
import { PassDrawList } from './pass-draw-list';
import { installInputRefresh, staticDrawsFrame } from './static-draws';

type Buffer = { data: Uint32Array; destroy(): void };
type Call = { buffer: Buffer; at: number };

/** The frames a draw settles and a recording waits for more. */
const SETTLED = 60;

describe('draw packs', () => {
  let card: Awaited<ReturnType<typeof rendererWithoutCard>>;
  let packs: DrawPacks;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let sky: THREE.Mesh;
  /** A thing in view that is listed first: the one recorded draw each pass starts with. */
  let near: THREE.Mesh;
  /** The recordings a frame executed. */
  let executed: { calls: Call[]; named: object[] }[] = [];
  /** What had gone to three when they were executed. */
  let before: THREE.Object3D[] = [];
  let made: { destroy(): void }[] = [];

  const inner = (): { _nodes: { nodeFrame: { renderId: number; frameId: number } }; _renderContexts: { get(t: null): object }; _currentRenderContext: object | null; lighting: { getNode(s: THREE.Scene): unknown }; info: { calls: number; render: { calls: number } }; renderObject(...a: unknown[]): void } => card.r as never;
  const backend = (): { get(o: object): Record<string, unknown> } => card.r.backend as never;

  /** One frame of a pass over `meshes`: which went to three one by one (what the recordings drew: {@link recorded}). */
  const frame = (...meshes: THREE.Mesh[]): THREE.Object3D[] => pass(() => [sky, near, ...meshes].filter((m) => m.visible && !packs.take(m)));

  /** The same over what is in the scene, as the frame's draw list walks it: what stays as it is for long comes to rest. */
  const list = new PassDrawList();
  const walked = (): THREE.Object3D[] => pass(() => {
    list.collect(scene, camera, packs);
    const listed = [sky, ...list.inView];
    list.clear();
    return listed as THREE.Mesh[];
  });
  const resting = (): number => flatSceneOf(scene).resting.count;
  const rest = (...meshes: THREE.Mesh[]): void => {
    for (const m of [near, ...meshes]) m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
    scene.add(near, ...meshes);
    for (let i = 0; i < SETTLED + 60; i += 1) walked();
    expect(resting()).toBe(meshes.length);
    expect(walked()).toEqual([]);
  };

  const pass = (list: () => THREE.Mesh[]): THREE.Object3D[] => {
    staticDrawsFrame(card.r);
    const i = inner();
    i._nodes.nodeFrame.frameId += 1;
    i._nodes.nodeFrame.renderId += 1;
    i.info.calls += 1;
    i.info.render.calls += 1;
    i._currentRenderContext = i._renderContexts.get(null);
    Object.assign(i._currentRenderContext, { width: 64, height: 64, camera });
    executed = [];
    Object.assign(backend().get(i._currentRenderContext), { currentPass: { executeBundles: (b: never[]) => void (executed.push(...b), (before = card.drawn.map((d) => d.object))) } });
    card.drawn.length = 0;
    const lights = i.lighting.getNode(scene);
    packs.begin(scene, camera);
    const listed = list();
    const alone = (...a: unknown[]): void => i.renderObject(...a);
    for (const m of listed) {
      packs.first(scene, camera, m.material as THREE.Material, lights as never, alone as never);
      packs.drawing();
      i.renderObject(m, scene, camera, m.geometry, m.material, null, lights, null, undefined);
      packs.drew(m, m.material as THREE.Material);
    }
    packs.end();
    return card.drawn.map((d) => d.object).filter((o) => o !== sky && o !== near);
  };
  /** The numbers of what the last frame's recordings drew: indices (or vertices), copies, first. */
  const recorded = (): number[][] => executed.flatMap((b) => b.calls.map(({ buffer, at }) => [...buffer.data.subarray(at / 4, at / 4 + 3)])).filter((n) => n[1]! > 0);
  const still = (material: THREE.Material, geometry: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1)): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.updateMatrixWorld(true);
    return mesh;
  };
  const settle = (...meshes: THREE.Mesh[]): void => {
    for (let i = 0; i < SETTLED; i += 1) frame(...meshes);
    expect(frame(...meshes)).toEqual([]);
  };

  beforeAll(() => void installInputRefresh());
  afterAll(() => setInputRefresh(false));
  beforeEach(async () => {
    card = await rendererWithoutCard();
    made = [];
    const thing = (): { buffer: { destroy(): void } } => {
      const buffer = { destroy: () => undefined };
      made.push(buffer);
      return { buffer };
    };
    const attribute = (a: object): void => void Object.assign(backend().get(a), thing());
    Object.assign(card.r.backend, {
      isWebGPUBackend: true,
      createAttribute: attribute, createIndexAttribute: attribute,
      // (Its numbers' buffer is the test's.)
      createIndirectStorageAttribute: () => undefined,
      destroyAttribute: (a: object) => (backend().get(a)['buffer'] as { destroy(): void }).destroy(),
      createBindings: (g: object) => void (backend().get(g)['group'] = {}),
      device: {
        limits: { maxUniformBufferBindingSize: 65536 },
        createBuffer: ({ size }: { size: number }): Buffer => ({ data: new Uint32Array(size / 4), destroy: () => undefined }),
        queue: { writeBuffer: (b: Buffer, at: number, from: Uint32Array, first: number, n: number) => b.data.set(from.subarray(first, first + n), at / 4) },
      },
      pipelineUtils: {
        createBundleEncoder: () => {
          const calls: Call[] = [];
          const named: object[] = [];
          const nothing = (): void => undefined;
          const draw = (buffer: Buffer, at: number): void => void calls.push({ buffer, at });
          return { setPipeline: nothing, setBindGroup: nothing, setIndexBuffer: nothing, setVertexBuffer: (_: number, b: object) => void named.push(b), drawIndexedIndirect: draw, drawIndirect: draw, finish: () => ({ calls, named }) };
        },
      },
    });
    installKeptDraws(card.r as never);
    packs = DrawPacks.for(card.r)!;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera();
    sky = still(new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false }));
    near = still(new THREE.MeshBasicMaterial());
  });

  it('draw what stays as it is out of one recording, each with its own part of its geometry', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material, new THREE.PlaneGeometry())];
    expect(frame(a, b)).toEqual([a, b]);
    settle(a, b);
    expect(executed).toHaveLength(1);
    expect(recorded().sort((x, y) => x[0]! - y[0]!)).toEqual([[6, 1, 0], [36, 1, 0]]);
    // Nothing is recorded again for it.
    packs.takeCounts();
    for (let i = 0; i < 20; i += 1) frame(a, b);
    expect(packs.takeCounts()).toMatchObject({ recordings: 0, dissolved: 0, left: 0, drawn: 40 });
  });

  it('give what is out of the picture no copies, and it is back at once, with nothing recorded', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material, new THREE.PlaneGeometry())];
    settle(a, b);
    packs.takeCounts();
    expect(frame(a)).toEqual([]);
    expect(recorded()).toEqual([[36, 1, 0]]);
    b.visible = false;
    frame(a, b);
    expect(recorded()).toEqual([[36, 1, 0]]);
    b.visible = true;
    expect(frame(a, b)).toEqual([]);
    expect(recorded()).toHaveLength(2);
    expect(packs.takeCounts().recordings).toBe(0);
  });

  it('keep what moves, with where it is now', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    packs.takeCounts();
    for (let x = 1; x < 5; x += 1) {
      a.position.x = x / 10;
      a.updateMatrixWorld(true);
      card.sent.length = 0;
      expect(frame(a, b)).toEqual([]);
      expect(recorded()).toHaveLength(2);
      // (One object's own numbers, before the recording is executed.)
      expect(card.sent.filter((g) => !(g as { groupNode: { shared: boolean } }).groupNode.shared)).toHaveLength(1);
    }
    expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0, dissolved: 0 });
    // Its sphere goes with it: out of the picture, and back.
    a.position.x = 1000;
    a.updateMatrixWorld(true);
    expect(frame(a, b)).toEqual([]);
    expect(recorded()).toHaveLength(1);
    a.position.x = 0;
    a.updateMatrixWorld(true);
    expect(frame(a, b)).toEqual([]);
    expect(recorded()).toHaveLength(2);
  });

  it('let what is mirrored go its own way from that frame on, and take it back', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    a.scale.x = -1;
    a.updateMatrixWorld(true);
    expect(frame(a, b)).toEqual([a]);
    expect(recorded()).toHaveLength(1);
    settle(a, b);
    expect(recorded()).toHaveLength(2);
  });

  it('draw each thing once in every frame whatever changes', () => {
    const material = new THREE.MeshStandardMaterial();
    const other = new THREE.MeshStandardMaterial();
    const all = Array.from({ length: 6 }, () => still(material, new THREE.BoxGeometry(1, 1, 1)));
    settle(...all);
    const changes: (() => void)[] = [
      () => void (material.roughness = 0.3),
      () => void (all[0]!.material = other),
      () => void (all[1]!.receiveShadow = true),
      () => void (all[2]!.geometry = new THREE.BoxGeometry(2, 2, 2)),
      () => void (all[3]!.geometry.getAttribute('position').needsUpdate = true),
      () => all[4]!.geometry.setAttribute('uv1', all[4]!.geometry.getAttribute('uv')),
      () => all[5]!.geometry.dispose(),
      () => void scene.add(new THREE.PointLight()),
      () => all[2]!.translateX(0.1).updateMatrixWorld(true),
    ];
    for (const change of changes) {
      change();
      for (let i = 0; i < SETTLED + 20; i += 1) expect(frame(...all).length + recorded().length).toBe(all.length);
      expect(frame(...all)).toEqual([]);
    }
  });

  it('never execute a recording that names a buffer that was destroyed', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    // `b` is out of the picture as its geometry goes.
    const [old] = executed;
    b.geometry.dispose();
    expect(frame(a)).toEqual([]);
    expect(executed).not.toContain(old);
    expect(recorded()).toHaveLength(1);
    // The one that is left goes too, and it was the one the others were asked through.
    a.geometry.dispose();
    expect(frame(a)).toEqual([a]);
    expect(executed).toEqual([]);
    settle(a);
    expect(recorded()).toHaveLength(1);
  });

  it('not record a draw that waited for it and reads what was destroyed since', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    // Both wait for the recording.
    for (let i = 0; i < 24; i += 1) expect(frame(a, b)).toEqual([a, b]);
    expect(packs.takeCounts().recordings).toBe(0);
    // Another buffer takes the place of one that `b` read while it is out of the picture (as a texture's does that is streamed).
    const place = backend().get(b.geometry.getAttribute('position'));
    (place['buffer'] as { destroy(): void }).destroy();
    place['buffer'] = { destroy: () => undefined };
    settle(a);
    expect(packs.takeCounts().recordings).toBeGreaterThan(0);
    expect(frame(a, b)).toEqual([b]);
  });

  it('record a draw anew with what it was watched with, whatever three has for it by then', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b, c] = [still(material), still(material), still(material)];
    settle(a, b);
    // Another buffer for `b`, which is out of the picture: nobody was told of it.
    const place = backend().get(b.geometry.getAttribute('position'));
    const was = place['buffer'] as object;
    const other = { destroy: () => undefined };
    place['buffer'] = other;
    settle(a, c);
    expect(executed).toHaveLength(1);
    expect(executed[0]!.calls).toHaveLength(3);
    expect(executed[0]!.named).toContain(was);
    expect(executed[0]!.named).not.toContain(other);
  });

  describe('of what the card counts itself', () => {
    type Counted = THREE.BufferGeometry & { indirect: object | null; indirectOffset: number | number[] };
    const counted = (at: number | number[]): { mesh: THREE.Mesh; geometry: Counted; args: { destroy(): void } } => {
      const geometry = new THREE.BoxGeometry(1, 1, 1) as unknown as Counted;
      const args = { destroy: () => undefined };
      Object.assign(geometry, { indirect: new THREE.BufferAttribute(new Uint32Array(20), 5), indirectOffset: at });
      backend().get(geometry.indirect!)['buffer'] = args;
      return { mesh: still(new THREE.MeshStandardMaterial(), geometry), geometry, args };
    };
    const from = (args: object): number[] => executed.flatMap((b) => b.calls.filter((c) => (c.buffer as object) === args).map((c) => c.at));

    it('draw it from the place the card writes its numbers to, and from another once it is there', () => {
      const { mesh, geometry, args } = counted(40);
      settle(mesh);
      expect(from(args)).toEqual([40]);
      geometry.indirectOffset = 120;
      expect(frame(mesh)).toEqual([]);
      expect(from(args)).toEqual([120]);
      geometry.indirectOffset = [20, 60];
      expect(frame(mesh)).toEqual([]);
      expect(from(args)).toEqual([20, 60]);
    });

    it('leave it out of the frames that do not draw it', () => {
      const { mesh, args } = counted(40);
      const other = counted(80);
      other.mesh.material = mesh.material;
      settle(mesh, other.mesh);
      mesh.visible = false;
      expect(frame(mesh, other.mesh)).toEqual([]);
      expect(from(args)).toEqual([]);
      expect(from(other.args)).toEqual([80]);
      mesh.visible = true;
      frame(mesh, other.mesh);
      expect(from(args)).toEqual([40]);
    });

    it('draw it as before once the page counts it, or its numbers are in another buffer', () => {
      const { mesh, geometry, args } = counted(40);
      settle(mesh);
      const { indirect } = geometry;
      geometry.indirect = null;
      expect(frame(mesh)).toEqual([mesh]);
      geometry.indirect = indirect;
      settle(mesh);
      backend().get(indirect!)['buffer'] = { destroy: () => undefined };
      expect(frame(mesh)).toEqual([mesh]);
      expect(from(args)).toEqual([]);
    });

    it('draw it as before in a frame in which another pass draws it too', () => {
      const { mesh, args } = counted(40);
      settle(mesh);
      packs.begin(scene, camera, (o) => o === mesh);
      expect(packs.take(mesh)).toBe(false);
      expect(frame(mesh)).toEqual([]);
      expect(from(args)).toEqual([40]);
    });
  });

  it('have three work a draw out anew whose program was given something else, though it said so once', () => {
    const material = new MeshStandardNodeMaterial();
    const tint = uniform(0);
    (tint as unknown as { onObjectUpdate(f: (d: { object: THREE.Object3D }) => number): void }).onObjectUpdate(({ object }) => object.userData['tint'] as number);
    material.colorNode = vec3(tint as never);
    const [a, b] = [still(material), still(material)];
    a.userData['tint'] = b.userData['tint'] = 1;
    settle(a, b);
    const { counts } = keptDrawsOf(card.r)!;
    counts.asked = 0;
    a.userData['tint'] = 2;
    expect(frame(a, b)).toEqual([a]);
    // (A draw handed on as it was would show what it was given before.)
    expect(counts.asked).toBe(1);
  });

  it('take a draw back soon when its recording ended through no change of its own', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    material.roughness = 0.3;
    expect(frame(a, b)).toEqual([a, b]);
    let frames = 1;
    while (frame(a, b).length > 0) frames += 1;
    expect(frames).toBeLessThan(20);
  });

  it('ask an object’s own choice of what is drawn each time, and write it', () => {
    const mesh = still(new THREE.MeshStandardMaterial());
    let count = 36;
    mesh.onBeforeRender = choosesWhatIsDrawn(() => mesh.geometry.setDrawRange(0, count));
    settle(mesh);
    count = 12;
    expect(frame(mesh)).toEqual([]);
    expect(recorded()).toEqual([[12, 1, 0]]);
    count = 0;
    frame(mesh);
    expect(recorded()).toEqual([]);
  });

  it('leave out what lies outside the view, by the bounds it has now', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    camera.position.set(0, 0, -50);
    camera.updateMatrixWorld(true);
    near.visible = false;
    expect(frame(a, b)).toEqual([]);
    expect(recorded()).toEqual([]);
    const { boundingSphere } = b.geometry;
    boundingSphere!.radius = 100;
    near.visible = true;
    expect(frame(a, b)).toEqual([b]);
  });

  it('come after the sky, which covers what was drawn before it', () => {
    const mesh = still(new THREE.MeshStandardMaterial());
    settle(mesh);
    expect(recorded()).toHaveLength(1);
    expect(before).toEqual([sky]);
  });

  it('start each pass with a recorded draw that is in view', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    near.visible = false;
    expect(frame(a, b)).toEqual([a]);
    expect(recorded()).toHaveLength(1);
    a.position.z = 50;
    a.updateMatrixWorld(true);
    near.visible = true;
    settle(a, b);
    near.visible = false;
    expect(frame(a, b)).toEqual([b]);
  });

  describe('of what is at rest', () => {
    const material = new THREE.MeshStandardMaterial();
    let a: THREE.Mesh;
    let b: THREE.Mesh;
    let asked: THREE.Object3D[];
    beforeEach(() => {
      [a, b] = [still(material), still(material, new THREE.PlaneGeometry())];
      camera.position.z = 5;
      camera.updateMatrixWorld(true);
      // (What is listed first is one that never rests: it moves.)
      near.onBeforeRender = choosesWhatIsDrawn(() => undefined);
      rest(a, b);
      asked = [];
      const { take } = packs;
      packs.take = (o, inView) => {
        asked.push(o);
        return take.call(packs, o, inView);
      };
      packs.takeCounts();
    });

    it('draw it with nothing asked of it and nothing recorded', () => {
      for (let i = 0; i < 10; i += 1) expect(walked()).toEqual([]);
      expect(asked.filter((o) => o !== near)).toEqual([]);
      expect(recorded().sort((x, y) => x[0]! - y[0]!)).toEqual([[6, 1, 0], [36, 1, 0]]);
      expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0, drawn: 20 });
    });

    it('give it no copies out of view, and draw it again in view, at rest all the while', () => {
      near.frustumCulled = false;
      camera.rotation.y = Math.PI;
      camera.updateMatrixWorld(true);
      walked();
      expect(recorded()).toEqual([]);
      camera.rotation.y = 0;
      camera.updateMatrixWorld(true);
      expect(walked()).toEqual([]);
      expect(recorded()).toHaveLength(2);
      expect(resting()).toBe(2);
      expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0 });
    });

    it('do not draw it once it is hidden or gone, and draw it by itself once it wears something else', () => {
      a.visible = false;
      walked();
      expect(recorded()).toEqual([[6, 1, 0]]);
      a.visible = true;
      expect(walked()).toEqual([]);
      expect(recorded()).toHaveLength(2);
      b.material = new THREE.MeshStandardMaterial();
      expect(walked()).toEqual([b]);
      expect(recorded()).toEqual([[36, 1, 0]]);
      scene.remove(a);
      walked();
      expect(recorded()).toEqual([]);
    });

    it('stay when it moves: it is awake, where it is now is written', () => {
      a.position.x = 0.4;
      a.updateMatrix();
      a.matrixWorld.copy(a.matrix);
      expect(walked()).toEqual([]);
      expect(resting()).toBe(1);
      expect(recorded()).toHaveLength(2);
      a.position.x = 400;
      a.updateMatrix();
      a.matrixWorld.copy(a.matrix);
      walked();
      expect(recorded()).toEqual([[6, 1, 0]]);
    });

    it('hand it back when its geometry has another buffer, or one is written: it is awake', () => {
      a.geometry.setAttribute('uv', a.geometry.getAttribute('uv').clone());
      expect(walked()).toEqual([a]);
      expect(recorded()).toEqual([[6, 1, 0]]);
      b.geometry.setDrawRange(0, 3);
      expect(walked()).toContain(a);
      expect(recorded()).toEqual([[3, 1, 0]]);
      walked();
      expect(resting()).toBe(0);
    });

    it('hand it back when its own bind group is made anew', () => {
      const own = keptDrawsOf(card.r as never)!;
      expect(own).not.toBeNull();
      const member = (a as THREE.Mesh & { tlRecorded?: { groups: { data: { group: object } }[] } }).tlRecorded!;
      member.groups[0]!.data.group = {};
      expect(walked()).toEqual([a]);
      expect(recorded()).toEqual([[6, 1, 0]]);
    });

    it('leave it awake when they are let go', () => {
      packs.dispose();
      list.collect(scene, camera, null);
      expect(list.inView).toEqual(expect.arrayContaining([a, b, near]));
      list.clear();
      expect(resting()).toBe(0);
    });
  });
});
