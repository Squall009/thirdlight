/**
 * Near voxel surfaces drawn as one: what the pool's draws hold for the view and for another camera, what each
 * surface's row says, when a surface draws on its own again, and what is left of one whose bodies are drawn carved.
 */
import * as THREE from 'three';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { MATERIAL_BITS, NO_RELIEF, RELIEF_PATCH_WORDS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';
import type { WebGPURenderer } from 'three/webgpu';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { ClusterLights } from './cluster-build';
import { attachDecalPrograms, type DecalPrograms } from './decal-programs';
import { firstDrawStage } from './first-draw-fixture';
import { attachFirstDraws, FirstDraws, STAND_INS_KEY } from './first-draws';
import { FlatScene } from './flat-scene';
import { markOccludee, markOccludeeGroup, occludeeCandidates } from './occludees';
import { drawWithAsyncPipelines, markRefused } from './node-builds';
import { passCastersOf } from './pass-casters';
import { applyObjectDecalLayers, attachProjectedDecals, decalBoxesSince, decalReaches, decalReachStamp, drawsDecals, objectDecalLayers, ProjectedDecals, type DecalHitBox } from './projected-decals';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { casterMeetsRegion, isStaticCaster, type CasterRegionTest } from './shadow-casters';
import { recordingRenderer } from './shadow-renderer-fixture';
import { shadowSourceOf } from './shadow-source';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { ViewCuller } from './view-cull';
import { HIDDEN_BY_ISOLATION, HIDDEN_BY_POOL, HIDDEN_BY_ROOM, hiddenFromView, hideFromView, hideInViews, keptFromOcclusion, OFF_VIEW_LAYER, seesAsView } from './view-hidden';
import { GROUND_RENDER_ORDER, groundPoolsOf, VoxelGroundPool, type OwnDraws } from './voxel-ground-pool';
import { voxelStandInLook } from './voxel-chunk-view';
import { VoxelReliefDraw } from './voxel-relief-draw';
import { RELIEF_PAGE_PATCHES, RELIEF_PAGES } from './voxel-relief-store';
import { createVoxelSurface, VOXEL_SURFACE_KEY } from './voxel-surface';
import { surfaceWarmGeometry } from './voxel-warm';
import { GROUND_DEPTH_REACH } from './voxel-ground-depth';

/** A row's words (`voxel-ground-rows.ts`): two slope phases, cell and grid phase, the slot at 8, the place at 12, the flat neighbours at 15. */
const ROW_WORDS = 16;

type Drawn = THREE.Mesh<THREE.BufferGeometry & { indirect: { array: Uint32Array }; indirectOffset: number[] }>;

function setup() {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: 34, border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  scene.add(root);
  const pool = new VoxelGroundPool(root, surface);
  pool.drawIn(scene);
  pool.ready = true;
  const culler = new ViewCuller();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  /** What something must find whole and flat. */
  const own = new Set<THREE.Object3D>();
  const owns: OwnDraws = { any: () => own.size > 0 || drawsDecals(scene), of: (o) => (own.has(o) ? 'whole' : decalReaches(scene, o) ? 'marks' : null), stamp: () => null, changedSince: () => null };
  /** A chunk's surface at (x, 0, z), in a group that holds its place. */
  const add = (x: number, z: number, slot: number, bodies: Parameters<VoxelGroundPool['add']>[1] = null): THREE.Mesh => {
    const g = new THREE.BoxGeometry();
    g.deleteAttribute('uv');
    const m = new THREE.Mesh(g, surface.material);
    m.userData[VOXEL_SURFACE_KEY] = { ...surface.objectValues(), slot: new THREE.Vector4(slot, 0, 0, 0) };
    const at = new THREE.Group();
    at.position.set(x, 0, z);
    at.add(m);
    root.add(at);
    at.updateMatrixWorld(true);
    pool.add(m, bodies);
    return m;
  };
  const frame = (): void => {
    camera.updateMatrixWorld();
    culler.update(camera);
    pool.update(culler.view, owns, null);
  };
  const draws = (): Drawn[] => root.children.filter((o) => o.name === 'voxel ground') as Drawn[];
  /** The slots of the surfaces drawn for `c`, in order. */
  const slots = (c: THREE.Camera): number[] =>
    draws().filter((d) => d.visible).flatMap((d) => {
      d.onBeforeRender(null as never, scene, c, d.geometry, d.material as THREE.Material, null as never);
      return d.geometry.indirectOffset.map((bytes) => {
        const args = d.geometry.indirect.array.subarray(bytes / 4, bytes / 4 + 5);
        expect(args[0], 'a box\'s indices').toBe(36);
        return surface.groundRows.table.array[args[4]! * ROW_WORDS + 8]!;
      });
    });
  return { surface, scene, root, pool, culler, camera, own, add, frame, draws, slots };
}

describe('the voxel ground pool', () => {
  it('draws the surfaces in view as one, nearest first; another camera gets them all; each is hidden from the view alone', () => {
    const s = setup();
    const far = s.add(0, -40, 1);
    s.add(0, -10, 2);
    s.add(0, 60, 3);
    s.frame();
    expect(s.draws().length).toBe(1);
    expect(s.slots(s.camera)).toEqual([2, 1]);
    expect(s.slots(new THREE.OrthographicCamera()).sort()).toEqual([1, 2, 3]);
    expect(hiddenFromView(far, HIDDEN_BY_POOL)).toBe(true);
    expect([far.visible, far.layers.isEnabled(0)]).toEqual([true, false]);
    // The place the vertex stage adds is the chunk's group's.
    const rows = s.surface.groundRows.table.array;
    const floats = new Float32Array(rows.buffer);
    expect([0, 1, 2].map((row) => [rows[row * ROW_WORDS + 8], floats[row * ROW_WORDS + 14]])).toEqual([[1, -40], [2, -10], [3, 60]]);
    expect(s.pool.stats()).toMatchObject({ draws: 1, surfaces: 3, inView: 2 });
  });

  it('has the GPU make its room, tens of megabytes of it nearly empty: the page sends the surfaces in it', () => {
    const s = setup();
    const made: number[] = [];
    const known = new Map<object, object>();
    const get = (a: object): object => known.get(a) ?? (known.set(a, {}), known.get(a)!);
    const renderer = {
      _attributes: { has: (a: object) => known.has(a), get, update: get },
      backend: { isWebGPUBackend: true, has: (a: object) => known.has(a), get, device: { createBuffer: (d: { size: number }) => (made.push(d.size), {}) } },
    };
    const m = s.add(0, -10, 1);
    s.culler.update(s.camera);
    s.pool.update(s.culler.view, null, renderer);
    expect(made.reduce((a, b) => a + b, 0)).toBe(s.pool.stats().bytes);
    // A surface written again in place makes none.
    s.pool.wrote(m, [{ vertex: 0, vertices: 4, index: 0, indices: 6 }]);
    s.add(0, -20, 2);
    s.pool.update(s.culler.view, null, renderer);
    expect(made.length).toBe(3);
    s.pool.dispose();
  });

  it('a surface something reads as its own draws alone, one hidden for another reason not at all; both come back', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    const b = s.add(0, -20, 2);
    s.add(0, -30, 3);
    s.own.add(a);
    hideFromView(b, HIDDEN_BY_ROOM, true);
    s.frame();
    expect(s.slots(s.camera)).toEqual([3]);
    expect([hiddenFromView(a, HIDDEN_BY_POOL), a.layers.isEnabled(0), b.layers.isEnabled(0)]).toEqual([false, true, false]);
    s.own.clear();
    hideFromView(b, HIDDEN_BY_ROOM, false);
    s.frame();
    expect(s.slots(s.camera)).toEqual([1, 2, 3]);
  });

  it('follows surfaces that move, leave and come, and lets everything go when disposed', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.add(0, -20, 2);
    s.frame();
    a.parent!.position.z = -30;
    a.parent!.updateMatrixWorld(true);
    s.pool.touch();
    s.frame();
    expect(s.slots(s.camera)).toEqual([2, 1]);
    s.pool.remove(a);
    expect(a.layers.isEnabled(0)).toBe(true);
    s.add(0, -5, 4);
    s.frame();
    expect(s.slots(s.camera)).toEqual([4, 2]);
    expect(groundPoolsOf(s.scene).size).toBe(1);
    s.pool.dispose();
    expect([s.draws().length, groundPoolsOf(s.scene).size, s.pool.stats().bytes]).toEqual([0, 0, 0]);
  });

  it('draws for each picture of a split screen what that one sees; what one must draw as objects of their own, all do', () => {
    const s = setup();
    s.add(0, -10, 1);
    s.add(0, -40, 2);
    s.add(0, 60, 3);
    const other = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    other.position.set(0, 0, -50);
    other.rotation.y = Math.PI;
    const frame = (own: OwnDraws | null = null): void => {
      for (const c of [s.camera, other]) c.updateMatrixWorld();
      s.culler.update([s.camera, other]);
      s.pool.update(s.culler.view, own, null);
    };
    frame();
    expect([s.slots(s.camera), s.slots(other), s.slots(new THREE.OrthographicCamera()).length]).toEqual([[1, 2], [2, 1, 3], 3]);
    const lone = s.root.children[1]!.children[0]!;
    frame({ any: () => true, of: (o, c) => (o === lone && c === other ? 'whole' : null), stamp: () => null, changedSince: () => null });
    expect([s.slots(s.camera), s.slots(other), hiddenFromView(lone, HIDDEN_BY_POOL)]).toEqual([[1], [1, 3], false]);
    // One picture again.
    s.frame();
    expect([s.slots(s.camera), s.slots(other).length]).toEqual([[1, 2], 3]);
  });

  it('leaves ground out of a picture whose player it is far land to, though it lies in view; the others and every other camera draw it', () => {
    const s = setup();
    const [near, , mine] = [s.add(0, -10, 1), s.add(0, -20, 2), s.add(0, -30, 3)];
    const other = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    seesAsView(s.camera, 0);
    seesAsView(other, 1);
    const frame = (): number[][] => {
      for (const c of [s.camera, other]) c.updateMatrixWorld();
      s.culler.update([s.camera, other]);
      s.pool.update(s.culler.view, null, null);
      return [s.slots(s.camera), s.slots(other), s.slots(new THREE.OrthographicCamera()).sort()];
    };
    expect(frame()).toEqual([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
    hideInViews(near, 0b10);
    hideInViews(mine, 0b01);
    s.pool.listAgain();
    expect(frame()).toEqual([[1, 2], [2, 3], [1, 2, 3]]);
    // It stays in the shared draw: nothing draws it on its own for the picture that shows it.
    expect([near, mine].map((m) => hiddenFromView(m, HIDDEN_BY_POOL))).toEqual([true, true]);
    for (const m of [near, mine]) hideInViews(m, 0);
    s.pool.listAgain();
    expect(frame()).toEqual([[1, 2, 3], [1, 2, 3], [1, 2, 3]]);
  });

  it('pools nothing before its programs are built', () => {
    const s = setup();
    s.pool.ready = false;
    const a = s.add(0, -10, 1);
    s.frame();
    expect([s.draws().length, a.layers.isEnabled(0)]).toEqual([0, true]);
    s.pool.ready = true;
    s.frame();
    expect(s.slots(s.camera)).toEqual([1]);
  });

  it('looks at its surfaces again only once one of them was shown, hidden or changed', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    const b = s.add(0, -20, 2);
    let looks = 0;
    let shown = true;
    Object.defineProperty(a.parent, 'visible', { get: () => ((looks += 1), shown), set: (on: boolean) => void (shown = on) });
    s.frame();
    expect([looks > 0, s.slots(s.camera)]).toEqual([true, [1, 2]]);
    looks = 0;
    for (const x of [-1, 1, 0]) {
      s.camera.position.x = x;
      s.frame();
    }
    expect([looks, s.slots(s.camera)]).toEqual([0, [1, 2]]);
    hideFromView(b, HIDDEN_BY_ROOM, true);
    s.frame();
    expect(s.slots(s.camera)).toEqual([1]);
    hideFromView(b, HIDDEN_BY_ROOM, false);
    a.parent!.visible = false;
    s.pool.listAgain();
    s.frame();
    expect(s.slots(s.camera)).toEqual([2]);
  });

  it('asks again whether a surface draws itself only when the answer may have changed, or the surfaces did', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.add(0, -20, 2);
    let stamp: number | null = 1;
    let asked = 0;
    const own = new Set<THREE.Object3D>();
    const owns: OwnDraws = { any: () => true, of: (o) => ((asked += 1), own.has(o) ? 'whole' : null), stamp: () => stamp, changedSince: () => null };
    const frame = (): number => {
      asked = 0;
      s.camera.updateMatrixWorld();
      s.culler.update(s.camera);
      s.pool.update(s.culler.view, owns, null);
      return asked;
    };
    expect(frame()).toBe(2);
    expect(frame()).toBe(0);
    own.add(a);
    stamp = 2;
    expect(frame()).toBe(2);
    expect(s.slots(s.camera)).toEqual([2]);
    expect(frame()).toBe(0);
    expect(s.slots(s.camera)).toEqual([2]);
    s.pool.touch();
    expect(frame()).toBe(2);
    // One whose answer may change every frame is asked every frame.
    stamp = null;
    expect([frame(), frame()]).toEqual([2, 2]);
  });

  it('follows only a surface that came or changed, and all of them when it is not said which', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.add(0, -20, 2);
    s.frame();
    const write = vi.spyOn(s.surface.groundRows, 'write');
    const written = (): number => {
      write.mockClear();
      s.frame();
      return write.mock.calls.length;
    };
    s.add(0, -30, 3);
    expect(written()).toBe(1);
    expect(s.slots(s.camera)).toEqual([1, 2, 3]);
    a.parent!.position.z = -40;
    a.parent!.updateMatrixWorld(true);
    s.pool.touch(a);
    expect(written()).toBe(1);
    expect(s.slots(s.camera)).toEqual([2, 3, 1]);
    s.pool.touch();
    expect(written()).toBe(3);
    expect(written()).toBe(0);
  });

  it('a surface that finds every row taken draws alone, and with the others once one of them has gone', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.frame();
    const take = vi.spyOn(s.surface.groundRows, 'take').mockReturnValue(-1);
    const b = s.add(0, -20, 2);
    s.frame();
    expect([s.slots(s.camera), b.layers.isEnabled(0)]).toEqual([[1], true]);
    take.mockRestore();
    s.frame();
    expect(s.slots(s.camera), 'nothing went that could have left one').toEqual([1]);
    s.pool.remove(a);
    s.frame();
    expect([s.slots(s.camera), b.layers.isEnabled(0)]).toEqual([[2], false]);
  });

  it('hands three values more to a pixel than a surface drawn alone does: a vertex may hand on sixteen, and a lit one takes thirteen', () => {
    const s = setup();
    const r = wgslRenderer();
    const scene = litScene();
    const handed = (material: THREE.Material): number => {
      const m = s.add(0, -10, 1);
      m.material = material;
      m.removeFromParent();
      scene.add(m);
      const vertex = wgslOf(r, scene, m).split('@fragment')[0]!;
      m.removeFromParent();
      return /struct VaryingsStruct \{([^}]*)\}/.exec(vertex)![1]!.match(/@location/g)!.length;
    };
    expect(handed(s.surface.pooledFor(s.surface.material)!) - handed(s.surface.material)).toBe(3);
  });

  it('lets every surface draw alone again once the device refuses the shared program', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.frame();
    expect([s.draws().length, a.layers.isEnabled(0)]).toEqual([1, false]);
    markRefused(s.draws()[0]!.material as THREE.Material);
    s.frame();
    expect([s.pool.ready, s.draws().length, a.layers.isEnabled(0)]).toEqual([false, 0, true]);
    const b = s.add(0, -20, 2);
    s.frame();
    expect([s.draws().length, b.layers.isEnabled(0)]).toEqual([0, true]);
  });
});

