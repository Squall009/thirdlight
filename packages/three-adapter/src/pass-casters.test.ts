/**
 * A skinned batch in the shadow maps: each map draws the members it takes, not the batch whole. By the real key light,
 * the real lamps' atlas and a renderer that walks and culls the scene as three does (no GPU).
 */
import * as THREE from 'three/webgpu';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAttributeInstancedMesh, PALETTE_BASE_ATTRIBUTE, type AttributeInstancedMesh } from './attribute-instancing';
import { ClusterLights } from './cluster-build';
import { createSceneLights } from './lights-shadows';
import { castByPass, passCastersOf, type PassCasters } from './pass-casters';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { casterMeetsRegion, DrawnCasters, StaticShadowRevision } from './shadow-casters';
import { recordingRenderer, shadowInside } from './shadow-renderer-fixture';
import { withShadowSources } from './shadow-source';

type Place = readonly [x: number, z: number];

function skinnedBox(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 2, 1);
  const n = g.getAttribute('position').count;
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4), 4));
  return g;
}

/** Characters standing at `places`, one batch of them: number `i`'s palette base is `i`, its sphere 1 m round 1 m up. */
function crowd(places: readonly Place[]): { batch: AttributeInstancedMesh; casters: PassCasters; put(i: number, at: Place): void } {
  const source = skinnedBox();
  const batch = createAttributeInstancedMesh(source, new THREE.MeshStandardNodeMaterial(), places.length, { paletteBases: true, sphere: new THREE.Sphere(new THREE.Vector3(0, 1, 0), 1) });
  const put = (i: number, [x, z]: Place): void => {
    new THREE.Matrix4().makeTranslation(x, 0, z).toArray(batch.array, i * 16);
    batch.markChanged();
  };
  places.forEach((at, i) => {
    put(i, at);
    batch.paletteBases![i] = i;
  });
  batch.count = places.length;
  batch.mesh.castShadow = true;
  batch.markChanged();
  return { batch, casters: castByPass(batch, source, () => undefined), put };
}

/** The characters a draw of `mesh` draws now, by number. */
function membersOf(mesh: THREE.Mesh): number[] {
  const g = mesh.geometry as THREE.InstancedBufferGeometry;
  const base = g.getAttribute(PALETTE_BASE_ATTRIBUTE) as THREE.InterleavedBufferAttribute;
  return Array.from({ length: g.instanceCount }, (_, i) => base.getX(i));
}

const listVersion = (c: PassCasters): number => (c.mesh.geometry.getAttribute(PALETTE_BASE_ATTRIBUTE) as THREE.InterleavedBufferAttribute).data.version;

/** A map's camera straight above (x, 0), `half` metres to each side. */
function above(x: number, half = 10): THREE.OrthographicCamera {
  const c = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 100);
  c.position.set(x, 50, 0);
  c.lookAt(x, 0, 0);
  c.updateMatrixWorld();
  return c;
}

