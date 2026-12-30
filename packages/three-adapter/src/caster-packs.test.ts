/**
 * The sun's map of what moves, drawn out of recordings: what is drawn from which copies, and what goes one by one. The
 * real pass (`cached-shadow-pass.ts`) over three's own renderer; the graphics card only notes.
 */
import * as THREE from 'three/webgpu';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, INSTANCE_MATRIX_FLOATS, type AttributeInstancedMesh } from './attribute-instancing';
import { PassShadowNode, ShadowStandIn } from './cached-shadow-pass';
import { recordsBundles, rendererWithoutCard, type ExecutedBundle } from './cardless-renderer-fixture';
import { CasterPacks } from './caster-packs';
import { installKeptDraws, keptDrawsOf } from './kept-draws';
import { setInputRefresh } from './node-inputs';
import { castByPass, passCastersOf } from './pass-casters';
import { PassDrawList } from './pass-draw-list';
import { DrawnCasters } from './shadow-casters';
import { staticDrawsFrame } from './material-looks';
import { installInputRefresh } from './static-draws';

/** The drawings a caster settles and a recording waits for more. */
const SETTLED = 60;
/** Those after which a recording forgets what the map takes nothing of. */
const FORGOTTEN = 400;

interface Batch {
  readonly batch: AttributeInstancedMesh;
  readonly members: readonly THREE.Object3D[];
  readonly geometry: THREE.BufferGeometry;
  put(i: number, x: number, z: number): void;
}