describe('what pooled ground casts', () => {
  /** A map's camera straight above (0, `z`), `half` metres to each side. */
  function above(z: number, half = 8): THREE.OrthographicCamera {
    const c = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 100);
    c.position.set(0, 50, z);
    c.lookAt(0, 0, z);
    c.updateMatrixWorld();
    return c;
  }

  /** Surfaces that cast, each on its own so far. */
  function casting(...places: readonly (readonly [z: number, slot: number])[]) {
    const s = setup();
    const add = (z: number, slot: number): THREE.Mesh => {
      const m = s.add(0, z, slot);
      m.castShadow = true;
      return m;
    };
    const meshes = places.map(([z, slot]) => add(z, slot));
    const shared = (): Drawn[] => s.root.children.filter((o) => o.name === 'voxel ground casters') as Drawn[];
    const slotsFor = (d: Drawn, c: THREE.Camera): number[] => {
      d.onBeforeRender(null as never, s.scene, c, d.geometry, d.material as THREE.Material, null as never);
      return d.geometry.indirectOffset.map((bytes) => s.surface.groundRows.table.array[d.geometry.indirect.array[bytes / 4 + 4]! * ROW_WORDS + 8]!).sort();
    };
    /** The slots a pass through `c` draws of what they cast together. */
    const cast = (c: THREE.Camera, meets: CasterRegionTest | null = null): number[] => shared().flatMap((d) => (passCastersOf(d)!.pick(c, meets) === 0 ? [] : slotsFor(d, c)));
    return { ...s, add, meshes, shared, slotsFor, cast };
  }

  it('is cast by the surfaces themselves until its program is built, then by one draw: into each map those the map takes', () => {
    const s = casting([-10, 1], [-40, 2], [60, 3]);
    s.frame();
    expect([s.meshes.map((m) => m.castShadow), s.shared()]).toEqual([[true, true, true], []]);
    s.pool.castTogether(true);
    s.frame();
    expect(s.meshes.map((m) => m.castShadow)).toEqual([false, false, false]);
    const [shared, ...more] = s.shared();
    expect([more.length, shared!.castShadow, isStaticCaster(shared!)]).toEqual([0, true, true]);
    expect([0, OFF_VIEW_LAYER].map((layer) => shared!.layers.isEnabled(layer)), 'for the shadow cameras alone').toEqual([false, true]);
    expect(shared!.geometry.boundingSphere, 'three has none to work out over the whole shared buffer').not.toBeNull();
    expect(s.cast(above(-10))).toEqual([1]);
    expect(s.cast(above(-25, 20))).toEqual([1, 2]);
    expect(s.cast(above(-25, 20), (sphere) => sphere.center.z < -30)).toEqual([2]);
    expect(s.cast(above(300))).toEqual([]);
    // A map three draws alone picks nothing first: it takes them all.
    expect(s.slotsFor(shared!, above(-10))).toEqual([1, 2, 3]);
    const region = new THREE.Sphere(new THREE.Vector3(), 5);
    const near = (z: number): boolean | null => {
      region.center.z = z;
      return casterMeetsRegion(shared!, (part) => part.intersectsSphere(region), new THREE.Sphere(), region);
    };
    expect([-40, -25, 60].map(near)).toEqual([true, false, true]);
    // A region that is no sphere (a part of the sun's map) is asked of each surface.
    expect([-40, -25, 60].map((z) => casterMeetsRegion(shared!, (part) => Math.abs(part.center.z - z) < part.radius, new THREE.Sphere(), null))).toEqual([true, false, true]);
  });

  it('is what is shown of it, wherever it stands now; what a room hides from the view casts all the same', () => {
    const s = casting([-10, 1], [-20, 2], [-30, 3], [-40, 4]);
    s.pool.castTogether(false);
    s.frame();
    const everywhere = above(-25, 200);
    expect([s.cast(everywhere), isStaticCaster(s.shared()[0]!)]).toEqual([[1, 2, 3, 4], false]);
    const [a, b, c, d] = s.meshes as [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
    hideFromView(a, HIDDEN_BY_ROOM, true);
    hideFromView(b, HIDDEN_BY_ISOLATION, true);
    c.parent!.visible = false;
    s.pool.listAgain();
    s.pool.remove(d);
    s.add(-60, 5);
    s.frame();
    expect(s.cast(everywhere)).toEqual([1, 5]);
    expect(d.castShadow, 'one let go casts by itself').toBe(true);
    hideFromView(b, HIDDEN_BY_ISOLATION, false);
    c.parent!.visible = true;
    a.parent!.position.z = 100;
    a.parent!.updateMatrixWorld(true);
    s.pool.touch(a);
    s.pool.listAgain();
    s.frame();
    expect([s.cast(everywhere), s.cast(above(100)), s.cast(above(-10))]).toEqual([[1, 2, 3, 5], [1], []]);
    s.pool.dispose();
    expect([s.shared(), s.meshes.map((m) => m.castShadow)]).toEqual([[], [true, true, true, true]]);
  });

  it('is in the lists of a frame\'s renders surface by surface only while one of them draws or casts itself', () => {
    const s = casting([-10, 1], [-20, 2], [-30, 3]);
    const [a, b, c] = s.meshes as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const flat = new FlatScene();
    const listed = (): boolean[] => {
      const seen = new Set<THREE.Object3D>();
      flat.look(s.scene, (o) => void seen.add(o), () => undefined);
      expect(s.root.children.filter((o) => o.name.startsWith('voxel ground')).every((o) => seen.has(o)), 'what draws and casts for them').toBe(true);
      return s.meshes.map((m) => seen.has(m));
    };
    s.frame();
    expect(listed(), 'each casts itself').toEqual([true, true, true]);
    s.pool.castTogether(true);
    s.frame();
    expect(listed()).toEqual([false, false, false]);
    s.own.add(a);
    hideFromView(b, HIDDEN_BY_ROOM, true);
    c.parent!.add(new THREE.Mesh());
    s.pool.listAgain();
    s.frame();
    expect(listed(), 'one draws itself, one is in a room out of sight, one has something beside it').toEqual([true, false, false]);
    s.own.clear();
    s.pool.listAgain();
    s.frame();
    expect(listed()).toEqual([false, false, false]);
    let more = 0;
    flat.look(s.scene, (o) => void (more += o.parent === c.parent ? 1 : 0), () => undefined);
    expect(more, 'what came beside it is drawn').toBe(1);
    s.pool.remove(b);
    expect(listed(), 'one let go').toEqual([false, true, false]);
  });

  it('is drawn into the faces of a lamp by those in its reach, as one draw a face', () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000 / 60));
    // A surface every 4 m over 80 m by 80 m.
    const s = casting();
    const places = Array.from({ length: 400 }, (_, i) => [(i % 20) * 4 - 38, Math.floor(i / 20) * 4 - 38] as const);
    for (const [i, [x, z]] of places.entries()) {
      const m = s.add(z, i + 1);
      m.parent!.position.x = x;
      s.meshes.push(m);
    }
    s.root.updateMatrixWorld(true);
    s.pool.castTogether(true);
    s.frame();
    const { renderer } = recordingRenderer();
    const faces = new Map<string, number[]>();
    const renderObject = renderer.renderObject;
    const [shared] = s.shared();
    renderer.renderObject = (object: THREE.Object3D, ...rest: unknown[]) => {
      expect(s.meshes.includes(object as THREE.Mesh), 'none is drawn beside it').toBe(false);
      if (object === shared) {
        s.slotsFor(shared!, rest[1] as THREE.Camera);
        faces.set(renderer.getRenderTarget()!.viewport.toArray().join(), [...shared!.geometry.indirectOffset]);
      }
      renderObject(object);
    };
    const atlas = new AdapterShadowAtlas({ movers: () => ({ changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] }), staticRevision: () => 0 }, 2048);
    const input = new ClusterLights();
    const position = new THREE.Vector3(0, 1, 0);
    const slot = input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach: 10 });
    const lamp: AtlasLight = { slot, key: {}, kind: 'point', spot: null, position, turn: null, reach: 10, range: 10, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false };
    s.camera.position.set(0, 2, 20);
    s.camera.updateMatrixWorld();
    for (let f = 0; f < 8; f += 1) {
      atlas.prepare(renderer as never, { setAtlas: () => undefined } as never, [s.camera], [lamp], input);
      atlas.draw(renderer as never, s.scene, s.camera);
    }
    expect(faces.size).toBeGreaterThanOrEqual(4);
    const rows = new Map(places.map(([x, z], i) => [i, Math.hypot(x, z)]));
    const drawn = new Set<number>();
    for (const offsets of faces.values()) {
      expect(offsets.length).toBeLessThan(places.length / 4);
      for (const bytes of offsets) drawn.add(shared!.geometry.indirect.array[bytes / 4 + 4]!);
    }
    for (const [row, far] of rows) if (far < 9) expect(drawn.has(row)).toBe(true);
    atlas.dispose();
  });

  it('stands where the view draws it: by the row its instance says', () => {
    const s = setup();
    const r = wgslRenderer();
    const scene = litScene();
    const m = s.add(0, -10, 1);
    m.material = shadowSourceOf(s.surface.groundCaster, r);
    m.removeFromParent();
    scene.add(m);
    const vertex = wgslOf(r, scene, m).split('@fragment')[0]!;
    expect(vertex).toMatch(/var<storage, read> \w+/);
    expect(vertex).toMatch(/\w+\.value\[ \( \( instanceIndex \* 4u \) \+ 3u \) \]/);
  });
});

