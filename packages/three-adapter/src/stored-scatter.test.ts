/**
 * The stored scatter: a terrain's tile blobs and a source's made cells (a
 * voxel world's large plants) come in as their views get them; each rule's copies are drawn
 * per group as one copies set on the GPU renderer, built again only where a
 * cell changed, the copies where the stored data put them.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bakeScatterCell, type ScatterCell, type ScatterGround, type ScatterRule, type ScatterSurface } from '@thirdlight/project-model';

import { CUTAWAY_LAYER } from './cutaway-layer';
import type { MeshWorkerPort } from './worker-port';
import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import { runScatterWorker } from './scatter-worker';
import { StoredScatter } from './stored-scatter';
import { CullView, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';

// The page's time per frame is a budget: a clock that stands still lets every update make all it can, as a fast
// machine would, so a loaded test run never splits a set over frames the assertions do not expect.
beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
afterEach(() => void vi.restoreAllMocks());

/** Until the worker answered every job sent (its answers come on later tasks). */
async function answered(view: StoredScatter): Promise<void> {
  for (let i = 0; i < 1000 && view.diagnostics().preparing > 0; i++) await new Promise((r) => setTimeout(r, 0));
}

const RULE: ScatterRule = { id: 'trees', asset: { assetId: 'tree' }, density: 0.25, castShadow: true };

/** Flat ground at y = 1. */
const FLAT: ScatterSurface = {
  at(x, z) {
    return { x, y: 1, z, slope: 0, wall: false, nx: 0, ny: 1, nz: 0, cavity: () => 0, layer: () => 1 } as ScatterGround;
  },
};

function template(): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 4, 1), new THREE.MeshBasicMaterial()));
  return { glbRoot: root } as unknown as ModelInstance;
}

function host() {
  const listed = new Set<THREE.Object3D>();
  let shapes = 0;
  const t = template();
  const view = new StoredScatter({
    template: () => t,
    place: (root, shown) => void (shown ? listed.add(root) : listed.delete(root)),
    shapeChanged: () => void (shapes += 1),
  });
  return { view, listed, shapes: () => shapes };
}

/** Square cell (cx, cz) of `size` metres baked over the flat ground, keyed as a made source's cells are. */
const chunk = (cx: number, cz: number, size: number): readonly [string, ScatterCell | null] => [`${cx},${cz}`, bakeScatterCell([RULE], FLAT, null, [cx * size, cz * size, (cx + 1) * size, (cz + 1) * size], null, [0, 0, 0]).cell];

