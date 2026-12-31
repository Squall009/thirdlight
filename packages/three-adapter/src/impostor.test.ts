/**
 * Plants' impostors as the page makes them: a bake waits for the model's
 * materials' textures (drawn before they arrive, the atlas kept the
 * materials' colour without them, white), is spread over frames by the frame
 * arbiter's slice, is held to the tier's memory budget (a model past it
 * keeps its last level, a Problems line says why), and a species asking for
 * one lists its far copies in the impostor's level once it is baked.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CPU_SCALAR_OPS, FRAME_SLICE_DEFAULTS, frameSliceMs, residentBytes } from '@thirdlight/shared';
import { memoryBudgetBytes, type DressingSpecies, type ShippedPlant, type VoxelCoverTable } from '@thirdlight/project-model';

import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import type { CopyRowsSource } from './copy-rows';
import { COPY_ROW_FLOATS, copySphereCentre } from './copy-rows-rule';
import { IMPOSTOR_FRAMES, IMPOSTOR_FRAME_PIXELS, ImpostorBake, ImpostorStore, hemiOctDecode, hemiOctEncode, impostorAtlasBytes, impostorAtlasUv, impostorFrameBasis, type ImpostorRenderer } from './impostor';
import { TAN_HALF_REFERENCE } from './instance-lod';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { StoredScatter } from './stored-scatter';
import { CullView, SphereSide, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import { VoxelPlants } from './voxel-plants-draw';
import type { ModelInstance } from './visual';
import { eyeAt } from './view-eyes';

const VIEWS = IMPOSTOR_FRAMES * IMPOSTOR_FRAMES;

/** A page renderer as far as a bake uses it: each view drawn costs `costMs` on `clock`; what each draw bound is kept. */
function fakeRenderer(clock: { t: number }, costMs: number) {
  const seen = { renders: 0, clears: 0, mipsMade: [] as boolean[], maps: [] as Array<Array<THREE.Texture | null>> };
  let target: THREE.RenderTarget | null = null;
  let mrt: unknown = null;
  const renderer = {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
    getMRT: () => mrt,
    setMRT: (m: unknown) => void (mrt = m),
    setClearColor: () => undefined,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 1,
    clear: () => void (seen.clears += 1),
    render: (scene: THREE.Scene) => {
      seen.renders += 1;
      clock.t += costMs;
      seen.mipsMade.push(target!.textures.every((x) => x.mipmapsAutoUpdate));
      const maps: Array<THREE.Texture | null> = [];
      scene.traverse((o) => void ((o as THREE.Mesh).isMesh === true && maps.push(((o as THREE.Mesh).material as THREE.MeshStandardMaterial).map ?? null)));
      seen.maps.push(maps);
    },
  };
  return { renderer: renderer as unknown as ImpostorRenderer, seen };
}