describe('near surfaces whose bodies are drawn carved', () => {
  /** Chunks on their 16 m grid, each a box whose last 24 of 36 indices are its bodies', and what carves them, 16 m round the eye. */
  function carved() {
    const s = setup();
    const relief = new VoxelReliefDraw(s.root, s.surface, false, GROUND_RENDER_ORDER);
    relief.set({ n: 4, radius: 32 });
    relief.built = true;
    s.pool.carveWith(relief);
    // It runs nothing, and its compute programs count as built.
    const renderer = { compute: vi.fn() } as unknown as WebGPURenderer & { compute: Mock };
    return {
      ...s,
      relief,
      renderer,
      /** The shared draws. */
      pooled: s.draws,
      /** The chunk (cx, 0, cz), its bodies as `patches` patches (null: they have not come). */
      chunk: (cx: number, cz: number, slot: number, patches: number | null = 1, bodyIndices = 24) =>
        s.add(cx * 16, cz * 16, slot, { at: [cx, 0, cz], part: patches === null ? null : { patches: new Uint32Array(patches * RELIEF_PATCH_WORDS), bodyIndices } }),
      /** Two frames: what the first finds built is drawn in the second. */
      frames: () => {
        for (let i = 0; i < 2; i += 1) {
          s.frame();
          s.pool.carve(renderer, s.culler.view, [{ lines: 1080 }]);
        }
      },
      /** The surfaces the shared draws hold for `c`: slot, indices. */
      drawn: (c: THREE.Camera): [number, number][] =>
        s.draws().filter((d) => d.visible).flatMap((d) => {
          d.onBeforeRender(renderer as never, s.scene, c, d.geometry, d.material as THREE.Material, null as never);
          return d.geometry.indirectOffset.map((bytes): [number, number] => {
            const args = d.geometry.indirect.array.subarray(bytes / 4, bytes / 4 + 5);
            return [s.surface.groundRows.table.array[args[4]! * ROW_WORDS + 8]!, args[0]!];
          });
        }),
      /** How many of its indices `mesh` draws through `c`; all of them once it is drawn. */
      draws(mesh: THREE.Mesh, c: THREE.Camera): number {
        const args = [renderer, s.scene, c, mesh.geometry, mesh.material, null] as unknown as Parameters<THREE.Mesh['onBeforeRender']>;
        mesh.onBeforeRender(...args);
        const { index, drawRange } = mesh.geometry;
        const drawn = Math.min(index!.count - drawRange.start, drawRange.count);
        mesh.onAfterRender(...args);
        expect(mesh.geometry.drawRange.count).toBe(Infinity);
        return drawn;
      },
      /** The places round the surface of `slot` whose surfaces are drawn flat, as its row says. */
      flat: (slot: number): number[][] => {
        const t = s.surface.groundRows.table.array;
        for (let row = 0; row * ROW_WORDS < t.length; row += 1)
          if (t[row * ROW_WORDS + 8] === slot) return Array.from({ length: 27 }, (_, k) => k).filter((k) => ((t[row * ROW_WORDS + 15]! >> k) & 1) === 1).map((k) => [(k % 3) - 1, (Math.floor(k / 3) % 3) - 1, Math.floor(k / 9) - 1]);
        throw new Error(`no surface ${slot}`);
      },
    };
  }

  it('are drawn without them for the view, whole for every other camera, and whole again once nothing is carved', () => {
    const s = carved();
    s.chunk(0, -1, 1);
    s.chunk(0, -1.25, 2, 1, 36);
    s.chunk(0, -4, 3);
    s.frames();
    // The second holds nothing but bodies; the third lies past where the carving ends.
    expect(s.drawn(s.camera)).toEqual([[1, 12], [3, 36]]);
    expect(s.drawn(new THREE.OrthographicCamera()).sort()).toEqual([[1, 36], [2, 36], [3, 36]]);
    expect([s.relief.mesh.visible, s.relief.stats().surfaces, s.relief.stats().inView, s.relief.stats().pages]).toEqual([true, 2, 2, 2]);
    s.relief.set(NO_RELIEF);
    s.pool.recarve();
    s.frames();
    expect(s.drawn(s.camera)).toEqual([[1, 36], [2, 36], [3, 36]]);
    expect([s.relief.mesh.visible, s.relief.stats().surfaces, s.relief.stats().pages]).toEqual([false, 0, 0]);
  });

  it('are carved for each picture of a split screen by its own lists, near whichever eye they are', () => {
    const s = carved();
    s.chunk(0, -1, 1);
    s.chunk(0, -4, 2);
    const theirs = s.chunk(0, -6, 3);
    const other = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    other.position.set(0, 0, -100);
    other.rotation.y = Math.PI;
    seesAsView(s.camera, 0);
    seesAsView(other, 1);
    /** The splits of a frame, and what the shared draws and the carved one then hold for both pictures. */
    const frames = (): [number, [number, number][], [number, number][], number[][]] => {
      for (let i = 0; i < 2; i += 1) {
        for (const c of [s.camera, other]) c.updateMatrixWorld();
        s.culler.update([s.camera, other]);
        s.pool.update(s.culler.view, null, null);
        s.renderer.compute.mockClear();
        s.pool.carve(s.renderer, s.culler.view, [{ lines: 1080 }, { lines: 540 }]);
      }
      const { mesh } = s.relief;
      const lists = [s.camera, other, new THREE.OrthographicCamera()].map((c) => {
        mesh.onBeforeRender(null as never, s.scene, c, mesh.geometry, mesh.material as THREE.Material, null as never);
        return (mesh.geometry as unknown as { indirectOffset: number[] }).indirectOffset;
      });
      return [s.renderer.compute.mock.calls.length, s.drawn(s.camera), s.drawn(other), lists];
    };
    const [splits, mine, others, lists] = frames();
    // The second chunk is far from both eyes.
    expect([splits, mine, others]).toEqual([2, [[1, 12], [2, 36], [3, 12]], [[3, 12], [2, 36], [1, 12]]]);
    expect([new Set(lists.flat()).size, lists.map((l) => l.length)]).toEqual([2 * lists[0]!.length, [lists[0]!.length, lists[0]!.length, 0]]);
    // A picture that shows none of it, for the ground is far land to its player or lies behind them, has nothing split.
    hideInViews(theirs, 0b01);
    s.pool.listAgain();
    expect(frames().slice(0, 3)).toEqual([2, [[1, 12], [2, 36]], [[3, 12], [2, 36], [1, 12]]]);
    other.rotation.y = 0;
    const [once, , none, last] = frames();
    expect([once, none, last.map((l) => l.length)]).toEqual([1, [], [lists[0]!.length, 0, 0]]);
  });

  it('stay whole where they draw themselves or their patches have not come, and the carving beside them is told so', () => {
    const s = carved();
    s.chunk(0, -1, 1);
    const waiting = s.chunk(-1, -1, 2, null);
    const own = s.chunk(1, -1, 3);
    s.chunk(0, 0, 4);
    s.own.add(own);
    s.frames();
    expect(s.drawn(s.camera)).toEqual([[4, 12], [1, 12]]);
    expect(s.flat(1)).toEqual([[-1, 0, 0], [1, 0, 0]]);
    expect(s.flat(4)).toEqual([[-1, 0, -1], [1, 0, -1]]);
    s.pool.remove(waiting);
    waiting.removeFromParent();
    s.chunk(-1, -1, 2);
    s.own.clear();
    s.frames();
    expect([s.flat(1), s.flat(4), s.relief.stats().surfaces]).toEqual([[], [], 4]);
  });

  it('are carved nearest first where the patches of all of them have no room, the room going with the eye', () => {
    const s = carved();
    const most = Math.ceil(RELIEF_PAGES * 0.6) * RELIEF_PAGE_PATCHES;
    s.chunk(0, -1, 1, most);
    s.chunk(0, -2, 2, most);
    s.frames();
    expect(s.drawn(s.camera)).toEqual([[1, 12], [2, 36]]);
    expect(s.flat(1)).toEqual([[0, 0, -1]]);
    s.camera.position.z = -34;
    s.camera.rotation.y = Math.PI;
    s.frames();
    expect(s.drawn(s.camera)).toEqual([[2, 12], [1, 36]]);
    expect(s.relief.stats().pages).toBe(most / RELIEF_PAGE_PATCHES);
  });

  it('give their room back as they go', () => {
    const s = carved();
    const a = s.chunk(0, -1, 1, RELIEF_PAGE_PATCHES + 1);
    s.frames();
    expect(s.relief.stats().pages).toBe(2);
    s.pool.remove(a);
    s.frames();
    expect([s.relief.stats().pages, s.relief.stats().inView, s.relief.mesh.visible]).toEqual([0, 0, false]);
  });

  describe('and that decals lie on', () => {
    /** As {@link carved}, with the scene's own decals: `mark` puts number `k` at (x, 0, z), or takes it away. */
    function marked() {
      const s = carved();
      const decals = new ProjectedDecals();
      attachProjectedDecals(s.scene, decals);
      s.camera.fov = 110;
      s.camera.updateProjectionMatrix();
      return {
        ...s,
        mark: (k: number, at: [number, number] | null, layerMask = 0b01): void =>
          decals.setBox(k, at === null ? undefined : { min: [at[0] - 0.1, -0.1, at[1] - 0.1], max: [at[0] + 0.1, 0.1, at[1] + 0.1], layerMask }),
      };
    }
    const other = new THREE.OrthographicCamera();

    it('stay carved, and the carved draw takes the decals on them; what is left of such a surface it draws itself', () => {
      const s = marked();
      const [wall, beside, far] = [s.chunk(0, -1, 1), s.chunk(-1, -1, 2), s.chunk(0, -4, 3)];
      s.mark(0, [0, -16]);
      s.frames();
      expect(s.relief.stats()).toMatchObject({ surfaces: 2, inView: 2 });
      expect([s.draws(wall, s.camera), s.drawn(s.camera)]).toEqual([12, [[2, 12], [3, 36]]]);
      // A probe's picture has all of it from the surface itself, for the shared draw takes no decal.
      expect([s.draws(wall, other), s.drawn(other).sort()]).toEqual([36, [[2, 36], [3, 36]]]);
      expect([wall, beside, far].map((m) => [m.layers.isEnabled(0), keptFromOcclusion(m)])).toEqual([[true, true], [false, false], [false, false]]);
      // The carving beside it is told of no flat one.
      expect([s.flat(1), s.flat(2)]).toEqual([[], []]);
      expect(decalReaches(s.scene, s.relief.mesh)).toBe(true);
      // One on what is too far to be carved is none of the carved draw's.
      s.mark(0, null);
      s.mark(1, [0, -64]);
      s.frames();
      expect([s.draws(far, s.camera), s.drawn(s.camera)]).toEqual([36, [[1, 12], [2, 12]]]);
      expect([wall, beside, far].map((m) => [m.layers.isEnabled(0), keptFromOcclusion(m)])).toEqual([[false, false], [false, false], [true, false]]);
      expect([decalReaches(s.scene, s.relief.mesh), s.draws(wall, s.camera)]).toEqual([false, 36]);
      s.mark(1, null);
      s.frames();
      expect(s.drawn(s.camera)).toEqual([[1, 12], [2, 12], [3, 36]]);
    });

    it('leave what is not carved of them to the shared draw that wears their decals, once it can', () => {
      const s = marked();
      const wall = s.chunk(0, -1, 1);
      s.chunk(-1, -1, 2);
      const worn = (c: THREE.Camera): [number, number][] =>
        s.root.children.filter((o): o is Drawn => o.name === 'voxel ground marked' && o.visible).flatMap((d) => {
          d.onBeforeRender(s.renderer as never, s.scene, c, d.geometry, d.material as THREE.Material, null as never);
          return d.geometry.indirectOffset.map((bytes): [number, number] => [s.surface.groundRows.table.array[d.geometry.indirect.array[bytes / 4 + 4]! * ROW_WORDS + 8]!, d.geometry.indirect.array[bytes / 4]!]);
        });
      attachDecalPrograms(s.scene, { shownWith: (o: THREE.Mesh) => o.material as THREE.Material } as unknown as DecalPrograms);
      s.mark(0, [0, -16]);
      s.frames();
      s.frames();
      expect(s.relief.stats()).toMatchObject({ surfaces: 2, inView: 2 });
      expect([s.drawn(s.camera), worn(s.camera), worn(other)]).toEqual([[[2, 12]], [[1, 12]], [[1, 36]]]);
      // The surface itself is drawn by nothing, and is whole for what reads it.
      expect([wall.layers.isEnabled(0), keptFromOcclusion(wall), s.draws(wall, s.camera)]).toEqual([false, false, 36]);
      expect(decalReaches(s.scene, s.relief.mesh)).toBe(true);
    });

    it('are drawn flat where something must find the surface whole too', () => {
      const s = marked();
      const wall = s.chunk(0, -1, 1);
      s.chunk(-1, -1, 2);
      s.mark(0, [0, -16]);
      s.own.add(wall);
      s.frames();
      expect([s.draws(wall, s.camera), s.drawn(s.camera), s.flat(2)]).toEqual([36, [[2, 12]], [[1, 0, 0]]]);
      expect(decalReaches(s.scene, s.relief.mesh)).toBe(false);
    });

    it('are drawn once in a live frame, by whatever has its program: the surface\'s own draw, or the shared one that had it so far', () => {
      const s = marked();
      const [wall, storey] = [s.chunk(0, -1, 1), s.chunk(0, -1.25, 2, 1, 36)];
      s.chunk(-1, -1, 3);
      const there = new Set<THREE.Object3D>([s.relief.mesh]);
      attachFirstDraws(s.scene, { draws: (o: THREE.Object3D) => there.has(o) } as unknown as FirstDraws);
      s.mark(0, [0, -16]);
      s.mark(1, [0, -20]);
      s.frames();
      const live = (): unknown[] => drawWithAsyncPipelines(s.renderer, s.scene, s.camera, [], () => [s.drawn(s.camera), s.draws(wall, s.camera), s.draws(storey, s.camera) > 0]);
      const standIns = s.relief.mesh.userData[STAND_INS_KEY] as () => Set<THREE.Mesh>;
      // Their own are not there: they are left out.
      expect(live()).toEqual([[[3, 12], [1, 12]], 12, false]);
      // Nor is the carved draw's: all is flat, and nothing but the third has to be drawn for it.
      there.clear();
      expect(live()).toEqual([[[3, 12], [1, 36], [2, 36]], 36, true]);
      expect([...standIns()].map((m) => (m.userData[VOXEL_SURFACE_KEY] as { slot: THREE.Vector4 }).slot.x)).toEqual([3]);
      there.add(wall).add(storey);
      expect(live()).toEqual([[[3, 12]], 36, true]);
      there.add(s.relief.mesh);
      expect(live()).toEqual([[[3, 12]], 12, false]);
    });

    it('take the decals of their world\'s layers alone', () => {
      const s = marked();
      const wall = s.chunk(0, -1, 1);
      s.mark(0, [0, -16], 0b01);
      s.frames();
      const layers = (mask: number | undefined): unknown[] => {
        applyObjectDecalLayers(s.root, mask);
        s.pool.decalLayersSet();
        s.frames();
        return [wall.layers.isEnabled(0), decalReaches(s.scene, s.relief.mesh), objectDecalLayers(s.relief.mesh), ...s.pooled().map(objectDecalLayers)];
      };
      expect(layers(0b10)).toEqual([false, false, 0, 0]);
      expect(layers(0b11)).toEqual([true, true, 0b11, 0]);
      expect(layers(undefined)).toEqual([true, true, 255, 0]);
      // Where none lies on them, the carved draw is in none, whatever was put on all that hangs there.
      s.mark(0, null);
      s.frames();
      expect(layers(0b11)).toEqual([false, false, 0, 0]);
    });

    it('are carved in their turn, nearest first, among the ones without', () => {
      const s = marked();
      const chunks = [s.chunk(0, -1, 1), s.chunk(0, -1.5, 2), s.chunk(0, -2, 3)];
      s.mark(0, [0, -24]);
      const list = vi.spyOn(s.relief, 'list');
      s.frames();
      expect(chunks.map((m) => m.layers.isEnabled(0))).toEqual([false, true, false]);
      expect(list.mock.lastCall![0].map((picture) => picture.map((r) => r.mesh))).toEqual([chunks]);
    });

    it('are whole again once the device refuses the shared program', () => {
      const s = marked();
      const wall = s.chunk(0, -1, 1);
      s.chunk(-1, -1, 2);
      s.mark(0, [0, -16]);
      s.frames();
      expect([s.draws(wall, s.camera), keptFromOcclusion(wall)]).toEqual([12, true]);
      markRefused(s.pooled()[0]!.material as THREE.Material);
      s.frames();
      expect([s.draws(wall, s.camera), keptFromOcclusion(wall), s.relief.mesh.visible]).toEqual([36, false, false]);
    });
  });

  describe('of a structure grid', () => {
    /** As {@link carved}, with structure grids that stand anywhere, turned. */
    function placed() {
      const s = carved();
      const table = s.surface.groundRows.table.array;
      return {
        ...s,
        /** A grid at (x, 0, z), turned by `yaw`: its chunks in its own frame, as {@link carved} makes the world's. */
        grid(x: number, z: number, yaw = 0) {
          const root = new THREE.Group();
          root.position.set(x, 0, z);
          root.rotation.y = yaw;
          s.scene.add(root);
          const surfaces = s.pool.grid(root);
          const chunk = (cx: number, cz: number, slot: number, bodyIndices = 24): THREE.Mesh => {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(), s.surface.material);
            mesh.userData[VOXEL_SURFACE_KEY] = { ...s.surface.objectValues(), slot: new THREE.Vector4(slot, 0, 0, 0) };
            const at = new THREE.Group();
            at.position.set(cx * 16, 0, cz * 16);
            root.add(at.add(mesh));
            root.updateMatrixWorld(true);
            surfaces.add(mesh, { at: [cx, 0, cz], part: { patches: new Uint32Array(RELIEF_PATCH_WORDS), bodyIndices } });
            return mesh;
          };
          const place = (toX: number, toZ: number): void => {
            root.position.set(toX, 0, toZ);
            root.updateMatrixWorld(true);
            surfaces.touch();
          };
          return { root, surfaces, chunk, place };
        },
        /** The row the surface of `slot` is carved by: where it stands in its frame, and the number of that. */
        row(slot: number): { place: number[]; frame: number } {
          const at = Array.from({ length: table.length / ROW_WORDS }, (_, k) => k * ROW_WORDS).find((k) => table[k + 8] === slot)!;
          return { place: [...new Float32Array(table.buffer).subarray(at + 12, at + 15)], frame: table[at + 15]! >>> 27 };
        },
      };
    }

    it('are carved with the world\'s where the grid stands; each draws itself, less them for the view and whole for every other camera', () => {
      const s = placed();
      s.chunk(0, -1, 1);
      // Turned half round, its chunks lie away from the eye: the second of them past where the carving ends.
      const house = s.grid(2, -8, Math.PI);
      const [near, far] = [house.chunk(0, 0, 2), house.chunk(0, 2, 3)];
      const shed = s.grid(-3, -12, 0.5).chunk(0, 0, 4);
      s.frames();
      expect(s.relief.stats()).toMatchObject({ surfaces: 3, inView: 3, pages: 3 });
      expect([near, far, shed].map((m) => s.draws(m, s.camera))).toEqual([12, 36, 12]);
      expect([near, far, shed].map((m) => s.draws(m, new THREE.OrthographicCamera()))).toEqual([36, 36, 36]);
      // Their places are in their grids' frames, which are not the world's nor one another's.
      expect([s.row(1), s.row(2).place, s.row(4).place]).toEqual([{ place: [0, 0, -16], frame: 0 }, [0, 0, 0], [0, 0, 0]]);
      expect(new Set([1, 2, 4].map((slot) => s.row(slot).frame)).size).toBe(3);
      // Occlusion culling would draw all of one it tests.
      expect([near, far].map(keptFromOcclusion)).toEqual([true, false]);
      s.relief.set(NO_RELIEF);
      s.pool.recarve();
      s.frames();
      expect([near, shed].map((m) => s.draws(m, s.camera))).toEqual([36, 36]);
      expect([keptFromOcclusion(near), s.relief.stats().pages]).toEqual([false, 0]);
    });

    it('leave a surface of nothing else no draw at all', () => {
      const s = placed();
      const wall = s.grid(-8, -20).chunk(0, 0, 2, 36);
      s.frames();
      // three draws no range that begins past its end, but one of nothing.
      expect(s.draws(wall, s.camera)).toBeLessThan(0);
      expect(s.draws(wall, new THREE.OrthographicCamera())).toBe(36);
    });

    it('come and go with the grid as it moves, and give back what they took as they go', () => {
      const s = placed();
      const ship = s.grid(0, -200);
      const deck = ship.chunk(0, 0, 2);
      const state = (): [number, number] => (s.frames(), [s.draws(deck, s.camera), s.relief.stats().pages]);
      expect(state()).toEqual([36, 0]);
      ship.place(0, -8);
      expect(state()).toEqual([12, 1]);
      ship.place(0, -60);
      expect(state()).toEqual([36, 0]);
      ship.place(0, -8);
      expect(state()).toEqual([12, 1]);
      ship.surfaces.remove(deck);
      expect(state()).toEqual([36, 0]);
      // Its row is the next one's.
      const { frame } = s.row(2);
      ship.chunk(0, 0, 5);
      s.frames();
      expect([frame, s.row(5).frame, s.relief.stats().surfaces]).toEqual([1, 1, 1]);
      ship.surfaces.dispose();
      s.frames();
      expect([s.relief.stats().surfaces, s.relief.mesh.visible]).toEqual([0, false]);
    });

    it('are flat where something must find the surface whole or nothing shows it, and so told to the ones beside it', () => {
      const s = placed();
      const house = s.grid(-8, -20);
      const [lone, beside] = [house.chunk(0, 0, 2), house.chunk(0, 1, 3)];
      const flat = (): [number[][], number, number] => (s.frames(), [s.flat(3), s.draws(lone, s.camera), s.draws(beside, s.camera)]);
      expect(flat()).toEqual([[], 12, 12]);
      s.own.add(lone);
      expect(flat()).toEqual([[[0, 0, -1]], 36, 12]);
      s.own.clear();
      expect(flat()).toEqual([[], 12, 12]);
      hideFromView(lone, HIDDEN_BY_ROOM, true);
      expect(flat()).toEqual([[[0, 0, -1]], 36, 12]);
    });

    it('stay carved under a decal, which the carved draw then takes wherever the grid has gone with it', () => {
      const s = placed();
      const decals = new ProjectedDecals();
      attachProjectedDecals(s.scene, decals);
      const ship = s.grid(-8, -20, 1);
      const deck = ship.chunk(0, 0, 2);
      const state = (): unknown[] => (s.frames(), [s.draws(deck, s.camera), decalReaches(s.scene, s.relief.mesh)]);
      const on = (x: number, z: number): DecalHitBox => ({ min: [x - 0.1, -0.1, z - 0.1], max: [x + 0.1, 0.1, z + 0.1], layerMask: 255 });
      expect(state()).toEqual([12, false]);
      decals.setBox(0, on(-8, -20));
      expect(state()).toEqual([12, true]);
      ship.place(4, -14);
      expect(state()).toEqual([12, false]);
      decals.setBox(0, on(4, -14));
      expect(state()).toEqual([12, true]);
      decals.setBox(0, undefined);
      expect(state()).toEqual([12, false]);
    });

    it('are drawn whole in a live frame that may have to do without the carved draw', () => {
      const s = placed();
      const wall = s.grid(-8, -20).chunk(0, 0, 2);
      attachFirstDraws(s.scene, new FirstDraws(() => undefined));
      s.frames();
      const live = drawWithAsyncPipelines(s.renderer, s.scene, s.camera, [], () => s.draws(wall, s.camera));
      expect([live, s.draws(wall, s.camera)]).toEqual([36, 12]);
    });

    it('come to be carved with the world\'s, and whole again, in a view that draws a frame only when asked', async () => {
      const s = placed();
      s.chunk(0, -1, 1);
      const wall = s.grid(-8, -20).chunk(0, 0, 2);
      const renderer = Object.assign(s.renderer, { compileComputeAsync: async () => undefined });
      // What a frame drew once is left out of none after it.
      const seen = new Set<THREE.Object3D>();
      attachFirstDraws(s.scene, { draws: (o: THREE.Object3D) => seen.has(o) } as unknown as FirstDraws);
      let picture: { world: [number, number][]; wall: number } | null = null;
      /** The next frame; true when it asks for another. */
      const frame = (): boolean => {
        s.frame();
        s.pool.carve(renderer, s.culler.view, [{ lines: 1080 }]);
        const again = s.pool.coming;
        picture = drawWithAsyncPipelines(renderer, s.scene, s.camera, [], () => ({ world: s.drawn(s.camera), wall: s.draws(wall, s.camera) }));
        if (s.relief.mesh.visible) seen.add(s.relief.mesh);
        return again;
      };
      const rest = async (): Promise<void> => {
        while (frame()) await new Promise((r) => setTimeout(r));
      };
      // The carving's program is not there yet: whoever builds it asks for the frame that finds it.
      s.relief.built = false;
      expect(frame()).toBe(false);
      s.relief.built = true;
      expect(s.pool.coming).toBe(true);
      await rest();
      expect(picture).toEqual({ world: [[1, 12]], wall: 12 });
      s.relief.set(NO_RELIEF);
      s.pool.recarve();
      await rest();
      expect(picture).toEqual({ world: [[1, 36]], wall: 36 });
      // One the device refused is waited for no longer.
      s.relief.set({ n: 4, radius: 32 });
      s.pool.recarve();
      markRefused(s.relief.material);
      await rest();
      expect(picture).toEqual({ world: [[1, 36]], wall: 36 });
    });

    it('are asked nothing while nothing is carved', () => {
      const s = placed();
      const asked: THREE.Object3D[] = [];
      const wall = s.grid(-8, -20).chunk(0, 0, 2);
      const mine = s.chunk(0, -1, 1);
      const frame = (): THREE.Object3D[] => {
        asked.length = 0;
        s.culler.update(s.camera);
        s.pool.update(s.culler.view, { any: () => true, of: (o) => (asked.push(o), null), stamp: () => null, changedSince: () => null }, null);
        return [...asked];
      };
      s.frames();
      expect(frame()).toEqual([mine, wall]);
      s.relief.set(NO_RELIEF);
      s.pool.recarve();
      expect(frame()).toEqual([mine]);
    });
  });
});

