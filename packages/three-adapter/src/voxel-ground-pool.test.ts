/**
 * Near voxel surfaces drawn as one: what the pool's draws hold for the view and for another camera, what each
 * surface's row says, and when a surface draws on its own again.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';

import { firstDrawStage } from './first-draw-fixture';
import { attachFirstDraws, FirstDraws } from './first-draws';
import { markOccludee, markOccludeeGroup, occludeeCandidates } from './occludees';
import { markRefused } from './node-builds';
import { attachProjectedDecals, decalBoxesSince, decalReaches, decalReachStamp, drawsDecals, ProjectedDecals, type DecalHitBox } from './projected-decals';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { ViewCuller } from './view-cull';
import { HIDDEN_BY_POOL, HIDDEN_BY_ROOM, hiddenFromView, hideFromView, hideInViews, seesAsView } from './view-hidden';
import { groundPoolsOf, VoxelGroundPool, type OwnDraws } from './voxel-ground-pool';
import { voxelStandInLook } from './voxel-chunk-view';
import { createVoxelSurface, VOXEL_CREASE_ATTRIBUTE, VOXEL_SURFACE_KEY } from './voxel-surface';

/** A row's words (`voxel-ground-rows.ts`): two slope phases, cell and grid phase, the slot at 8, the place at 12. */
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
  const own = new Set<THREE.Object3D>();
  const owns: OwnDraws = { any: () => own.size > 0, of: (o) => own.has(o), stamp: () => null, changedSince: () => null };
  /** A chunk's surface at (x, 0, z), in a group that holds its place. */
  const add = (x: number, z: number, slot: number): THREE.Mesh => {
    const g = new THREE.BoxGeometry();
    g.deleteAttribute('uv');
    const m = new THREE.Mesh(g, surface.material);
    m.userData[VOXEL_SURFACE_KEY] = { ...surface.objectValues(), slot: new THREE.Vector4(slot, 0, 0, 0) };
    const at = new THREE.Group();
    at.position.set(x, 0, z);
    at.add(m);
    root.add(at);
    at.updateMatrixWorld(true);
    pool.add(m);
    return m;
  };
  const frame = (): void => {
    camera.updateMatrixWorld();
    culler.update(camera);
    pool.update(culler.view, owns);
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
      s.pool.update(s.culler.view, own);
    };
    frame();
    expect([s.slots(s.camera), s.slots(other), s.slots(new THREE.OrthographicCamera()).length]).toEqual([[1, 2], [2, 1, 3], 3]);
    const lone = s.root.children[1]!.children[0]!;
    frame({ any: () => true, of: (o, c) => o === lone && c === other, stamp: () => null, changedSince: () => null });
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
      s.pool.update(s.culler.view, null);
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

  it('pools nothing before its programs are built, nor a relief surface ever', () => {
    const s = setup();
    s.pool.ready = false;
    const a = s.add(0, -10, 1);
    s.frame();
    expect([s.draws().length, a.layers.isEnabled(0)]).toEqual([0, true]);
    s.pool.ready = true;
    const relief = s.add(0, -12, 2);
    relief.geometry.setAttribute(VOXEL_CREASE_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(24), 1));
    s.frame();
    expect(s.slots(s.camera)).toEqual([1]);
    expect(relief.layers.isEnabled(0)).toBe(true);
  });

  it('asks again whether a surface draws itself only when the answer may have changed, or the surfaces did', () => {
    const s = setup();
    const a = s.add(0, -10, 1);
    s.add(0, -20, 2);
    let stamp: number | null = 1;
    let asked = 0;
    const own = new Set<THREE.Object3D>();
    const owns: OwnDraws = { any: () => true, of: (o) => ((asked += 1), own.has(o)), stamp: () => stamp, changedSince: () => null };
    const frame = (): number => {
      asked = 0;
      s.camera.updateMatrixWorld();
      s.culler.update(s.camera);
      s.pool.update(s.culler.view, owns);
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
      of: (o) => ((asked += 1), decalReaches(s.scene, o)),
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
        s.pool.update(s.culler.view, owns);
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
