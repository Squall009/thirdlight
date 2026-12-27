/**
 * Instance sets' impostors, drawn from the scatter rules' one store (scatter-host.ts) with a real store, a real model
 * realization (the model parsed by the pinned GLTFLoader) and a stub renderer for the bakes: a model only a set asks an
 * impostor of keeps its waiting atlas through the stored copies' once-a-frame step until it is baked; the set is then
 * made again with the quad as its last level, kept out to its end when its world gives it one (else the model's cull
 * level stays past it); loaded and let-go sets move the store's holds up and down, and the atlas is freed once no set
 * or rule wants it; two sets and a scatter rule on one model share one atlas.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createResourceManager } from '@thirdlight/runtime';
import { INSTANCE_FLOATS, type DressingSpecies, type ShippedPlant } from '@thirdlight/project-model';

import { GPU_COPIES_KEY, type CopyBandEnd, type GpuCopySet } from './copies-gpu';
import { createGltfLoaderPort } from './gltf-loader';
import { IMPOSTOR_FRAMES, impostorAtlasBytes, type ImpostorStoreDiagnostics } from './impostor';
import { TAN_HALF_REFERENCE } from './instance-lod';
import { LodTuning } from './lod-switch';
import { createModelsRealization, type ModelsRealization } from './models';
import { createScatterHost, type ScatterHost } from './scatter-host';
import { buildGlb } from './test-glb';
import { CullView, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import { eyeAt } from './view-eyes';

const VIEWS = IMPOSTOR_FRAMES * IMPOSTOR_FRAMES;
const DIGEST = 'd62fc659f569b42c0f828ebf08eac661b5afe4312f81266a178ea3d3e25678be';
const BUFFER = 'b'.repeat(64);
/** The test GLB's one triangle (0,0,0), (1,0,0), (0,1,0): its bounding sphere's radius. */
const RADIUS = Math.SQRT1_2;
/** The impostor from 50 m, the model culled from 150 m. */
const SIZE = RADIUS / (TAN_HALF_REFERENCE * 50);
const CULL = RADIUS / (TAN_HALF_REFERENCE * 150);
/** A world's end far past the copies. */
const END: CopyBandEnd = { metresPerSize: 2000, min: 1000, max: 2000, share: 0.1, fadeS: 0.5 };
/** Copies 10 m, 100 m and 400 m along +x from the camera at the origin. */
const XS = [10, 100, 400];

/** The page's renderer as far as a bake uses it (each view drawn and nothing else). */
function stubRenderer(): unknown {
  let target: THREE.RenderTarget | null = null;
  let mrt: unknown = null;
  return {
    autoClear: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
    getMRT: () => mrt,
    setMRT: (m: unknown) => void (mrt = m),
    setClearColor: () => undefined,
    getClearColor: (c: THREE.Color) => c,
    getClearAlpha: () => 1,
    clear: () => undefined,
    render: () => undefined,
  };
}

