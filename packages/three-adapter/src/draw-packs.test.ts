/**
 * Draw packs: what comes out of a recording, with which numbers, and what sends a draw or a whole recording back to
 * the way each draw goes by itself. three's own renderer, programs and records; the graphics card only notes.
 */
import { MeshStandardNodeMaterial, StorageBufferAttribute } from 'three/webgpu';
import * as THREE from 'three';
import { positionLocal, uniform, vec3 } from 'three/tsl';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, CULLED_COPIES_KEY, INSTANCE_MATRIX_ATTRIBUTE, type CulledCopies } from './attribute-instancing';
import { rendererWithoutCard } from './cardless-renderer-fixture';
import { choosesWhatIsDrawn, SET_UP_AGAIN_KEY } from './draw-hooks';
import { DrawPacks } from './draw-packs';
import { flatSceneOf } from './flat-scene';
import { installKeptDraws, keptDrawsOf } from './kept-draws';
import { setInputRefresh } from './node-inputs';
import { recounted, stirred, TELLS_KEY } from './object-news';
import { objectNumber } from './place-nodes';
import { attachProjectedDecals, decalVariant, HIT_ANY, type DecalHitBox, type ProjectedDecals } from './projected-decals';
import { exchangeNamed } from './recorded-draw';
import { LOOK_FRAMES, RestingChildren } from './resting-draws';
import { staticDrawsFrame } from './material-looks';
import { installInputRefresh } from './static-draws';
import { CullView } from './view-cull';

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
  /** Whether the pass walks the scene, as the frame's does (what rests is passed by), and what cast of what was; and the objects it looked at. */
  let walks = false;
  let casters: THREE.Object3D[] = [];
  let looked: THREE.Object3D[] = [];

  /** The frame's second pass, which draws `inLate` (null: it has none). */
  let late: DrawPacks | null = null;
  let inLate: readonly THREE.Object3D[] = [];
  /** Those no walk finds: they are handed on in place of others. */
  let beside: readonly THREE.Mesh[] = [];
  const taken = (o: THREE.Object3D): boolean => packs.take(o) || late?.take(o) === true;

  /** What a mesh's material is drawn as. */
  let drawnWith = (m: THREE.Mesh): THREE.Material => m.material as THREE.Material;

  const inner = (): { _nodes: { nodeFrame: { renderId: number; frameId: number } }; _renderContexts: { get(t: null): object }; _currentRenderContext: object | null; lighting: { getNode(s: THREE.Scene): unknown }; info: { calls: number; render: { calls: number } }; renderObject(...a: unknown[]): void } => card.r as never;
  const backend = (): { get(o: object): Record<string, unknown> } => card.r.backend as never;

  const walk = (meshes: THREE.Mesh[]): THREE.Mesh[] => {
    scene.children = meshes;
    const listed: THREE.Object3D[] = [];
    casters = [];
    looked = [];
    const passed = packs.passedBy() ?? late?.passedBy() ?? null;
    flatSceneOf(scene).look(scene, (o) => void (looked.push(o), taken(o) || listed.push(o)), () => undefined, passed);
    passed?.castersTo(casters);
    packs.walked(listed);
    late?.walked(listed);
    return listed as THREE.Mesh[];
  };

  /** One frame of a pass over `meshes`: which went to three one by one (what the recordings drew: {@link recorded}). */
  const frame = (...meshes: THREE.Mesh[]): THREE.Object3D[] => {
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
    late?.begin(scene, camera);
    const listed = walks ? walk([sky, near, ...meshes]) : [sky, near, ...meshes].filter((m) => m.visible && !taken(m));
    listed.push(...beside.filter((m) => !packs.takeBeside(m)));
    const alone = (...a: unknown[]): void => i.renderObject(...a);
    const render = (by: DrawPacks, draws: readonly THREE.Mesh[]): void => {
      for (const m of draws) {
        by.first(m, scene, camera, m.material as THREE.Material, lights as never, alone as never);
        by.drawing();
        i.renderObject(m, scene, camera, m.geometry, drawnWith(m), null, lights, null, undefined);
        by.drew(m, m.material as THREE.Material);
      }
      by.end();
    };
    render(packs, listed.filter((m) => !inLate.includes(m)));
    if (late !== null) {
      i._nodes.nodeFrame.renderId += 1;
      render(late, listed.filter((m) => inLate.includes(m)));
    }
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
    walks = false;
    drawnWith = (m) => m.material as THREE.Material;
    const thing = (): { buffer: { destroy(): void } } => {
      const buffer = { destroy: () => undefined };
      made.push(buffer);
      return { buffer };
    };
    const attribute = (a: object): void => void Object.assign(backend().get(a), thing());
    Object.assign(card.r.backend, {
      isWebGPUBackend: true,
      createAttribute: attribute, createIndexAttribute: attribute, createStorageAttribute: attribute,
      // (Its numbers' buffer is the test's.)
      createIndirectStorageAttribute: () => undefined,
      destroyAttribute: (a: object) => (backend().get(a)['buffer'] as { destroy(): void }).destroy(),
      createBindings: (g: { bindings: readonly { isStorageBuffer?: boolean; attribute?: object }[] }) => {
        backend().get(g)['group'] = {};
        for (const b of g.bindings) if (b.isStorageBuffer === true) Object.assign(backend().get(b), { attribute: b.attribute, generation: 0 });
      },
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
    // (The draws that go one by one are counted where three makes them.)
    keptDrawsOf(card.r)!.direct = false;
    packs = DrawPacks.for(card.r)!;
    late = null;
    inLate = beside = [];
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

  it('execute a recording of those in view once many show nothing, and the whole one in the frame another is seen', () => {
    const material = new THREE.MeshStandardMaterial();
    const all = Array.from({ length: 40 }, () => still(material));
    settle(...all);
    const played = (): number => executed.reduce((n, b) => n + b.calls.length, 0);
    expect(played()).toBe(40);
    const some = all.slice(0, 10);
    for (let i = 0; i < 30; i += 1) {
      expect(frame(...some)).toEqual([]);
      expect(recorded()).toHaveLength(10);
    }
    expect(played()).toBe(10);
    // Fewer of them: as before. Another: all are there, with nothing recorded for it.
    packs.takeCounts();
    expect(frame(...some.slice(3))).toEqual([]);
    expect([played(), recorded().length]).toEqual([10, 7]);
    expect(frame(...some, all[20]!)).toEqual([]);
    expect([played(), recorded().length]).toEqual([40, 11]);
    expect(frame(...some)).toEqual([]);
    expect([played(), recorded().length]).toEqual([10, 10]);
    expect(packs.takeCounts().recordings).toBe(0);
    // One that is another by now is drawn by three, and no recording has it.
    some[0]!.material = new THREE.MeshBasicMaterial();
    expect(frame(...some)).toEqual([some[0]]);
    expect(recorded()).toHaveLength(9);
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

  it('keep a draw when a number of its own is another, which is sent before the recording is executed', () => {
    const lift = objectNumber(0, 'float', (o) => (o.userData['lift'] as number | undefined) ?? 0);
    const other = uniform(0).onObjectUpdate(({ object }) => ((object as THREE.Object3D).userData['other'] as number | undefined) ?? 0);
    const material = new MeshStandardNodeMaterial();
    material.positionNode = positionLocal.add(vec3(0, lift.add(other), 0));
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    packs.takeCounts();
    for (const [by, value] of [['lift', 37.5], ['lift', 38.5], ['other', 39.5], ['other', 40.5]] as const) {
      a.userData[by] = value;
      card.sent.length = 0;
      expect(frame(a, b)).toEqual([]);
      expect(recorded()).toHaveLength(2);
      const own = card.sent.filter((g) => !(g as { groupNode: { shared: boolean } }).groupNode.shared) as { buffer: Float32Array }[];
      expect(own).toHaveLength(1);
      expect([...own[0]!.buffer]).toContain(value);
    }
    expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0, dissolved: 0 });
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
    for (let i = 0; i < 20; i += 1) expect(frame(a, b)).toEqual([a, b]);
    expect(packs.takeCounts().recordings).toBe(0);
    // Another buffer takes the place of one that `b` read while it is out of the picture (as a texture's does that is streamed).
    const place = backend().get(b.geometry.getAttribute('position'));
    (place['buffer'] as { destroy(): void }).destroy();
    place['buffer'] = { destroy: () => undefined };
    settle(a);
    expect(packs.takeCounts().recordings).toBeGreaterThan(0);
    expect(frame(a, b)).toEqual([b]);
  });

  it.each([false, true])('are made again with the draws they have where one thing takes the place of another they name (resting: %s)', (resting) => {
    walks = resting;
    const material = new THREE.MeshStandardMaterial();
    const [a, b, waits] = [still(material), still(material), still(material)];
    for (let i = 0; i < (resting ? 3 : 1); i += 1) settle(a, b);
    const [old] = executed;
    const drew = recorded();
    const place = backend().get(b.geometry.getAttribute('position'));
    const was = place['buffer'] as { destroy(): void };
    const now = { destroy: () => undefined };
    packs.takeCounts();
    place['buffer'] = now;
    exchangeNamed(was, now);
    was.destroy();
    // At once, and with nothing gone to three.
    expect(frame(a, b)).toEqual([]);
    expect(executed).not.toContain(old);
    expect(recorded()).toEqual(drew);
    expect(packs.takeCounts()).toMatchObject({ recordings: 1, left: 0, dissolved: 0 });
    for (let i = 0; i < 5; i += 1) expect(frame(a, b)).toEqual([]);
    expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0 });
    // One more joins them, and what is there now goes for good.
    settle(a, b, waits);
    now.destroy();
    expect(frame(a, b, waits)).toEqual([b]);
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

  describe('of what nothing happens to', () => {
    /** One whose matrices only its owner writes, as the render graph's. */
    const placed = (material: THREE.Material, x = 0, geometry: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1)): THREE.Mesh => {
      const mesh = still(material, geometry);
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.castShadow = true;
      put(mesh, x);
      return mesh;
    };
    const put = (mesh: THREE.Mesh, x: number): void => {
      // (All within the view of an eye at the origin, but for one that is far.)
      mesh.matrixWorld.makeTranslation(x / 10, 0, 0);
      stirred(mesh);
    };
    const rest = (...meshes: THREE.Mesh[]): void => {
      settle(...meshes);
      expect(looked.filter((o) => meshes.includes(o as THREE.Mesh))).toEqual([]);
    };
    beforeEach(() => void (walks = true));

    it('are drawn, and cast, without a look at them', () => {
      const material = new THREE.MeshStandardMaterial();
      const all = [placed(material), placed(material, 1, new THREE.PlaneGeometry())];
      rest(...all);
      packs.takeCounts();
      expect(frame(...all)).toEqual([]);
      expect(recorded().sort((x, y) => x[0]! - y[0]!)).toEqual([[6, 1, 0], [36, 1, 0]]);
      expect(casters).toEqual(all);
      expect(packs.takeCounts()).toMatchObject({ drawn: 2, recordings: 0, left: 0 });
    });

    it('are passed by in one walk for both of a frame\'s passes, and each pass draws its own', () => {
      const children = new RestingChildren();
      packs = DrawPacks.for(card.r, children)!;
      late = DrawPacks.for(card.r, children)!;
      const [solid, holed] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial({ alphaTest: 0.5 })];
      const all = Array.from({ length: 8 }, (_, i) => placed(i % 2 === 0 ? solid : holed, i, i % 2 === 0 ? undefined : new THREE.PlaneGeometry()));
      inLate = all.filter((_, i) => i % 2 === 1);
      for (let i = 0; i < SETTLED; i += 1) frame(...all);
      // (Nothing else is drawn in the second pass: one of its own is listed, for the recordings to be drawn at it.)
      const alone = frame(...all);
      expect(alone).toHaveLength(1);
      expect(inLate).toContain(alone[0]);
      expect(looked.filter((o) => all.includes(o as THREE.Mesh))).toEqual(alone);
      expect(recorded().sort((x, y) => x[0]! - y[0]!)).toEqual([[6, 1, 0], [6, 1, 0], [6, 1, 0], [36, 1, 0], [36, 1, 0], [36, 1, 0], [36, 1, 0]]);
      const resting = all.filter((m) => m !== alone[0]);
      expect(new Set(casters)).toEqual(new Set(resting));
      expect(casters).toHaveLength(resting.length);
      // What moves is awake in its own pass, and the others rest on.
      const moved = [resting.find((m) => !inLate.includes(m))!, resting.find((m) => inLate.includes(m))!];
      for (const m of moved) put(m, 0.5);
      frame(...all);
      expect(new Set(looked.filter((o) => all.includes(o as THREE.Mesh)))).toEqual(new Set([...moved, ...alone]));
      expect(recorded()).toHaveLength(7);
      camera.position.x = 1000;
      camera.updateMatrixWorld(true);
      expect(frame(...all)).toEqual([]);
      expect(recorded()).toEqual([]);
      // (A pass whose recordings are gone has none among them.)
      packs.dispose();
      expect([...children.of]).toEqual([children.quiet, expect.anything()]);
      expect(children.passed.filter((o) => o !== undefined && !inLate.includes(o))).toEqual([]);
    });

    it('come and go with the view', () => {
      const material = new THREE.MeshStandardMaterial();
      const all = [placed(material), placed(material, 1)];
      rest(...all);
      camera.position.x = 1000;
      camera.updateMatrixWorld(true);
      near.frustumCulled = false;
      expect(frame(...all)).toEqual([]);
      expect(recorded()).toEqual([]);
      camera.position.x = 0;
      camera.updateMatrixWorld(true);
      expect(frame(...all)).toEqual([]);
      expect(recorded()).toHaveLength(2);
      expect(looked).toHaveLength(2);
    });

    it('stay at rest where another comes or goes before them, wherever they are listed then', () => {
      const material = new THREE.MeshStandardMaterial();
      const all = [0, 1, 2, 3].map((x) => placed(material, x));
      const [a, b, c, d] = all as [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
      rest(...all);
      const guest = still(new THREE.MeshBasicMaterial());
      for (const order of [[guest, a, b, c, d], [a, b, c, d], [d, b, c, a], [c, d, guest, b, a]]) {
        expect(frame(...order)).toEqual(order.includes(guest) ? [guest] : []);
        expect(recorded()).toHaveLength(4);
        expect(looked.filter((o) => all.includes(o as THREE.Mesh))).toEqual([]);
      }
      // One that is gone is not drawn, and one that is back is.
      expect(frame(d, b, a)).toEqual([]);
      expect(recorded()).toHaveLength(3);
      expect(casters).toHaveLength(3);
      expect(frame(d, b, c, a)).toEqual([]);
      expect(recorded()).toHaveLength(4);
    });

    it.each([true, false])('may be a batch of copies that says when it draws others (it says so: %s)', (tells) => {
      const batch = createAttributeInstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 16);
      const mesh = batch.mesh as THREE.Mesh;
      const hold = (count: number, x = 0): void => {
        for (let i = 0; i < count; i += 1) new THREE.Matrix4().makeTranslation(x + i / 10, 0, 0).toArray(batch.array, i * 16);
        batch.count = count;
        batch.markChanged();
      };
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.castShadow = true;
      mesh.userData[TELLS_KEY] = tells;
      hold(3);
      settle(mesh);
      expect(looked.includes(mesh)).toBe(!tells);
      expect(recorded()).toEqual([[36, 3, 0]]);
      expect(casters).toEqual(tells ? [mesh] : []);
      // Another pass asks for another count: this one's is what it was.
      (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 0;
      expect(frame(mesh)).toEqual([]);
      expect(recorded()).toEqual([[36, 3, 0]]);
      // Fewer of them, and more, are drawn at once, and out of the recording.
      for (const count of [2, 5]) {
        hold(count);
        expect(frame(mesh)).toEqual([]);
        expect(looked).toContain(mesh);
        expect(recorded()).toEqual([[36, count, 0]]);
      }
      settle(mesh);
      expect(looked.includes(mesh)).toBe(!tells);
      // None of them is in view, though what holds them all is.
      const hook = mesh.onBeforeRender;
      mesh.onBeforeRender = choosesWhatIsDrawn(() => void ((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 0));
      stirred(mesh);
      settle(mesh);
      expect(looked.includes(mesh)).toBe(!tells);
      expect(recorded()).toEqual([]);
      mesh.onBeforeRender = hook;
      stirred(mesh);
      settle(mesh);
      expect(recorded()).toEqual([[36, 5, 0]]);
      // They go where the view does not reach, all of them, and come back.
      hold(5, 1e5);
      expect(frame(mesh)).toEqual([]);
      expect(recorded()).toEqual([]);
      hold(1);
      expect(frame(mesh)).toEqual([]);
      expect(recorded()).toEqual([[36, 1, 0]]);
    });

    it('count no triangles for copies none of which was ever in view, though their geometry has no end to its range', () => {
      const batch = createAttributeInstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 16);
      const mesh = batch.mesh as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.userData[TELLS_KEY] = true;
      new THREE.Matrix4().toArray(batch.array, 0);
      batch.count = 1;
      batch.markChanged();
      mesh.onBeforeRender = choosesWhatIsDrawn(() => void (mesh.geometry.instanceCount = 0));
      settle(mesh);
      for (let i = 0; i < 2 * LOOK_FRAMES; i += 1) frame(mesh);
      expect(looked).not.toContain(mesh);
      expect((card.r as unknown as { info: { render: { triangles: number } } }).info.render.triangles).toBe(0);
    });

    it('rest on while the view draws others of their copies: how many is written at once, or as they come into view', () => {
      const batch = createAttributeInstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 16);
      const mesh = batch.mesh as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.userData[TELLS_KEY] = true;
      for (let i = 0; i < 3; i += 1) new THREE.Matrix4().makeTranslation(i / 10, 0, 0).toArray(batch.array, i * 16);
      batch.count = 3;
      batch.markChanged();
      let copies = 3;
      mesh.onBeforeRender = choosesWhatIsDrawn(() => void (mesh.geometry.instanceCount = copies));
      settle(mesh);
      packs.takeCounts();
      const columns = Object.values(mesh.geometry.attributes).map((a) => (a as THREE.InterleavedBufferAttribute).data).find((d) => (d as { isInstancedInterleavedBuffer?: boolean } | undefined)?.isInstancedInterleavedBuffer === true)!;
      const { center } = mesh.geometry.boundingSphere!;
      /** The view draws `n` of them, the nearest of which is at `x`. */
      const draws = (n: number, x: number): void => {
        copies = n;
        columns.needsUpdate = true;
        center.x = x;
        recounted(mesh);
      };
      const rests = (n: number): void => {
        for (let i = 0; i < 2 * LOOK_FRAMES; i += 1) {
          expect(frame(mesh)).toEqual([]);
          expect(looked).not.toContain(mesh);
          expect(recorded()).toEqual(n === 0 ? [] : [[36, n, 0]]);
        }
      };
      for (const n of [2, 0, 1, 3]) {
        draws(n, n / 10);
        rests(n);
      }
      // The view looks elsewhere, says so of the copies meanwhile, and looks here again.
      const { x } = camera.position;
      const look = (to: number): void => {
        camera.position.x = to;
        camera.updateMatrixWorld(true);
      };
      look(x + 1e4);
      rests(0);
      draws(2, 0.2);
      rests(0);
      look(x);
      rests(2);
      expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0, dissolved: 0 });
      // One that is not what it was besides goes its own way.
      mesh.geometry.setAttribute('uv1', mesh.geometry.getAttribute('uv'));
      draws(1, 0.1);
      expect(frame(mesh)).toEqual([mesh]);
      expect(recorded()).toEqual([]);
    });

    describe('of whose copies one moves, which is sent by itself', () => {
      /** A batch of three in order for the view, drawn until it rests; what the card holds of its copies, and how one is moved. */
      const batchOfThree = () => {
        const batch = createAttributeInstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 16);
        const mesh = batch.mesh as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
        mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
        const put = (i: number, x: number): void => void new THREE.Matrix4().makeTranslation(x, 0, 0).toArray(batch.array, i * 16);
        for (let i = 0; i < 3; i += 1) put(i, i);
        batch.count = 3;
        batch.markChanged();
        const view = new CullView();
        // (Nearest first: the middle one is.)
        camera.position.set(1, 0, 5);
        camera.updateMatrixWorld(true);
        view.set(camera);
        batch.arrange(view, Uint8Array.of(1, 1, 1), 0);
        settle(mesh);
        const { data } = mesh.geometry.getAttribute(`${INSTANCE_MATRIX_ATTRIBUTE}0`) as THREE.InterleavedBufferAttribute;
        const held = (data.array as Float32Array).slice();
        (backend().get(data)['buffer'] as { data?: Float32Array }).data = held;
        return {
          mesh,
          data,
          /** Where the copies are, as they lie on the card. */
          xs: (): number[] => [0, 1, 2].map((i) => held[i * 16 + 12]!),
          move(i: number, x: number): void {
            put(i, x);
            expect(batch.shift(i)).toBe(true);
            batch.sendShifted(card.r as never);
          },
        };
      };

      it('rest on within the bounds of all, and beyond them within others', () => {
        const { mesh, data, xs, move } = batchOfThree();
        const { version } = data;
        const order = xs();
        packs.takeCounts();
        const rests = (drawn: boolean): void => {
          for (let i = 0; i < 2 * LOOK_FRAMES; i += 1) {
            expect(frame(mesh)).toEqual([]);
            expect(looked).not.toContain(mesh);
            expect(recorded()).toEqual(drawn ? [[36, 3, 0]] : []);
          }
        };
        move(0, 0.5);
        rests(true);
        expect(xs()).toEqual(order.map((x) => (x === 0 ? 0.5 : x)));
        // The view is where none of them is, and then one comes there.
        near.position.x = camera.position.x = 1e4;
        near.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);
        rests(false);
        move(2, 1e4);
        rests(true);
        expect(data.version).toBe(version);
        expect(packs.takeCounts()).toMatchObject({ recordings: 0, left: 0, dissolved: 0 });
      });

      it('are looked at again once it is where a decal lies', () => {
        let hit = false;
        attachProjectedDecals(scene, { revision: 0, changesSince: () => false, hits: () => hit, hitBy: () => HIT_ANY } as unknown as ProjectedDecals);
        const { mesh, move } = batchOfThree();
        hit = true;
        move(2, 1.9);
        expect(frame(mesh)).toEqual([]);
        expect(looked).not.toContain(mesh);
        move(2, 40);
        expect(frame(mesh)).toEqual([mesh]);
        expect(looked).toContain(mesh);
        expect(recorded()).toEqual([]);
      });
    });

    it('are asked about a decal only where it can change them: about one that comes if they have none, about one that goes if it is the one they are known to have', () => {
      const [plain, marked] = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
      const [first, a, b] = [placed(plain, 2), placed(plain, 0), placed(marked, 1)];
      const box: DecalHitBox = { min: [-3, -3, -3], max: [3, 3, 3], layerMask: 1 };
      let news: { came?: DecalHitBox; went?: number } = {};
      let asked: THREE.Object3D[] = [];
      let by = 7;
      const decals = {
        id: 1,
        uses: 0,
        revision: 1,
        changesSince: (_: number, came: (b: DecalHitBox) => void, went: (b: DecalHitBox, row: number) => void) => {
          if (news.came !== undefined) came(news.came);
          if (news.went !== undefined) went(box, news.went);
          return true;
        },
        hits: (o: THREE.Object3D) => (asked.push(o), o === b),
        hitBy: () => by,
      };
      attachProjectedDecals(scene, decals as unknown as ProjectedDecals);
      const variant = decalVariant(marked, decals as unknown as ProjectedDecals);
      drawnWith = (m) => (m === b ? variant : (m.material as THREE.Material));
      rest(first, a, b);
      const after = (n: typeof news): THREE.Object3D[] => {
        asked = [];
        news = n;
        decals.revision += 1;
        expect(frame(first, a, b)).toEqual([]);
        return asked;
      };
      expect(new Set(after({ came: box }))).toEqual(new Set([first, a]));
      expect(after({ went: 3 })).toEqual([]);
      by = 4;
      expect(after({ went: 7 })).toEqual([b]);
      expect(after({ went: 7 })).toEqual([]);
      expect(after({ went: 4 })).toEqual([b]);
      expect(after({ came: { ...box, min: [90, 0, 0], max: [91, 1, 1] } })).toEqual([]);
      expect(recorded()).toHaveLength(3);
    });

    it('rest on when another draw of their recording loses what it reads: that one alone goes its own way, once', () => {
      const material = new THREE.MeshStandardMaterial();
      const all = Array.from({ length: 5 }, (_, i) => placed(material, i));
      rest(...all);
      for (const gone of [all[1]!, all[3]!]) {
        const others = all.filter((m) => m !== gone);
        gone.geometry.dispose();
        for (let i = 0; i < 3; i += 1) {
          expect(frame(...all)).toEqual([gone]);
          expect(recorded()).toHaveLength(4);
          expect(looked.filter((o) => others.includes(o as THREE.Mesh))).toEqual([]);
        }
        rest(...all);
        expect(recorded()).toHaveLength(5);
      }
    });

    it('may be a batch the card could cull copy by copy, for as long as its culler has it drawn whole', () => {
      const pool = (): StorageBufferAttribute => new StorageBufferAttribute(new Float32Array(64), 4);
      const listed: { -readonly [K in keyof CulledCopies]: CulledCopies[K] } = { matrices: pool(), slots: pool(), lists: pool(), base: 0, copies: 0, cap: 16, list: 0, depth: null };
      const batch = createAttributeInstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 16);
      const mesh = batch.mesh as THREE.Mesh;
      mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
      mesh.userData[CULLED_COPIES_KEY] = listed;
      batch.markCulled(true);
      batch.count = 3;
      batch.markChanged();
      settle(mesh);
      expect(looked).not.toContain(mesh);
      expect(recorded()).toEqual([[36, 3, 0]]);
      // It is drawn by the culler's list now, and says so: the recording it was in is not.
      listed.list = 1;
      stirred(mesh);
      expect(frame(mesh)).toEqual([mesh]);
      expect(recorded()).toEqual([]);
      // The pools it names are made anew while it is drawn whole again.
      listed.list = 0;
      stirred(mesh);
      settle(mesh);
      expect(looked).not.toContain(mesh);
      listed.matrices = pool();
      stirred(mesh);
      expect(frame(mesh)).toEqual([mesh]);
    });

    it('have one of them listed where nothing else is', () => {
      const material = new THREE.MeshStandardMaterial();
      const all = [placed(material), placed(material, 1)];
      rest(...all);
      near.visible = false;
      const drawn = frame(...all);
      expect(drawn).toHaveLength(1);
      expect(recorded()).toHaveLength(1);
      expect(casters).toHaveLength(2);
    });

    it('draw each thing once in every frame, as it is by then, whatever changes', () => {
      const material = new THREE.MeshStandardMaterial();
      const other = new THREE.MeshStandardMaterial();
      const all = Array.from({ length: 7 }, (_, i) => placed(material, i));
      rest(...all);
      let shown = all.length;
      const changes: (() => void)[] = [
        () => void (material.roughness = 0.3),
        () => void (all[0]!.material = other),
        () => void (all[1]!.receiveShadow = true),
        () => void (all[2]!.geometry = new THREE.BoxGeometry(2, 2, 2)),
        () => void (all[3]!.geometry.getAttribute('position').needsUpdate = true),
        () => all[4]!.geometry.setAttribute('uv1', all[4]!.geometry.getAttribute('uv')),
        () => all[5]!.geometry.dispose(),
        () => all[5]!.geometry.setDrawRange(0, 12),
        () => put(all[2]!, 5),
        () => void ((all[6]!.visible = false), (shown -= 1)),
        () => put(all[4]!, (shown -= 1) * 1000),
        () => void ((all[6]!.visible = true), (shown += 1)),
      ];
      for (const change of changes) {
        change();
        for (let i = 0; i < SETTLED + 20; i += 1) expect(frame(...all).length + recorded().length).toBe(shown);
        expect(frame(...all)).toEqual([]);
        expect(looked.length).toBeLessThanOrEqual(3);
      }
      expect(recorded().filter((n) => n[0] === 12)).toHaveLength(1);
    });

    it('are looked at in turns for what tells nothing', () => {
      const material = new THREE.MeshStandardMaterial();
      const [a, b] = [placed(material), placed(material, 1)];
      rest(a, b);
      let drawn = 0;
      a.onBeforeRender = () => void (drawn += 1);
      for (let i = 0; i <= LOOK_FRAMES; i += 1) expect(frame(a, b).length + recorded().length).toBe(2);
      expect(drawn).toBeGreaterThan(0);
      expect(looked).toContain(a);
      expect(looked).not.toContain(b);
    });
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

    it('draw near ones first, of whatever material, within one render order', () => {
      const three = [[-20, 0], [-10, 0], [-5, 1]].map(([z, order], i) => {
        const c = counted(i);
        // (Copies stand anywhere: the middle of the geometry's bounds tells where.)
        c.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, z), 2);
        c.mesh.renderOrder = order!;
        return c;
      });
      const order = (): number[] => executed.flatMap((b) => three.flatMap(({ args }, i) => (b.calls.some((c) => (c.buffer as object) === args) ? [i] : [])));
      settle(...three.map((c) => c.mesh));
      expect(order()).toEqual([1, 0, 2]);
      packs.takeCounts();
      three[1]!.geometry.boundingSphere!.center.z = -30;
      frame(...three.map((c) => c.mesh));
      expect(order()).toEqual([0, 1, 2]);
      expect(packs.takeCounts().recordings).toBe(0);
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

    it('draw one that is handed on in place of others as this pass has it, whatever a render between has', () => {
      const { mesh, geometry, args } = counted(40);
      const setUp = (): void => void (geometry.indirectOffset = 40);
      mesh.userData[SET_UP_AGAIN_KEY] = setUp;
      const drawnFrom: unknown[] = [];
      mesh.onBeforeRender = choosesWhatIsDrawn(() => void drawnFrom.push(geometry.indirectOffset));
      beside = [mesh];
      for (let i = 0; i < SETTLED; i += 1) {
        setUp();
        frame();
      }
      const own = (): unknown[] => executed.filter((b) => b.calls.some((c) => (c.buffer as object) === args));
      const [once] = own();
      // (A shadow map drawn within the pass draws it from elsewhere.)
      geometry.indirectOffset = 160;
      drawnFrom.length = 0;
      expect(frame()).toEqual([]);
      expect(from(args)).toEqual([40]);
      expect(own()[0]).toBe(once);
      // Into another target every draw goes by itself, set up as well.
      geometry.indirectOffset = 160;
      card.r.setRenderTarget(new THREE.RenderTarget(8, 8));
      expect(frame()).toEqual([mesh]);
      expect(new Set(drawnFrom)).toEqual(new Set([40]));
    });

    it('take one that is handed on in place of others only where a draw of the pass is listed', () => {
      const { mesh } = counted(40);
      beside = [mesh];
      for (let i = 0; i < SETTLED; i += 1) frame();
      expect(frame()).toEqual([]);
      packs.begin(scene, camera);
      expect(packs.takeBeside(mesh)).toBe(false);
      expect(packs.take(near)).toBe(false);
      expect(packs.takeBeside(mesh)).toBe(true);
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

  it('are drawn one by one with another value all of them are given, and recorded again once it stays', () => {
    const shade = uniform(0.5);
    const material = new MeshStandardNodeMaterial();
    material.colorNode = vec3(shade, 0, 0);
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    for (const value of [0.25, 0.75]) {
      shade.value = value;
      card.sent.length = 0;
      expect(new Set(frame(a, b))).toEqual(new Set([a, b]));
      const given = card.sent.filter((g) => (g as { groupNode?: { shared: boolean } }).groupNode?.shared === false && (g as { buffer?: Float32Array }).buffer?.includes(value) === true);
      expect(given).toHaveLength(2);
    }
    // (While it changes again and again nothing is recorded.)
    const { recorded: before } = packs.counts;
    for (let i = 0; i < SETTLED; i += 1) {
      shade.value = i / 100;
      expect(frame(a, b)).toHaveLength(2);
    }
    expect(packs.counts.recorded).toBe(before);
    settle(a, b);
  });

  it('write what a node of its own says for it once it says something else, and work nothing out anew', () => {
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
    card.sent.length = 0;
    expect(frame(a, b)).toEqual([]);
    const own = card.sent.filter((g) => !(g as { groupNode: { shared: boolean } }).groupNode.shared) as { buffer: Float32Array }[];
    expect(own).toHaveLength(1);
    expect([...own[0]!.buffer]).toContain(2);
    expect(counts.asked).toBe(0);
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

  it('come after what three draws before the recorded draw that is listed, a player’s hands', () => {
    const wall = still(new THREE.MeshStandardMaterial());
    const [hand, far] = [still(new THREE.MeshPhysicalMaterial()), still(new THREE.MeshPhysicalMaterial())];
    settle(wall);
    // (Listed in the order three sorts them in.)
    const listed = near;
    near = hand;
    frame(wall, listed, far);
    expect(executed).toHaveLength(1);
    expect(before).toEqual([sky, hand]);
    // Not after one that is farther: what they hide of it would be coloured first.
    hand.position.z = -3;
    hand.updateMatrixWorld(true);
    frame(wall, listed, far);
    expect(before).toEqual([sky]);
    hand.position.z = 0;
    hand.updateMatrixWorld(true);
    // One of a later order does not come before them, whatever became of the listed one.
    hand.renderOrder = 1;
    frame(wall, listed, far);
    expect(before).toEqual([sky]);
  });

  it('list one of the usual order beside one that is drawn before all others', () => {
    const early = still(new THREE.MeshStandardMaterial());
    const usual = still(new THREE.MeshStandardMaterial());
    const other = still(usual.material as THREE.Material);
    early.renderOrder = -1;
    settle(early, usual, other);
    const listed = near;
    near = early;
    expect(frame(usual, other, listed)).toEqual([usual]);
    expect(before).toEqual([sky, early]);
    near = listed;
  });

  it('are recorded near first, and again once the eye went to where near things come late', () => {
    const material = new THREE.MeshStandardMaterial();
    const row = [20, 10, 30].map((d, i) => {
      const m = still(material, new THREE.BoxGeometry(8, 8, 1 + i));
      m.position.z = -d;
      m.updateMatrixWorld(true);
      return m;
    });
    const order = (): number[] => executed.flatMap((b) => b.named).map((v) => row.findIndex((m) => backend().get(m.geometry.getAttribute('position'))['buffer'] === v)).filter((i) => i >= 0);
    settle(...row);
    expect(order()).toEqual([1, 0, 2]);
    packs.takeCounts();
    // A step: the order is as good as it was.
    camera.position.z = -1;
    camera.updateMatrixWorld(true);
    for (let i = 0; i < 20; i += 1) frame(...row);
    expect(packs.takeCounts().recordings).toBe(0);
    // From behind.
    camera.position.z = -40;
    camera.rotation.y = Math.PI;
    camera.updateMatrixWorld(true);
    for (let i = 0; i < 20; i += 1) expect(frame(...row)).toEqual([]);
    expect(order()).toEqual([2, 0, 1]);
    expect(recorded()).toHaveLength(3);
    expect(packs.takeCounts()).toMatchObject({ recordings: 1, left: 0, dissolved: 0 });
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

  it('uploads sparse dirty chunks separately instead of spanning unchanged packs across a page', () => {
    const writes: [number, number][] = [];
    const queue = (card.r.backend as unknown as { device: { queue: { writeBuffer: (b: Buffer, at: number, from: Uint32Array, first: number, n: number) => void } } }).device.queue;
    const orig = queue.writeBuffer;
    queue.writeBuffer = (b, at, from, first, n) => {
      writes.push([at, n]);
      orig(b, at, from, first, n);
    };
    const mats = Array.from({ length: 4 }, (_, i) => new THREE.MeshStandardMaterial({ color: i + 1 }));
    const keep = mats.map((m) => still(m));
    const drop = [still(mats[0]!), still(mats[3]!)];
    const all = [...keep, ...drop];
    settle(...all);
    // Warm one steady frame with everything shown.
    frame(...all);
    writes.length = 0;
    // Omit one draw from the first pack and one from the last pack (separated by > 2 chunks of 64 draws).
    frame(...keep);
    expect(writes.length).toBe(2);
    for (const [, n] of writes) expect(n).toBeLessThan(64 * 5);
    // Restoring both should also upload them accurately.
    frame(...all);
    expect(recorded()).toHaveLength(all.length);
  });
});