describe('ground whose programs are still to be built', () => {
  /** Its frames drawn by three's own renderer, without the GPU: a program is there once the test builds it. */
  async function drawn() {
    const s = setup();
    const stage = await firstDrawStage(s.scene, s.camera);
    const asked: { readonly object: THREE.Object3D; done(tried: boolean): void }[] = [];
    attachFirstDraws(s.scene, new FirstDraws((object, done) => void asked.push({ object, done }), () => 1000));
    const slotOf = (m: THREE.Object3D): number => (m.userData[VOXEL_SURFACE_KEY] as { slot: THREE.Vector4 }).slot.x;
    const inOrder = (): THREE.Mesh[] => {
      const out: THREE.Mesh[] = [];
      s.scene.traverseVisible((o) => void ((o as THREE.Mesh).isMesh === true && o.layers.test(s.camera.layers) && out.push(o as THREE.Mesh)));
      return out.sort((a, b) => a.renderOrder - b.renderOrder);
    };
    return {
      ...s,
      /** The slots of the ground in a picture: of the surfaces drawn by themselves, and of those the shared draw holds. */
      picture(live = true): { alone: number[]; shared: number[] } {
        s.frame();
        const out = { alone: [] as number[], shared: [] as number[] };
        for (const m of inOrder())
          for (const d of stage.draw(m, live).drawn as Drawn[]) {
            if (d.name !== 'voxel ground') out.alone.push(slotOf(d));
            else for (const bytes of d.geometry.indirectOffset) out.shared.push(s.surface.groundRows.table.array[d.geometry.indirect.array[bytes / 4 + 4]! * ROW_WORDS + 8]!);
          }
        return out;
      },
      /** The programs asked for so far are built. */
      build(): void {
        for (const { object, done } of asked.splice(0)) {
          stage.draw(object as THREE.Mesh, false);
          done(true);
        }
      },
    };
  }

  it('is drawn surface by surface, nearest first, until the shared program is there', async () => {
    const s = await drawn();
    s.pool.ready = false;
    s.add(0, -40, 1);
    s.add(0, -10, 2);
    s.add(0, 60, 3);
    expect(s.picture()).toEqual({ alone: [], shared: [] });
    s.build();
    expect(s.picture()).toEqual({ alone: [1, 2, 3], shared: [] });
    s.pool.ready = true;
    for (let i = 0; i < 3; i += 1) expect(s.picture()).toEqual({ alone: [2, 1], shared: [] });
    s.build();
    expect(s.picture()).toEqual({ alone: [], shared: [2, 1] });
  });

  it('keeps a surface that is to draw alone in the shared draw until its own program is there', async () => {
    const s = await drawn();
    const near = s.add(0, -10, 1);
    s.add(0, -20, 2);
    const behind = s.add(0, 60, 3);
    s.picture();
    s.build();
    expect(s.picture()).toEqual({ alone: [], shared: [1, 2] });
    s.own.add(near).add(behind);
    for (let i = 0; i < 3; i += 1) expect(s.picture()).toEqual({ alone: [], shared: [2, 1] });
    // A picture that waits for no program has each once.
    expect(s.picture(false)).toEqual({ alone: [1, 3], shared: [2] });
    s.build();
    expect(s.picture()).toEqual({ alone: [1, 3], shared: [2] });
    s.own.clear();
    expect(s.picture()).toEqual({ alone: [], shared: [1, 2] });
  });
});