/** The copies set a draw belongs to. */
const setOf = (m: THREE.Object3D): GpuCopySet => (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set;

/** The same draws (compared by identity: a deep comparison walks three's objects, whose node materials differ run to run). */
const same = (a: readonly THREE.Mesh[], b: readonly THREE.Mesh[]): boolean => a.length === b.length && a.every((m, i) => m === b[i]);

/** Cull every draw under the listed roots for `view` (the adapter's view culler, once a frame). */
function cullAll(roots: Iterable<THREE.Object3D>, view: CullView): void {
  const done = new Set<ViewCullable>();
  for (const r of roots) {
    r.updateMatrixWorld(true);
    r.traverse((o) => {
      const c = (o.userData[VIEW_CULL_KEY] as ViewCullable | undefined)?.group;
      if (c !== undefined && !done.has(c)) {
        done.add(c);
        c.cull(view);
      }
    });
  }
}

/** A worker on the page: the scatter worker's own code behind a message port pair, answering later as a worker does. */
function pagedWorker(): { factory: () => MeshWorkerPort; jobs: () => number } {
  let jobs = 0;
  const factory = (): MeshWorkerPort => {
    const toPage = new Set<(m: unknown) => void>();
    const toWorker = new Set<(m: unknown) => void>();
    runScatterWorker({ post: (m) => setTimeout(() => toPage.forEach((l) => l(m)), 0), listen: (l) => void toWorker.add(l) });
    return {
      post: (m) => {
        jobs += 1;
        // A worker gets a copy (the page's buffers move): structured clone stands in for the transfer.
        const copy = structuredClone(m);
        setTimeout(() => toWorker.forEach((l) => l(copy)), 0);
      },
      listen: (l) => void toPage.add(l),
      onError: () => undefined,
      terminate: () => undefined,
    };
  };
  return { factory, jobs: () => jobs };
}

/** A cell's copies by rule: each at its own address in the cell, on the ground at (x, z), of a size and a presence. */
function cellOf(copies: Readonly<Record<string, readonly { readonly at: number; readonly x: number; readonly z?: number; readonly size?: number; readonly presence?: number }[]>>): ScatterCell {
  return new Map(Object.entries(copies).map(([rule, of]) => [rule, {
    copies: Float32Array.from(of.flatMap(({ x, z = 0, size = 1 }) => [x, 0, z, 0, 0, 0, 1, size, size, size])),
    cells: Int32Array.from(of.flatMap(({ at }) => [at, 0])),
    added: new Int32Array(0),
    erased: new Int32Array(0),
    presence: Float32Array.from(of.map(({ presence = 0 }) => presence)),
  }]));
}

/** Where the copies of a rule that are there are drawn (x), least first. */
function drawnAt(view: StoredScatter, rule: string): number[] {
  const sets = new Set(view.meshes().map(setOf).filter((s) => s.name.endsWith(`:${rule}`) && s.name.startsWith('scatter:')));
  return [...sets].flatMap((s) => Array.from({ length: s.count }, (_, i) => s.copyTransform(i)!)).filter((t) => t[7]! > 0).map((t) => t[0]!).sort((a, b) => a - b);
}

describe('stored scatter', () => {
  it('draws a made source\'s copies, one set per rule and group, rebuilt only where a cell changed', () => {
    const { view, listed, shapes } = host();
    view.setCells('layer', [RULE], 16, [chunk(0, 0, 16), chunk(1, 0, 16)]);
    view.setOrigin('layer', [10, 0, 0]);
    expect(view.update()).toBe(true);
    const d = view.diagnostics();
    expect(d.sets).toBe(1);
    expect(d.copies).toBeGreaterThan(100);
    expect(listed.size).toBe(1);
    // The cached shadow is told twice: the source moved, then its set was built.
    expect(shapes()).toBe(2);
    // The set draws at the source's origin, its copies where the stored data put them.
    const mesh = view.meshes()[0]!;
    mesh.updateWorldMatrix(true, false);
    expect(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).x).toBe(10);
    const stored = chunk(0, 0, 16)[1]!.get('trees')!.copies;
    expect(setOf(mesh).copyTransform(0)!.slice(0, 3)).toEqual(Array.from(stored.subarray(0, 3)));
    // Nothing changed: nothing built.
    expect(view.update()).toBe(false);
    // A chunk's scatter gone: the group is built again with fewer copies.
    view.setCells('layer', [RULE], 16, [['1,0', null]]);
    expect(view.update()).toBe(true);
    expect(view.diagnostics().copies).toBeLessThan(d.copies);
    view.setHidden('layer', true);
    expect(listed.size).toBe(0);
    view.remove('layer');
    expect(view.ids()).toEqual([]);
  });

  it('a cell that changed makes the sets of the rules whose copies are others in it, and takes nothing else out of the scene', () => {
    const moved: string[] = [];
    const t = template();
    const view = new StoredScatter({ template: () => t, place: (root, shown) => moved.push(`${shown ? 'in' : 'out'} ${root.name.slice(root.name.lastIndexOf(':') + 1)}`) });
    const of = (id: string): ScatterRule => ({ ...RULE, id });
    const some = [of('oaks'), of('rocks'), of('nowhere')];
    view.setCells('layer', some, 16, [['0,0', cellOf({ oaks: [{ at: 0, x: 1 }, { at: 1, x: 2 }], rocks: [{ at: 0, x: 5 }] })]]);
    view.update();
    expect(moved.splice(0)).toEqual(['in oaks', 'in rocks']);
    const rocks = view.meshes().filter((m) => setOf(m).name.endsWith(':rocks'));
    view.setCells('layer', some, 16, [['0,0', cellOf({ oaks: [{ at: 0, x: 1 }], rocks: [{ at: 0, x: 5 }] })]]);
    expect(view.update()).toBe(true);
    expect(moved.splice(0)).toEqual(['out oaks', 'in oaks']);
    expect(same(view.meshes().filter((m) => setOf(m).name.endsWith(':rocks')), rocks)).toBe(true);
    expect([drawnAt(view, 'oaks'), drawnAt(view, 'rocks')]).toEqual([[1], [5]]);
    // The last of a rule goes: its set goes, and no other comes.
    view.setCells('layer', some, 16, [['0,0', cellOf({ oaks: [{ at: 0, x: 1 }] })]]);
    view.update();
    expect(moved).toEqual(['out rocks']);
    expect(view.diagnostics().sets).toBe(1);
    view.dispose();
  });

  it('a rule with switch points of its own asks for a template of its own; a rule without asks for the model\'s', () => {
    const SHRUBS: ScatterRule = { ...RULE, id: 'shrubs', lod: { screenSizes: [0.5, 0.2] } };
    const asked: { rule: string; lod: unknown }[] = [];
    const made = new Map<string, ModelInstance>();
    const view = new StoredScatter({
      template: (assetId, piece, _ready, lod) => {
        const key = JSON.stringify(lod ?? null);
        asked.push({ rule: lod === undefined ? 'model' : 'own', lod: lod ?? null });
        if (!made.has(key)) made.set(key, template());
        return made.get(key)!;
      },
      place: () => {},
    });
    const cell = bakeScatterCell([RULE, SHRUBS], FLAT, null, [0, 0, 16, 16], null, [0, 0, 0]).cell;
    view.setCells('layer', [RULE, SHRUBS], 16, [['0,0', cell]]);
    expect(view.update()).toBe(true);
    expect(view.diagnostics().sets).toBe(2);
    // Each rule asked with its own switch points (or none): two templates, one a rule.
    expect(new Set(asked.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify({ rule: 'model', lod: null }), JSON.stringify({ rule: 'own', lod: { screenSizes: [0.5, 0.2] } })]));
    expect(made.size).toBe(2);
    view.remove('layer');
  });

  it('its figures by rule add up to the whole, a rule\'s blob discs apart, with each level\'s triangles', () => {
    const { view, listed } = host();
    const chunks: (readonly [string, ScatterCell | null])[] = [];
    for (let cz = 0; cz < 8; cz++) for (let cx = 0; cx < 8; cx++) chunks.push(chunk(cx, cz, 16));
    view.setCells('layer', [{ ...RULE, blobShadow: 0.5 }], 16, chunks);
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    cam.position.set(64, 2, 64);
    cam.updateMatrixWorld();
    const v = new CullView();
    v.set(cam);
    view.update(v);
    cullAll(listed, v);
    const d = view.diagnostics();
    expect(Object.keys(d.byRule).sort()).toEqual(['trees', 'trees~blob']);
    const trees = d.byRule['trees']!;
    const blobs = d.byRule['trees~blob']!;
    // One disc under every copy; the two rules' figures are the whole's.
    expect(trees.copies).toBeGreaterThan(0);
    expect(blobs.copies).toBe(trees.copies);
    expect(trees.copies + blobs.copies).toBe(d.instances.copies);
    expect(trees.inView + blobs.inView).toBe(d.instances.inView);
    const levels = Math.max(d.instances.byLevel.length, trees.byLevel.length, blobs.byLevel.length);
    for (let l = 0; l < levels; l++) expect((trees.byLevel[l] ?? 0) + (blobs.byLevel[l] ?? 0)).toBe(d.instances.byLevel[l] ?? 0);
    // The template is one box (12 triangles), drawn at its one level.
    expect(trees.byLevel[0]).toBeGreaterThan(0);
    expect(trees.trianglesByLevel?.[0]).toBe(trees.byLevel[0]! * 12);
    expect(blobs.trianglesByLevel?.[0]).toBeGreaterThan(0);
    view.remove('layer');
  });

  it('the foliage policy: near copies cast from shadow-only draws round the eye, blobs under every copy', () => {
    const near: ScatterRule = { ...RULE, castShadow: true, shadowDistance: 40, blobShadow: 0.5 };
    const { view, listed } = host();
    const chunks: (readonly [string, ScatterCell | null])[] = [];
    for (let cz = 0; cz < 16; cz++) for (let cx = 0; cx < 16; cx++) chunks.push(chunk(cx, cz, 16));
    view.setCells('layer', [near], 16, chunks);
    const eyeAt = (x: number, z: number): CullView => {
      const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
      cam.position.set(x, 2, z);
      cam.updateMatrixWorld();
      const v = new CullView();
      v.set(cam);
      return v;
    };
    view.update(eyeAt(100, 100));
    cullAll(listed, eyeAt(100, 100));
    const all = view.meshes();
    // The copies' own draws cast nothing; the blobs (a disc each) neither cast nor take shadows.
    expect(all.filter((m) => m.castShadow).length).toBe(0);
    expect(view.diagnostics().sets).toBe(2);
    // Shadow-only draws: in the shadow cameras' layer, listing only the copies within the distance of the eye.
    const shadows: THREE.Mesh[] = [];
    for (const r of listed) r.traverse((o) => void ((o as THREE.Mesh).isMesh === true && o.layers.isEnabled(CUTAWAY_LAYER) && shadows.push(o as THREE.Mesh)));
    expect(shadows.length).toBe(1);
    const sh = shadows[0]!;
    expect(sh.layers.isEnabled(0)).toBe(false);
    expect(sh.castShadow).toBe(true);
    const listedCopies = (eyeX: number, eyeZ: number): number[][] => {
      const set = setOf(sh);
      sh.onBeforeRender(null as never, null as never, new THREE.OrthographicCamera(), sh.geometry, sh.material as THREE.Material, null as never);
      const { data: list, header } = (sh.userData[GPU_COPIES_KEY] as { list: { data: Float32Array; header: number } }).list;
      const out: number[][] = [];
      for (let e = header; e < header + (sh.geometry as THREE.InstancedBufferGeometry).instanceCount / set.block; e++) {
        for (let k = 0; k < list[e * 4 + 1]!; k++) {
          // Slots are in block order; read a slot's place straight from the copy texture.
          const t = (list[e * 4]! + k) * 12;
          const x = (set.texture.image.data as Float32Array)[t]!;
          const z = (set.texture.image.data as Float32Array)[t + 2]!;
          out.push([x - eyeX, z - eyeZ]);
        }
      }
      return out;
    };
    // Every copy within the distance is listed (whole blocks: some a little past it, none far).
    const within = (eyeX: number, eyeZ: number): number => {
      let n = 0;
      for (const c of chunks) {
        const copies = c[1]!.get('trees')!.copies;
        for (let i = 0; i < copies.length; i += 10) if (Math.hypot(copies[i]! - eyeX, copies[i + 2]! - eyeZ) <= 40) n += 1;
      }
      return n;
    };
    const near100 = listedCopies(100, 100);
    expect(near100.filter(([dx, dz]) => Math.hypot(dx!, dz!) <= 40).length).toBe(within(100, 100));
    expect(near100.every(([dx, dz]) => Math.hypot(dx!, dz!) < 40 + 64)).toBe(true);
    // The eye moves: the list follows it.
    view.update(eyeAt(300, 300));
    cullAll(listed, eyeAt(300, 300));
    const near300 = listedCopies(300, 300);
    expect(near300.filter(([dx, dz]) => Math.hypot(dx!, dz!) <= 40).length).toBe(within(300, 300));
    expect(near300.every(([dx, dz]) => Math.hypot(dx!, dz!) < 40 + 64)).toBe(true);
  });
});