/** A tree of a trunk wearing `bark` and a crown wearing `leaves` (the Basic Kit's tree's material names). */
function tree(): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.3, 3).translate(0, 1.5, 0), Object.assign(new THREE.MeshStandardMaterial(), { name: 'bark' })));
  root.add(new THREE.Mesh(new THREE.SphereGeometry(1.5).translate(0, 4, 0), Object.assign(new THREE.MeshStandardMaterial(), { name: 'leaves' })));
  return { glbRoot: root } as unknown as ModelInstance;
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('an impostor bake spread over frames by the frame arbiter', () => {
  it('has a slice of its own on the page, and draws each frame only the views that fit in it (at least one)', () => {
    expect(FRAME_SLICE_DEFAULTS.impostorBake).toEqual({ category: 'props', thread: 'page', ms: 2 });
    for (const [cost, perFrame] of [[0.5, 4], [0.3, 7], [5, 1]] as const) {
      const clock = { t: 0 };
      const { renderer, seen } = fakeRenderer(clock, cost);
      const t = tree();
      const store = new ImpostorStore({ renderer: () => renderer, template: () => t, budgetBytes: () => memoryBudgetBytes({}, 'impostors'), now: () => clock.t });
      let ready = 0;
      const onReady = (): void => void (ready += 1);
      try {
        expect(store.get('tree', undefined, onReady)).toBeNull();
        const views: number[] = [];
        while (store.get('tree', undefined, onReady) === null && views.length < VIEWS + 1) {
          const before = seen.renders;
          const t0 = clock.t;
          expect(store.update()).toBe(true);
          views.push(seen.renders - before);
          // A frame's step stops once the slice is used: the views it drew took at most the slice and one view more.
          expect(clock.t - t0).toBeLessThan(frameSliceMs('impostorBake') + cost);
        }
        // Every view drawn once, a frame at a time: the frame's share at the view's cost, the last frame what is left.
        expect(seen.renders).toBe(VIEWS);
        expect(views.slice(0, -1).every((n) => n === perFrame)).toBe(true);
        expect(views.length).toBe(Math.ceil(VIEWS / perFrame));
        // The target cleared once, at the start; its mips made with the last view only (not again for each).
        expect(seen.clears).toBe(1);
        expect(seen.mipsMade.filter((x) => x)).toEqual([true]);
        expect(seen.mipsMade[VIEWS - 1]).toBe(true);
        // The plant's sets waited on their model level and were told once, when the quad was there.
        expect(ready).toBe(1);
        expect(store.diagnostics()).toMatchObject({ baked: 1, waiting: 0, steps: { tree: views.length } });
        // Nothing more to draw.
        expect(store.update()).toBe(false);
      } finally {
        store.dispose();
      }
    }
  });
});

describe('an impostor bake waits for its materials\' textures (white impostors without them)', () => {
  /** The Basic Kit's own bark and leaves (a standard and a foliage material, white times their colour map). */
  const PACK = JSON.parse(Object.values(import.meta.glob('../../../packs/basic-kit/pack.json', { eager: true, query: '?raw', import: 'default' }))[0] as string) as { commands: Array<{ op: string; args: Record<string, unknown> }> };
  const DEFS = PACK.commands.filter((c) => c.op === 'setMaterial').map((c) => c.args['material'] as MaterialDefLike).filter((d) => d.materialId === 'basic-bark' || d.materialId === 'basic-leaves');

  function page(waits: boolean) {
    let arrive: () => void = () => undefined;
    const gate = new Promise<void>((r) => (arrive = r));
    const albedo = new THREE.Texture();
    albedo.name = 'albedo';
    const library = createMaterialLibrary({ loadTexture: async () => (await gate, albedo) });
    library.setMaterials(DEFS);
    const clock = { t: 0 };
    const { renderer, seen } = fakeRenderer(clock, 0.1);
    const t = tree();
    const store = new ImpostorStore({
      renderer: () => renderer, template: () => t, budgetBytes: () => memoryBudgetBytes({}, 'impostors'), now: () => clock.t,
      dress: (root) => library.apply(root, { bark: 'basic-bark', leaves: 'basic-leaves' }),
      ...(waits ? { arriving: (root: THREE.Object3D) => library.texturesArriving!(root) } : {}),
    });
    return { library, store, seen, arrive, bakeAll: () => { for (let k = 0; k < VIEWS && store.update(); k++); } };
  }

  it('draws nothing while the colour maps are on their way, then every view with them bound', async () => {
    const p = page(true);
    try {
      p.store.get('tree', undefined, () => undefined);
      for (let k = 0; k < 5; k++) expect(p.store.update()).toBe(false);
      expect(p.seen.renders).toBe(0);
      expect(p.store.diagnostics()).toMatchObject({ baked: 0, waiting: 1, texturesWaited: 5 });
      p.arrive();
      await settle();
      p.bakeAll();
      expect(p.seen.renders).toBe(VIEWS);
      // Both meshes in every view wear the kit's materials with their colour map: the atlas's albedo is the map's colour.
      expect(p.seen.maps.every((m) => m.length === 2 && m.every((x) => x !== null && x.name === 'albedo'))).toBe(true);
      expect(p.store.diagnostics()).toMatchObject({ baked: 1 });
    } finally {
      p.store.dispose();
      p.library.dispose();
    }
  });

  it('without the wait (as the page baked before), the views are drawn at once with a white texel in place of the colour map', async () => {
    const p = page(false);
    try {
      p.store.get('tree', undefined, () => undefined);
      p.bakeAll();
      expect(p.seen.renders).toBe(VIEWS);
      expect(p.seen.maps.every((m) => m.length === 2 && m.every((x) => (x as { isDataTexture?: boolean } | null)?.isDataTexture === true))).toBe(true);
      p.arrive();
      await settle();
    } finally {
      p.store.dispose();
      p.library.dispose();
    }
  });
});

