/**
 * Draw packs: what comes out of a recording, with which numbers, and what sends a draw or a whole recording back to
 * the way each draw goes by itself. three's own renderer, programs and records; the graphics card only notes.
 */
import * as THREE from 'three';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { rendererWithoutCard } from './cardless-renderer-fixture';
import { choosesWhatIsDrawn } from './draw-hooks';
import { DrawPacks } from './draw-packs';
import { installKeptDraws } from './kept-draws';
import { setInputRefresh } from './node-inputs';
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
  let executed: { calls: Call[] }[] = [];
  /** What had gone to three when they were executed. */
  let before: THREE.Object3D[] = [];
  let made: { destroy(): void }[] = [];

  const inner = (): { _nodes: { nodeFrame: { renderId: number; frameId: number } }; _renderContexts: { get(t: null): object }; _currentRenderContext: object | null; lighting: { getNode(s: THREE.Scene): unknown }; info: { calls: number; render: { calls: number } }; renderObject(...a: unknown[]): void } => card.r as never;
  const backend = (): { get(o: object): Record<string, unknown> } => card.r.backend as never;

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
    const listed = [sky, near, ...meshes].filter((m) => m.visible && !packs.take(m));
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
          const nothing = (): void => undefined;
          const draw = (buffer: Buffer, at: number): void => void calls.push({ buffer, at });
          return { setPipeline: nothing, setBindGroup: nothing, setIndexBuffer: nothing, setVertexBuffer: nothing, drawIndexedIndirect: draw, drawIndirect: draw, finish: () => ({ calls }) };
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

  it('let what moves go its own way from that frame on, and take it back once it stands', () => {
    const material = new THREE.MeshStandardMaterial();
    const [a, b] = [still(material), still(material)];
    settle(a, b);
    a.position.x = 0.2;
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
});