describe('stored scatter: copies that come and go in place', () => {
  const NEAR: ScatterRule = { ...RULE, castShadow: true, shadowDistance: 40, blobShadow: 0.5 };
  const OTHER: ScatterRule = { id: 'rocks', asset: { assetId: 'rock' }, density: 0.25 };

  function coming(worker?: () => MeshWorkerPort) {
    const told: number[][] = [];
    const seen = { moves: 0, shapes: 0, rebound: 0 };
    const ready = new Map<string, () => void>();
    const asked: string[] = [];
    const models = new Map([['tree', template()], ['rock', template()]]);
    const view = new StoredScatter({
      template: (assetId, _piece, onReady) => (asked.push(assetId), ready.set(assetId, onReady), models.get(assetId) ?? null),
      place: () => void (seen.moves += 1),
      shapeChanged: () => void (seen.shapes += 1),
      copiesMoved: (spheres) => void told.push([...spheres]),
      rebound: () => void (seen.rebound += 1),
      ...(worker !== undefined ? { worker } : {}),
    });
    /** The copies of a cell from now on. */
    const set = (key: string, cell: ScatterCell | null, rules: readonly ScatterRule[] = [NEAR, OTHER]): void => view.setCells('world', rules, 16, [[key, cell]], null, true);
    return { view, set, told, seen, asked, ready, models };
  }
  it('one that comes, goes or moves is written into the set that is drawn, and only its places are told of', () => {
    const { view, set, told, seen } = coming();
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }, { at: 1, x: 30 }] }));
    // Far off, and in another cell: one set for all of them.
    set('200,0', cellOf({ trees: [{ at: 0, x: 3205 }] }));
    expect(view.update()).toBe(true);
    const drawn = view.meshes();
    const before = { ...seen };
    expect(view.diagnostics()).toMatchObject({ groups: 1, copies: 6, preparedSets: 2 });
    told.length = 0;
    set('0,0', cellOf({ trees: [{ at: 1, x: 30 }, { at: 2, x: 12 }] }));
    // At once: nothing is prepared for it, and nothing leaves the scene or comes into it.
    expect(drawnAt(view, 'trees')).toEqual([12, 30, 3205]);
    expect(view.update()).toBe(false);
    expect(same(view.meshes(), drawn)).toBe(true);
    expect(view.diagnostics()).toMatchObject({ copies: 6, preparedSets: 2, pending: 0 });
    expect(seen).toEqual(before);
    // The blobs under them are where they are.
    const blob = [...new Set(drawn.map(setOf))].find((s) => s.name.startsWith('scatter-blob:'))!;
    expect(Array.from({ length: blob.count }, (_, i) => blob.copyTransform(i)!).filter((t) => t[7]! > 0).map((t) => t[0]).sort((a, b) => a! - b!)).toEqual([12, 30, 3205]);
    // A lamp's shadow is drawn again where one went and where one came, not where the others stand.
    const near = (x: number): boolean => told.flat().some((v, i) => i % 4 === 0 && Math.abs(v - x) < 0.01);
    expect([near(1), near(12), near(30), near(3205)]).toEqual([true, true, false, false]);
    // One that fades is neither made nor moved.
    told.length = 0;
    set('200,0', cellOf({ trees: [{ at: 0, x: 3205, presence: -4 }] }));
    expect(view.update()).toBe(false);
    expect(drawnAt(view, 'trees')).toEqual([12, 30, 3205]);
    expect([told, seen]).toEqual([[], before]);
    view.dispose();
  });

  it('one that comes outside of what the set spans is told of to what keeps its bounds', () => {
    const { view, set, seen } = coming();
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }] }));
    view.update();
    const was = seen.rebound;
    set('10,0', cellOf({ trees: [{ at: 0, x: 165 }] }));
    expect(seen.rebound).toBe(was + 1);
    // And one within them is not.
    set('5,0', cellOf({ trees: [{ at: 0, x: 80 }] }));
    expect(seen.rebound).toBe(was + 1);
    view.dispose();
  });

  it('more than there is room for makes the set again, larger, and the old one is drawn until then', async () => {
    const { view, set } = coming(pagedWorker().factory);
    const line = (n: number): ScatterCell => cellOf({ rocks: Array.from({ length: n }, (_, i) => ({ at: i, x: i })) });
    set('0,0', line(3));
    view.update();
    await answered(view);
    view.update();
    const first = view.meshes();
    const room = setOf(first[0]!).count;
    set('0,0', line(room));
    expect(same(view.meshes(), first)).toBe(true);
    expect(drawnAt(view, 'rocks')).toHaveLength(room);
    set('0,0', line(room + 1));
    view.update();
    expect(same(view.meshes(), first)).toBe(true);
    // What changes while it is prepared is in it too.
    set('0,0', line(room + 2));
    await answered(view);
    view.update();
    expect(same(view.meshes(), first)).toBe(false);
    expect(drawnAt(view, 'rocks')).toEqual(Array.from({ length: room + 2 }, (_, i) => i));
    expect(setOf(view.meshes()[0]!).count).toBeGreaterThan(room + 2);
    expect(view.diagnostics()).toMatchObject({ copies: room + 2, pending: 0, preparing: 0, preparedSets: 2 });
    view.dispose();
  });

  it('a set stays when its last copy goes, and takes the next that comes', () => {
    const { view, set } = coming();
    set('0,0', cellOf({ rocks: [{ at: 0, x: 4 }] }));
    view.update();
    const drawn = view.meshes();
    set('0,0', null);
    expect([drawnAt(view, 'rocks'), view.diagnostics().copies, view.update()]).toEqual([[], 0, false]);
    set('3,0', cellOf({ rocks: [{ at: 7, x: 50 }] }));
    expect(view.update()).toBe(false);
    expect([drawnAt(view, 'rocks'), same(view.meshes(), drawn)]).toEqual([[50], true]);
    view.dispose();
  });

  it('a model that is ready anew makes the sets of the rules that draw it, and no others', () => {
    const { view, set, ready, models } = coming();
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }], rocks: [{ at: 0, x: 4 }] }));
    view.update();
    const of = (rule: string): THREE.Mesh[] => view.meshes().filter((m) => setOf(m).name.endsWith(`:${rule}`));
    const [trees, rocks] = [of('trees'), of('rocks')];
    models.set('rock', template());
    ready.get('rock')!();
    expect(view.update()).toBe(true);
    expect([same(of('trees'), trees), same(of('rocks'), rocks)]).toEqual([true, false]);
    expect([drawnAt(view, 'trees'), drawnAt(view, 'rocks')]).toEqual([[1], [4]]);
    view.dispose();
  });

  it('the models of all kinds that stand here are asked for at once, each once, and each kind is drawn as soon as its own is there', () => {
    const { view, set, asked, ready, models } = coming();
    const [tree, rock] = [models.get('tree')!, models.get('rock')!];
    models.clear();
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }], rocks: [{ at: 0, x: 4 }] }));
    view.update();
    view.update();
    expect([asked, view.diagnostics().pending, view.meshes()]).toEqual([['tree', 'rock'], 1, []]);
    // Copies that come meanwhile are drawn with the others.
    set('1,0', cellOf({ rocks: [{ at: 0, x: 20 }] }));
    view.update();
    expect(asked).toEqual(['tree', 'rock']);
    models.set('rock', rock);
    ready.get('rock')!();
    expect(view.update()).toBe(true);
    expect([drawnAt(view, 'rocks'), drawnAt(view, 'trees'), view.diagnostics().pending]).toEqual([[4, 20], [], 1]);
    models.set('tree', tree);
    ready.get('tree')!();
    expect(view.update()).toBe(true);
    expect([drawnAt(view, 'rocks'), drawnAt(view, 'trees'), view.diagnostics().pending]).toEqual([[4, 20], [1], 0]);
    view.dispose();
  });

  it('the model of a kind that stands nowhere here is asked for once a copy of it comes', () => {
    const { view, set, asked } = coming();
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }] }));
    view.update();
    const thicker: ScatterRule[] = [NEAR, { ...OTHER, density: 0.5 }];
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }] }), thicker);
    view.update();
    expect([...new Set(asked)]).toEqual(['tree']);
    set('1,0', cellOf({ rocks: [{ at: 0, x: 20 }] }), thicker);
    expect(view.update()).toBe(true);
    expect([[...new Set(asked)], drawnAt(view, 'rocks')]).toEqual([['tree', 'rock'], [20]]);
    view.dispose();
  });

  it('rules that change while a model is on its way ask for theirs', () => {
    const { view, set, asked, ready, models } = coming();
    const tree = models.get('tree')!;
    models.delete('tree');
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }] }));
    view.update();
    // The kind is drawn with another model from now on, and that one is there.
    set('0,0', cellOf({ trees: [{ at: 0, x: 1 }] }), [{ ...NEAR, asset: { assetId: 'rock' } }, OTHER]);
    expect(view.update()).toBe(true);
    expect([[...new Set(asked)], drawnAt(view, 'trees')]).toEqual([['tree', 'rock'], [1]]);
    // The first one arrives after all: the set drawn is still that of the rules as they are.
    models.set('tree', tree);
    ready.get('tree')!();
    view.update();
    expect([asked.at(-1), drawnAt(view, 'trees')]).toEqual(['rock', [1]]);
    view.dispose();
  });

  it('a model that is given while it is asked for is not waited for', () => {
    const tree = template();
    let given = false;
    const early = new StoredScatter({ template: (_id, _piece, onReady) => (given ? tree : ((given = true), onReady(), null)), place: () => undefined });
    early.setCells('world', [NEAR], 16, [['0,0', cellOf({ trees: [{ at: 0, x: 1 }] })]], null, true);
    early.update();
    early.update();
    expect(drawnAt(early, 'trees')).toEqual([1]);
    early.dispose();
  });

  it('one that a game hides or removes is gone from its place, wherever that is', () => {
    const { view, set } = coming();
    set('0,0', cellOf({ rocks: [{ at: 0, x: 1 }, { at: 1, x: 2 }] }));
    set('1,0', cellOf({ rocks: [{ at: 0, x: 17 }] }));
    view.update();
    view.setCopyStates([{ entityId: 'world', key: '1,0', rule: 'rocks', cell: [0, 0], state: 'removed' }]);
    expect(drawnAt(view, 'rocks')).toEqual([1, 2]);
    // Its cell changed: it does not come back with it.
    set('1,0', cellOf({ rocks: [{ at: 0, x: 17 }, { at: 1, x: 18 }] }));
    expect(drawnAt(view, 'rocks')).toEqual([1, 2, 18]);
    view.dispose();
  });
});

