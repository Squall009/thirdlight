/** What the meshes of a scene ask of their streamed textures, a share of the scene a frame. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, type AttributeInstancedMesh } from './attribute-instancing';
import { BatchMembers } from './batch-members';
import { prepareCopies } from './copies-prepare';
import { measurePreparedCopies, TEXTURE_NEEDS_MEASURE_KEY, TextureNeeds, WORLD_MAPPED_TEXTURES_KEY, type AskedTexture } from './texture-needs';

const LEVELS = 11;
const TAIL = 5;

type Streamed = THREE.Texture & { stream: AskedTexture };

/** A streamed texture of 1,024 texels an edge, as the streamer has it. */
function streamed(): Streamed {
  const stream: AskedTexture = { layout: { width: 1024, height: 1024 }, levels: { length: LEVELS }, asked: TAIL, askedWeight: -1, lastSeen: 0 };
  return Object.assign(new THREE.Texture(), { isStreamedTexture: true, stream });
}

/** `count` planes of a metre, each with a texture of its own, `z` metres ahead of a camera at the origin. */
function wall(count: number, z: (i: number) => number) {
  const scene = new THREE.Scene();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const textures: Streamed[] = [];
  const meshes: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>[] = [];
  for (let i = 0; i < count; i += 1) {
    const map = streamed();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map }));
    mesh.position.z = -z(i);
    scene.add(mesh);
    textures.push(map);
    meshes.push(mesh);
  }
  scene.updateMatrixWorld();
  const views = [{ camera: new THREE.PerspectiveCamera(60, 1, 0.1, 5000), lines: 720 }];
  return { scene, textures, meshes, views, asked: () => textures.map((t) => t.stream.asked) };
}

const again = (textures: readonly Streamed[]): void => {
  for (const t of textures) Object.assign(t.stream, { asked: TAIL, askedWeight: -1 });
};