describe('the depth of near ground, drawn before all else of a picture', () => {
  /**
   * Its frames drawn by three's own renderer, without the GPU. `picture`: the slots of the surfaces whose depth goes first
   * and of those the shared draws then draw, by the picture of one of the view's cameras.
   */
  async function drawn(first = true) {
    const s = setup();
    const { scene, pool } = s;
    const asked: { readonly object: THREE.Object3D; done(tried: boolean): void }[] = [];
    attachFirstDraws(scene, new FirstDraws((object, done) => void asked.push({ object, done }), () => 1000));
    const other = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    const stages = new Map<THREE.Camera, Awaited<ReturnType<typeof firstDrawStage>>>();
    for (const c of [s.camera, other]) stages.set(c, await firstDrawStage(scene, c));
    const slot = (d: Drawn, bytes: number): number => s.surface.groundRows.table.array[d.geometry.indirect.array[bytes / 4 + 4]! * ROW_WORDS + 8]!;
    const meshes = (): Drawn[] => {
      const out: Drawn[] = [];
      scene.traverseVisible((o) => void ((o as THREE.Mesh).isMesh === true && o.layers.isEnabled(0) && out.push(o as Drawn)));
      return out.sort((a, b) => a.renderOrder - b.renderOrder);
    };
    if (first) pool.depthFirst();
    return {
      ...s,
      other,
      depths: (): Drawn[] => meshes().filter((m) => m.name === 'voxel ground depth'),
      picture(o: { live?: boolean; camera?: THREE.Camera; views?: readonly THREE.Camera[] } = {}): { first: number[]; then: number[] } {
        if (o.views === undefined) s.frame();
        else {
          for (const c of o.views) c.updateMatrixWorld();
          s.culler.update(o.views);
          pool.update(s.culler.view, null, null);
        }
        const out = { first: [] as number[], then: [] as number[] };
        for (const m of meshes())
          for (const d of stages.get(o.camera ?? s.camera)!.draw(m, o.live ?? true).drawn as Drawn[]) {
            if (d.name === 'voxel ground depth') {
              expect(out.then, 'before every surface').toEqual([]);
              out.first.push(...d.geometry.indirectOffset.map((at) => slot(d, at)));
            } else if (d.name === 'voxel ground') out.then.push(...d.geometry.indirectOffset.map((at) => slot(d, at)));
            else out.then.push((d.userData[VOXEL_SURFACE_KEY] as { slot: THREE.Vector4 }).slot.x);
          }
        return out;
      },
      /** The programs asked for so far are built. (What a picture is sure to draw is what one drew before it.) */
      build(): void {
        for (const { object, done } of asked.splice(0)) {
          for (const stage of stages.values()) stage.draw(object as THREE.Mesh, false);
          done(true);
        }
      },
    };
  }

  it('is that of the surfaces the shared draws draw near the eye; a picture not drawn live has none', async () => {
    const s = await drawn();
    s.add(0, -40, 1);
    s.add(0, -10, 2);
    s.add(0, 60, 3);
    s.add(0, -(GROUND_DEPTH_REACH + 5), 4);
    s.picture();
    s.build();
    expect(s.picture()).toEqual({ first: [], then: [2, 1, 4] });
    expect(s.picture()).toEqual({ first: [2, 1], then: [2, 1, 4] });
    expect(s.picture({ live: false })).toEqual({ first: [], then: [2, 1, 4] });
    // Another camera, no picture's, gets all surfaces and no depth ahead of them.
    expect(s.picture({ camera: s.other })).toMatchObject({ first: [] });
    // Nothing of what is left is near.
    s.camera.position.z = 100;
    s.pool.remove(s.root.children[2]!.children[0] as THREE.Mesh);
    expect([s.picture().first, s.depths()]).toEqual([[], []]);
  });

  it('never holds a surface that the picture then does not draw', async () => {
    const s = await drawn();
    s.pool.ready = false;
    const near = s.add(0, -10, 1);
    s.add(0, -20, 2);
    /** Every picture on the way. */
    const all: { first: number[]; then: number[] }[] = [];
    const see = (): { first: number[]; then: number[] } => (all.push(s.picture()), all.at(-1)!);
    see();
    s.build();
    // Pooled: the surfaces stand in for the shared draw until its program is there, and nothing goes ahead of them.
    s.pool.ready = true;
    expect(see()).toEqual({ first: [], then: [1, 2] });
    s.build();
    expect(see()).toEqual({ first: [], then: [1, 2] });
    expect(see()).toEqual({ first: [1, 2], then: [1, 2] });
    // One that something reads as an object of its own draws itself.
    s.own.add(near);
    expect(see()).toEqual({ first: [2], then: [1, 2] });
    s.own.clear();
    expect(see()).toEqual({ first: [1, 2], then: [1, 2] });
    near.visible = false;
    s.pool.listAgain();
    expect(see()).toEqual({ first: [2], then: [2] });
    near.visible = true;
    s.pool.listAgain();
    see();
    s.pool.remove(near);
    near.parent!.removeFromParent();
    expect(see()).toEqual({ first: [2], then: [2] });
    // Whoever hides the shared draw hides what goes ahead of it.
    s.draws()[0]!.visible = false;
    expect(see()).toEqual({ first: [], then: [] });
    s.draws()[0]!.visible = true;
    expect(see()).toEqual({ first: [2], then: [2] });
    // Without the shared program each draws itself again.
    markRefused(s.draws()[0]!.material as THREE.Material);
    see();
    s.build();
    expect([see(), s.depths()]).toEqual([{ first: [], then: [2] }, []]);
    for (const { first, then } of all) expect(first.filter((k) => !then.includes(k))).toEqual([]);
  });

  it('goes ahead from the frame after its program is there, with nothing else changed', async () => {
    const s = await drawn(false);
    s.add(0, -10, 1);
    s.picture();
    s.build();
    s.picture();
    expect([s.picture(), s.depths()]).toEqual([{ first: [], then: [1] }, []]);
    s.pool.depthFirst();
    s.picture();
    s.build();
    expect(s.picture()).toEqual({ first: [1], then: [1] });
  });

  it('is each picture\'s own of a split screen', async () => {
    const s = await drawn();
    s.add(0, -10, 1);
    s.add(0, 10, 2);
    s.other.rotation.y = Math.PI;
    const views = [s.camera, s.other];
    s.picture({ views });
    s.build();
    s.picture({ views });
    expect(s.picture({ views })).toEqual({ first: [1], then: [1] });
    expect(s.picture({ views, camera: s.other })).toEqual({ first: [2], then: [2] });
  });

  it('is one draw a buffer whatever programs its surfaces have, and goes with the last of them', async () => {
    const s = await drawn();
    const a = s.add(0, -10, 1);
    const b = s.add(0, -20, 2);
    b.material = s.surface.materialFor({ materials: 1, projection: 'axis' });
    s.pool.touch(b);
    s.picture();
    s.build();
    expect([s.draws().length, s.depths().length]).toEqual([2, 1]);
    s.picture();
    const { first, then } = s.picture();
    expect([first.sort(), then.sort()]).toEqual([[1, 2], [1, 2]]);
    s.pool.remove(a);
    s.pool.remove(b);
    s.pool.update(s.culler.view, null, null);
    expect(s.root.children.filter((o) => o.name.startsWith('voxel ground'))).toEqual([]);
    s.add(0, -10, 3);
    s.picture();
    expect(s.depths().length).toBe(1);
    s.pool.dispose();
    expect(s.root.children.filter((o) => o.name.startsWith('voxel ground'))).toEqual([]);
  });

  it('is placed by the steps the surface is, writes no colour, and lies behind it', () => {
    const { surface } = setup();
    const r = wgslRenderer();
    const m = new THREE.Mesh(surfaceWarmGeometry());
    m.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    const scene = litScene();
    scene.add(m);
    /** What the vertex stage works out, its values by what they are and not by their numbers. */
    const steps = (material: THREE.Material): string[] => {
      m.material = material;
      const vertex = wgslOf(r, scene, m).split('@fragment')[0]!;
      const body = vertex.slice(vertex.indexOf('// flow'));
      return body.split('\n').map((l) => l.trim()).filter((l) => l.endsWith(';')).map((l) => l.replace(/\b(render|object)\.nodeUniform\d+/g, '$1.value').replace(/\bnodeUniform\d+\b/g, 'rows').replace(/nodeConst\d+/g, 'const').replace(/varyings\./g, ''));
    };
    const depth = surface.groundDepth;
    const own = steps(surface.pooledFor(surface.material)!);
    const ahead = steps(depth);
    expect(ahead.length).toBeGreaterThan(5);
    expect(ahead.filter((l) => !own.includes(l))).toEqual([]);
    expect([depth.colorWrite, depth.depthWrite, depth.depthTest, depth.side]).toEqual([false, true, true, surface.material.side]);
    expect([depth.polygonOffset, depth.polygonOffsetFactor > 0, depth.polygonOffsetUnits > 0]).toEqual([true, true, true]);
  });
});

