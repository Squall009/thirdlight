/**
 * A voxel world's large plants drawn: each species a stored copies set of
 * the stored scatter's path (rows of the culled-instance table on WebGPU),
 * made from the plant lists, never from scene objects; a copy at each
 * plant's foot with its own turn and size; a tile's rows replaced when its
 * list changes and no other set touched; only the plants within the world's
 * detail reach drawn, cut there by the stamped objects' own rule.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DressingSpecies, ScatterRule, ShippedPlant, VoxelCoverTable, VoxelWorldComponent } from '@thirdlight/project-model';

import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import type { CopyRowsSource } from './copy-rows';
import { COPY_ROW_KEY, type CopyRowDraw } from './copy-rows-draw';
import { COPY_ROW_FLOATS } from './copy-rows-rule';
import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import type { ImpostorStore } from './impostor';
import { gpuPassHides } from './gpu-pass-hides';
import { LodTuning } from './lod-switch';
import { createScatterHost } from './scatter-host';
import { StampedDrawCut, stampedDrawReach } from './stamped-draw-cut';
import { StoredScatter } from './stored-scatter';
import { CullView, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import { plantTileCopies, VoxelPlants, plantSpeciesRules } from './voxel-plants-draw';
import type { ModelInstance } from './visual';
import { eyeAt } from './view-eyes';

// A clock that stands still lets every update make all it can (the page's time per frame is a budget).
beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A tree 2 m along x, 4 m high, 1 m along z: its box tells its turn and its size. */
function template(): ModelInstance {
  const root = new THREE.Group();
  const g = new THREE.BoxGeometry(2, 4, 1);
  g.translate(0, 2, 0);
  root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
  return { glbRoot: root } as unknown as ModelInstance;
}

const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 2] };
const GRASS: DressingSpecies = { model: 'grass', class: 'cover', density: 4 };
const TABLE: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [GRASS, TREE] }], materials: [[3, 0]] };
const plant = (x: number, z: number, yaw = 0, scale = 1, species = 1): ShippedPlant => ({ dressing: 'woods', species, at: [x, 2, z], yaw, scale });

function host() {
  const listed = new Set<THREE.Object3D>();
  const t = template();
  /** How often draws came into the scene or left it. */
  let moves = 0;
  const place = (root: THREE.Object3D, shown: boolean): void => {
    moves += 1;
    if (shown) listed.add(root);
    else listed.delete(root);
  };
  const stored = new StoredScatter({ template: () => t, place, shapeChanged: () => undefined });
  const plants = new VoxelPlants(stored);
  plants.setTable(TABLE);
  return { stored, plants, listed, moves: () => moves };
}

