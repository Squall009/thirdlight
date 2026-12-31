/**
 * What a scene will draw has its programs built at its load, by the page's real program warmer and precompile gate
 * run frame by frame in the adapter's order (the views wrote their draws, the warmer holds what is new, the gate
 * starts a compile and holds the present). Only three's `compileAsync` is counted in place of the GPU's: which
 * objects each compile was handed. The views that hand them are the real ones: a voxel world's chunk view (its
 * surfaces in every pass, its kits' pieces by program key), its far view, the render graph showing entities' models.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  deriveSectionsWithApron,
  FAR_VERTEX_BYTES,
  FloatingOrigin,
  jobRadius,
  joinSectionsForDraw,
  MATERIAL_BITS,
  PLACEHOLDER_RULES,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  worldPieceTable,
  type FarNodeDraw,
} from '@thirdlight/voxel';

import { MISSED_MS } from './build-pacer';
import { awaitedWarmDraw } from './decal-programs';
import { compileIntoTarget, type Precompile } from './environment-nodes';
import { PrecompileGate } from './precompile-gate';
import { LOCAL_LIGHTS_KEY } from './local-lights';
import { AFTER_PYRAMID_KEY } from './occlusion-passes';
import { SEE_THROUGH_KEY } from './see-through';
import { SURFACE_READ_KEY } from './surface-cache-read';
import { VoxelWorldDraws } from './voxel-world-draws';
import { dedupedSceneCasters, dedupedSceneDrawables, DRAWN_ELSEWHERE_KEY, hiddenWarmDraw, meshWarmDraw, programKeyOf, programsStateOf, ProgramWarmer, sceneLightingWarmDraw, kindBatchWarm, WARM_GROUP_DRAWS, warmShownModels, type WarmDraw, type WarmKind } from './program-warmer';
import { RenderGraph } from './render-graph';
import { StampedDrawCut } from './stamped-draw-cut';
import { wgslOf, wgslRenderer } from './test-wgsl';
import { OFF_VIEW_LAYER } from './view-hidden';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { VoxelFarView } from './voxel-far-mesh';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { LATTICE_ATTRIBUTE } from './voxel-relief-program';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface } from './voxel-surface';
import { kitPieceWarm, pieceProgramKey } from './voxel-warm';

const grid = chunkGrid(32);
const LAYOUT = { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS };
const noUploads: VoxelGridRenderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
/** One that draws near surfaces together, as every device that lets an indirect draw name its first instance does. */
const pooling = { ...noUploads, backend: { ...noUploads.backend, device: { features: new Set(['indirect-first-instance']) } } } as unknown as VoxelGridRenderer;
/** The page's warmer and gate in the adapter's frame order, `compileAsync` counted: what each compile was handed. */
function page() {
  const gate = new PrecompileGate(() => false);
  const warmer = new ProgramWarmer({ idle: () => gate.idle(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g) });
  const compiles: (readonly THREE.Object3D[] | 'scene')[] = [];
  const settles: (() => void)[] = [];
  const compile = (objects?: readonly THREE.Object3D[]): Precompile => {
    compiles.push(objects ?? 'scene');
    let settle: () => void = () => undefined;
    const done = new Promise<void>((r) => (settle = r));
    settles.push(settle);
    return { done, lastProgressAt: () => performance.now(), aside: (draw) => draw(), release: () => undefined };
  };
  const count = { held: 0, presented: 0 };
  /** One frame: the warmer after the views, then the gate (a held frame's compile settles before the next). */
  const frame = async (): Promise<boolean> => {
    warmer.frame();
    const held = gate.holds(() => false, compile);
    if (held) count.held += 1;
    else count.presented += 1;
    for (const s of settles.splice(0)) s();
    await Promise.resolve();
    await Promise.resolve();
    return held;
  };
  /** Frames until a frame is presented with nothing held or waiting (at most `n`). */
  const settleAll = async (n = 100): Promise<void> => {
    for (let i = 0; i < n; i++) if (!(await frame()) && warmer.stats().waiting === 0 && gate.idle()) return;
    throw new Error('never settled');
  };
  const groups = (): (readonly THREE.Object3D[])[] => compiles.filter((c): c is readonly THREE.Object3D[] => c !== 'scene');
  return { gate, warmer, compiles, groups, frame, settleAll, count };
}

/** Three kits of 40 meshes each (10 slots of 4), each kit one material, its meshes in three vertex layouts: 9 program keys. */
function kits(): { records: VoxelKitRecordLike[]; meshes: VoxelKitMeshes } {
  const slots = ['edge-out-top', 'edge-out-vertical', 'edge-out-bottom', 'edge-in-top', 'edge-in-vertical', 'edge-in-bottom', 'corner-out-top', 'corner-out-bottom', 'corner-in-top', 'corner-in-bottom'];
  const meshes = new VoxelKitMeshes();
  const layouts: string[][] = [['position', 'normal'], ['position', 'normal', 'uv'], ['position', 'normal', 'uv', 'color']];
  const records = ['stone', 'timber', 'brick'].map((id, k): VoxelKitRecordLike => {
    const kit = { voxelKitId: id, materials: [3 + k], slots: {} as Record<string, { meshes: { mesh: { assetId: string; digest: string } }[] }> };
    let n = 0;
    for (const slot of slots) {
      kit.slots[slot] = { meshes: [] };
      for (let v = 0; v < 4; v++, n++) {
        const ref = { assetId: `${id}-${slot}-${v}`, digest: String(n % 10).repeat(64) };
        kit.slots[slot].meshes.push({ mesh: ref });
        const g = new THREE.BufferGeometry();
        for (const name of layouts[n % 3]!) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(name === 'uv' ? 6 : 9), name === 'uv' ? 2 : 3));
        g.setIndex([0, 1, 2]);
        meshes.add(ref, g);
      }
    }
    return kit as unknown as VoxelKitRecordLike;
  });
  return { records, meshes };
}

function chunkView(kitRecords: { records: VoxelKitRecordLike[]; meshes: VoxelKitMeshes } | null, shadows: boolean, renderer = noUploads): VoxelChunkView {
  const surface = createVoxelSurface(LAYOUT, { look: voxelStandInLook, blendMetres: 0.25 });
  const kitsSet = kitRecords === null ? null : kitRecords.meshes.set(worldPieceTable(kitRecords.records as never, 0), kitRecords.records);
  return new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer, kits: kitsSet, shadows });
}

const named = (objects: readonly THREE.Object3D[], name: string): number => objects.filter((o) => o.name === name).length;