describe('ground that decals lie on, once its shared draw can wear them', () => {
  /** As {@link setup}, with the scene's decals; `build` has the marked draws' programs there, `refuse` has the device refuse them. */
  function marked() {
    const s = setup();
    const decals = new ProjectedDecals();
    attachProjectedDecals(s.scene, decals);
    const there = new Map<THREE.Object3D, THREE.Material>();
    attachDecalPrograms(s.scene, { shownWith: (o: THREE.Object3D) => there.get(o) ?? null } as unknown as DecalPrograms);
    const draws = (): Drawn[] => s.root.children.filter((o) => o.name === 'voxel ground marked') as Drawn[];
    return {
      ...s,
      marks: draws,
      mark: (k: number, z: number | null, layerMask = 0b01): void => decals.setBox(k, z === null ? undefined : { min: [-0.1, -0.1, z - 0.1], max: [0.1, 0.1, z + 0.1], layerMask }),
      build: (): void => draws().forEach((d) => there.set(d, new THREE.MeshBasicMaterial())),
      refuse: (): void => there.forEach((m) => markRefused(m)),
      /** The slots of the surfaces the marked draws draw for `c`, in order. */
      worn: (c: THREE.Camera): number[] =>
        draws().filter((d) => d.visible).flatMap((d) => {
          d.onBeforeRender(null as never, s.scene, c, d.geometry, d.material as THREE.Material, null as never);
          return d.geometry.indirectOffset.map((bytes) => s.surface.groundRows.table.array[d.geometry.indirect.array[bytes / 4 + 4]! * ROW_WORDS + 8]!);
        }),
    };
  }

  it('is one draw beside the plain one: nearest first for the view, all of it for another camera; a surface goes over as its decals come and go', () => {
    const s = marked();
    const [near, , far] = [s.add(0, -10, 1), s.add(0, -20, 2), s.add(0, -30, 3)];
    s.add(0, 60, 4);
    const alone = (): boolean[] => [near, far].map((m) => m.layers.isEnabled(0));
    s.mark(0, -10);
    s.mark(1, -30);
    s.mark(2, 60);
    s.frame();
    // Until its program is there they draw themselves, and it is drawn without any of them: so it is asked for.
    expect([s.slots(s.camera), s.worn(s.camera), alone(), s.marks().map((d) => d.visible)]).toEqual([[2], [], [true, true], [true]]);
    s.build();
    s.frame();
    expect([s.slots(s.camera), s.worn(s.camera), alone()]).toEqual([[2], [1, 3], [false, false]]);
    expect(s.worn(new THREE.OrthographicCamera()).sort()).toEqual([1, 3, 4]);
    expect(s.pool.stats()).toMatchObject({ draws: 2, surfaces: 4, inView: 3 });
    // One must be found whole: that comes first.
    s.own.add(near);
    s.frame();
    expect([s.slots(s.camera), s.worn(s.camera), alone()]).toEqual([[2], [3], [true, false]]);
    s.own.clear();
    s.mark(1, null);
    s.frame();
    expect([s.slots(s.camera), s.worn(s.camera), alone()]).toEqual([[2, 3], [1], [false, false]]);
    for (const k of [0, 2]) s.mark(k, null);
    s.frame();
    expect([s.slots(s.camera), s.worn(s.camera), s.marks().map((d) => d.visible)]).toEqual([[1, 2, 3], [], [false]]);
    s.pool.dispose();
    expect([s.draws().length, s.marks().length]).toEqual([0, 0]);
  });

  it('takes its place among the draws beside it by how near its surfaces are, so none is coloured under one that comes after', () => {
    const s = marked();
    s.add(0, -10, 1);
    s.add(0, -50, 2);
    s.add(0, -60, 3);
    s.mark(0, -10);
    s.frame();
    s.build();
    /** The draws as three puts those of one render order: the nearest centre of a sphere first. All lie ahead of the eye. */
    const inOrder = (): string[] => {
      s.frame();
      const placed = [...s.draws(), ...s.marks()].map((d) => ({ name: d.name, ahead: -d.geometry.boundingSphere!.center.clone().applyMatrix4(d.matrixWorld).applyMatrix4(s.camera.matrixWorldInverse).z }));
      for (const { ahead } of placed) expect(ahead).toBeGreaterThan(0);
      return placed.sort((a, b) => a.ahead - b.ahead).map((d) => d.name);
    };
    expect(inOrder()).toEqual(['voxel ground marked', 'voxel ground']);
    // Seen from the street's other end.
    s.camera.position.set(0, 0, -72);
    s.camera.rotation.y = Math.PI;
    expect(inOrder()).toEqual(['voxel ground', 'voxel ground marked']);
    // In a world that stands turned about and elsewhere, all the same.
    s.root.position.set(0, 0, 4);
    s.root.rotation.y = Math.PI;
    s.root.updateMatrixWorld(true);
    s.camera.position.set(0, 0, 4);
    s.mark(0, 14);
    s.pool.touch();
    expect(inOrder()).toEqual(['voxel ground marked', 'voxel ground']);
  });

  it('takes the decals of the surfaces\' layers, the plain draw none; what stands in for either is its own surfaces', () => {
    const s = marked();
    const [wall, beside] = [s.add(0, -10, 1), s.add(0, -20, 2)];
    applyObjectDecalLayers(s.root, 0b11);
    s.pool.decalLayersSet();
    s.mark(0, -10);
    s.frame();
    s.build();
    s.frame();
    const [plain] = s.draws();
    const [marks] = s.marks();
    expect([plain!, marks!].map((d) => [decalReaches(s.scene, d), objectDecalLayers(d)])).toEqual([[false, 0], [true, 0b11]]);
    const standIns = (d: THREE.Object3D): THREE.Mesh[] => [...(d.userData[STAND_INS_KEY] as () => Set<THREE.Mesh>)()];
    expect([standIns(plain!), standIns(marks!)]).toEqual([[beside], [wall]]);
    // In other layers than the decal's they are plain ground.
    applyObjectDecalLayers(s.root, 0b10);
    s.pool.decalLayersSet();
    s.frame();
    expect([decalReaches(s.scene, plain!), decalReaches(s.scene, marks!), s.slots(s.camera), s.worn(s.camera)]).toEqual([false, false, [1, 2], []]);
  });

  it('is drawn surface by surface again once the device refuses that program', () => {
    const s = marked();
    const wall = s.add(0, -10, 1);
    s.add(0, -20, 2);
    s.mark(0, -10);
    s.frame();
    s.build();
    s.frame();
    expect(wall.layers.isEnabled(0)).toBe(false);
    s.refuse();
    s.frame();
    expect([s.slots(s.camera), s.worn(s.camera), wall.layers.isEnabled(0)]).toEqual([[2], [], true]);
  });
});