describe('impostors after the graphics device was lost', () => {
  it('draws every atlas again on the next renderer, into the target the sets\' quads read; the sets are not made again, and it needs no more room', () => {
    const clock = { t: 0 };
    const [first, second] = [fakeRenderer(clock, 0.1), fakeRenderer(clock, 0.1)];
    let now: ImpostorRenderer | null = first.renderer;
    const t = tree();
    const problems: string[] = [];
    // Room for two atlases and no more.
    const store = new ImpostorStore({ renderer: () => now, template: () => t, budgetBytes: () => 2 * impostorAtlasBytes(), now: () => clock.t, onProblem: (c) => void problems.push(c) });
    const bakeAll = (): void => { for (let k = 0; k < 3 * VIEWS && store.update(); k++); };
    try {
      const ready = { a: 0, b: 0 };
      store.get('a', undefined, () => (ready.a += 1));
      bakeAll();
      const quad = store.get('a', undefined, () => (ready.a += 1))!;
      store.hold(quad);
      const worn = quad.material;
      expect(first.seen.renders).toBe(VIEWS);
      // The second model's bake is under way when the device goes.
      store.get('b', undefined, () => (ready.b += 1));
      store.update();
      expect(store.diagnostics()).toMatchObject({ baked: 1, waiting: 1 });
      now = null;
      expect(store.update()).toBe(false);
      now = second.renderer;
      bakeAll();
      // Both from their first view, on the renderer that draws now; the mips made once each.
      expect(second.seen.renders).toBe(2 * VIEWS);
      expect(second.seen.clears).toBe(2);
      expect(second.seen.mipsMade.filter(Boolean)).toHaveLength(2);
      expect(store.diagnostics()).toMatchObject({ baked: 2, waiting: 0, overBudget: 0, bytes: 2 * impostorAtlasBytes(), held: 1 });
      expect(problems).toEqual([]);
      // The same quad and material, its set not told to make itself again; the second model's waiter told as ever.
      expect(store.get('a', undefined, () => undefined)).toBe(quad);
      expect(quad.material).toBe(worn);
      expect(ready).toEqual({ a: 1, b: 1 });
    } finally {
      store.dispose();
    }
  });
});