/** The copies sets drawn, by the draw group's root they are under (its name ends in the group's key). */
function setsByGroup(stored: StoredScatter): Map<string, GpuCopySet> {
  const out = new Map<string, GpuCopySet>();
  for (const m of stored.meshes()) {
    let o: THREE.Object3D = m;
    while (o.parent !== null) o = o.parent;
    out.set(o.name, (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set);
  }
  return out;
}

/** The copies of a set that are there (the others are places nobody has: a copy of no size). */
const thereIn = (set: GpuCopySet): number[] => Array.from({ length: set.count }, (_, i) => i).filter((i) => set.copyTransform(i)![7]! > 0);

/** Each drawn copy's world box. */
function boxes(stored: StoredScatter): THREE.Box3[] {
  const out: THREE.Box3[] = [];
  for (const set of new Set(setsByGroup(stored).values())) for (const i of thereIn(set)) out.push(set.copyBox(i)!);
  return out;
}

describe('the large plants drawn as stored copies', () => {
  it('draws those in reach of any eye, and tells what reads them where each eye is', () => {
    const { plants } = host();
    plants.setWorld('w', [plant(10, 10), plant(30, 10), plant(1000, 10), plant(1020, 10), plant(2000, 10)]);
    const told: unknown[] = [];
    plants.watch((...of) => told.push(of));
    const update = (...x: number[]): number => {
      plants.update({ eyes: x.flatMap((v) => [v, 0, 10]), count: x.length }, () => 50);
      return plants.stats().drawn;
    };
    expect([update(20), update(1010), update(20, 1010), update(1010, 20), update(20, 1010, 2000)]).toEqual([2, 2, 4, 4, 5]);
    expect(told.at(-1)).toEqual(['w', [[20, 10], [1010, 10], [2000, 10]], 50]);
    // Nobody moved: nothing is worked out again.
    const before = told.length;
    expect([update(20, 1010, 2000.1), told.length]).toEqual([5, before]);
    expect([update(20, 1010, 2001), told.length]).toEqual([5, before + 1]);
  });

  it('makes every kind the world grows ready before one comes near, and keeps it when the last one leaves', () => {
    const { stored, plants, moves } = host();
    plants.setTable({ dressings: [{ dressingId: 'woods', species: [GRASS, TREE, { ...TREE, model: 'fir' }] }], materials: [[3, 0]] });
    plants.setWorld('w', [plant(5000, 10), plant(5100, 10), plant(9000, 10, 0, 1, 2)]);
    const made = (): Set<GpuCopySet> => new Set(stored.meshes().map((m) => (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set));
    const at = (x: number): { drawn: number; sets: number; there: number } => {
      plants.update(eyeAt(x, 0, 10), () => 50);
      for (let i = 0; i < 3; i += 1) stored.update();
      return { drawn: plants.stats().drawn, sets: made().size, there: [...made()].reduce((n, set) => n + thereIn(set).length, 0) };
    };
    // Nobody is near a plant: a set of each kind is there with nothing to be seen in it.
    expect(at(0)).toEqual({ drawn: 0, sets: 2, there: 0 });
    const [sets, came] = [made(), moves()];
    // Coming near one and leaving it again writes into the set there is.
    expect(at(5000)).toEqual({ drawn: 1, sets: 2, there: 1 });
    expect(at(0)).toEqual({ drawn: 0, sets: 2, there: 0 });
    expect(made()).toEqual(sets);
    expect(moves()).toBe(came);
  });

  it('draws nothing of a kind kept ready, before its programs are built ahead and after', () => {
    const t = lodTree();
    const warmed: { wanted(): boolean; hold(): void; release(): void }[] = [];
    const stored = new StoredScatter({ template: () => t.template, place: () => undefined, shapeChanged: () => undefined, warm: (d) => void warmed.push(d as (typeof warmed)[number]) });
    const plants = new VoxelPlants(stored);
    plants.setTable(TABLE);
    plants.setWorld('w', [plant(5000, 100)]);
    const see = (x: number): boolean[] => {
      plants.update(eyeAt(x, 20, 100), () => 1000);
      stored.update();
      const [set] = setsByRule(stored).values();
      levelsSeen(set!);
      return set!.meshes.map((m) => m.visible);
    };
    expect(see(150)).toEqual([false, false, false]);
    const [warm] = warmed;
    expect(warm!.wanted()).toBe(true);
    warm!.hold();
    warm!.release();
    expect(see(150)).toEqual([false, false, false]);
    // A plant in view is drawn from the same set.
    plants.setWorld('w', [plant(5000, 100), plant(400, 100)]);
    expect(see(150)).toContain(true);
  });

  it("makes a tile's rows from its list: one copy a plant of a large species, at its foot, turned and sized as it is", () => {
    const { stored, plants } = host();
    const list = [plant(10, 10, 0, 1), plant(30, 12, 90, 0.5), plant(50, 14, 45, 1.5), plant(70, 16, 30, 2), plant(90, 18, 0, 1, 0), { ...plant(110, 20), dressing: 'gone' }];
    plants.setWorld('w', list);
    plants.update(eyeAt(50, 0, 15), () => 1000);
    stored.update();
    // The cover species and the plant of a dressing the table lacks draw nothing: four rows, one set.
    expect(stored.diagnostics()).toMatchObject({ sources: 1, sets: 1, copies: 4 });
    expect(plants.stats()).toMatchObject({ worlds: 1, plants: 6, drawn: 6, tilesSent: 1 });
    const drawn = boxes(stored);
    expect(drawn.length).toBe(4);
    for (const p of list.slice(0, 4)) {
      const b = drawn.find((x) => Math.abs((x.min.x + x.max.x) / 2 - p.at[0]) < 1e-4 && Math.abs((x.min.z + x.max.z) / 2 - p.at[2]) < 1e-4)!;
      expect(b, `plant at ${p.at.join(',')}`).toBeDefined();
      const s = p.scale;
      const r = (p.yaw * Math.PI) / 180;
      // Its foot on its surface, 4 m tall at its size; its footprint the 2 × 1 m turned by its yaw, at its size.
      expect(b.min.y).toBeCloseTo(p.at[1], 4);
      expect(b.max.y - b.min.y).toBeCloseTo(4 * s, 4);
      expect(b.max.x - b.min.x).toBeCloseTo(s * (2 * Math.abs(Math.cos(r)) + Math.abs(Math.sin(r))), 4);
      expect(b.max.z - b.min.z).toBeCloseTo(s * (2 * Math.abs(Math.sin(r)) + Math.abs(Math.cos(r))), 4);
    }
    // The rows themselves: ten floats a copy, place, a turn about up, the size on every axis; its address its place in the list.
    const cell = plantTileCopies(list, null, plantSpeciesRules(TABLE));
    const rows = cell.get('woods~1')!;
    expect(rows.copies.length).toBe(40);
    expect(Array.from(rows.cells.filter((_, i) => i % 2 === 0))).toEqual([0, 1, 2, 3]);
    expect(Array.from(rows.copies.subarray(10, 20)).map((v) => Math.round(v * 1e4) / 1e4)).toEqual([30, 2, 12, 0, Math.round(Math.SQRT1_2 * 1e4) / 1e4, 0, Math.round(Math.SQRT1_2 * 1e4) / 1e4, 0.5, 0.5, 0.5]);
  });

  it("changes a tile's rows where they are when its list changes: no set is made again, and none leaves the scene", () => {
    const { stored, plants, moves } = host();
    // Two tiles far apart: a world's plants are drawn round whoever sees them, a species in one set.
    plants.setWorld('w', [plant(10, 10), plant(20, 10), plant(2058, 10), plant(2070, 12)]);
    const all = (): number => 1e5;
    const seen = (): number[] => boxes(stored).map((b) => Math.round((b.min.x + b.max.x) / 2)).sort((a, b) => a - b);
    const update = (): boolean => {
      plants.update(eyeAt(1000, 0, 10), all);
      return stored.update();
    };
    update();
    const [set, ...others] = new Set(setsByGroup(stored).values());
    expect(others).toEqual([]);
    expect(seen()).toEqual([10, 20, 2058, 2070]);
    const sent = plants.stats().tilesSent;
    expect(moves()).toBe(1);
    // The same list again: nothing handed over, nothing made.
    plants.setTiles('w', [{ tile: [0, 0], plants: [plant(10, 10), plant(20, 10)] }]);
    expect(update()).toBe(false);
    expect(plants.stats().tilesSent).toBe(sent);
    // Tile (0, 0)'s list changed (a plant moved, one added), then it is emptied.
    plants.setTiles('w', [{ tile: [0, 0], plants: [plant(12, 10), plant(20, 10), plant(40, 30)] }]);
    expect(update()).toBe(false);
    expect(plants.stats().tilesSent).toBe(sent + 1);
    expect(seen()).toEqual([12, 20, 40, 2058, 2070]);
    plants.setTiles('w', [{ tile: [0, 0], plants: [] }]);
    expect(update()).toBe(false);
    expect(seen()).toEqual([2058, 2070]);
    expect(stored.diagnostics().copies).toBe(2);
    // One set drew them all, and it came into the scene once.
    expect(new Set(setsByGroup(stored).values())).toEqual(new Set([set]));
    expect(moves()).toBe(1);
  });

  it('draws only the plants within the world\'s detail reach, by the stamped objects\' reach and cut, counted against distance', () => {
    const { stored, plants } = host();
    // The reach as the stamped objects' draw cut gives it for the world's object in a scene.
    const cut = new StampedDrawCut();
    const world: VoxelWorldComponent = { world: 'w' } as VoxelWorldComponent;
    cut.realized({ id: 'world', components: { voxelWorld: world } }, 'scene');
    const reach = cut.reachOf('w', null)!;
    expect(reach).toBe(stampedDrawReach(world, null));
    expect(reach).toBeGreaterThan(10);
    // Forty plants along x, 5 m apart, across two tiles.
    const line = Array.from({ length: 40 }, (_, i) => plant(200 + 5 * i, 100, i * 9, 1));
    plants.setWorld('w', line);
    for (const camX of [150, 200, 260, 320, 600]) {
      plants.update(eyeAt(camX, 0, 100), (w) => cut.reachOf(w, null));
      stored.update();
      const want = line.filter((p) => Math.abs(p.at[0] - camX) <= reach).length;
      expect(plants.stats(), `camera at ${camX}`).toMatchObject({ drawn: want, cut: 40 - want });
      expect(stored.diagnostics().copies, `camera at ${camX}`).toBe(want);
      for (const b of boxes(stored)) expect(Math.abs((b.min.x + b.max.x) / 2 - camX)).toBeLessThanOrEqual(reach);
    }
    // No scene draws the world: none drawn.
    cut.released('world');
    plants.update(eyeAt(260, 0, 100), (w) => cut.reachOf(w, null));
    stored.update();
    expect(plants.stats()).toMatchObject({ drawn: 0, cut: 40 });
    expect(stored.diagnostics().copies).toBe(0);
  });
});

/** A tree of three levels switching at 100 and 200 level units (a box a level, each smaller), and its levels' geometries. */
function lodTree(): { template: ModelInstance; levels: THREE.BufferGeometry[] } {
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  const levels = [1, 0.8, 0.6].map((k) => new THREE.BoxGeometry(2 * k, 4 * k, k).translate(0, 2 * k, 0));
  levels.forEach((g, i) => lod.addLevel(new THREE.Mesh(g, new THREE.MeshBasicMaterial()), [0, 100, 200][i]));
  root.add(lod);
  return { template: { glbRoot: root } as unknown as ModelInstance, levels };
}

/** The drawn sets by the rule they draw (a set is named after its source and rule). */
function setsByRule(stored: StoredScatter): Map<string, GpuCopySet> {
  const out = new Map<string, GpuCopySet>();
  for (const m of stored.meshes()) {
    const set = (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set;
    out.set(set.name.slice(set.name.lastIndexOf(':') + 1), set);
  }
  return out;
}

/** The levels a set's copies draw at, seen from (150, 20, 100) looking along +x (what the view culler does each frame first). */
function levelsSeen(set: GpuCopySet): number[] {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
  cam.position.set(150, 20, 100);
  cam.lookAt(400, 0, 100);
  cam.updateMatrixWorld();
  const v = new CullView();
  v.set(cam);
  set.group.updateMatrixWorld(true);
  for (const g of new Set(set.meshes.map((m) => (m.userData[VIEW_CULL_KEY] as ViewCullable).group!))) g.cull(v);
  return set.stats().byLevel;
}

describe('the large plants drawn where the levels drawn leave their cells open', () => {
  it('draws a plant on a chunk drawn below the prop cells level out to the band\'s end, none where its cells draw, and again when the mask changes', () => {
    const { stored, plants } = host();
    const cut = new StampedDrawCut();
    const world: VoxelWorldComponent = { world: 'w' } as VoxelWorldComponent;
    cut.realized({ id: 'world', components: { voxelWorld: world } }, 'scene');
    const reach = cut.reachOf('w', null)!;
    // Forty plants along x, 5 m apart from the camera's x on.
    const line = Array.from({ length: 40 }, (_, i) => plant(200 + 5 * i, 100, 0, 1));
    plants.setWorld('w', line);
    // The mask: level 0 to 80 m, level 1 to 120 m, level 2 to 160 m, none past it (the far field's).
    let version = 1;
    let edges = [80, 120, 160];
    const levels = { at: (_w: string, x: number) => { const d = x - 200; const l = edges.findIndex((e) => d < e); return l < 0 ? null : l; }, version: () => version };
    const mask = (pcl: number) => ({ levels, draw: () => ({ propCellsLevel: pcl, bandEndM: 1000, detailM: 45.25, pixelsPerRadian: 687.5, farErrorPixels: 8, fadeBandShare: 0.1, fadeS: 0.25 }) });
    const drawnAt = (): number[] => line.map((p, i) => [p, i] as const).filter(([p]) => boxes(stored).some((b) => Math.abs((b.min.x + b.max.x) / 2 - p.at[0]) < 0.5)).map(([, i]) => i);
    plants.update(eyeAt(200, 0, 100), (w) => cut.reachOf(w, null), mask(3));
    stored.update();
    // Levels 0, 1 and 2 leave the cells open: every plant to 160 m (past the 45 m reach), none on the far field's.
    expect(plants.stats()).toMatchObject({ drawn: 32, cut: 8 });
    expect(drawnAt()).toEqual(Array.from({ length: 32 }, (_, i) => i));
    expect(reach).toBeLessThan(80);
    // The mask moves (level 0 held back: the mesh rings from the camera): the plants follow it, though the camera did not.
    edges = [0, 120, 160];
    version++;
    plants.update(eyeAt(200, 0, 100), (w) => cut.reachOf(w, null), mask(2));
    stored.update();
    // Prop cells drawn from level 2: plants only on level-1 chunks (to 120 m).
    expect(plants.stats()).toMatchObject({ drawn: 24, cut: 16 });
    // No mask for the world (not drawn here): the detail reach round the camera, as before.
    plants.update(eyeAt(200, 0, 100), (w) => cut.reachOf(w, null), { levels: { at: () => undefined, version: () => undefined }, draw: () => null });
    stored.update();
    expect(plants.stats().drawn).toBe(line.filter((p) => p.at[0] - 200 <= reach).length);
  });
});

describe('the large plants as their own GPU pass', () => {
  const world: VoxelWorldComponent = { world: 'w' } as VoxelWorldComponent;
  const line = Array.from({ length: 40 }, (_, i) => plant(200 + 5 * i, 100, i * 9, 1));

  it('the plants register as their own GPU pass: hidden, none of their copies is drawn; shown, the same sets are back', () => {
    const listed = new Set<THREE.Object3D>();
    const { template } = lodTree();
    const host = createScatterHost({ template: () => template, dress: () => null, place: (root, shown) => void (shown ? listed.add(root) : listed.delete(root)), shapeChanged: () => undefined, tuning: new LodTuning(), changed: () => undefined, drawn: true, impostorBudgetBytes: () => 0 });
    try {
      const named = (): string[] => gpuPassHides.present().plants ?? [];
      expect(named()).toEqual([]);
      host.plants.setTable(TABLE);
      host.plants.setWorld('w', line);
      const cut = new StampedDrawCut();
      cut.realized({ id: 'world', components: { voxelWorld: world } }, 'scene');
      const update = (): void => {
        host.plants.update(eyeAt(150, 0, 100), (w) => cut.reachOf(w, null));
        host.stored.update();
      };
      update();
      expect(named()).toEqual(['large plants (stored copies)']);
      const shown = [...listed];
      expect(shown.length).toBe(1);
      const meshes = host.stored.meshes();
      expect(meshes.length).toBeGreaterThan(0);
      gpuPassHides.set(['plants']);
      expect(listed.size).toBe(0);
      // A tile made while hidden stays hidden.
      host.plants.setWorld('w', [...line, plant(205, 104)]);
      update();
      expect(listed.size).toBe(0);
      gpuPassHides.set([]);
      expect([...listed]).toEqual(shown);
      expect(host.stored.diagnostics().copies).toBe(host.plants.stats().drawn);
    } finally {
      gpuPassHides.showAll();
      host.dispose();
    }
    // Gone with the host.
    expect(gpuPassHides.present().plants).toBeUndefined();
  });
});

describe('a large species\' drawing fields on the copies\' rows', () => {
  /** The scene's culled-instance table as a set's rows see it: what it took. */
  function tableScene(): { scene: THREE.Scene; taken: CopyRowsSource[] } {
    const taken: CopyRowsSource[] = [];
    const scene = new THREE.Scene();
    scene.userData[INSTANCE_CULLER_KEY] = { adoptCopies: (src: CopyRowsSource) => (taken.push(src), true), forgetCopies: () => undefined, copySets: { rowOf: () => ({}) }, copyBuffers: () => ({}), drawCopies: () => undefined };
    return { scene, taken };
  }

  /** The rows of a set that draw something (the others are places nobody has). */
  function rowsThere(src: CopyRowsSource): number {
    const m = new Float32Array(src.count * COPY_ROW_FLOATS);
    src.writeCopies(m, 0);
    return Array.from({ length: src.count }, (_, i) => m[i * COPY_ROW_FLOATS + 12]!).filter((s) => s > 0).length;
  }

  /** The woods with `tree` as its large species, three plants drawn, the draws offered the table's scene. */
  function drawn(tree: DressingSpecies): { taken: CopyRowsSource[]; meshes: THREE.Mesh[]; rules: ScatterRule[]; impostorsAsked: string[] } {
    const t = template();
    const listed = new Set<THREE.Object3D>();
    const impostorsAsked: string[] = [];
    // The impostor store asked for the model's impostor (not baked yet: its far copies draw meshes meanwhile).
    const impostors: Pick<ImpostorStore, 'get' | 'update' | 'hold'> = { get: (assetId) => (impostorsAsked.push(assetId), null), update: () => false, hold: () => () => undefined };
    const stored = new StoredScatter({ template: () => t, place: (root, shown) => void (shown ? listed.add(root) : listed.delete(root)), shapeChanged: () => undefined, impostors });
    const plants = new VoxelPlants(stored);
    const table: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [GRASS, tree] }], materials: [[3, 0]] };
    plants.setTable(table);
    plants.setWorld('w', [plant(10, 10), plant(30, 12), plant(50, 14)]);
    plants.update(eyeAt(30, 0, 12), () => 1000);
    stored.update();
    const { scene, taken } = tableScene();
    const meshes: THREE.Mesh[] = [];
    for (const r of listed) r.traverse((o) => void ((o as THREE.Mesh).isMesh === true && meshes.push(o as THREE.Mesh)));
    // A set's first draw offers the scene it draws in: its table takes it.
    for (const m of meshes) (m.onBeforeRender as unknown as (r: unknown, s: THREE.Scene, c: THREE.Camera) => void)(null, scene, new THREE.PerspectiveCamera());
    return { taken, meshes, rules: [...plantSpeciesRules(table).values()], impostorsAsked };
  }

  it('a species that casts near the camera makes near-shadow rows within its distance; one that does not makes none', () => {
    const casts = drawn({ ...TREE, castShadow: true, shadowDistance: 40 });
    expect(casts.rules[0]).toMatchObject({ castShadow: true, shadowDistance: 40 });
    expect(casts.taken.length).toBe(1);
    expect(rowsThere(casts.taken[0]!)).toBe(3);
    expect(casts.taken[0]!.meshes.filter((m) => m.near).length).toBe(1);
    expect(casts.taken[0]!.nearReach).toBe(40);
    // Only its near-shadow draws cast; the model's own draws do not, so the static shadow map holds none of it.
    expect(casts.meshes.filter((m) => m.castShadow).length).toBe(1);
    const none = drawn(TREE);
    expect(none.rules[0]!.castShadow).toBeUndefined();
    expect(none.taken.length).toBe(1);
    expect(rowsThere(none.taken[0]!)).toBe(3);
    expect(none.taken[0]!.meshes.filter((m) => m.near).length).toBe(0);
    expect(none.taken[0]!.nearReach).toBeNull();
    expect(none.meshes.filter((m) => m.castShadow).length).toBe(0);
  });

  it('a blob shadow is a second set of rows, a disc a plant; its bend reaches each row draw; its impostor size the rule', () => {
    const d = drawn({ ...TREE, blobShadow: 1.5, bendAway: 0.25, impostorSize: 0.02 });
    expect(d.rules[0]).toMatchObject({ blobShadow: 1.5, bendAway: 0.25, impostorSize: 0.02 });
    expect(d.impostorsAsked).toEqual(['tree']);
    expect(d.taken.map(rowsThere)).toEqual([3, 3]);
    const bends = d.meshes.flatMap((m) => (m.userData[COPY_ROW_KEY] as CopyRowDraw | undefined)?.bend ?? []);
    expect(bends).toContain(0.25);
    // Absent: one set, the path's default bend.
    const plain = drawn(TREE);
    expect(plain.taken.length).toBe(1);
    expect(plain.meshes.map((m) => (m.userData[COPY_ROW_KEY] as CopyRowDraw).bend)).toEqual([1]);
    expect(plain.rules[0]!.impostorSize).toBeUndefined();
    expect(plain.impostorsAsked).toEqual([]);
  });
});