describe('what meshes ask of their textures', () => {
  it('a share of the scene is looked at in a frame, and what was asked for holds from then on', () => {
    const w = wall(10, () => 1);
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    expect(needs.going).toBe(true);
    expect(needs.look(w.views, 0.3, 1)).toBe(false);
    expect(w.asked()).toEqual([0, 0, 0, TAIL, TAIL, TAIL, TAIL, TAIL, TAIL, TAIL]);
    expect(needs.look(w.views, 0.3, 2)).toBe(false);
    expect(needs.look(w.views, 0.3, 3)).toBe(false);
    expect(w.textures.map((t) => t.stream.lastSeen)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 0]);
    expect(needs.look(w.views, 0.3, 4)).toBe(true);
    expect(w.asked()).toEqual(new Array(10).fill(0));
    expect(needs.going).toBe(false);
  });

  it('each mesh is measured where it and the views are when its turn comes; what came later is looked at in the next round', () => {
    const w = wall(2, () => 1000);
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    needs.look(w.views, 0.5, 1);
    w.meshes.forEach((m) => (m.position.z = -1));
    const late = new THREE.Mesh(w.meshes[0]!.geometry, new THREE.MeshStandardMaterial({ map: streamed() }));
    late.position.z = -1;
    w.scene.add(late);
    w.scene.updateMatrixWorld();
    expect(needs.look(w.views, 0.5, 2)).toBe(true);
    expect(w.asked()).toEqual([TAIL, 0]);
    const lateMap = (late.material as THREE.MeshStandardMaterial).map as Streamed;
    expect(lateMap.stream.asked).toBe(TAIL);
    needs.begin(w.scene);
    expect(needs.look(w.views, 1, 3)).toBe(true);
    expect(lateMap.stream.asked).toBe(0);
  });

  it('a texture put in another\'s place on a material is the one asked for in the next round, version or not', () => {
    const w = wall(1, () => 1);
    const needs = new TextureNeeds();
    const round = (): void => {
      again(w.textures);
      needs.begin(w.scene);
      needs.look(w.views, 1, 1);
    };
    round();
    expect(w.asked()).toEqual([0]);
    const other = streamed();
    w.meshes[0]!.material.map = other;
    round();
    expect(w.asked()).toEqual([TAIL]);
    expect(other.stream.asked).toBe(0);
    // One that joins the others on another property comes with the program's new version.
    const rough = streamed();
    w.meshes[0]!.material.roughnessMap = rough;
    w.meshes[0]!.material.needsUpdate = true;
    round();
    expect(rough.stream.asked).toBe(0);
  });

  it('meshes of several materials ask for each; what is hidden, a batch\'s own mesh and a texture let go ask for nothing', () => {
    const w = wall(4, () => 1);
    const extra = streamed();
    (w.meshes[0] as unknown as THREE.Mesh).material = [w.meshes[0]!.material, new THREE.MeshStandardMaterial({ map: extra })];
    w.meshes[1]!.visible = false;
    w.meshes[2]!.userData['tlBatch'] = true;
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    needs.look(w.views, 0.5, 1);
    const gone = w.textures[3]!.stream;
    (w.textures[3] as { stream: AskedTexture | null }).stream = null;
    expect(needs.look(w.views, 1, 2)).toBe(true);
    expect([w.textures[0]!.stream.asked, extra.stream.asked, w.textures[1]!.stream.asked, w.textures[2]!.stream.asked, gone.asked]).toEqual([0, 0, TAIL, TAIL, TAIL]);
  });

  /** `count` batches of 1 to 12 things of all sizes round the camera, each batch with a texture by UVs, one in world space or both. */
  function batched(count: number, next: () => number) {
    const list = new BatchMembers();
    const shapes = [new THREE.PlaneGeometry(1, 1), new THREE.BoxGeometry(2, 1, 3), new THREE.SphereGeometry(0.4, 12, 8)];
    const members: THREE.Mesh[] = [];
    const textures: Streamed[] = [];
    const batches: AttributeInstancedMesh[] = [];
    for (let b = 0; b < count; b += 1) {
      const map = streamed();
      const inWorld = streamed();
      textures.push(map, inWorld);
      const material = new THREE.MeshStandardMaterial(b % 3 === 1 ? {} : { map });
      map.repeat.setScalar(1 + 3 * next());
      if (b % 3 !== 0) material.userData[WORLD_MAPPED_TEXTURES_KEY] = { textures: [inWorld], tileMetres: 1 + 4 * next() };
      const geometry = shapes[b % 3]!;
      const own: THREE.Mesh[] = [];
      for (let i = 1 + Math.floor(12 * next()); i > 0; i -= 1) {
        const m = new THREE.Mesh(geometry, material);
        m.position.set(200 * next() - 100, 20 * next() - 10, 200 * next() - 100);
        m.rotation.set(3 * next(), 3 * next(), 0);
        m.scale.setScalar(0.2 + 4 * next() ** 3);
        m.updateMatrixWorld();
        own.push(m);
      }
      const batch = createAttributeInstancedMesh(geometry, material, own.length);
      own.forEach((m, i) => m.matrixWorld.toArray(batch.array, i * 16));
      batch.count = own.length;
      batch.markChanged();
      list.add(batch, (slot) => own[slot]);
      members.push(...own);
      batches.push(batch);
    }
    list.casting();
    return { list, members, textures, batches };
  }

  /** What each texture is asked for (its level, and how large on screen what asks is). */
  const said = (textures: readonly Streamed[]): number[][] => textures.map(({ stream: t }) => [t.asked, Math.round(t.askedWeight * 100) / 100, t.lastSeen]);

  it('a batch asks for what its members would, each asked alone, in every view there is', () => {
    let s = 5;
    const next = (): number => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
    const w = batched(120, next);
    const seen = { asked: 0, not: 0 };
    for (let turn = 0; turn < 12; turn += 1) {
      const eye = new THREE.PerspectiveCamera(40 + 60 * next(), 1.7, 0.1, 5000);
      eye.position.set(40 * next() - 20, 2, 40 * next() - 20);
      eye.rotation.y = 7 * next();
      const map = new THREE.OrthographicCamera(-60, 60, 40, -40, 0.1, 500);
      map.position.y = 100;
      map.rotation.x = -Math.PI / 2;
      const views = [{ camera: eye, lines: 1440 }, ...(turn % 3 === 0 ? [{ camera: map, lines: 300 }] : [])];
      const empty = new THREE.Scene();
      again(w.textures);
      const alone = new TextureNeeds();
      alone.begin(empty, w.members);
      expect(alone.look(views, 1, turn)).toBe(true);
      const want = said(w.textures);
      again(w.textures);
      const needs = new TextureNeeds();
      needs.begin(empty, [], w.list);
      expect(needs.look(views, 1, turn)).toBe(true);
      expect(said(w.textures)).toEqual(want);
      for (const [level] of want) seen[level === TAIL ? 'not' : 'asked'] += 1;
    }
    expect(seen.asked).toBeGreaterThan(300);
    expect(seen.not).toBeGreaterThan(300);
  });

  it('of a batch no view sees only its members\' places are read', () => {
    const list = new BatchMembers();
    const map = streamed();
    const material = new THREE.MeshStandardMaterial({ map });
    let read = 0;
    const one = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    Object.defineProperty(one, 'material', { get: () => ((read += 1), material) });
    const batch = createAttributeInstancedMesh(one.geometry, material, 1);
    list.add(batch, () => one);
    const views = [{ camera: new THREE.PerspectiveCamera(60, 1, 0.1, 5000), lines: 720 }];
    /** How often its material is read where it stands at `z`. */
    const at = (z: number): number => {
      one.matrixWorld.makeTranslation(0, 0, z).toArray(batch.array, 0);
      batch.count = 1;
      batch.markChanged();
      list.casting();
      read = 0;
      const needs = new TextureNeeds();
      needs.begin(new THREE.Scene(), [], list);
      needs.look(views, 1, 1);
      return read;
    };
    expect([at(5), map.stream.asked]).toEqual([0, TAIL]);
    expect(at(-1)).toBeGreaterThan(0);
    expect(map.stream.asked).toBe(0);
  });

  it('batches are looked at a share a frame, and none is passed over where another goes meanwhile', () => {
    let s = 9;
    const next = (): number => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
    const w = batched(40, next);
    const camera = new THREE.OrthographicCamera(-200, 200, 200, -200, 0.1, 1000);
    camera.position.y = 500;
    camera.rotation.x = -Math.PI / 2;
    const views = [{ camera, lines: 720 }];
    const needs = new TextureNeeds();
    needs.begin(new THREE.Scene(), [], w.list);
    const asks = (b: number): boolean => w.textures.slice(2 * b, 2 * b + 2).some((t) => t.stream.askedWeight >= 0);
    const count = (): number => w.batches.filter((_, b) => asks(b)).length;
    expect(needs.look(views, 0.25, 1)).toBe(false);
    expect(count()).toBe(10);
    // Two that were not looked at yet go, and one that was: the last ones take their places.
    const gone = [3, 17, 35];
    for (const b of gone) w.batches[b]!.dispose();
    let frames = 1;
    while (!needs.look(views, 0.25, 1)) frames += 1;
    expect(frames).toBe(3);
    expect(needs.going).toBe(false);
    expect(w.batches.map((_, b) => b).filter((b) => !asks(b))).toEqual([3, 17]);
  });

  it('a mesh with a giant whole-island bounding sphere and per-copy measure asks for the nearest copy, not level 0', () => {
    const map = streamed();
    const geometry = new THREE.PlaneGeometry(2, 2);
    // Whole-island bounding sphere enclosing the camera at (0, 250, 0).
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 600);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map }));
    const scene = new THREE.Scene();
    scene.add(mesh);
    scene.updateMatrixWorld(true);

    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
    camera.position.set(0, 250, 0);
    camera.lookAt(0, 0, 0);
    const views = [{ camera, lines: 1440 }];

    // Without the per-copy measure, the giant sphere encloses the camera and falsely demands level 0.
    const needs = new TextureNeeds();
    again([map]);
    needs.begin(scene);
    expect(needs.look(views, 1, 1)).toBe(true);
    expect(map.stream.asked).toBe(0);

    // Two copies on the ground (250 m below the camera), each 1 m radius.
    const floats = new Float32Array([
      0, 0, 0, 0, 0, 0, 1, 1, 1, 1,
      40, 0, -20, 0, 0, 0, 1, 1, 1, 1,
    ]);
    const prepared = prepareCopies(floats, 2);
    mesh.userData[TEXTURE_NEEDS_MEASURE_KEY] = (vs: Parameters<typeof measurePreparedCopies>[5], out: Parameters<typeof measurePreparedCopies>[6]) =>
      measurePreparedCopies(prepared.blocks, prepared.texels, 1, 1, mesh.matrixWorld, vs, out);

    again([map]);
    needs.begin(scene);
    expect(needs.look(views, 1, 2)).toBe(true);
    expect(map.stream.asked).toBeGreaterThan(1);

    // Moving the camera right next to one copy immediately demands level 0 again.
    camera.position.set(0, 1.5, 0);
    camera.lookAt(0, 0, 0);
    again([map]);
    needs.begin(scene);
    expect(needs.look(views, 1, 3)).toBe(true);
    expect(map.stream.asked).toBe(0);
  });
});