describe('the impostors\' atlases held to the tier\'s memory budget', () => {
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('bakes models while their atlases fit, refuses the next with a Problems line and reports the bytes held', () => {
    const clock = { t: 0 };
    const { renderer } = fakeRenderer(clock, 0.1);
    const t = tree();
    const problems: Array<[string, string]> = [];
    const before = residentBytes.read()['impostors'] ?? 0;
    const store = new ImpostorStore({ renderer: () => renderer, template: () => t, budgetBytes: () => Math.floor(impostorAtlasBytes() * 1.5), now: () => clock.t, onProblem: (c, m) => void problems.push([c, m]) });
    try {
      let bReady = 0;
      store.get('a', undefined, () => undefined);
      store.get('b', undefined, () => (bReady += 1));
      for (let k = 0; k < 2 * VIEWS; k++) store.update();
      expect(store.get('a', undefined, () => undefined)).not.toBeNull();
      // The second model's far copies keep its last level: no quad, never told, and the author told why, once.
      expect(store.get('b', undefined, () => (bReady += 1))).toBeNull();
      for (let k = 0; k < 4; k++) store.update();
      expect(bReady).toBe(0);
      expect(problems.length).toBe(1);
      expect(problems[0]![0]).toBe('impostor_budget');
      expect(problems[0]![1]).toContain('"b"');
      expect(store.diagnostics()).toMatchObject({ baked: 1, overBudget: 1, bytes: impostorAtlasBytes(), budgetBytes: Math.floor(impostorAtlasBytes() * 1.5) });
      // The page's memory report reads them under their budget's entry.
      expect((residentBytes.read()['impostors'] ?? 0) - before).toBe(impostorAtlasBytes());
    } finally {
      store.dispose();
    }
    expect(residentBytes.read()['impostors'] ?? 0).toBe(before);
  });

  it('tries a refused model again once there is room (a tier with more, an atlas let go), and tells its waiter; the author once', () => {
    const clock = { t: 0 };
    const { renderer } = fakeRenderer(clock, 0.1);
    const t = tree();
    const problems: string[] = [];
    let budget = Math.floor(impostorAtlasBytes() * 0.5);
    const store = new ImpostorStore({ renderer: () => renderer, template: () => t, budgetBytes: () => budget, now: () => clock.t, onProblem: (c) => void problems.push(c) });
    const asked = new Set(['a', 'b']);
    const wanted = (assetId: string): boolean => asked.has(assetId);
    try {
      let aReady = 0;
      expect(store.get('a', undefined, () => (aReady += 1))).toBeNull();
      for (let k = 0; k < 4; k++) store.update(wanted);
      expect(store.diagnostics()).toMatchObject({ baked: 0, overBudget: 1, bytes: 0 });
      expect(problems).toEqual(['impostor_budget']);
      // A tier with room for one: baked, and the set waiting on it told.
      budget = Math.floor(impostorAtlasBytes() * 1.5);
      for (let k = 0; k < VIEWS + 2; k++) store.update(wanted);
      expect(store.diagnostics()).toMatchObject({ baked: 1, overBudget: 0, bytes: impostorAtlasBytes() });
      expect(aReady).toBe(1);
      const quadA = store.get('a', undefined, () => undefined)!;
      const unholdA = store.hold(quadA);
      // A second model has no room while the first is drawn (refused, the author told once however often) ...
      let bReady = 0;
      store.get('b', undefined, () => (bReady += 1));
      for (let k = 0; k < 4; k++) store.update(wanted);
      expect(store.diagnostics()).toMatchObject({ baked: 1, overBudget: 1 });
      expect(problems).toEqual(['impostor_budget', 'impostor_budget']);
      for (let k = 0; k < 4; k++) store.update(wanted);
      expect(problems.length).toBe(2);
      // ... and is baked once the first is let go: no set draws it, the page asks for it no more. While a set still
      // draws it (about to be made again), a model asked for meanwhile waits for its room, not refused.
      asked.delete('a');
      asked.add('c');
      store.get('c', undefined, () => undefined);
      for (let k = 0; k < 4; k++) store.update(wanted);
      expect(store.diagnostics()).toMatchObject({ baked: 1, overBudget: 1, waiting: 1, bytes: impostorAtlasBytes() });
      expect(problems.length).toBe(2);
      unholdA();
      for (let k = 0; k < VIEWS + 2; k++) store.update(wanted);
      expect(store.diagnostics()).toMatchObject({ baked: 1, bytes: impostorAtlasBytes() });
      expect(bReady).toBe(1);
      expect(store.get('b', undefined, () => undefined)).not.toBeNull();
    } finally {
      store.dispose();
    }
  });
});