/** Ten characters in a row, 6 m apart from x = 0. */
const ROW: readonly Place[] = Array.from({ length: 10 }, (_, i) => [i * 6, 0] as const);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the members a shadow map takes of a skinned batch', () => {
  it('are those in its box, and of those the ones asked for', () => {
    const { batch, casters } = crowd(ROW);
    // 10 m to each side of x = 30, and a member's metre: 20 to 40.
    expect(casters.pick(above(30), null)).toBe(3);
    expect(membersOf(casters.mesh)).toEqual([4, 5, 6]);
    expect(casters.pick(above(30), (s) => s.center.x > 30)).toBe(1);
    expect(membersOf(casters.mesh)).toEqual([6]);
    expect(casters.pick(above(500), null)).toBe(0);
    expect(membersOf(casters.mesh)).toEqual([]);
    // The view's own draw is as it was: every slot of the batch.
    expect(membersOf(batch.mesh)).toHaveLength(10);
  });

  it('are written to the GPU only when they are others, or stand elsewhere', () => {
    const { casters, put } = crowd(ROW);
    casters.pick(above(30), null);
    const first = listVersion(casters);
    casters.pick(above(30), null);
    casters.pick(above(30.5), null);
    // The first of them alone: the list holds it already.
    casters.pick(above(30), (s) => s.center.x < 30);
    expect(membersOf(casters.mesh)).toEqual([4]);
    casters.pick(above(30), null);
    expect(membersOf(casters.mesh)).toEqual([4, 5, 6]);
    expect(listVersion(casters)).toBe(first);
    casters.pick(above(12), null);
    expect(membersOf(casters.mesh)).toEqual([1, 2, 3]);
    expect(listVersion(casters)).toBe(first + 1);
    put(2, [13, 0]);
    casters.pick(above(12), null);
    expect(listVersion(casters)).toBe(first + 2);
    const x = casters.mesh.geometry.getAttribute('tlInstanceMatrix3') as THREE.InterleavedBufferAttribute;
    expect([0, 1, 2].map((i) => x.getX(i))).toEqual([6, 13, 18]);
  });

  it('say which regions the batch casts into: not those that lie between two of them', () => {
    const { batch } = crowd([[0, 0], [100, 0]]);
    const region = new THREE.Sphere(new THREE.Vector3(50, 0, 0), 20);
    const meets = (at: number): boolean | null => {
      region.center.x = at;
      return casterMeetsRegion(batch.mesh, (s) => s.intersectsSphere(region), new THREE.Sphere());
    };
    expect([meets(0), meets(50), meets(90)]).toEqual([true, false, true]);
  });

  it('are named by where they stand', () => {
    const { batch } = crowd(ROW);
    const members = ROW.map(() => new THREE.Object3D());
    const casters = castByPass(batch, skinnedBox(), (slot) => members[slot]);
    const near = (x: number, r: number): number[] => {
      const region = new THREE.Sphere(new THREE.Vector3(x, 1, 0), r);
      const seen: number[] = [];
      casters.eachMember((part) => part.intersectsSphere(region), (m) => seen.push(members.indexOf(m)));
      return seen;
    };
    // A member reaches a metre round itself: one it only touches is met too.
    expect(near(12, 5)).toEqual([1, 2, 3]);
    expect(near(12, 4.9)).toEqual([2]);
    expect(near(3, 1)).toEqual([]);
  });

  it('take the batch\'s place in every pass that goes through the shadow sources, drawn or warm, and go with the batch', () => {
    const { batch, casters } = crowd(ROW);
    const handed: { object: THREE.Object3D; geometry: unknown }[] = [];
    const pass = withShadowSources((object, _s, _c, geometry) => void handed.push({ object, geometry }), {});
    const plain = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
    pass(batch.mesh, null, null, batch.mesh.geometry, batch.mesh.material);
    pass(plain, null, null, plain.geometry, plain.material);
    expect(handed).toEqual([{ object: casters.mesh, geometry: casters.mesh.geometry }, { object: plain, geometry: plain.geometry }]);
    // The marks its draw is read by (its light layers, its pool) are the batch's own, said once.
    expect(casters.mesh.userData).toBe(batch.mesh.userData);
    batch.dispose();
    expect(passCastersOf(batch.mesh)).toBeNull();
    expect(casterMeetsRegion(batch.mesh, () => true, new THREE.Sphere())).toBeNull();
  });
});

/** The members each render drew of `batch`, by the target drawn into and the tile of it. */
function castsOf(renderer: ReturnType<typeof recordingRenderer>['renderer'], casters: PassCasters): { target: THREE.RenderTarget | null; tile: string; members: number[] }[] {
  const casts: { target: THREE.RenderTarget | null; tile: string; members: number[] }[] = [];
  const renderObject = renderer.renderObject;
  renderer.renderObject = (object) => {
    const target = renderer.getRenderTarget();
    if (object === casters.mesh) casts.push({ target, tile: target?.viewport.toArray().join() ?? '', members: membersOf(casters.mesh) });
    renderObject(object);
  };
  return casts;
}