function copies(): ArrayBuffer {
  const f = new Float32Array(XS.length * INSTANCE_FLOATS);
  XS.forEach((x, i) => f.set([x, 0, 0, 0, 0, 0, 1, 1, 1, 1], i * INSTANCE_FLOATS));
  return f.buffer;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('instance sets\' impostors from the page\'s one store', () => {
  let host: ScatterHost;
  let r: ModelsRealization;
  let rendererOn = true;
  const renderer = stubRenderer();
  const ends = new Map<string, CopyBandEnd>();
  const problems: string[] = [];

  /** Sets on the model `rock` (`impostorSize`; null: none), their ends from `ends`. */
  const sets = (ids: string[], impostorSize: number | null) => ({
    models: new Map<string, string>(),
    animations: new Map(),
    instances: new Map(ids.map((id) => [id, { assetId: 'rock', buffer: BUFFER, count: XS.length, ...(impostorSize !== null ? { impostorSize } : {}) }])),
  });
  const store = (): ImpostorStoreDiagnostics => {
    const d: { scatter?: { impostors: ImpostorStoreDiagnostics } } = {};
    host.diagnostics(d as never);
    return d.scatter?.impostors ?? ({ baked: 0, waiting: 0, failed: 0, overBudget: 0, bytes: 0, held: 0 } as ImpostorStoreDiagnostics);
  };
  const entries = (d: ImpostorStoreDiagnostics): number => d.baked + d.waiting + d.overBudget + d.failed;
  const frames = (n: number): void => {
    for (let k = 0; k < n; k++) host.stored.update();
  };
  const gpuSet = (id: string): GpuCopySet => {
    const built = r.instanceSet(id) as unknown as { drawMeshes: THREE.Mesh[] } | null;
    expect(built, id).not.toBeNull();
    return (built!.drawMeshes[0]!.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set;
  };
  /** The set's copies by level, and those culled, seen from the origin looking along +x. */
  const levels = (id: string): { byLevel: number[]; culled: number } => {
    const s = gpuSet(id);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
    cam.position.set(0, 1, 0);
    cam.lookAt(100, 1, 0);
    cam.updateMatrixWorld();
    const v = new CullView();
    v.set(cam);
    s.group.updateMatrixWorld(true);
    for (const g of new Set(s.meshes.map((m) => (m.userData[VIEW_CULL_KEY] as ViewCullable).group!))) g.cull(v);
    const st = s.stats();
    return { byLevel: st.byLevel, culled: st.culled };
  };
  const hasQuad = (id: string): boolean => gpuSet(id).meshes.some((m) => (m.material as THREE.Material).name === 'impostor:rock');
  const added = async (ids: string[], impostorSize: number | null = SIZE): Promise<void> => {
    r.addEntities(sets(ids, impostorSize));
    for (let i = 0; i < 50 && ids.some((id) => r.instanceSet(id) === null); i++) await tick();
  };

  beforeEach(async () => {
    vi.spyOn(performance, 'now').mockReturnValue(0);
    rendererOn = true;
    ends.clear();
    problems.length = 0;
    let realization: ModelsRealization | null = null;
    host = createScatterHost({
      template: (assetId, piece, onReady, lod) => realization?.blockInstance?.(assetId, piece, onReady, lod) ?? null,
      dress: () => null,
      place: () => undefined,
      shapeChanged: () => undefined,
      tuning: new LodTuning(),
      renderer: () => (rendererOn ? (renderer as never) : null),
      impostorBudgetBytes: () => impostorAtlasBytes() * 4,
      impostorProblem: (code) => void problems.push(code),
      changed: () => undefined,
      drawn: true,
    });
    const glb = buildGlb({ clip: false });
    const made = createModelsRealization({
      schemaVersion: 3,
      models: {
        assets: [{ assetId: 'rock', version: 1, sourceDigest: DIGEST, lod: { cullSize: CULL } }],
        animation: [],
        resolveBytes: () => Promise.resolve(glb.slice().buffer),
        resolveBuffer: () => Promise.resolve(copies()),
      },
      loader: createGltfLoaderPort(),
      modelEntities: new Map(),
      modelAnimationEntities: new Map(),
      allowAbsent: true,
      resources: createResourceManager(),
      holderFor: () => new THREE.Group(),
      viewFor: () => null,
      instanceEnd: (id) => ends.get(id) ?? null,
      impostors: host.setImpostors,
    });
    if (!made.ok) throw new Error(made.error.message);
    realization = r = made.realization;
  });

  afterEach(() => {
    r.dispose();
    host.dispose();
    vi.restoreAllMocks();
  });

  it('keeps a set-only model\'s waiting atlas through each frame\'s step until baked; the set is then made again with the quad as its last level, out to its end', async () => {
    ends.set('far', END);
    rendererOn = false;
    await added(['far', 'near']);
    // Both sets ask the one store; no scatter rule names the model, and each frame's step lets go of what none wants.
    expect(store()).toMatchObject({ waiting: 1, baked: 0, held: 0 });
    frames(10);
    expect(store()).toMatchObject({ waiting: 1, baked: 0 });
    // Until baked: the model's levels, the far copy past the model's cull level kept at its last level inside an end.
    expect(hasQuad('far')).toBe(false);
    expect(levels('far')).toEqual({ byLevel: [3], culled: 0 });
    expect(levels('near')).toEqual({ byLevel: [2, 0], culled: 1 });
    rendererOn = true;
    frames(VIEWS + 4);
    expect(store()).toMatchObject({ baked: 1, waiting: 0, held: 2, bytes: impostorAtlasBytes() });
    expect(hasQuad('far') && hasQuad('near')).toBe(true);
    // The quad is the last level: from 50 m on. With an end it is kept out to the end (keepLastLevel); without one the
    // model's cull level still stands past it.
    expect(levels('far')).toEqual({ byLevel: [1, 2], culled: 0 });
    expect(levels('near')).toEqual({ byLevel: [1, 1, 0], culled: 1 });
    // Let go: the holds go with the sets, then the atlas.
    r.removeEntities(new Set(['far']));
    expect(store()).toMatchObject({ baked: 1, held: 1 });
    r.removeEntities(new Set(['near']));
    frames(1);
    expect(store()).toMatchObject({ baked: 0, waiting: 0, held: 0, bytes: 0 });
    expect(problems).toEqual([]);
  });

  it('a set without impostorSize keeps the model\'s levels and wants no atlas', async () => {
    ends.set('plain', END);
    await added(['plain'], null);
    frames(VIEWS + 4);
    expect(entries(store())).toBe(0);
    expect(hasQuad('plain')).toBe(false);
    expect(levels('plain')).toEqual({ byLevel: [2, 0], culled: 1 });
  });

  it('two sets and a scatter rule on one model share one atlas; held and let-go sets move its holds; freed once none wants it', async () => {
    const species: DressingSpecies = { model: 'rock', class: 'large', density: 0.02, spacing: 6, scale: [1, 1], impostorSize: SIZE };
    const plant = (x: number): ShippedPlant => ({ dressing: 'woods', species: 0, at: [x, 0, 0], yaw: 0, scale: 1 });
    host.plants.setTable({ dressings: [{ dressingId: 'woods', species: [species] }], materials: [[3, 0]] });
    host.plants.setWorld('w', [plant(20), plant(300)]);
    host.plants.update(eyeAt(0, 0, 0), () => 1000);
    await added(['a', 'b']);
    frames(VIEWS + 8);
    const baked = store();
    expect(entries(baked)).toBe(1);
    expect(baked).toMatchObject({ baked: 1, bytes: impostorAtlasBytes() });
    // The two sets and the rule's set draw the quad.
    expect(hasQuad('a') && hasQuad('b')).toBe(true);
    expect(baked.held).toBe(3);
    r.removeEntities(new Set(['a']));
    expect(store().held).toBe(2);
    r.removeEntities(new Set(['b']));
    frames(2);
    // The rule still wants it.
    expect(store()).toMatchObject({ baked: 1, held: 1 });
    // A set loaded again holds it again at once.
    await added(['c']);
    expect(hasQuad('c')).toBe(true);
    expect(store().held).toBe(2);
    r.removeEntities(new Set(['c']));
    host.plants.setTable(null);
    host.plants.update(eyeAt(0, 0, 0), () => 1000);
    frames(4);
    expect(store()).toMatchObject({ baked: 0, held: 0, bytes: 0 });
  });
});