describe('a species\' impostor size on the copies\' levels', () => {
  /** A tree of three levels switching at 100 and 200 m (a box a level, each smaller). */
  function lodTree(): ModelInstance {
    const root = new THREE.Group();
    const lod = new THREE.LOD();
    [1, 0.8, 0.6].forEach((k, i) => lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(2 * k, 4 * k, k).translate(0, 2 * k, 0), new THREE.MeshBasicMaterial()), [0, 100, 200][i]));
    root.add(lod);
    return { glbRoot: root } as unknown as ModelInstance;
  }
  // The level-0 box's sphere: a screen size whose switch lies 80 m off.
  const RADIUS = Math.hypot(1, 2, 0.5);
  const SIZE = RADIUS / (TAN_HALF_REFERENCE * 80);
  const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [1, 1] };
  const plant = (x: number): ShippedPlant => ({ dressing: 'woods', species: 0, at: [x, 2, 100], yaw: 0, scale: 1 });
  // Six plants 20–30 m from the camera, six 300–330 m.
  const NEAR = [170, 172, 174, 176, 178, 180];
  const FAR = [450, 456, 462, 468, 474, 480];

  function drawn(species: DressingSpecies, budgetBytes = (): number => memoryBudgetBytes({}, 'impostors')) {
    const clock = { t: 0 };
    const { renderer } = fakeRenderer(clock, 0.1);
    const t = lodTree();
    const problems: string[] = [];
    const impostors = new ImpostorStore({ renderer: () => renderer, template: () => t, budgetBytes, now: () => clock.t, onProblem: (c) => void problems.push(c) });
    const stored = new StoredScatter({ template: () => t, place: () => undefined, shapeChanged: () => undefined, impostors });
    const plants = new VoxelPlants(stored);
    const table: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [species] }], materials: [[3, 0]] };
    plants.setTable(table);
    plants.setWorld('w', [...NEAR, ...FAR].map(plant));
    plants.update(eyeAt(150, 0, 100), () => 1000);
    const set = (): GpuCopySet => {
      const sets = new Set(stored.meshes().map((m) => (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set));
      expect(sets.size).toBe(1);
      return [...sets][0]!;
    };
    /** The copies by level seen from (150, 20, 100) looking along +x. */
    const levels = (): number[] => {
      const s = set();
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
      cam.position.set(150, 20, 100);
      cam.lookAt(400, 0, 100);
      cam.updateMatrixWorld();
      const v = new CullView();
      v.set(cam);
      s.group.updateMatrixWorld(true);
      for (const g of new Set(s.meshes.map((m) => (m.userData[VIEW_CULL_KEY] as ViewCullable).group!))) g.cull(v);
      return s.stats().byLevel;
    };
    /** The woods' one species as `s` now (its model swapped, say). */
    const swap = (s: DressingSpecies): void => {
      plants.setTable({ ...table, dressings: [{ dressingId: 'woods', species: [s] }] });
      plants.update(eyeAt(150, 0, 100), () => 1000);
    };
    return { stored, impostors, problems, levels, set, swap, dispose: () => (stored.dispose(), impostors.dispose()) };
  }

  beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
  afterEach(() => vi.restoreAllMocks());

  it('lists the far copies in the impostor level once it is baked (its model level until then); a species without lists none there', () => {
    const d = drawn({ ...TREE, impostorSize: SIZE });
    try {
      // Before the bake: the model's three levels, the far copies at its last.
      d.stored.update();
      expect(d.levels()).toEqual([NEAR.length, 0, FAR.length]);
      // The bake runs a step a frame; when it ends the set is made again with the quad as its level past 80 m.
      for (let k = 0; k < VIEWS + 4; k++) d.stored.update();
      expect(d.impostors.diagnostics()).toMatchObject({ baked: 1 });
      expect(d.levels()).toEqual([NEAR.length, FAR.length]);
      expect(d.set().meshes.some((m) => (m.material as THREE.Material).name === 'impostor:tree')).toBe(true);
    } finally {
      d.dispose();
    }
    const plain = drawn(TREE);
    try {
      for (let k = 0; k < VIEWS + 4; k++) plain.stored.update();
      expect(plain.impostors.diagnostics()).toMatchObject({ baked: 0, waiting: 0 });
      expect(plain.levels()).toEqual([NEAR.length, 0, FAR.length]);
      expect(plain.set().meshes.some((m) => (m.material as THREE.Material).name.startsWith('impostor:'))).toBe(false);
    } finally {
      plain.dispose();
    }
  });

  it('lets an atlas go once no set draws it: a species whose model is swapped past the budget\'s count still gets its impostor', () => {
    // Room for one atlas: before, every model's atlas was kept for the page's life and the second was refused.
    const before = residentBytes.read()['impostors'] ?? 0;
    const d = drawn({ ...TREE, impostorSize: SIZE }, () => Math.floor(impostorAtlasBytes() * 1.5));
    try {
      for (const model of ['tree', 'tree-b', 'tree-c', 'tree-d', 'tree-e']) {
        d.swap({ ...TREE, model, impostorSize: SIZE });
        for (let k = 0; k < VIEWS + 8; k++) d.stored.update();
        // The model drawn now has its impostor; the ones before it are freed, not refused.
        expect(d.set().meshes.some((m) => (m.material as THREE.Material).name === `impostor:${model}`)).toBe(true);
        expect(d.impostors.diagnostics()).toMatchObject({ baked: 1, overBudget: 0, waiting: 0, bytes: impostorAtlasBytes() });
        expect((residentBytes.read()['impostors'] ?? 0) - before).toBe(impostorAtlasBytes());
      }
      // No swap was ever refused (the author told of no budget problem).
      expect(d.problems).toEqual([]);
      // A species that asks for none any more holds none.
      d.swap(TREE);
      for (let k = 0; k < 4; k++) d.stored.update();
      expect(d.impostors.diagnostics()).toMatchObject({ baked: 0, bytes: 0 });
      expect((residentBytes.read()['impostors'] ?? 0) - before).toBe(0);
    } finally {
      d.dispose();
    }
  });

  it('bounds the quad\'s reach, so the table culls its set\'s copies: one behind the camera is not in view', () => {
    const d = drawn({ ...TREE, impostorSize: SIZE });
    try {
      for (let k = 0; k < VIEWS + 4; k++) d.stored.update();
      expect(d.impostors.diagnostics()).toMatchObject({ baked: 1 });
      const src = (d.set() as unknown as { rowsSource: CopyRowsSource }).rowsSource;
      const reach = src.vertexReach();
      // With no reach the table grows every copy's sphere past the world: none is ever culled.
      expect(reach).not.toBeNull();
      // The quad's corners, √2 of the model's radius from its centre, lie in the copy's sphere grown by the reach.
      expect(src.modelReach).toBeCloseTo(RADIUS, 6);
      expect(reach!).toBeCloseTo((Math.SQRT2 - 1) * RADIUS, 6);
      expect(src.modelReach + reach!).toBeGreaterThanOrEqual(Math.SQRT2 * RADIUS - 1e-9);
      // The pass's test for each copy (its sphere's centre as placed, the radius it grows): a camera at x 200
      // looking along +x has the six near copies (170–180) behind it, the six far ones (450–480) in front.
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
      cam.position.set(200, 20, 100);
      cam.lookAt(400, 0, 100);
      cam.updateMatrixWorld();
      const v = new CullView();
      v.set(cam);
      const rows = new Float32Array(src.count * COPY_ROW_FLOATS);
      src.writeCopies(rows, 0);
      const sides: boolean[] = [];
      for (let c = 0; c < src.count; c++) {
        const r = rows.subarray(c * COPY_ROW_FLOATS);
        // (A place of the set that nobody has.)
        if (r[12] === 0) continue;
        const local = copySphereCentre(CPU_SCALAR_OPS, [r[0]!, r[1]!, r[2]!], [r[4]!, r[5]!, r[6]!, r[7]!], [r[8]!, r[9]!, r[10]!], src.modelCentre as [number, number, number]);
        const at = new THREE.Vector3(...local).applyMatrix4(src.world);
        sides.push(v.side(at.x, at.y, at.z, src.modelReach * r[12]! + reach!) !== SphereSide.Outside);
      }
      expect(sides.filter((x) => x).length).toBe(FAR.length);
      expect(sides.filter((x) => !x).length).toBe(NEAR.length);
    } finally {
      d.dispose();
    }
  });
});