describe('a crowd spread wider than the maps', () => {
  /** 400 characters, one every 5 m over 100 m by 100 m round the origin. */
  const SPREAD: readonly Place[] = Array.from({ length: 400 }, (_, i) => [(i % 20) * 5 - 47.5, Math.floor(i / 20) * 5 - 47.5] as const);

  it('is drawn into the key light\'s moving map where the view reads it', () => {
    const scene = new THREE.Scene();
    const { batch, casters } = crowd(SPREAD);
    scene.add(batch.mesh);
    const lights = createSceneLights({ scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, shadingChanged: () => undefined, tagBits: new Map(), staticShadows: new StaticShadowRevision() });
    lights.realize({ id: 'sun', components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0, -1, 0.01], castShadow: true } } });
    lights.select(() => 1, new Set());
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
    camera.position.set(0, 2, 0);
    camera.lookAt(0, 1, -100);
    camera.updateMatrixWorld();
    lights.followCamera(camera);
    const light = scene.children.find((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true)!;
    interface KeyNode { inner?: KeyNode; setup(b: unknown): unknown; roll(): void; updateBefore(f: unknown): void }
    let node = light.shadow.shadowNode as unknown as KeyNode;
    while (node.inner !== undefined) node = node.inner;
    const maps = shadowInside<{ dynamicNode: { shadowMap: THREE.RenderTarget | null; ensureTarget(b: unknown): unknown } }>(node);
    const { renderer } = recordingRenderer();
    const casts = castsOf(renderer, casters);
    const builder = { renderer, camera, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
    node.setup(builder);
    maps.dynamicNode.ensureTarget(builder);
    lights.followCamera(camera);
    node.roll();
    node.updateBefore({ renderer, scene, camera, frameId: 1 });
    expect(casts.map((c) => c.target)).toEqual([maps.dynamicNode.shadowMap]);
    const { members } = casts[0]!;
    // Behind the camera nothing is read of the map: those ahead of it alone, and not all of them (the map's box).
    const ahead = SPREAD.filter(([, z]) => z < 0).length;
    expect(members.length).toBeGreaterThan(10);
    expect(members.length).toBeLessThan(ahead);
    for (const m of members) expect(SPREAD[m]![1]).toBeLessThan(5);
    // Every one that stands in the view near the eye is there.
    const inView = SPREAD.flatMap(([x, z], i) => (z < -2 && z > -15 && Math.abs(x) < -z ? [i] : []));
    expect(inView.length).toBeGreaterThan(5);
    expect(members).toEqual(expect.arrayContaining(inView));
    lights.dispose();
  });

  it('is drawn into each face of a lamp by those the face sees', () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000 / 60));
    const scene = new THREE.Scene();
    const { batch, casters } = crowd(SPREAD);
    scene.add(batch.mesh);
    const { renderer } = recordingRenderer();
    const casts = castsOf(renderer, casters);
    const atlas = new AdapterShadowAtlas({ movers: () => ({ changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] }), staticRevision: () => 0 }, 2048);
    const input = new ClusterLights();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
    camera.position.set(0, 2, 20);
    camera.updateMatrixWorld();
    const position = new THREE.Vector3(0, 1, 0);
    const slot = input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach: 10 });
    const lamp: AtlasLight = { slot, key: {}, kind: 'point', spot: null, position, turn: null, reach: 10, range: 10, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false };
    for (let f = 0; f < 8; f += 1) {
      atlas.prepare(renderer as never, { setAtlas: () => undefined } as never, [camera], [lamp], input);
      atlas.draw(renderer as never, scene, camera);
    }
    const faces = new Map(casts.map((c) => [c.tile, c.members]));
    // Up and down see nobody's sphere wholly past them: at most six faces, and at least the four round the lamp.
    expect(faces.size).toBeGreaterThanOrEqual(4);
    const near = SPREAD.filter(([x, z]) => Math.hypot(x, z) < 11).length;
    for (const members of faces.values()) {
      expect(members.length).toBeGreaterThan(0);
      expect(members.length).toBeLessThanOrEqual(near);
      // A cube face's corner lies √3 times its depth away.
      for (const m of members) expect(Math.hypot(...SPREAD[m]!)).toBeLessThan(10 * Math.sqrt(3) + 1);
    }
    // Everyone within the lamp's reach is in the face that looks their way.
    const drawn = new Set([...faces.values()].flat());
    SPREAD.forEach(([x, z], i) => void (Math.hypot(x, z) < 9 && expect(drawn.has(i)).toBe(true)));
    atlas.dispose();
  });
});

describe('a batch whose members a map holds', () => {
  it('is asked for each of them once, until it or what the map lost says otherwise', () => {
    const source = new THREE.BoxGeometry();
    const members: THREE.Mesh[] = Array.from({ length: 4 }, () => new THREE.Mesh(source, new THREE.MeshStandardMaterial()));
    const batch = createAttributeInstancedMesh(source, new THREE.MeshStandardNodeMaterial(), 4);
    batch.count = 3;
    batch.markChanged();
    const casters = castByPass(batch, source, (i) => members[i]);
    const map = new DrawnCasters();
    let asked = 0;
    const whole = (): [boolean, number] => {
      asked = 0;
      return [casters.heldWhole(map, (o) => ((asked += 1), map.stands(o))), asked];
    };
    const [a, b, c, d] = members as [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
    map.add(a);
    map.add(b);
    expect([whole(), whole()]).toEqual([[false, 3], [false, 0]]);
    map.add(c);
    expect([whole(), whole()]).toEqual([[true, 3], [true, 0]]);
    // More in the map changes nothing of that; one that leaves it does, whichever way.
    map.add(d);
    expect(whole()).toEqual([true, 0]);
    expect(map.leaves(new THREE.Mesh(), new THREE.Sphere())).toBe(false);
    expect(whole()).toEqual([true, 0]);
    map.leaves(b, new THREE.Sphere());
    expect(whole()).toEqual([false, 2]);
    map.add(b);
    expect(whole()).toEqual([true, 3]);
    map.drop((o) => o === d);
    expect(whole()).toEqual([true, 3]);
    map.drop(() => false);
    expect(whole()).toEqual([true, 0]);
    // Another member, and another map.
    batch.count = 4;
    batch.markChanged();
    expect(whole()).toEqual([false, 4]);
    const other = new DrawnCasters();
    expect(casters.heldWhole(other, (o) => other.stands(o))).toBe(false);
    for (const m of members) map.add(m);
    expect(whole()).toEqual([true, 4]);
    map.clear();
    expect(whole()).toEqual([false, 1]);
  });
});