describe('stored scatter: sets prepared on a worker, copies a game hides', () => {
  const rules: ScatterRule[] = [{ ...RULE, blobShadow: 0.5 }];

  it('prepares each rule\'s set and its blobs on the worker; the old set stays drawn until the new one replaces it', async () => {
    const listed = new Set<THREE.Object3D>();
    const t = template();
    const w = pagedWorker();
    const view = new StoredScatter({ template: () => t, place: (root, shown) => void (shown ? listed.add(root) : listed.delete(root)), worker: w.factory });
    view.setCells('layer', rules, 16, [chunk(0, 0, 16), chunk(1, 0, 16)]);
    // Sent, not built: nothing drawn yet.
    expect(view.update()).toBe(false);
    expect(w.jobs()).toBe(2);
    expect(view.diagnostics()).toMatchObject({ preparing: 2, sets: 0 });
    await answered(view);
    expect(view.update()).toBe(true);
    const d = view.diagnostics();
    expect(d).toMatchObject({ sets: 2, preparing: 0, prepared: 0, preparedSets: 2, onWorker: true });
    const before = view.meshes();
    // A chunk changed: prepared again; until the answer the old set is still drawn.
    view.setCells('layer', rules, 16, [['1,0', null]]);
    view.update();
    expect(same(view.meshes(), before)).toBe(true);
    await answered(view);
    view.update();
    expect(view.meshes().some((m) => before.includes(m))).toBe(false);
    expect(view.diagnostics().copies).toBeLessThan(d.copies);
    view.dispose();
  });

  it('sets are made within the frame\'s time (one a frame at least); the old one stays drawn until its new one replaces it', () => {
    // A clock that moves 3 ms each time it is read: a frame's 4 ms make one set.
    let t = 0;
    vi.mocked(performance.now).mockImplementation(() => (t += 3));
    const { view, listed } = host();
    // Two groups (2048 m apart): two sets, made over two frames.
    view.setCells('layer', rules, 16, [chunk(0, 0, 16), chunk(130, 0, 16)]);
    view.update();
    expect(view.diagnostics()).toMatchObject({ groups: 2, prepared: 1, sets: 2 });
    expect(listed.size).toBe(1);
    view.update();
    expect(view.diagnostics()).toMatchObject({ pending: 0, prepared: 0, sets: 4 });
    expect(listed.size).toBe(2);
    view.dispose();
  });

  it('a hidden or removed copy shrinks to nothing in place (its blob too), a hidden one shows again, a removed one is left out when the set is next made', () => {
    const { view } = host();
    view.setCells('layer', rules, 16, [chunk(0, 0, 16)]);
    view.update();
    const copies = view.diagnostics().copies;
    const cell = chunk(0, 0, 16)[1]!.get('trees')!;
    const at: [number, number] = [cell.cells[0]!, cell.cells[1]!];
    // The copy is the set's first (its cell's first copy), in the trees' set and in the blobs'.
    const drawnScale = (): number[] => view.meshes().map((m) => Math.hypot(...setOf(m).copyTransform(0)!.slice(7)));
    expect(drawnScale().every((s) => s > 0)).toBe(true);
    view.setCopyStates([{ entityId: 'layer', key: '0,0', rule: 'trees', cell: at, state: 'hidden' }]);
    // In place: no set made again, the copy (and its blob) drawn at nothing.
    expect(view.diagnostics()).toMatchObject({ pending: 0, hidden: 1, copies });
    expect(drawnScale()).toEqual([0, 0]);
    view.setCopyStates([{ entityId: 'layer', key: '0,0', rule: 'trees', cell: at, state: 'shown' }]);
    expect(drawnScale().every((s) => s > 0)).toBe(true);
    const drawn = view.meshes();
    view.setCopyStates([{ entityId: 'layer', key: '0,0', rule: 'trees', cell: at, state: 'removed' }]);
    // In place too: the same draws, the copy at nothing, no set made again.
    expect(view.diagnostics()).toMatchObject({ pending: 0, removed: 1, copies });
    expect(view.meshes().every((m, i) => m === drawn[i])).toBe(true);
    expect(drawnScale()).toEqual([0, 0]);
    // The group made again for another reason (its rule's settings changed): the copy and its blob disc are left out.
    view.setCells('layer', [{ ...RULE, blobShadow: 0.5, chunkSize: 32 }], 16, [chunk(0, 0, 16)]);
    view.update();
    expect(view.diagnostics()).toMatchObject({ pending: 0, removed: 1, copies: copies - 2 });
    // A new run: shown again (the set made again with it).
    view.setCopyStates([{ entityId: 'layer', key: '0,0', rule: 'trees', cell: at, state: 'shown' }]);
    view.update();
    expect(view.diagnostics()).toMatchObject({ removed: 0, copies });
  });
});