describe('the impostor quad reads the view the bake drew from its direction, the right way round', () => {
  it('for view directions all round, each frame the quad blends maps a model point to where the bake\'s camera drew it', () => {
    const n = IMPOSTOR_FRAMES;
    const px = IMPOSTOR_FRAME_PIXELS;
    const size = n * px;
    // A model off its origin and not symmetric, so a mirrored or shifted read lands elsewhere.
    const source = new THREE.Mesh(new THREE.BoxGeometry(1.2, 3, 0.7).translate(0.4, 1.5, -0.3));
    const bake = new ImpostorBake(source);
    // Each view the bake draws: the viewport it drew into and its camera, as the page's renderer is handed them.
    const views: Array<{ viewport: THREE.Vector4; camera: THREE.Camera }> = [];
    const renderer = {
      autoClear: true,
      getRenderTarget: () => null,
      setRenderTarget: () => undefined,
      getMRT: () => null,
      setMRT: () => undefined,
      setClearColor: () => undefined,
      getClearColor: (c: THREE.Color) => c,
      getClearAlpha: () => 1,
      clear: () => undefined,
      render: (_scene: THREE.Scene, camera: THREE.Camera) => void views.push({ viewport: bake.target.viewport.clone(), camera: camera.clone() }),
    } as unknown as ImpostorRenderer;
    try {
      expect(bake.step(renderer, Number.POSITIVE_INFINITY)).toBe(true);
    } finally {
      bake.target.dispose();
    }
    expect(views.length).toBe(n * n);
    const viewAt = (fx: number, fy: number) => views.find((v) => v.viewport.x === fx * px && v.viewport.y === fy * px)!;
    const c = bake.center;
    const r = bake.radius;
    const points = [new THREE.Vector3(0.9, 2.6, -0.5), new THREE.Vector3(-0.1, 0.3, 0.0), new THREE.Vector3(0.6, 1.0, -0.6), new THREE.Vector3(0.0, 2.9, -0.1)];
    let checked = 0;
    for (const elevation of [0, 12, 30, 55, 80]) {
      for (let azimuth = 0; azimuth < 360; azimuth += 15) {
        const el = (elevation * Math.PI) / 180;
        const az = (azimuth * Math.PI) / 180;
        const dir: [number, number, number] = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
        // The quad's choice of frames (the shader's): the grid cell around the view's point, and its triangle.
        const gx = hemiOctEncode(...dir)[0] * (n - 1);
        const gy = hemiOctEncode(...dir)[1] * (n - 1);
        const f0 = [Math.min(Math.max(Math.floor(gx), 0), n - 2), Math.min(Math.max(Math.floor(gy), 0), n - 2)] as const;
        const upper = gx - f0[0] + (gy - f0[1]) > 1;
        const frames = [upper ? [f0[0] + 1, f0[1] + 1] : f0, [f0[0] + 1, f0[1]], [f0[0], f0[1] + 1]] as const;
        for (const [fx, fy] of frames) {
          const view = viewAt(fx, fy);
          // The frame the quad reads was drawn from the frame's own direction.
          const fd = hemiOctDecode(fx / (n - 1), fy / (n - 1));
          const from = view.camera.position.clone().sub(c).normalize();
          expect(from.distanceTo(new THREE.Vector3(...fd))).toBeLessThan(1e-6);
          // The quad's frame basis is the bake camera's: its right is the camera's right, not its left.
          const { right, up } = impostorFrameBasis(fd);
          const camRight = new THREE.Vector3().setFromMatrixColumn(view.camera.matrixWorld, 0);
          const camUp = new THREE.Vector3().setFromMatrixColumn(view.camera.matrixWorld, 1);
          expect(camRight.distanceTo(new THREE.Vector3(...right))).toBeLessThan(1e-4);
          expect(camUp.distanceTo(new THREE.Vector3(...up))).toBeLessThan(1e-4);
          for (const p of points) {
            const local = p.clone().sub(c);
            const cu = local.dot(new THREE.Vector3(...right)) / (2 * r) + 0.5;
            const cv = local.dot(new THREE.Vector3(...up)) / (2 * r) + 0.5;
            const [u, v] = impostorAtlasUv(fx, fy, cu, cv, n);
            // Where the bake drew the point: WebGPU's viewport and texture rows from the top, NDC +y at the top.
            const ndc = p.clone().project(view.camera);
            const bx = (view.viewport.x + ((ndc.x + 1) / 2) * view.viewport.z) / size;
            const by = (view.viewport.y + ((1 - ndc.y) / 2) * view.viewport.w) / size;
            expect(Math.abs(u - bx) * size).toBeLessThan(0.01);
            expect(Math.abs(v - by) * size).toBeLessThan(0.01);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(5 * 24 * 3 * points.length);
  });
});