describe('ground under decals that come, move and go', () => {
  /** A row of surfaces 10 m apart (each reaching 0.87 m from its middle) and the scene's real decals; `frame` returns how many surfaces were asked. */
  function ground(count: number) {
    const s = setup();
    const meshes = Array.from({ length: count }, (_, i) => s.add(i * 10, -10, i + 1));
    let decals = new ProjectedDecals();
    attachProjectedDecals(s.scene, decals);
    let asked = 0;
    const owns: OwnDraws = {
      any: () => drawsDecals(s.scene),
      of: (o) => ((asked += 1), decalReaches(s.scene, o) ? 'marks' : null),
      stamp: () => decalReachStamp(s.scene),
      changedSince: (stamp) => decalBoxesSince(s.scene, stamp),
    };
    /** The surfaces drawing alone; each must be just what the decals' own test says now, asked of every surface. */
    const alone = (): number[] => {
      const out = meshes.map((m, i) => (hiddenFromView(m, HIDDEN_BY_POOL) ? -1 : i)).filter((i) => i >= 0);
      expect(out).toEqual(meshes.map((m, i) => (decalReaches(s.scene, m) ? i : -1)).filter((i) => i >= 0));
      return out;
    };
    return {
      ...s,
      meshes,
      alone,
      decals: () => decals,
      attach: (d: ProjectedDecals) => attachProjectedDecals(s.scene, (decals = d)),
      frame: (): number => {
        asked = 0;
        s.camera.updateMatrixWorld();
        s.culler.update(s.camera);
        s.pool.update(s.culler.view, owns, null);
        return asked;
      },
    };
  }
  const box = (x: number, half = 1, layerMask = 255): DecalHitBox => ({ min: [x - half, -1, -11], max: [x + half, 1, -9], layerMask });

  it('asks only the surfaces a changed decal lay on or lies on now: added, moved, resized, put in other layers, removed', () => {
    const g = ground(40);
    g.decals().setBox(0, box(0));
    expect([g.frame(), g.alone()]).toEqual([40, [0]]);
    expect(g.frame()).toBe(0);
    g.decals().setBox(1, box(50));
    expect([g.frame(), g.alone()]).toEqual([1, [0, 5]]);
    g.decals().setBox(0, box(20));
    expect([g.frame(), g.alone()]).toEqual([2, [2, 5]]);
    g.decals().setBox(1, box(50, 12));
    expect([g.frame(), g.alone()]).toEqual([3, [2, 4, 5, 6]]);
    g.meshes[5]!.userData['__tlDecalLayers'] = 0b10;
    g.decals().setBox(1, box(50, 12, 0b01));
    expect([g.frame(), g.alone()]).toEqual([3, [2, 4, 6]]);
    g.decals().setBox(1, undefined);
    expect([g.frame(), g.alone()]).toEqual([3, [2]]);
    // The last one gone: nothing is asked, every surface is drawn with the others again.
    g.decals().setBox(0, undefined);
    expect([g.frame(), g.alone()]).toEqual([0, []]);
    g.decals().setBox(0, box(30));
    expect([g.frame(), g.alone()]).toEqual([40, [3]]);
  });

  it('a decal that crossed several surfaces between two frames leaves none of them behind', () => {
    const g = ground(12);
    g.decals().setBox(0, box(0));
    g.frame();
    for (const x of [10, 20, 30]) g.decals().setBox(0, box(x));
    expect([g.frame(), g.alone()]).toEqual([4, [3]]);
  });

  it('a surface meshed anew, or swapped for another level\'s, under a decal at rest draws alone from its first frame', () => {
    const g = ground(6);
    g.decals().setBox(0, box(20));
    g.frame();
    expect(g.alone()).toEqual([2]);
    g.pool.remove(g.meshes[2]!);
    g.meshes[2]!.parent!.removeFromParent();
    g.meshes[2] = g.add(20, -10, 9);
    g.frame();
    expect(g.alone()).toEqual([2]);
    // Two surfaces of a finer level stand where a coarse one stood.
    g.pool.remove(g.meshes[2]!);
    g.meshes.splice(2, 1, g.add(19.5, -10, 10), g.add(20.5, -10, 11));
    g.frame();
    expect(g.alone()).toEqual([2, 3]);
    // One moved away under it (a seam following its node, a re-base).
    g.meshes[3]!.parent!.position.x = 200;
    g.meshes[3]!.parent!.updateMatrixWorld(true);
    g.pool.touch();
    g.frame();
    expect(g.alone()).toEqual([2]);
  });

  it('asks every surface when the changes are not known: the boxes set at once, more changes than are kept, other decals attached', () => {
    const g = ground(8);
    g.decals().setBox(0, box(0));
    g.frame();
    g.decals().setBoxes([box(10), box(70)]);
    expect([g.frame(), g.alone()]).toEqual([8, [1, 7]]);
    for (let k = 0; k < 400; k += 1) g.decals().setBox(0, box((k % 5) * 10));
    expect([g.frame(), g.alone()]).toEqual([8, [4, 7]]);
    const other = new ProjectedDecals();
    other.setBoxes([box(30)]);
    g.attach(other);
    expect([g.frame(), g.alone()]).toEqual([8, [3]]);
  });

  it('through any run of changes every surface draws as if it had been asked every frame, most of them never asked', () => {
    const g = ground(60);
    let seed = 11;
    const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 6; i += 1) g.decals().setBox(i, box(rnd() * 600));
    g.frame();
    let asked = 0;
    for (let f = 0; f < 200; f += 1) {
      for (let n = Math.floor(rnd() * 4); n > 0; n -= 1) {
        const i = Math.floor(rnd() * 6);
        g.decals().setBox(i, rnd() < 0.15 ? undefined : box(rnd() * 600, 0.5 + rnd() * 8));
      }
      asked += g.frame();
      g.alone();
    }
    expect(asked).toBeLessThan((200 * 60) / 5);
  });
});

describe('pooled ground and occlusion culling', () => {
  it('is no occludee while the pool draws it, and one again once it draws on its own', () => {
    const s = setup();
    markOccludeeGroup(s.root);
    const a = s.add(0, -10, 1);
    const b = s.add(0, -20, 2);
    for (const m of [a, b]) markOccludee(m, 'blocks');
    const followed = (): THREE.Object3D[] => occludeeCandidates(s.scene.children, []).filter((o) => o !== s.root);
    expect(followed()).toEqual([a, b]);
    s.frame();
    expect(followed()).toEqual([]);
    s.own.add(a);
    s.frame();
    expect(followed()).toEqual([a]);
    // Hidden by its room as well as pooled, then by its room alone: followed, as any draw a room hides.
    s.own.clear();
    s.frame();
    s.pool.remove(b);
    hideFromView(b, HIDDEN_BY_ROOM, true);
    expect(followed()).toEqual([b]);
  });
});