describe('the moving casters of the sun', () => {
  let card: Awaited<ReturnType<typeof rendererWithoutCard>>;
  let executed: ExecutedBundle[];
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let node: PassShadowNode;
  let under: THREE.Mesh;
  /** What the kept map holds: it casts nothing in this one. */
  let held: Set<THREE.Object3D>;

  /** A batch of boxes at `places`, each member an object of its own. */
  const batchOf = (places: readonly (readonly [number, number])[], material: THREE.Material = new THREE.MeshStandardMaterial(), geometry: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1)): Batch => {
    const batch = createAttributeInstancedMesh(geometry, material, places.length);
    const members = places.map(() => new THREE.Object3D());
    const put = (i: number, x: number, z: number): void => {
      new THREE.Matrix4().makeTranslation(x, 0, z).toArray(batch.array, i * INSTANCE_MATRIX_FLOATS);
      batch.markChanged();
    };
    places.forEach(([x, z], i) => put(i, x, z));
    batch.count = places.length;
    batch.markChanged();
    batch.mesh.castShadow = true;
    batch.mesh.updateMatrixWorld(true);
    castByPass(batch, geometry, (i) => members[i]);
    scene.add(batch.mesh);
    return { batch, members, geometry, put };
  };

  const list = new PassDrawList();
  /** One drawing of the map: which casters went to three one by one. */
  const frame = (): THREE.Object3D[] => {
    staticDrawsFrame(card.r);
    const { nodeFrame } = (card.r as unknown as { _nodes: { nodeFrame: { frameId: number } } })._nodes;
    nodeFrame.frameId += 1;
    executed.length = 0;
    card.drawn.length = 0;
    list.collect(scene, camera);
    try {
      node.draw({ renderer: card.r, scene, camera });
    } finally {
      list.clear();
    }
    return card.drawn.map((d) => d.object).filter((o) => o !== under);
  };
  const settle = (): void => {
    for (let i = 0; i < SETTLED; i += 1) frame();
    expect(frame()).toEqual([]);
  };
  /** Where the copies stand that the last drawing's recordings drew (x, z), by the draws' numbers. */
  const recorded = (): number[][][] =>
    executed.flatMap(({ draws }) =>
      draws.flatMap(({ numbers, at, indexed, vertices }) => {
        const n = numbers.data.subarray(at / 4, at / 4 + 5);
        const from = indexed ? n[4]! : n[3]!;
        const copies = new Float32Array(vertices.find((b) => b.label === 'casters')!.data.buffer);
        return n[1] === 0 ? [] : [Array.from({ length: n[1]! }, (_, i) => [copies[(from + i) * INSTANCE_MATRIX_FLOATS + 12]!, copies[(from + i) * INSTANCE_MATRIX_FLOATS + 14]!])];
      }),
    );
  const packs = (): CasterPacks => (node as unknown as { recordings: CasterPacks }).recordings;

  beforeAll(() => void installInputRefresh());
  afterAll(() => setInputRefresh(false));
  beforeEach(async () => {
    card = await rendererWithoutCard();
    executed = recordsBundles(card);
    installKeptDraws(card.r as never);
    // (The draws that go one by one are counted where three makes them.)
    keptDrawsOf(card.r)!.direct = false;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera();
    held = new Set();
    const sun = new ShadowStandIn('sun');
    sun.size(256, 20, 0.1, 100);
    sun.position.set(0, 50, 0);
    sun.updateMatrix();
    sun.updateMatrixWorld(true);
    node = new PassShadowNode(sun, sun.shadow, false);
    node.ensureTarget({ renderer: card.r, camera: { coordinateSystem: THREE.WebGPUCoordinateSystem } });
    under = new THREE.Mesh(new THREE.PlaneGeometry(), Object.assign(new THREE.MeshBasicNodeMaterial(), { allowOverride: false }));
    under.frustumCulled = false;
    under.castShadow = true;
    node.underlay = under;
    node.staticDrawnWith = new DrawnCasters();
    node.casters.held = (o) => held.has(o);
    node.casters.holding = node.staticDrawnWith;
    node.casters.stands = () => false;
  });

  it('come out of one recording once they settled, each batch its own copies where they are now', () => {
    const a = batchOf([[1, 1], [2, 2]]);
    const b = batchOf([[-3, 0]], new THREE.MeshStandardMaterial({ color: 'red' }), new THREE.SphereGeometry(0.5));
    expect(frame()).toHaveLength(2);
    settle();
    expect(executed).toHaveLength(1);
    expect(recorded()).toEqual([[[1, 1], [2, 2]], [[-3, 0]]]);
    packs().takeCounts();
    for (let x = 1; x < 6; x += 1) {
      a.put(1, 2, 2 + x);
      b.put(0, -3 - x, 0);
      expect(frame()).toEqual([]);
      expect(recorded()).toEqual([[[1, 1], [2, 2 + x]], [[-3 - x, 0]]]);
    }
    expect(packs().takeCounts()).toMatchObject({ drawn: 10, recordings: 0, left: 0, dissolved: 0 });
    // Over what is copied of the kept map, before all else.
    expect(executed[0]!.after).toEqual([under]);
    expect(node.drawn).toBe(2);
  });

  it('are given no copies where the kept map has them or this one does not reach, and are back at once', () => {
    const a = batchOf([[1, 1], [2, 2]]);
    const b = batchOf([[-3, 0]], new THREE.MeshStandardMaterial(), new THREE.BoxGeometry(1, 2, 1).toNonIndexed());
    settle();
    packs().takeCounts();
    held.add(a.members[0]!);
    expect(frame()).toEqual([]);
    expect(recorded()).toEqual([[[2, 2]], [[-3, 0]]]);
    b.put(0, 1000, 0);
    frame();
    expect(recorded()).toEqual([[[2, 2]]]);
    held.add(a.members[1]!);
    // (What stands is drawn all the same.)
    expect(frame()).toEqual([]);
    expect(card.drawn.map((d) => d.object)).toEqual([under]);
    expect(recorded()).toEqual([]);
    held.clear();
    b.put(0, -4, 0);
    expect(frame()).toEqual([]);
    expect(recorded()).toEqual([[[1, 1], [2, 2]], [[-4, 0]]]);
    expect(packs().takeCounts()).toMatchObject({ recordings: 0, left: 0 });
  });

  it('go one by one once they wear something that casts otherwise, and out of a recording again when that settled', () => {
    const material = new THREE.MeshStandardMaterial();
    const a = batchOf([[1, 1]], material);
    const b = batchOf([[-3, 0]]);
    settle();
    const other = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    a.batch.mesh.material = other;
    expect(frame()).toHaveLength(1);
    expect(recorded()).toEqual([[[-3, 0]]]);
    settle();
    // (Two programs' draws share no recording.)
    expect(executed).toHaveLength(2);
    expect(recorded().map(String).sort()).toEqual(['-3,0', '1,1']);
    // One that changes under the same name.
    other.side = THREE.FrontSide;
    other.needsUpdate = true;
    expect(frame()).toHaveLength(1);
    settle();
    other.visible = false;
    expect(frame()).toEqual([]);
    expect(recorded()).toEqual([[[-3, 0]]]);
    void b;
  });

  it('are recorded without a batch whose buffers were destroyed', () => {
    const a = batchOf([[1, 1]]);
    batchOf([[-3, 0]]);
    settle();
    packs().takeCounts();
    a.batch.dispose();
    scene.remove(a.batch.mesh);
    a.geometry.dispose();
    expect(frame()).toEqual([]);
    expect(recorded()).toEqual([[[-3, 0]]]);
    expect(executed.flatMap((b) => b.draws).flatMap((d) => d.vertices).some((v) => v.gone)).toBe(false);
    expect(executed[0]!.draws).toHaveLength(1);
  });

  it('are drawn whole where there is no room for all their copies, and out of recordings with more room from then on', () => {
    const many = Array.from({ length: 700 }, (_, i) => [(i % 30) - 15, Math.floor(i / 30) - 12] as const);
    const a = batchOf(many);
    batchOf([[-3, 0]]);
    settle();
    for (const n of [700, 700]) {
      a.put(0, 3, 3);
      expect(frame()).toEqual([]);
      const [most] = recorded().sort((x, y) => y.length - x.length);
      expect(most).toHaveLength(n);
      expect(most![0]).toEqual([3, 3]);
      expect(most![699]).toEqual([...many[699]!]);
    }
  });

  it('are recorded together again, without those that came to stand', () => {
    const place = (i: number): readonly [number, number] => [(i % 10) - 5, Math.floor(i / 10)];
    const all = Array.from({ length: 70 }, (_, i) => batchOf([place(i)]));
    settle();
    expect(executed.map((b) => b.draws.length)).toEqual([64, 6]);
    // (Two of the first recording go on moving, and one of the other.)
    const moving = [0, 1, 64].map((n) => String(recorded()[n]));
    for (const [i, { members }] of all.entries()) if (!moving.includes(String(place(i)))) held.add(members[0]!);
    for (let i = 0; i < FORGOTTEN; i += 1) expect(frame()).toEqual([]);
    expect(recorded().map(String).sort()).toEqual(moving.sort());
    expect(executed.map((b) => b.draws.length)).toEqual([3]);
    // One that moves again goes by itself first.
    held.clear();
    expect(frame()).toHaveLength(67);
    settle();
    expect(recorded()).toHaveLength(70);
  });

  it('go one by one where a program reads a texture for them, and all of them on a card that draws from no first copy on', () => {
    const map = new THREE.DataTexture(new Uint8Array(4).fill(255), 1, 1);
    map.needsUpdate = true;
    const a = batchOf([[1, 1]], new THREE.MeshStandardMaterial({ map, alphaTest: 0.5 }));
    batchOf([[-3, 0]]);
    for (let i = 0; i < SETTLED; i += 1) frame();
    expect(frame()).toEqual([passCastersOf(a.batch.mesh)!.mesh]);
    expect(recorded()).toEqual([[[-3, 0]]]);
    const { device } = card.r.backend as unknown as { device: { features: Set<string> } };
    device.features.clear();
    expect(CasterPacks.for(card.r)).toBeNull();
  });
});