describe('a scene\'s programs warmed at its load', () => {
  it('hands 9 held piece draws for 3 kits of 40 pieces sharing 9 program keys, in groups no larger than the bound; a key already built adds none', async () => {
    const k = kits();
    const set = k.meshes.set(worldPieceTable(k.records as never, 0), k.records);
    const kinds = [...set.kinds()];
    expect(kinds.length).toBe(120);
    expect(new Set(kinds.map(pieceProgramKey)).size).toBe(9);
    // The real path: a world's view handed to the warmer when it is opened (before any chunk).
    const p = page();
    const v = chunkView(k, true);
    v.warm((d) => p.warmer.add(d));
    await p.settleAll();
    const groups = p.groups();
    const pieces = groups.flat().filter((o) => o.name === 'voxel warm piece');
    expect(pieces.length).toBe(9);
    expect(p.warmer.stats().handed['kit-piece']).toBe(9);
    for (const g of groups) expect(g.length).toBeLessThanOrEqual(WARM_GROUP_DRAWS);
    // Held for their compile, hidden again after it.
    for (const m of pieces) expect(m.visible).toBe(false);
    // Kit meshes arriving later hand only the keys not handed yet: none here.
    v.warmKits();
    await p.settleAll();
    expect(p.warmer.stats().handed['kit-piece']).toBe(9);
    // A key already built (drawn) adds none: one kit's three keys built, six held draws; all built, none.
    const built = new Set(kinds.filter((d) => d.material === kinds[0]!.material).map(pieceProgramKey));
    expect(built.size).toBe(3);
    const six = kitPieceWarm(set.kinds(), built, new THREE.Group(), true, () => true)!;
    expect(six.wanted()).toBe(true);
    expect(six.objects!().length).toBe(6);
    expect(kitPieceWarm(set.kinds(), built, new THREE.Group(), true, () => true)).toBeNull();
    v.dispose();
  });

  it('builds 40 model programs handed before the first picture as one compile, the present held until it is through; ready\'s programs settle the frame after', async () => {
    const p = page();
    await p.settleAll();
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    warmShownModels(graph, p.warmer, () => false);
    graph.addEntity('crowd', null);
    const model = new THREE.Group();
    const geo = new THREE.BoxGeometry();
    for (let i = 0; i < 40; i++) {
      const mat = new THREE.MeshStandardMaterial();
      mat.customProgramCacheKey = () => `distinct-${i}`;
      model.add(new THREE.Mesh(geo, mat));
    }
    graph.nodeFor('crowd')!.add(model);
    expect(programsStateOf(p.gate.idle(), p.warmer.stats())).toBe('waiting');
    const states: string[] = [];
    for (let i = 0; i < 6; i++) {
      const held = await p.frame();
      states.push(`${held ? 'held' : 'shown'}:${programsStateOf(p.gate.idle(), p.warmer.stats())}`);
    }
    expect(p.groups().map((g) => g.length)).toEqual([40]);
    expect(p.gate.diagnostics()!.groups).toBe(1);
    // One held frame, then the one that releases the held draws: settled, presented.
    expect(states).toEqual(['held:waiting', 'shown:settled', 'shown:settled', 'shown:settled', 'shown:settled', 'shown:settled']);
    // A model of programs already built adds no compile and holds no frame.
    graph.addEntity('again', null);
    const again = new THREE.Group();
    for (const m of model.children) again.add(new THREE.Mesh(geo, (m as THREE.Mesh).material));
    graph.nodeFor('again')!.add(again);
    expect(await p.frame()).toBe(false);
    expect(p.groups().length).toBe(1);
  });

  it('stops no frame for a world opened while frames present: its shadow stand-ins stay hidden, their programs built one draw a frame', async () => {
    const settled: Precompile = { done: Promise.resolve(), lastProgressAt: () => performance.now(), aside: (draw) => draw(), release: () => undefined };
    /** A page whose first picture was drawn (`live`) or not when the world is opened. */
    const open = async (live: boolean) => {
      const gate = new PrecompileGate(() => false, () => true);
      const warmer = new ProgramWarmer({ idle: () => gate.idle(), goesOn: () => gate.goesOn(), want: () => gate.want(), wantGroups: (g) => gate.wantGroups(g), wantBackground: (g, done, first) => gate.wantBackground(g, done, first), wantShadows: (g, presents, done) => gate.wantShadows(g, presents, done) });
      const passes: (readonly THREE.Object3D[])[] = [];
      let held = 0;
      const frame = async (): Promise<void> => {
        warmer.frame();
        if (gate.holds(() => false, () => settled, (objects) => (passes.push(objects), settled))) held += 1;
        await Promise.resolve();
        await Promise.resolve();
      };
      await frame();
      if (live) gate.presented();
      held = 0;
      const v = chunkView(null, true);
      v.warm((d) => warmer.add(d));
      const seen: boolean[] = [];
      for (let i = 0; i < 60 && (i < 2 || warmer.stats().waiting > 0 || !gate.idle()); i += 1) {
        await frame();
        for (const g of passes) for (const o of g) seen.push(o.visible);
      }
      expect(warmer.stats().waiting).toBe(0);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((x) => !x)).toBe(true);
      v.dispose();
      return { held, passes: passes.map((g) => g.length) };
    };
    const live = await open(true);
    expect(live.held).toBe(0);
    expect(live.passes.every((n) => n === 1)).toBe(true);
    // Before the first picture everything is built that it needs.
    const first = await open(false);
    expect(first.held).toBeGreaterThan(0);
    expect(first.passes.flat().reduce((a, b) => a + b, 0)).toBe(live.passes.length);
  });

  it('hands each kind and pass to the warmer: kit pieces, models, stamped models, voxel surfaces in the view and the shadow maps, far draws', async () => {
    const p = page();
    // A world's view with shadows: its surfaces in each pass and its kits' pieces.
    const v = chunkView(kits(), true);
    v.warm((d) => p.warmer.add(d));
    // The render graph's models, one of them a stamped object.
    const graph = new RenderGraph(new THREE.Scene(), () => false);
    const stamps = new StampedDrawCut();
    stamps.realized({ id: 'house', static: true, components: { model: { asset: { assetId: 'house-model' } } } } as never, 'town');
    warmShownModels(graph, p.warmer, (id) => stamps.isCandidate(id));
    for (const id of ['lamp', 'house']) {
      graph.addEntity(id, null);
      graph.nodeFor(id)!.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ flatShading: id === 'house' })));
    }
    // A far node drawn as a mesh, made after the view was handed over.
    const tri: FarNodeDraw = { level: 2, nx: 1, ny: 1, nz: 0, mesh: { vertexCount: 3, vertices: new Uint8Array(3 * FAR_VERTEX_BYTES).map((_, i) => (i % FAR_VERTEX_BYTES === 0 ? 40 + i : 0)), indices: new Uint16Array([0, 1, 2]), skirtTriangles: 0 } };
    v.far.apply({ added: [tri], removed: [] });
    await p.settleAll();
    const handed = p.warmer.stats().handed;
    const kinds: WarmKind[] = ['kit-piece', 'model', 'stamped-model', 'voxel-colour', 'voxel-shadow', 'far'];
    for (const kind of kinds) expect(handed[kind] ?? 0, kind).toBeGreaterThan(0);
    // The view's surface programs: four paths in the view, which share one shadow program.
    expect(handed['voxel-colour']).toBe(4);
    expect(handed['voxel-shadow']).toBe(1);
    expect([handed.model, handed['stamped-model'], handed.far]).toEqual([1, 1, 1]);
    const all = p.groups().flat();
    // The shadow draws are drawn only by the shadow cameras.
    for (const o of all) if (o.name === 'voxel warm shadow') expect(o.layers.isEnabled(OFF_VIEW_LAYER) && !o.layers.isEnabled(0)).toBe(true);
    expect(named(all, 'voxel warm colour')).toBe(4);
    // Without shadows: the view pass alone.
    const q = page();
    const plain = chunkView(null, false);
    plain.warm((d) => q.warmer.add(d));
    await q.settleAll();
    expect(q.warmer.stats().handed).toEqual({ 'voxel-colour': 4 });
    v.dispose();
    plain.dispose();
    // Disposed with its view: no held draw is left below it.
    expect(v.root.getObjectsByProperty('name', 'voxel warm colour')).toEqual([]);
  });

  it('builds the program a chunk draws with: a held surface draw\'s WGSL is the drawn chunk\'s', () => {
    const v = chunkView(null, true);
    const held: THREE.Mesh[] = [];
    v.warm((d) => {
      if (d.kind === 'voxel-colour' && d.wanted()) held.push(...(d.objects!() as THREE.Mesh[]));
    });
    const s = createWorldStore(grid);
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 6; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    const ids = Array.from({ length: 8 }, (_, i) => i);
    const sections = deriveSectionsWithApron(grid, PLACEHOLDER_RULES, buildApron(s, 0, 0, 0, jobRadius(PLACEHOLDER_RULES)), (out) => s.exportChunk(0, 0, 0, out), 16, ids);
    const j = joinSectionsForDraw(grid.edge, 16, sections.map((r) => r.assembly), v.cells);
    v.set(0, 0, 0, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid });
    let chunk: THREE.Mesh | null = null;
    v.root.traverse((o) => {
      if (o.userData['voxelChunk'] !== undefined) chunk = o as THREE.Mesh;
    });
    const drawn = chunk! as THREE.Mesh;
    const twin = held.find((m) => m.material === drawn.material)!;
    expect(twin).toBeDefined();
    const scene = new THREE.Scene().add(new THREE.HemisphereLight(0xffffff, 0x444444, 1), new THREE.DirectionalLight(0xffffff, 2));
    scene.add(v.root);
    twin.visible = true;
    expect(wgslOf(wgslRenderer(), scene, twin)).toBe(wgslOf(wgslRenderer(), scene, drawn));
    v.dispose();
  });

  it('compiles a group alone: three is handed a root listing the group (parents and matrices untouched, hidden ones shown for the call) and the scene for its lights', async () => {
    const scene = new THREE.Scene();
    const parent = new THREE.Group();
    parent.visible = false;
    scene.add(parent);
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const b = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    b.visible = false;
    a.position.set(5, 0, 0);
    parent.add(a, b);
    scene.updateMatrixWorld(true);
    const seen: { children: THREE.Object3D[]; target: THREE.Object3D | null; visible: boolean[]; autoUpdate: boolean }[] = [];
    const renderer = {
      getRenderTarget: () => null,
      setRenderTarget: () => undefined,
      getMRT: () => null,
      setMRT: () => undefined,
      compileAsync: async (root: THREE.Object3D, _c: THREE.Camera, target: THREE.Object3D | null) => void seen.push({ children: [...root.children], target, visible: root.children.map((o) => o.visible), autoUpdate: root.matrixWorldAutoUpdate }),
    };
    const job = compileIntoTarget(renderer as never, scene, new THREE.PerspectiveCamera(), null, null, [a, b]);
    await job.done;
    expect(seen).toHaveLength(1);
    expect(seen[0]!.children).toEqual([a, b]);
    expect(seen[0]!.target).toBe(scene);
    expect(seen[0]!.visible).toEqual([true, true]);
    expect(seen[0]!.autoUpdate).toBe(false);
    // Nothing moved: still the group's children, as visible as before, where they stood.
    expect([a.parent, b.parent]).toEqual([parent, parent]);
    expect([a.visible, b.visible]).toEqual([true, false]);
    expect(a.matrixWorld.elements[12]).toBe(5);
  });

  it('deduplicates foreground colour draws sharing a program key within a frame and across frames while held, releasing them once idle and adding their keys to built', async () => {
    let idle = false;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const sharedMat = new THREE.MeshStandardMaterial();
    const otherMat = new THREE.MeshStandardMaterial({ flatShading: true });
    const built = new Set<string>();
    const makeMesh = (mat: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), mat);
    const far1 = makeMesh(sharedMat);
    const far2 = makeMesh(sharedMat);
    const far3 = makeMesh(sharedMat);
    const model1 = makeMesh(otherMat);
    const model2 = makeMesh(otherMat);
    let released = 0;
    const wrap = (kind: WarmKind, m: THREE.Mesh) => {
      const inner = meshWarmDraw(kind, () => [m], built);
      return {
        ...inner,
        release: () => {
          released += 1;
          inner.release();
        },
      };
    };
    warmer.add(wrap('far', far1));
    warmer.add(wrap('far', far2));
    warmer.add(wrap('model', model1));
    warmer.add(wrap('model', model2));
    warmer.frame();
    // Same-frame duplicates collapse to one mesh per colour program key.
    expect(groups.flat()).toEqual([far1, model1]);
    expect(warmer.stats().handed).toEqual({ far: 1, model: 1 });
    expect(released).toBe(0);
    // Another draw arriving on a later frame while still held is also skipped, yet remains held until idle.
    warmer.add(wrap('far', far3));
    warmer.frame();
    expect(groups.flat()).toEqual([far1, model1]);
    expect(warmer.stats().handed).toEqual({ far: 1, model: 1 });
    expect(warmer.stats().waiting).toBe(5);
    expect(released).toBe(0);
    // Idle releases every held draw and records its key in built so later draws hand nothing.
    idle = true;
    warmer.frame();
    expect(released).toBe(5);
    expect(built.has(programKeyOf(far1))).toBe(true);
    expect(built.has(programKeyOf(model1))).toBe(true);
    const later = makeMesh(sharedMat);
    warmer.add(wrap('far', later));
    warmer.frame();
    expect(groups.flat()).toEqual([far1, model1]);
    expect(warmer.stats().waiting).toBe(0);
  });

  it('deduplicates background copies sharing a colour program key while in flight so they wait and release together, and never skips rebuild draws', () => {
    const bgGroups: { objs: THREE.Object3D[]; done: () => void }[] = [];
    let gen = 0;
    const warmer = new ProgramWarmer({
      idle: () => false,
      generation: () => gen,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (g, done) => {
        bgGroups.push({ objs: [...g[0]!], done: done ?? (() => undefined) });
      },
    });
    const sharedMat = new THREE.MeshStandardMaterial();
    const rebuildMat = new THREE.MeshStandardMaterial();
    const built = new Set<string>();
    const makeCopy = (mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), mat);
      m.visible = true;
      return { mesh: m, draw: hiddenWarmDraw([m], [m], { kind: 'copies', built }) };
    };
    const c1 = makeCopy(sharedMat);
    const c2 = makeCopy(sharedMat);
    warmer.add(c1.draw);
    warmer.add(c2.draw);
    warmer.frame();
    expect(bgGroups).toHaveLength(1);
    expect(bgGroups[0]!.objs).toEqual([c1.mesh]);
    expect(warmer.stats().handed.copies).toBe(1);
    expect([c1.mesh.visible, c2.mesh.visible]).toEqual([false, false]);
    // A third copy arriving while the first group is still in flight waits on that same group.
    const c3 = makeCopy(sharedMat);
    warmer.add(c3.draw);
    warmer.frame();
    expect(bgGroups).toHaveLength(1);
    expect(c3.mesh.visible).toBe(false);
    // Completing the shared group releases all three copies together.
    bgGroups[0]!.done();
    warmer.frame();
    expect([c1.mesh.visible, c2.mesh.visible, c3.mesh.visible]).toEqual([true, true, true]);
    expect(built.has(programKeyOf(c1.mesh))).toBe(true);
    // Quality rebuild draws are never deduplicated against other in-flight rebuild draws.
    const r1 = new THREE.Mesh(new THREE.BoxGeometry(), rebuildMat);
    const r2 = new THREE.Mesh(new THREE.BoxGeometry(), rebuildMat);
    warmer.add(hiddenWarmDraw([r1], [r1], { kind: 'rebuild' }));
    warmer.add(hiddenWarmDraw([r2], [r2], { kind: 'rebuild' }));
    warmer.frame();
    expect(bgGroups).toHaveLength(2);
    expect(bgGroups[1]!.objs).toEqual([r1, r2]);
    // Nor is a copy against a group handed for the lights before.
    const [c4, c5] = [makeCopy(rebuildMat), makeCopy(rebuildMat)];
    for (const c of [c4, c5]) {
      warmer.add(c.draw);
      warmer.frame();
      gen += 1;
    }
    expect(bgGroups.slice(2).map((g) => g.objs)).toEqual([[c4.mesh], [c5.mesh]]);
  });

  it('deduplicates plain model materials by structural shader key, skips later draws after idle, and invalidates on generation bump', () => {
    let idle = false;
    let gen = 0;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      generation: () => gen,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const built = new Set<string>();
    const geo = new THREE.BoxGeometry();
    const makeModel = (mat: THREE.Material) => new THREE.Mesh(geo, mat);
    const first: THREE.Mesh[] = [];
    for (let i = 0; i < 40; i++) {
      first.push(
        makeModel(
          new THREE.MeshStandardMaterial({
            color: i * 0x050301,
            emissive: i * 0x010203,
            roughness: 0.2 + i * 0.01,
          }),
        ),
      );
    }
    let released = 0;
    const wrap = (kind: WarmKind, m: THREE.Mesh) => {
      const inner = meshWarmDraw(kind, () => [m], built);
      return {
        ...inner,
        release: () => {
          released += 1;
          inner.release();
        },
      };
    };
    for (const m of first) warmer.add(wrap('model', m));
    warmer.frame();
    expect(groups.flat()).toHaveLength(1);
    expect(warmer.stats().handed.model).toBe(1);
    expect(released).toBe(0);
    // Settling promotes the key into fgColourBuilt so later identical plain models release immediately with zero compiles.
    idle = true;
    warmer.frame();
    expect(released).toBe(40);
    const later = makeModel(new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0.9 }));
    warmer.add(wrap('model', later));
    warmer.frame();
    expect(groups.flat()).toHaveLength(1);
    expect(warmer.stats().waiting).toBe(0);
    expect(released).toBe(41);
    // Bumping generation clears fgColourBuilt so the next plain model warms again.
    gen += 1;
    idle = false;
    const afterReset = makeModel(new THREE.MeshStandardMaterial({ color: 0x00ff00, roughness: 0.5 }));
    warmer.add(wrap('model', afterReset));
    warmer.frame();
    expect(groups.flat()).toHaveLength(2);
    expect(warmer.stats().handed.model).toBe(2);
  });

  it('keeps plain materials distinct when shader-relevant properties, flags, or userData differ', () => {
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const built = new Set<string>();
    const geo = new THREE.BoxGeometry();
    const texA = new THREE.Texture();
    texA.wrapS = THREE.ClampToEdgeWrapping;
    const texB = new THREE.Texture();
    texB.wrapS = THREE.RepeatWrapping;

    const base = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ metalness: 0 }));
    const withMapA = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: texA }));
    const withMapB = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: texB }));
    const metal = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ metalness: 0.5 }));
    const doubleSide = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
    const cutout = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    const flat = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ flatShading: true }));
    const customKey = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    (customKey.material as THREE.Material).customProgramCacheKey = () => 'custom';
    const nodeMat = new THREE.MeshStandardMaterial();
    (nodeMat as unknown as { isNodeMaterial?: boolean }).isNodeMaterial = true;
    const nodeMesh = new THREE.Mesh(geo, nodeMat);
    const customUserDataMat = new THREE.MeshStandardMaterial();
    customUserDataMat.userData['customHook'] = true;
    const customUserDataMesh = new THREE.Mesh(geo, customUserDataMat);
    const localLightsMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    localLightsMesh.userData[LOCAL_LIGHTS_KEY] = 'vertex';
    const skelA = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    Object.assign(skelA, { isSkinnedMesh: true, skeleton: { bones: [1, 2] } });
    const skelB = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    Object.assign(skelB, { isSkinnedMesh: true, skeleton: { bones: [1, 2, 3] } });
    const skinGeo32 = new THREE.BoxGeometry();
    skinGeo32.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint32Array(skinGeo32.attributes['position']!.count * 4), 4));
    const skinGeo8 = new THREE.BoxGeometry();
    skinGeo8.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint8Array(skinGeo8.attributes['position']!.count * 4), 4));
    const skinU32 = new THREE.Mesh(skinGeo32, new THREE.MeshStandardMaterial());
    const skinU8 = new THREE.Mesh(skinGeo8, new THREE.MeshStandardMaterial());

    const all = [base, withMapA, withMapB, metal, doubleSide, cutout, flat, customKey, nodeMesh, customUserDataMesh, localLightsMesh, skelA, skelB, skinU32, skinU8];
    for (const m of all) warmer.add(meshWarmDraw('model', () => [m], built));
    warmer.frame();
    expect(groups.flat()).toHaveLength(all.length);
  });

  it('sceneLightingWarmDraw deduplicates visible scene meshes, skips hidden and DRAWN_ELSEWHERE meshes, and clears/re-seeds fgColourBuilt via foreground rebuild', () => {
    let idle = false;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const m1 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x112233 }));
    const m2 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x445566 }));
    const elsewhere = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ flatShading: true }));
    elsewhere.userData[DRAWN_ELSEWHERE_KEY] = true;
    const afterPyramid = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    afterPyramid.userData[AFTER_PYRAMID_KEY] = true;
    const hiddenGroup = new THREE.Group();
    hiddenGroup.visible = false;
    const hiddenMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
    hiddenGroup.add(hiddenMesh);
    const distinct = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ metalness: 0.5 }));
    const removedBeforeWanted = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ wireframe: true }));
    scene.add(m1, m2, elsewhere, afterPyramid, hiddenGroup, distinct, removedBeforeWanted);

    // First warm builds the plain key and settles it into fgColourBuilt.
    const built = new Set<string>();
    warmer.add(meshWarmDraw('model', () => [m1], built));
    warmer.frame();
    expect(groups.flat()).toEqual([m1]);
    idle = true;
    warmer.frame();

    // A scene-wide light joined: sceneLightingWarmDraw snapshots visible unique draws (m1, the one drawn after the depth pyramid, distinct), skipping m2, elsewhere and hiddenMesh.
    idle = false;
    const rebuild = sceneLightingWarmDraw(scene, () => true);
    // Added after snapshot time: must not be collected.
    const addedLater = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ fog: false }));
    scene.add(addedLater);
    // Removed before wanted() runs: must be filtered out.
    scene.remove(removedBeforeWanted);
    warmer.add(rebuild);
    warmer.frame();
    expect(groups.flat()).toEqual([m1, m1, afterPyramid, distinct]);
    expect(warmer.stats().handed.rebuild).toBe(3);

    // Settling promotes m1 and distinct back into fgColourBuilt, so later matching models skip warming.
    idle = true;
    warmer.frame();
    const laterPlain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x778899 }));
    const laterMetal = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ metalness: 0.8 }));
    warmer.add(meshWarmDraw('model', () => [laterPlain], built));
    warmer.add(meshWarmDraw('model', () => [laterMetal], built));
    warmer.frame();
    expect(groups.flat()).toHaveLength(4);
    expect(warmer.stats().waiting).toBe(0);
  });

  it('hides a character batch while its program is built in the background, and shows the next one of the same shape at once', () => {
    const asked: { objs: THREE.Object3D[]; done: () => void }[] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (g, done) => g.forEach((objs, i) => asked.push({ objs: [...objs], done: () => (done as unknown as (i: number) => void)?.(i) })),
    });
    const scene = new THREE.Scene();
    const warm = kindBatchWarm('skinned-batch', new Set());
    const batch = (material: THREE.Material): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      scene.add(m);
      warmer.add(warm(m));
      return m;
    };
    const first = batch(new THREE.MeshStandardMaterial({ color: 0x112233 }));
    warmer.frame();
    expect(first.visible).toBe(false);
    expect(asked.map((a) => a.objs)).toEqual([[first]]);
    asked[0]!.done();
    warmer.frame();
    expect(first.visible).toBe(true);
    // Another character's material of the same shape: three draws it with the program just built.
    const second = batch(new THREE.MeshStandardMaterial({ color: 0x445566 }));
    // Another shape waits for its own.
    const cutout = batch(new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    warmer.frame();
    expect([second.visible, cutout.visible]).toEqual([true, false]);
    expect(asked).toHaveLength(2);
  });

  it('keeps characters from the frames only while nobody sees any: seen, a frame draws each as soon as it can by itself', () => {
    let seen = false;
    const asked: THREE.Object3D[] = [];
    const shown: THREE.Object3D[] = [];
    const built = new Set<string>();
    const warm = kindBatchWarm('skinned-batch', built);
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (g) => void asked.push(...g.flat()),
      goesOn: () => seen,
      shown: (objects) => void shown.push(...objects),
    });
    const scene = new THREE.Scene();
    const batch = (material: THREE.Material): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      scene.add(m);
      warmer.add(warm(m));
      warmer.frame();
      return m;
    };
    const unseen = batch(new THREE.MeshStandardMaterial());
    expect([unseen.visible, asked]).toEqual([false, [unseen]]);
    seen = true;
    const late = batch(new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    // Both are the frames' now; the first one's program goes on being built, and counts for none before it is.
    expect([unseen.visible, late.visible, asked, shown, built.size, warmer.stats().waiting]).toEqual([true, true, [unseen], [unseen], 0, 0]);
  });

  it('asks for what the picture lacks, for what is kept from it and for the rest as such, each in the order it came', () => {
    const asked: string[] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (g, _done, need) => void asked.push(...g.map((objs) => `${need} ${objs.map((o) => o.name).join('+')}`)),
      goesOn: () => true,
    });
    const scene = new THREE.Scene();
    const mesh = (name: string, material: THREE.Material): THREE.Mesh => {
      const m = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), material), { name });
      scene.add(m);
      return m;
    };
    warmer.add(hiddenWarmDraw([], [mesh('spark', new THREE.MeshBasicMaterial())], { kind: 'effects' }));
    warmer.add(kindBatchWarm('sprites', new Set())(mesh('fern', new THREE.MeshLambertMaterial())));
    for (const name of ['sleeve', 'glass']) warmer.add(awaitedWarmDraw('first-draw', mesh(name, new THREE.MeshNormalMaterial()), () => undefined));
    warmer.frame();
    expect(asked).toEqual(['missing sleeve', 'missing glass', 'kept fern', 'ahead spark']);
  });

  it('has builds hurried while something a draw keeps from the picture has been missing for a moment, not for what nobody misses', () => {
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    let hurried = 0;
    const built: (() => void)[] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (_g, done) => void built.push(() => done?.(true)),
      hurry: () => void (hurried += 1),
    });
    const frame = (later: number): number => {
      now += later;
      hurried = 0;
      warmer.frame();
      return hurried;
    };
    const mesh = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const scene = new THREE.Scene();
    // An effect that may play later is missing from no picture.
    warmer.add(hiddenWarmDraw([], [mesh()], { kind: 'effects' }));
    expect([frame(0), frame(MISSED_MS)]).toEqual([0, 0]);
    const character = mesh();
    scene.add(character);
    warmer.add(kindBatchWarm('skinned-batch', new Set())(character));
    expect([frame(0), frame(MISSED_MS - 1), frame(1), frame(16)]).toEqual([0, 0, 1, 1]);
    built.at(-1)!();
    expect([frame(16), character.visible]).toEqual([0, true]);
    clock.mockRestore();
  });

  it('hands a batch of sprites over with its shadow\'s program, and says when it is drawn from then on', () => {
    const waits: (() => void)[] = [];
    const shadows: THREE.Object3D[][] = [];
    const shown: THREE.Object3D[] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (_g, done) => void waits.push(() => done?.(true)),
      wantShadows: (g, _presents, done) => {
        shadows.push(...g.map((objs) => [...objs]));
        waits.push(() => done?.(true));
      },
      shown: (objects) => void shown.push(...objects),
    });
    const scene = new THREE.Scene();
    const warm = kindBatchWarm('sprites', new Set());
    const batch = (castShadow: boolean): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial());
      m.castShadow = castShadow;
      scene.add(m);
      warmer.add(warm(m));
      return m;
    };
    const casts = batch(true);
    warmer.frame();
    expect([casts.visible, shadows, shown]).toEqual([false, [[casts]], []]);
    for (const done of waits.splice(0)) done();
    warmer.frame();
    expect([casts.visible, shown]).toEqual([true, [casts]]);
    // The next one waits for nothing: it is in the maps from the frame it comes in.
    const next = batch(true);
    warmer.frame();
    expect([next.visible, shadows.length, shown.length]).toEqual([true, 1, 1]);
  });

  it('has the first picture wait for what a draw keeps from it, its shadow with it; what comes once it is late is built while frames present', () => {
    let starting = true;
    const before: THREE.Object3D[][] = [];
    const meanwhile: THREE.Object3D[][] = [];
    const shadows: [THREE.Object3D[], boolean][] = [];
    const warmer = new ProgramWarmer({
      idle: () => false,
      starting: () => starting,
      want: () => undefined,
      wantGroups: (g) => void before.push(...g.map((objs) => [...objs])),
      wantBackground: (g) => void meanwhile.push(...g.map((objs) => [...objs])),
      wantShadows: (g, presents) => void shadows.push(...g.map((objs): [THREE.Object3D[], boolean] => [[...objs], presents])),
    });
    const scene = new THREE.Scene();
    const mesh = (material: THREE.Material): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      scene.add(m);
      return m;
    };
    const character = mesh(new THREE.MeshStandardMaterial());
    const sprite = mesh(new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    sprite.castShadow = true;
    const spark = mesh(new THREE.MeshStandardMaterial({ transparent: true }));
    warmer.add(kindBatchWarm('skinned-batch', new Set())(character));
    warmer.add(kindBatchWarm('sprites', new Set())(sprite));
    // An effect that may play later is missing from no picture.
    warmer.add(hiddenWarmDraw([], [spark], { kind: 'effects' }));
    warmer.frame();
    expect(before).toEqual([[character, sprite]]);
    expect(meanwhile).toEqual([[spark]]);
    expect(shadows).toEqual([[[sprite], false]]);
    starting = false;
    const late = mesh(new THREE.MeshStandardMaterial({ alphaTest: 0.5, flatShading: true }));
    late.castShadow = true;
    late.geometry.deleteAttribute('uv');
    warmer.add(kindBatchWarm('sprites', new Set())(late));
    warmer.frame();
    expect(before).toHaveLength(1);
    expect(meanwhile).toEqual([[spark], [late]]);
    expect(shadows.slice(1)).toEqual([[[late], true]]);
  });

  it('shows a held draw once its own group is built, whatever is still being built beside it', () => {
    const told: ((ok?: boolean) => void)[] = [];
    const warmer = new ProgramWarmer({ idle: () => false, want: () => undefined, wantGroups: (_g, done) => void told.push(done!) });
    const shown: string[] = [];
    const model = (name: string, material: THREE.Material): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      warmer.add({ kind: 'model', wanted: () => true, objects: () => [m], hold: () => undefined, release: () => void shown.push(name), alive: () => true });
      warmer.frame();
    };
    model('slow', new THREE.MeshStandardMaterial());
    model('quick', new THREE.MeshStandardMaterial({ flatShading: true }));
    // One that shares the first one's program waits for that group, asking for none of its own.
    model('like the slow one', new THREE.MeshStandardMaterial({ color: 0x112233 }));
    expect(told).toHaveLength(2);
    told[1]!(true);
    warmer.frame();
    expect(shown).toEqual(['quick']);
    told[0]!(true);
    warmer.frame();
    expect(shown).toEqual(['quick', 'slow', 'like the slow one']);
    model('later', new THREE.MeshStandardMaterial({ color: 0x445566 }));
    expect([told.length, shown.at(-1)]).toEqual([2, 'later']);
  });

  it('counts a program as there once it is built for the lights of now: a build for those before says nothing of it', () => {
    let gen = 0;
    const told: ((ok?: boolean) => void)[] = [];
    const warmer = new ProgramWarmer({ idle: () => false, generation: () => gen, want: () => undefined, wantGroups: (_g, done) => void told.push(done!) });
    const scene = new THREE.Scene();
    const shown: string[] = [];
    const model = (name: string): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
      scene.add(m);
      warmer.add({ kind: 'model', wanted: () => true, objects: () => [m], hold: () => undefined, release: () => void shown.push(name), alive: () => true });
      warmer.frame();
    };
    model('before');
    // The lights changed: all of it is built again.
    gen = 1;
    warmer.add(sceneLightingWarmDraw(scene, () => true));
    warmer.frame();
    expect(told).toHaveLength(2);
    told[0]!(true);
    warmer.frame();
    model('after');
    expect(shown).toEqual(['before']);
    told[1]!(true);
    warmer.frame();
    expect(shown).toEqual(['before', 'after']);
    // Changed with nothing built again: what comes next has its own build, whichever of those before is still under way.
    gen = 2;
    model('second');
    gen = 3;
    model('third');
    expect(told).toHaveLength(4);
    told[2]!(true);
    warmer.frame();
    model('fourth');
    expect([told.length, shown.at(-1)]).toEqual([4, 'second']);
    gen = 4;
    warmer.frame();
    told[3]!(true);
    warmer.frame();
    expect(shown.slice(2)).toEqual(['second', 'third', 'fourth']);
    model('fifth');
    expect(told).toHaveLength(5);
  });

  it('re-warms hidden or parent-hidden foreground model and skinned-batch reps on rebuild while skipping detached ones', () => {
    let idle = false;
    let gen = 0;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      generation: () => gen,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const visiblePlain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x111111 }));
    const hiddenModel = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ flatShading: true }));
    const hiddenParent = new THREE.Group();
    const instanced = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ metalness: 0.4 }), 2);
    const detached = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ wireframe: true }));
    hiddenParent.add(instanced);
    scene.add(visiblePlain, hiddenModel, hiddenParent, detached);

    const built = new Set<string>();
    warmer.add(meshWarmDraw('model', () => [visiblePlain, hiddenModel, detached], built));
    warmer.add(meshWarmDraw('skinned-batch', () => [instanced], built));
    warmer.frame();
    expect(groups.flat()).toEqual([visiblePlain, hiddenModel, detached, instanced]);
    idle = true;
    warmer.frame();

    // Hide the model, hide the instanced mesh's parent, detach one mesh, and bump generation before a lighting rebuild.
    gen += 1;
    hiddenModel.visible = false;
    hiddenParent.visible = false;
    scene.remove(detached);
    groups.length = 0;
    idle = false;
    warmer.add(sceneLightingWarmDraw(scene, () => true));
    warmer.frame();
    // Visible snapshot supplies visiblePlain once; fgColourReps survives generation resets and adds hiddenModel and instanced (not detached, not duplicating visiblePlain).
    expect(groups.flat()).toEqual([visiblePlain, hiddenModel, instanced]);
  });

  it('dedupedSceneCasters names one caster a shadow program, of what is drawn and of what else is handed', () => {
    const scene = new THREE.Scene();
    const mesh = (geometry: THREE.BufferGeometry, casts = true, side: THREE.Side = THREE.FrontSide): THREE.Mesh => {
      const m = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ side }));
      m.castShadow = casts;
      return m;
    };
    const bare = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    const [box, same, other, none, hidden, level] = [mesh(new THREE.BoxGeometry()), mesh(new THREE.BoxGeometry()), mesh(bare), mesh(new THREE.BoxGeometry(), false, THREE.DoubleSide), mesh(bare.clone().setIndex([0, 1, 2])), mesh(new THREE.BoxGeometry(), true, THREE.DoubleSide)];
    hidden!.visible = false;
    scene.add(none!, box!, same!, other!, hidden!);
    expect(dedupedSceneCasters(scene, [])).toEqual([box, other]);
    expect(dedupedSceneCasters(scene, [same!, level!])).toEqual([box, other, level]);
  });

  it('dedupedSceneDrawables deduplicates plain meshes, preserves distinct drawables, and respects camera layers without stopping recursion', () => {
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const m1 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x112233 }));
    const m2 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x445566 }));
    const multi = new THREE.Mesh(geo, [new THREE.MeshStandardMaterial({ color: 0x111111 }), new THREE.MeshStandardMaterial({ color: 0x222222 })]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial());
    const elsewhere = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ flatShading: true }));
    elsewhere.userData[DRAWN_ELSEWHERE_KEY] = true;
    const afterPyramid = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    afterPyramid.userData[AFTER_PYRAMID_KEY] = true;
    const offLayerGroup = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ wireframe: true }));
    offLayerGroup.layers.set(OFF_VIEW_LAYER);
    const childOnViewLayer = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ metalness: 0.9 }));
    offLayerGroup.add(childOnViewLayer);
    const hiddenGroup = new THREE.Group();
    hiddenGroup.visible = false;
    hiddenGroup.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide })));
    scene.add(m1, m2, multi, line, elsewhere, afterPyramid, offLayerGroup, hiddenGroup);

    const camera = new THREE.PerspectiveCamera();
    camera.layers.set(0);
    expect(dedupedSceneDrawables(scene, camera), 'one drawn after the depth pyramid is a draw of the frame like any other').toEqual([m1, multi, line, afterPyramid, childOnViewLayer]);
  });

  it('compileIntoTarget increments renderer.info.calls before compileAsync', async () => {
    let callsAtCompile = -1;
    const renderer = {
      info: { calls: 1 },
      getRenderTarget: () => null,
      setRenderTarget: () => undefined,
      getMRT: () => null,
      setMRT: () => undefined,
      compileAsync: async () => {
        callsAtCompile = renderer.info.calls;
      },
    };
    const job = compileIntoTarget(renderer as never, new THREE.Scene(), new THREE.PerspectiveCamera(), null, null);
    await job.done;
    expect(callsAtCompile).toBe(2);
  });

  it('refreshes a detached fgColourReps entry when an attached model with the same plain key is handed', () => {
    let idle = false;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const first = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x111111 }));
    const replacement = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x222222 }));
    scene.add(first, replacement);

    const built = new Set<string>();
    warmer.add(meshWarmDraw('model', () => [first], built));
    warmer.frame();
    idle = true;
    warmer.frame();

    // Detach the first warmed rep, then hand an attached mesh sharing its plain key (skipped by fgColourBuilt).
    scene.remove(first);
    warmer.add(meshWarmDraw('model', () => [replacement], built));
    warmer.frame();

    // Hide the replacement and trigger a foreground lighting rebuild: it must still be re-warmed.
    replacement.visible = false;
    groups.length = 0;
    idle = false;
    warmer.add(sceneLightingWarmDraw(scene, () => true));
    warmer.frame();
    expect(groups.flat()).toEqual([replacement]);
  });

  it('evicts cached foreground colour keys via forgetObject so re-streamed clones re-warm', () => {
    let idle = false;
    const groups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      generation: () => 0,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
    });
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const first = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x223344 }));
    const clone = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x8899aa }));
    scene.add(first, clone);

    warmer.add(meshWarmDraw('model', () => [first], new Set()));
    warmer.frame();
    idle = true;
    warmer.frame();
    expect(groups.flat()).toEqual([first]);

    // While still cached, a matching clone skips warm-up.
    groups.length = 0;
    warmer.add(meshWarmDraw('model', () => [clone], new Set()));
    warmer.frame();
    expect(groups).toHaveLength(0);

    // After three releases first's build, a fresh clone must be warmed again.
    warmer.forgetObject(first);
    idle = false;
    warmer.add(meshWarmDraw('model', () => [clone], new Set()));
    warmer.frame();
    expect(groups.flat()).toEqual([clone]);
  });

  it('keeps distinct fallback warm keys for bone count, instanceColor, morphs, and object marks', () => {
    const scene = new THREE.Scene();
    const nodeMat = new MeshStandardNodeMaterial();
    const makeSkinned = (boneCount: number): THREE.SkinnedMesh => {
      const m = new THREE.SkinnedMesh(new THREE.BoxGeometry(), nodeMat);
      m.skeleton = { bones: Array.from({ length: boneCount }, () => new THREE.Bone()) } as unknown as THREE.Skeleton;
      return m;
    };
    const sk2 = makeSkinned(2);
    const sk4 = makeSkinned(4);
    const instPlain = new THREE.InstancedMesh(new THREE.BoxGeometry(), nodeMat, 2);
    const instColored = new THREE.InstancedMesh(new THREE.BoxGeometry(), nodeMat, 2);
    instColored.setColorAt(0, new THREE.Color(1, 0, 0));
    const morphGeoA = new THREE.BoxGeometry();
    morphGeoA.morphAttributes['position'] = [new THREE.Float32BufferAttribute(morphGeoA.getAttribute('position').array.slice(), 3)];
    const morphGeoB = new THREE.BoxGeometry();
    morphGeoB.morphAttributes['position'] = [
      new THREE.Float32BufferAttribute(morphGeoB.getAttribute('position').array.slice(), 3),
      new THREE.Float32BufferAttribute(morphGeoB.getAttribute('position').array.slice(), 3),
    ];
    const morphA = new THREE.Mesh(morphGeoA, nodeMat);
    const morphB = new THREE.Mesh(morphGeoB, nodeMat);
    const plain = new THREE.Mesh(new THREE.BoxGeometry(), nodeMat);
    const localOff = new THREE.Mesh(new THREE.BoxGeometry(), nodeMat);
    localOff.userData[LOCAL_LIGHTS_KEY] = 'none';
    const surfRead = new THREE.Mesh(new THREE.BoxGeometry(), nodeMat);
    surfRead.userData[SURFACE_READ_KEY] = 'read';
    const seeThroughOff = new THREE.Mesh(new THREE.BoxGeometry(), nodeMat);
    seeThroughOff.userData[SEE_THROUGH_KEY] = false;
    scene.add(sk2, sk4, instPlain, instColored, morphA, morphB, plain, localOff, surfRead, seeThroughOff);
    expect(dedupedSceneDrawables(scene)).toHaveLength(10);
  });

  it('does not cache foreground or shadow keys when a compile or shadow group fails', () => {
    let idle = false;
    let gen = 0;
    const groups: THREE.Object3D[][] = [];
    const shadowDone: Array<(ok?: boolean) => void> = [];
    const warmer = new ProgramWarmer({
      idle: () => idle,
      generation: () => gen,
      want: () => undefined,
      wantGroups: (g) => {
        for (const x of g) groups.push([...x]);
      },
      wantBackground: (g, done) => {
        for (const x of g) groups.push([...x]);
        done?.(true);
      },
      wantShadows: (g, _presents, done) => {
        for (const x of g) groups.push([...x]);
        if (done !== undefined) shadowDone.push(done);
      },
    });
    const scene = new THREE.Scene();
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x334455 }));
    m.castShadow = true;
    scene.add(m);
    warmer.add(meshWarmDraw('model', () => [m], new Set()));
    warmer.frame();
    // Precompile gate bumps generation on failure before settling idle.
    gen += 1;
    idle = true;
    warmer.frame();
    groups.length = 0;
    idle = false;
    warmer.add(meshWarmDraw('model', () => [m], new Set()));
    warmer.frame();
    expect(groups.flat()).toEqual([m]);

    // Failed shadow group (ok=false) must not mark shadowBuilt.
    groups.length = 0;
    shadowDone.length = 0;
    idle = true;
    warmer.frame();
    const shadowMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x556677 }));
    shadowMesh.castShadow = true;
    warmer.add({ kind: 'copies', background: true, wanted: () => true, objects: () => [shadowMesh], hold: () => undefined, release: () => undefined, alive: () => true });
    warmer.frame();
    expect(shadowDone).toHaveLength(1);
    shadowDone[0]!(false);
    warmer.frame();
    groups.length = 0;
    shadowDone.length = 0;
    warmer.add({ kind: 'copies', background: true, wanted: () => true, objects: () => [shadowMesh], hold: () => undefined, release: () => undefined, alive: () => true });
    warmer.frame();
    expect(shadowDone).toHaveLength(1);
  });

  it('hands the program that carves near surfaces over once relief is asked for, whether the view was handed over before or after, once', () => {
    for (const first of ['warm', 'relief']) {
      const view = chunkView(null, true, pooling);
      const carving: WarmDraw[] = [];
      const warm = (): void => view.warm((d) => void (d.wanted() && d.objects!().some((o) => (o as THREE.Mesh).geometry.getAttribute(LATTICE_ATTRIBUTE) !== undefined) && carving.push(d)));
      const relief = (n: number): void => view.setRelief({ n, radius: 32 });
      relief(0);
      if (first === 'warm') warm();
      expect([carving.length, view.reliefStats()]).toEqual([0, null]);
      relief(4);
      if (first === 'relief') warm();
      relief(2);
      expect(carving.map((d) => [d.kind, d.background])).toEqual([['voxel-ground', true]]);
      view.dispose();
    }
  });

  it('reads a material\'s program key once a pass however many draws use it, and again the next pass', async () => {
    const p = page();
    const material = new THREE.MeshStandardMaterial();
    let asked = 0;
    material.customProgramCacheKey = () => {
      asked += 1;
      return 'look';
    };
    const scene = new THREE.Scene();
    const draw = (): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      scene.add(m);
      return m;
    };
    const built = new Set<string>();
    for (let i = 0; i < 50; i += 1) p.warmer.add(meshWarmDraw('model', () => [draw()], built));
    p.warmer.frame();
    expect(asked).toBe(1);
    // The material reads a texture from now on: the next pass keys it anew, so a new draw of it is built too.
    const before = p.warmer.stats().handed.model!;
    material.map = new THREE.Texture();
    p.warmer.add(meshWarmDraw('model', () => [draw()], built));
    p.warmer.frame();
    expect(asked).toBe(2);
    expect(p.warmer.stats().handed.model).toBe(before + 1);
  });

  it('builds the program that carves near surfaces when a quality level that asks for relief comes on, not before', () => {
    const scene = new THREE.Scene();
    const handed: (string | undefined)[] = [];
    const draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => pooling, report: () => undefined, shadows: true, warm: (d) => void handed.push(d.kind) });
    const batch = { world: 'w', edge: grid.edge, chunks: [], swaps: [], sentAt: 0, joinMs: 0 };
    const ground = (): number => handed.filter((k) => k === 'voxel-ground').length;
    // The surfaces', and that of their depth alone.
    draws.receive({ ...batch, relief: { n: 0, radius: 0 } });
    expect(ground()).toBe(2);
    draws.receive({ ...batch, relief: { n: 2, radius: 32 } });
    expect(ground()).toBe(3);
    draws.receive({ ...batch, relief: { n: 4, radius: 48 } });
    expect(ground()).toBe(3);
    draws.dispose();
  });
});
