/**
 * Instance sets of one model drawn through the model's shared draws (`copy-share.ts`, `copy-rows.ts`'s shares):
 * real copy sets (`copies-gpu.ts`) adopted by the real culled-instance table, culled by the real view culler, 300 sets
 * of 30 models. A frame's draws are the meshes three's walk would draw. The selection pass is run on the page from the
 * selection data the table wrote (the kernel's addressing: chunks, headers, floats, the share's fields), with the
 * selection rule's CPU reference (`selectCopy`), and its lists' counts compared with the same sets drawn on their own.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { instanceSetsDiagnostics } from './adapter-diagnostics';
import { buildGpuCopySet, type GpuCopySetHandle, type GpuCopySetOptions } from './copies-gpu';
import { COPY_ROW_FLOATS, selectCopy } from './copy-rows-rule';
import { NO_OUTPUT } from './copy-rows-select';
import { ModelShares } from './copy-share';
import { LodTuning } from './lod-switch';
import { MATERIAL_IDS_KEY, OVERRIDES_KEY, RUNTIME_VALUES_KEY } from './material-graph';
import { SOURCE_MATERIAL_KEY } from './material-keys';
import { InstanceOcclusion } from './occlusion-instances';
import { hiddenWarmDraw, meshesBelow, oneByProgramKey, ProgramWarmer, programKeyOf, type WarmDraw } from './program-warmer';
import { RenderGraph } from './render-graph';
import { wgslRenderer } from './test-wgsl';
import { VIEW_CULL_KEY, VIEW_REST_TURNS, ViewCuller, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';
import { WIND_REACH_KEY, WIND_STILL_ATTRIBUTE } from './wind-reach';
import type { EyeNodes } from './view-eyes';

const MODELS = 30;
const SETS = 300;
const COPIES = 20;
/** The project's LOD tuning, one for every set (as the realization hands its sets). */
const TUNING = new LodTuning();

/** Each model's pieces, shared by its sets (as a model file's are): two levels of two meshes, sized by the model. */
const pieces = Array.from({ length: MODELS }, (_, k) => {
  const s = 1 + k * 0.05;
  return {
    material: new MeshStandardNodeMaterial(),
    levels: [
      [new THREE.BoxGeometry(2 * s, 2 * s, 2 * s), new THREE.BoxGeometry(s, 4 * s, s)],
      [new THREE.BoxGeometry(1.6 * s, 1.6 * s, 1.6 * s), new THREE.BoxGeometry(0.8 * s, 3.2 * s, 0.8 * s)],
    ],
  };
});

function template(model: number, far = 30): ModelInstance {
  const p = pieces[model]!;
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  p.levels.forEach((geoms, i) => {
    const level = new THREE.Group();
    for (const g of geoms) level.add(new THREE.Mesh(g, p.material));
    lod.addLevel(level, i === 0 ? 0 : far);
  });
  root.add(lod);
  return { glbRoot: root } as unknown as ModelInstance;
}

/** `COPIES` copies over the square of side `side` at (x0, z0), turned and scaled by a fixed hash. */
function scattered(x0: number, z0: number, side: number, seed: number): Float32Array {
  const f = new Float32Array(COPIES * INSTANCE_FLOATS);
  const unit = (k: number): number => {
    const s = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let c = 0; c < COPIES; c += 1) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), unit(c * 3 + 2) * 6.28);
    const sc = 0.6 + unit(c * 5 + 1) * 0.8;
    f.set([x0 + unit(c * 2) * side, 0, z0 + unit(c * 2 + 1) * side, q.x, q.y, q.z, q.w, sc, sc, sc], c * INSTANCE_FLOATS);
  }
  return f;
}

interface Placed {
  readonly set: GpuCopySetHandle;
  readonly model: number;
}

type Stage = ReturnType<typeof stage>;

/** A scene with the culled table, the view culler and (`shared`) the models' shared draws, as the adapter runs a frame. */
function stage(shared: boolean, warm?: (d: WarmDraw) => void) {
  const scene = new THREE.Scene();
  const renderer = wgslRenderer();
  (renderer as unknown as { compute: () => void }).compute = () => undefined;
  const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true });
  occ.attach(scene);
  const culler = new ViewCuller();
  const shares = new ModelShares({
    place: (root, shown) => {
      if (shown) {
        scene.add(root);
        culler.listed(root);
      } else {
        culler.unlisted(root);
        root.removeFromParent();
      }
    },
    tuningRevision: () => 0,
    ...(warm !== undefined ? { warm } : {}),
  });
  const placed: Placed[] = [];
  const drawn = (): THREE.Mesh[] => {
    const out: THREE.Mesh[] = [];
    scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh === true) out.push(o as THREE.Mesh);
    });
    return out;
  };
  const holder = (): THREE.Group => {
    const h = new THREE.Group();
    scene.add(h);
    return h;
  };
  return {
    scene,
    occ,
    shares,
    culler,
    placed,
    add(model: number, floats: Float32Array, options: GpuCopySetOptions = {}, at: THREE.Object3D = holder(), far = 30): GpuCopySetHandle {
      const set = buildGpuCopySet(template(model, far), floats, floats.length / INSTANCE_FLOATS, `set-${placed.length}`, { chunkSize: 32, tuning: TUNING, ...options });
      at.add(set.group);
      culler.listed(set.group);
      const key = shared ? set.shareKey() : null;
      const share = key !== null ? shares.join(`m${model}|${key}`, set.member) : null;
      if (share !== null) set.joinShare(share);
      // Every set's draws drawn once (as a precompile draws them): each is taken by the table (a shared set at its share's
      // draw; with programs built ahead, not before its share is shown).
      for (const m of share === null ? set.meshes : warm === undefined ? share.meshes : []) m.onBeforeRender(null as never, scene, new THREE.PerspectiveCamera(), m.geometry, pieces[model]!.material, null as never);
      placed.push({ set, model });
      return set;
    },
    remove(set: GpuCopySetHandle): void {
      culler.unlisted(set.group);
      set.dispose();
    },
    /** (Of a split screen the pictures of `beside` too.) */
    frame(cam: THREE.Camera, ...beside: THREE.Camera[]): THREE.Mesh[] {
      scene.updateMatrixWorld(true);
      for (const c of [cam, ...beside]) c.updateMatrixWorld(true);
      culler.update([cam, ...beside]);
      occ.update([], cam, undefined, culler.view);
      const view = drawn();
      for (const m of view) m.onBeforeRender(null as never, scene, cam, m.geometry, (m.material as THREE.Material), null as never);
      return view;
    },
  };
}

/** One entry the selection pass appended: its list, whether in view (front), the slot written, and where its copy stands in the world. */
interface Emitted {
  readonly output: number;
  readonly front: boolean;
  readonly slot: number;
  readonly world: THREE.Vector3;
  readonly sharedAt: number;
  readonly copy: number;
}

/**
 * The selection pass on the page, from what the table wrote this frame (its data, floats and the pools' copies): per
 * chunk and copy, its header's fields as the kernel reads them, its level by the CPU reference (fresh state) from the
 * eye nearest to it, the frustum of any eye by its sphere, its entries appended to its level's list (and the ungrouped and near lists) with the slot the
 * kernel writes (the copy plus the share's offset).
 */
function selectOnPage(s: Stage): { emitted: Emitted[]; outputs: { level: number; copies: number; rows: number }[] } {
  const t = (s.occ as unknown as { copyRows: unknown }).copyRows as {
    data: { array: Uint32Array };
    floats: { array: Float32Array };
    passes: { uniforms: Record<string, { value: unknown; array?: THREE.Vector4[] }> & { eyes: EyeNodes } };
    frameOutputs: { index: number; rows: { level: number; copies: number }[] }[];
  };
  const m = ((s.occ as unknown as { pools: { matrices: { array: Float32Array } } }).pools.matrices.array);
  const d = t.data.array;
  const f = t.floats.array;
  const u = t.passes.uniforms;
  const chunks = u['chunkCount']!.value as number;
  const headersAt = u['headersAt']!.value as number;
  const eyes = [u.eyes.first.value, ...u.eyes.others.array.slice(0, u.eyes.more.value)] as THREE.Vector3[];
  const planes = u['planes']!.array!;
  const emitted: Emitted[] = [];
  for (let wg = 0; wg < chunks; wg += 1) {
    // A chunk names its selection's header past `headersAt` (a chunk of no set: the empty header, no copies).
    const h = headersAt + d[wg * 2]!;
    const copies = d[h]!;
    const count = d[h + 1]!;
    const levels = d[h + 3]!;
    const fo = d[h + 5]!;
    const outAt = d[h + 6]!;
    const world = new THREE.Matrix4().fromArray(f, fo);
    const switches = Array.from({ length: levels }, (_, k) => f[fo + 33 + k]!);
    for (let c = d[wg * 2 + 1]!; c < Math.min(count, d[wg * 2 + 1]! + 64); c += 1) {
      const at = (copies + c) * COPY_ROW_FLOATS;
      const wp = new THREE.Vector3(m[at]!, m[at + 1]!, m[at + 2]!).applyMatrix4(world);
      const metres = Math.min(...eyes.map((e) => wp.distanceTo(e)));
      const r = f[fo + 19]! * m[at + 12]! * f[fo + 16]! + f[fo + 20]!;
      const inView = eyes.some((_, i) => planes.slice(i * 6, i * 6 + 6).every((p) => p.x * wp.x + p.y * wp.y + p.z * wp.z + p.w >= -r));
      const nearReach = f[fo + 21]!;
      const listing = selectCopy({ switches, culls: false, toDistance: f[fo + 17]!, hysteresis: f[fo + 18]!, worldScale: f[fo + 16]!, density: null, nearReach: nearReach < 0 ? null : nearReach, ungrouped: d[h + 7] !== NO_OUTPUT, levels: switches.map(() => true) }, metres, m[at + 12]!, 0, inView, 0, 0);
      const emit = (output: number, front: boolean): void => {
        if (output !== NO_OUTPUT) emitted.push({ output, front, slot: c + d[h + 12]!, world: wp, sharedAt: d[h + 10]!, copy: c });
      };
      for (const [level, front] of listing.levels) emit(d[outAt + level]!, front);
      if (listing.ungrouped !== null) emit(d[h + 7]!, listing.ungrouped);
      if (listing.near) emit(d[h + 8]!, false);
    }
  }
  const outputs = t.frameOutputs.map((o) => ({ level: o.rows[0]?.level ?? -1, copies: emitted.filter((e) => e.output === o.index).length, rows: o.rows.length }));
  return { emitted, outputs };
}

/** Listed copies by level (and in view), summed over the lists. */
function byLevel(r: ReturnType<typeof selectOnPage>): Map<number, number> {
  const out = new Map<number, number>();
  for (const o of r.outputs) out.set(o.level, (out.get(o.level) ?? 0) + o.copies);
  return out;
}

/** The view the bench stands at: 30 m up, looking south and a little down over the first tiles. */
function benchCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 5000);
  cam.position.set(0, 30, 140);
  cam.rotation.set((-12 * Math.PI) / 180, 0, 0);
  return cam;
}

/** 300 sets of 30 models (set i of model i % 30): every tenth (30 sets of 3 models) in a field before the camera, the rest far behind it. */
function populate(s: Stage): void {
  for (let i = 0; i < SETS; i += 1) {
    const front = i % 10 === 0;
    const j = i / 10;
    const x = front ? -60 + (j % 10) * 12 : ((i % 8) - 4) * 256;
    const z = front ? -20 + Math.floor(j / 10) * 30 : 300 + (Math.floor(i / 8) % 7) * 256;
    s.add(i % MODELS, scattered(x, z, front ? 10 : 200, i));
  }
}

/** The world place of a shared list's entry as its draw reads it: the share's places (its row's `copies`) at the entry's slot. */
function sharedPlaceOf(s: Stage, e: Emitted): THREE.Vector3 {
  const m = (s.occ as unknown as { pools: { matrices: { array: Float32Array } } }).pools.matrices.array;
  const at = sharedRowAt(s, e);
  return new THREE.Vector3(m[at]!, m[at + 1]!, m[at + 2]!);
}

/** Where a shared list's entry's copy row starts in the pools' floats. */
function sharedRowAt(s: Stage, e: Emitted): number {
  const t = (s.occ as unknown as { copyRows: { frameOutputs: { index: number; rows: { copies: number }[] }[] } }).copyRows;
  return (t.frameOutputs.find((o) => o.index === e.output)!.rows[0]!.copies + e.slot) * COPY_ROW_FLOATS;
}

/** The copy's index as a shared draw gives it back (`rowsIndex`: the slot less its set's first, carried by the row's last float). */
function indexOf(s: Stage, e: Emitted): number {
  const m = (s.occ as unknown as { pools: { matrices: { array: Float32Array } } }).pools.matrices.array;
  return e.slot - (m[sharedRowAt(s, e) + 15]! - 1);
}

describe('instance sets of one model drawn through its shared rows', () => {
  it('300 sets of 30 models: rows are the distinct (model mesh, level) shown, copies listed per level as drawn alone, each entry at its copy\'s place', () => {
    const own = stage(false);
    const shared = stage(true);
    populate(own);
    populate(shared);
    const cam = benchCamera();
    for (let k = 0; k < 2; k += 1) {
      own.frame(cam);
      shared.frame(cam);
    }
    const a = own.occ.diagnostics().copies;
    const b = shared.occ.diagnostics().copies;
    expect(b.sets).toBe(SETS);
    expect(b.shared).toBe(SETS);
    expect(b.models).toBe(MODELS);
    // As the diagnostics' `lod.instances.sets` tell them: the table's rows and the sets drawing through shared rows.
    const held = { total: SETS, tiled: 0, held: 0, whole: SETS, late: 0, models: MODELS, casters: { static: 0, moved: 0, ownShadow: 0, unplaced: 0 } };
    expect(instanceSetsDiagnostics(held, b)).toEqual({ ...held, rows: b.rows, shared: SETS });
    expect(instanceSetsDiagnostics(held, a)).toMatchObject({ rows: a.rows, shared: 0 });
    expect(instanceSetsDiagnostics(held, null)).toMatchObject({ rows: 0, shared: 0 });
    // Alone: four rows a set listed; shared: four rows a model with a set listed (each model's two levels of two meshes).
    const listedOwn = a.rows / 4;
    expect(listedOwn).toBeGreaterThanOrEqual(30);
    const sel = selectOnPage(shared);
    const models = new Set(own.placed.filter((p) => p.set.meshes.some((m) => m.visible)).map((p) => p.model));
    expect(b.rows).toBe(4 * models.size);
    expect(b.lists).toBe(2 * models.size);
    expect(b.rows).toBeLessThan(a.rows);
    // The same copies are listed at each level, in view and not.
    const alone = selectOnPage(own);
    expect(byLevel(sel)).toEqual(byLevel(alone));
    expect(sel.emitted.filter((e) => e.front).length).toBe(alone.emitted.filter((e) => e.front).length);
    expect(sel.emitted.length).toBeGreaterThan(100);
    // Every entry of a shared list reads its own copy where it stands (composed with its set's world), its spheres and state there too.
    for (const e of sel.emitted) {
      expect(e.sharedAt).not.toBe(NO_OUTPUT);
      expect(sharedPlaceOf(shared, e).distanceTo(e.world)).toBeLessThan(1e-3);
      // Its per-copy index (a material's variation) is its own in its set, as drawn alone.
      expect(indexOf(shared, e)).toBe(e.copy);
    }
    // No two copies of a list share a slot.
    const seen = new Set(sel.emitted.map((e) => `${e.output}:${e.slot}`));
    expect(seen.size).toBe(sel.emitted.length);
    // Three's walk draws the shared draws, none of the sets' own meshes.
    const view = shared.frame(cam);
    expect(view.length).toBeGreaterThan(0);
    expect(view.every((m) => m.userData['__tlSharedRows'] === true)).toBe(true);
    own.occ.dispose();
    shared.occ.dispose();
  });

  it('a set joining a share already drawn is taken at its cull, though the shared draws themselves are never drawn again (a merged draw draws their rows)', () => {
    const s = stage(true);
    const first = s.add(0, scattered(-10, -40, 20, 1));
    s.frame(benchCamera());
    s.frame(benchCamera());
    const listed = (): number => selectOnPage(s).emitted.length;
    const alone = listed();
    expect(alone).toBeGreaterThan(0);
    // Drawn by a merged draw from now on: three never calls the shared draws' own hook again.
    s.scene.traverse((o) => void (o.onBeforeRender = () => undefined));
    const floats = scattered(-10, -60, 20, 2);
    const late = buildGpuCopySet(template(0), floats, floats.length / INSTANCE_FLOATS, 'late', { chunkSize: 32, tuning: TUNING });
    const holder = new THREE.Group();
    holder.add(late.group);
    s.scene.add(holder);
    s.culler.listed(late.group);
    expect(late.shareKey()).toBe(first.shareKey());
    late.joinShare(s.shares.join(`m0|${late.shareKey()}`, late.member));
    s.frame(benchCamera());
    s.frame(benchCamera());
    expect(listed()).toBe(alone * 2);
  });

  it('a painted set or one with values of its own keeps its own rows; the others of its model share', () => {
    const s = stage(true);
    const cam = benchCamera();
    const plain = [0, 1, 2].map((i) => s.add(0, scattered(-30 + i * 12, -10, 10, i)));
    const painted = s.add(0, scattered(10, -10, 10, 7), { paint: { slotOf: () => -1, stream: () => undefined } });
    expect(painted.shareKey()).toBeNull();
    s.frame(cam);
    s.frame(cam);
    const d = s.occ.diagnostics().copies;
    expect([d.sets, d.shared, d.models]).toEqual([4, 3, 1]);
    // The share's four rows and the painted set's own four.
    expect(d.rows).toBe(8);
    expect(painted.meshes.some((m) => m.visible)).toBe(true);
    expect(plain.every((p) => p.meshes.every((m) => !m.visible))).toBe(true);
    // A script's run-time values on one of them: it leaves the share and draws its own rows once its turn has come.
    plain[1]!.meshes[0]!.userData['__tlMaterialRuntime'] = {};
    for (let k = 0; k < VIEW_REST_TURNS + 2; k += 1) s.frame(cam);
    const e = s.occ.diagnostics().copies;
    expect([e.shared, e.rows]).toEqual([2, 12]);
    s.occ.dispose();
  });

  it('a set that moves by itself draws its own meshes, which carry its motion: its copies are not written again as it goes', () => {
    const s = stage(true);
    const cam = benchCamera();
    const mover = new THREE.Group();
    s.scene.add(mover);
    const riding = s.add(0, scattered(-6, -20, 10, 7), { movesByItself: true }, mover);
    const standing = [0, 1].map((i) => s.add(0, scattered(-30 + i * 40, -20, 10, i)));
    expect(riding.shareKey()).toBeNull();
    for (let k = 0; k < 3; k += 1) s.frame(cam);
    expect(s.occ.diagnostics().copies.shared).toBe(2);
    expect(standing.every((p) => p.meshes.every((m) => !m.visible))).toBe(true);
    const copies = (s.occ as unknown as { pools: { matrices: { array: Float32Array } } }).pools.matrices.array;
    const before = copies.slice();
    for (let k = 1; k <= 3; k += 1) {
      mover.position.x = k * 0.5;
      const drawn = s.frame(cam).filter((m) => riding.meshes.includes(m));
      expect(drawn.length).toBeGreaterThan(0);
      for (const m of drawn) expect(new THREE.Vector3().setFromMatrixPosition(m.matrixWorld).x).toBeCloseTo(k * 0.5, 6);
    }
    expect(copies).toEqual(before);
    s.occ.dispose();
  });

  it('a set let go takes only its places; a holder moved has its copies written again where it stands; a holder scaled unevenly leaves', () => {
    const s = stage(true);
    const cam = benchCamera();
    const holders = [0, 1, 2].map(() => {
      const h = new THREE.Group();
      s.scene.add(h);
      return h;
    });
    const sets = holders.map((h, i) => s.add(3, scattered(-30 + i * 20, -10, 10, i), {}, h));
    s.frame(cam);
    s.frame(cam);
    const before = selectOnPage(s);
    const of = (r: ReturnType<typeof selectOnPage>, sharedAt: number): Emitted[] => r.emitted.filter((e) => e.sharedAt === sharedAt);
    const firsts = [...new Set(before.emitted.map((e) => e.sharedAt))].sort((x, y) => x - y);
    expect(firsts.length).toBe(3);
    // The middle set goes: the others' entries and places are as they were, its own are gone.
    const keep = [firsts[0]!, firsts[2]!];
    s.remove(sets[1]!);
    cam.position.x += 0.01;
    s.frame(cam);
    s.frame(cam);
    const after = selectOnPage(s);
    expect(new Set(after.emitted.map((e) => e.sharedAt))).toEqual(new Set(keep));
    for (const at of keep) expect(of(after, at).map((e) => e.slot).sort((x, y) => x - y)).toEqual(of(before, at).map((e) => e.slot).sort((x, y) => x - y));
    expect(s.occ.diagnostics().copies.shared).toBe(2);
    // A holder moved and turned (rigid, one scale): its copies are written again into the share's frame.
    holders[0]!.position.set(4, 0, -6);
    holders[0]!.rotation.set(0, 0.7, 0);
    holders[0]!.scale.setScalar(1.5);
    s.frame(cam);
    s.frame(cam);
    const moved = selectOnPage(s);
    expect(moved.emitted.length).toBeGreaterThan(0);
    for (const e of moved.emitted) expect(sharedPlaceOf(s, e).distanceTo(e.world)).toBeLessThan(1e-3);
    // A copy written in place (an editor's move) is written again there too.
    sets[0]!.setCopy(4, [1, 0, -8, 0, 0, 0, 1, 2, 2, 2]);
    s.frame(cam);
    s.frame(cam);
    const edited = selectOnPage(s);
    expect(edited.emitted.length).toBeGreaterThan(0);
    for (const e of edited.emitted) expect(sharedPlaceOf(s, e).distanceTo(e.world)).toBeLessThan(1e-3);
    // Scaled unevenly: it can no longer be written into one frame; it leaves the share and draws its own rows.
    holders[2]!.scale.set(1, 2, 1);
    s.frame(cam);
    s.frame(cam);
    s.frame(cam);
    expect(s.occ.diagnostics().copies.shared).toBe(1);
    expect(sets[2]!.meshes.some((m) => m.visible)).toBe(true);
    s.occ.dispose();
  });

  it('a ray through a shared draw is answered by the set it hit, with its copy (`copyOf`)', () => {
    const s = stage(true);
    const cam = benchCamera();
    const sets = [0, 1, 2, 3].map((i) => s.add(5, scattered(-40 + i * 20, -10, 10, 20 + i)));
    s.frame(cam);
    s.frame(cam);
    const shareDraw = s.scene.children.find((o) => o.name.startsWith('share:'))!.children.find((m) => m.visible) as THREE.Mesh;
    expect(shareDraw).toBeDefined();
    for (const [k, set] of sets.entries()) {
      // Straight down onto copy 7 of the set.
      const box = set.copyBox(7)!;
      const top = box.getCenter(new THREE.Vector3()).setY(box.max.y + 5);
      const ray = new THREE.Raycaster(top, new THREE.Vector3(0, -1, 0));
      const hits = ray.intersectObject(shareDraw, false).sort((x, y) => x.distance - y.distance);
      expect(hits.length).toBeGreaterThan(0);
      const h = hits[0]!;
      expect(h.object).toBe(set.group);
      // The copy hit (copy 7 or one of its neighbours standing over it) is the set's, where the ray met it.
      const copy = set.copyOf(h.object, h.instanceId!);
      expect(copy).not.toBeNull();
      expect(set.copyBox(copy!)!.expandByScalar(1e-3).containsPoint(h.point)).toBe(true);
      // No other set answers for that copy.
      expect(sets.filter((o, j) => j !== k && o.copyOf(h.object, h.instanceId!) !== null).length).toBe(0);
    }
    s.occ.dispose();
  });

  it('of a split screen, a copy is picked once for all pictures: its level from the eye nearest to it, in front where any of them sees it', () => {
    const s = stage(true);
    s.add(0, scattered(0, 0, 4, 1));
    s.add(0, scattered(0, -300, 4, 2));
    const eyeAt = (z: number): THREE.PerspectiveCamera => {
      const c = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
      c.position.set(2, 0, z);
      return c;
    };
    const [a, b] = [eyeAt(12), eyeAt(-288)];
    for (let k = 0; k < 2; k += 1) s.frame(a!);
    expect(byLevel(selectOnPage(s))).toEqual(new Map([[0, COPIES], [1, COPIES]]));
    for (let k = 0; k < 2; k += 1) s.frame(a!, b!);
    const both = selectOnPage(s);
    expect([byLevel(both).get(0), byLevel(both).get(1) ?? 0]).toEqual([2 * COPIES, 0]);
    expect(both.emitted.every((e) => e.front)).toBe(true);
  });

  it('sets with impostors share the impostor draw too: far off, the impostor rows are listed and drawn', () => {
    const s = stage(true);
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
    cam.position.set(0, 2, 0);
    cam.lookAt(0, 2, -1);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new MeshStandardNodeMaterial());
    const options = (): GpuCopySetOptions => ({ end: { metresPerSize: 250, min: 15, max: 500, share: 0.2, fadeS: 0.25 }, impostor: { mesh: quad, size: 0.05 }, keepLastLevel: true });
    const far = [0, 1, 2].map((i) => s.add(8, scattered(-15 + i * 10, -300, 8, i), options()));
    s.frame(cam);
    s.frame(cam);
    const d = s.occ.diagnostics().copies;
    expect([d.shared, d.models]).toEqual([3, 1]);
    const view = s.frame(cam);
    const quadDraws = view.filter((m) => (m.geometry as THREE.InstancedBufferGeometry).getAttribute('position').count === quad.geometry.getAttribute('position').count);
    expect(quadDraws.length).toBe(1);
    expect(far.every((f) => f.meshes.every((m) => !m.visible))).toBe(true);
    const sel = selectOnPage(s);
    const impostorLevel = Math.max(...sel.outputs.map((o) => o.level));
    expect(sel.outputs.filter((o) => o.level === impostorLevel).reduce((n, o) => n + o.copies, 0)).toBe(3 * COPIES);
    s.occ.dispose();
  });

  it('shared draws are held hidden until their programs are built in the background; the members\' own meshes are not built', () => {
    let idle = true;
    const asked: THREE.Object3D[][] = [];
    const shown: THREE.Object3D[] = [];
    const warmer = new ProgramWarmer({ idle: () => idle, want: () => undefined, wantGroups: (g) => void asked.push(...g.map((x) => [...x])), wantBackground: (g) => void asked.push(...g.map((x) => [...x])), shown: (o) => void shown.push(...o) });
    const s = stage(true, (d) => warmer.add(d));
    const cam = benchCamera();
    const sets = [0, 1, 2].map((i) => s.add(4, scattered(-15 + i * 10, -40, 8, i)));
    const other = s.add(5, scattered(20, -40, 8, 9));
    const sharedOf = (model: number): readonly THREE.Mesh[] => s.scene.children.filter((o) => o.name.startsWith(`share:m${model}`)).flatMap((o) => o.children as THREE.Mesh[]);
    const drawsShared = (view: readonly THREE.Mesh[]): boolean => view.some((m) => sharedOf(4).includes(m) || sharedOf(5).includes(m));
    // Wanted by their members' culls, yet hidden: nothing of the sets is drawn before the programs are built.
    expect(drawsShared(s.frame(cam))).toBe(false);
    // Not taken by the table yet, its copies in view are still counted (from its cull).
    expect([...sets, other].every((set) => set.stats().inView > 0)).toBe(true);
    idle = false;
    warmer.frame();
    // One mesh a program (one material, one layout a model), never a member's own meshes (they draw nothing).
    expect(asked.flat().length).toBe(2);
    expect(asked.flat().every((m) => sharedOf(4).includes(m as THREE.Mesh) || sharedOf(5).includes(m as THREE.Mesh))).toBe(true);
    expect([...sets, other].every((set) => meshesBelow(set.group).length === 0)).toBe(true);
    expect(drawsShared(s.frame(cam))).toBe(false);
    expect(shown).toEqual([]);
    idle = true;
    warmer.frame();
    expect(warmer.stats().waiting).toBe(0);
    // Each told of once it is shown (a lamp's view drawn meanwhile lacks its shadow).
    expect(new Set(shown)).toEqual(new Set([...sharedOf(4), ...sharedOf(5)]));
    const view = s.frame(cam);
    expect(sharedOf(4).some((m) => view.includes(m)) && sharedOf(5).some((m) => view.includes(m))).toBe(true);
    // A set leaving its share draws its own meshes again: they are what its programs are built for from then on.
    sets[0]!.member.leaveShare();
    expect(meshesBelow(sets[0]!.group).length).toBeGreaterThan(0);
    s.occ.dispose();
  });
  it('300 sets arriving as the page warms them: shared, fewer draws are built ahead than drawn alone, every one is released and nothing waits', () => {
    const run = (shared: boolean): { handed: number; waiting: number; frames: number } => {
      let busy = 0;
      let handed = 0;
      // The precompile gate, as the page runs it: each group asked for builds in the background over a few frames.
      const warmer = new ProgramWarmer({ idle: () => busy === 0, want: () => undefined, wantGroups: (g) => void ((busy += g.length), (handed += g.flat().length)), wantBackground: (g) => void ((busy += g.length), (handed += g.flat().length)) });
      const s = stage(shared, (d) => warmer.add(d));
      const built = new Set<string>();
      populate(s);
      // A set arriving as the camera nears it is held hidden until its own draws' programs are built (warmShownModels).
      for (const p of s.placed) warmer.add(hiddenWarmDraw([p.set.group], () => oneByProgramKey(meshesBelow(p.set.group), programKeyOf, built), { kind: 'copies', built }));
      const cam = benchCamera();
      let frames = 0;
      for (; frames < 200 && (frames < 2 || warmer.stats().waiting > 0); frames += 1) {
        s.frame(cam);
        warmer.frame();
        busy = Math.max(0, busy - 1);
      }
      s.occ.dispose();
      return { handed, waiting: warmer.stats().waiting, frames };
    };
    const own = run(false);
    const shared = run(true);
    expect(own.waiting).toBe(0);
    expect(shared.waiting).toBe(0);
    expect(shared.handed).toBeGreaterThan(0);
    expect(shared.handed).toBeLessThanOrEqual(own.handed);
    expect(shared.frames).toBeLessThanOrEqual(own.frames);
  });

  it('copies in view (the sets\' own count) leave out copies past their end, and are the same drawn shared as alone, asked before the shares were taken or after', () => {
    let idle = false;
    const warmer = new ProgramWarmer({ idle: () => idle, want: () => undefined, wantGroups: () => undefined, wantBackground: () => undefined });
    const own = stage(false);
    const shared = stage(true, (d) => warmer.add(d));
    const endless = stage(false);
    // Six sets from 40 to 100 m before the camera in blocks of 4 m; their copies end 60 m out: about half are past it.
    const end = { metresPerSize: 10, min: 60, max: 200, share: 0.2, fadeS: 0.25 };
    for (const [s, o] of [[own, { end }], [shared, { end }], [endless, {}]] as const) for (let i = 0; i < 6; i += 1) s.add(i, scattered(-40 + i * 10, 40, 60, 90 + i), { ...o, chunkSize: 4 });
    const cam = benchCamera();
    const inView = (s: Stage): number => s.placed.reduce((n, p) => n + p.set.stats().inView, 0);
    for (const s of [own, shared, endless]) s.frame(cam);
    warmer.frame();
    // Asked while the shares are held for their programs (their sets not taken by the table yet).
    const early = inView(shared);
    idle = true;
    warmer.frame();
    for (let k = 0; k < 3; k += 1) for (const s of [own, shared, endless]) s.frame(cam);
    expect(shared.occ.diagnostics().copies.shared).toBeGreaterThan(0);
    const alone = inView(own);
    expect(alone).toBeGreaterThan(0);
    expect(alone).toBeLessThan(inView(endless));
    expect(inView(shared)).toBe(alone);
    expect(early).toBe(alone);
    for (const s of [own, shared, endless]) s.occ.dispose();
  });

  it('a foliage model\'s shared draws are marked past the wind\'s reach before their programs are built: the first draw builds none of its own', () => {
    let idle = false;
    const asked: THREE.Mesh[] = [];
    const warmer = new ProgramWarmer({ idle: () => idle, want: () => undefined, wantGroups: (g) => void asked.push(...(g.flat() as THREE.Mesh[])), wantBackground: (g) => void asked.push(...(g.flat() as THREE.Mesh[])) });
    const s = stage(true, (d) => warmer.add(d));
    // Model 12's material made foliage the wind reaches within 5 m, its far level from 300 m: that level's draws stand still.
    pieces[12]!.material.userData[WIND_REACH_KEY] = 5;
    try {
      const cam = benchCamera();
      for (let i = 0; i < 3; i += 1) s.add(12, scattered(-20 + i * 15, -60, 8, 60 + i), {}, undefined, 300);
      s.frame(cam);
      warmer.frame();
      expect(asked.length).toBeGreaterThan(0);
      const keys = asked.map((m) => programKeyOf(m));
      expect(asked.some((m) => m.geometry.hasAttribute(WIND_STILL_ATTRIBUTE))).toBe(true);
      idle = true;
      warmer.frame();
      s.frame(cam);
      s.frame(cam);
      // Drawn now, each with the program it was built with.
      expect(asked.map((m) => programKeyOf(m))).toEqual(keys);
    } finally {
      delete pieces[12]!.material.userData[WIND_REACH_KEY];
      s.occ.dispose();
    }
  });

  it("a set drawing through its share leaves three's walks: its own meshes stay out of the scene (hidden and shown, moved), picked through the share; one leaving comes back", () => {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const culler = new ViewCuller();
    graph.setMembership(culler);
    const renderer = wgslRenderer();
    (renderer as unknown as { compute: () => void }).compute = () => undefined;
    const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true });
    occ.attach(scene);
    const shares = new ModelShares({ place: (root, shown) => (shown ? graph.listStatic(root) : graph.unlistStatic(root)), park: (o, on) => graph.park(o, on), tuningRevision: () => 0 });
    const sets = [0, 1, 2].map((i) => {
      graph.addEntity(`s${i}`, null);
      graph.world.setLocal(`s${i}`, [-20 + i * 20, 0, -10], [0, 0, 0, 1], [1, 1, 1]);
      const set = buildGpuCopySet(template(6), scattered(0, 0, 10, 40 + i), COPIES, `s${i}`, { chunkSize: 32, tuning: TUNING });
      graph.nodeFor(`s${i}`)!.add(set.group);
      set.joinShare(shares.join(`m6|${set.shareKey()}`, set.member));
      return set;
    });
    const cam = benchCamera();
    const frame = (): THREE.Mesh[] => {
      graph.update();
      cam.updateMatrixWorld(true);
      culler.update(cam);
      occ.update([], cam, undefined, culler.view);
      const view: THREE.Mesh[] = [];
      scene.traverseVisible((o) => void ((o as THREE.Mesh).isMesh === true && view.push(o as THREE.Mesh)));
      for (const m of view) m.onBeforeRender(null as never, scene, cam, m.geometry, m.material as THREE.Material, null as never);
      return view;
    };
    const own = (set: GpuCopySetHandle): boolean => set.meshes.some((m) => scene.children.includes(m));
    frame();
    const view = frame();
    // Three walks the share's draws alone (one model: its four meshes), none of the sets' own.
    expect(sets.some(own)).toBe(false);
    expect(scene.children.length).toBe(4);
    expect(view.length).toBeGreaterThan(0);
    expect(view.every((m) => m.userData['__tlSharedRows'] === true)).toBe(true);
    expect(occ.diagnostics().copies.shared).toBe(3);
    // Hidden and shown again: listed back out of the walk, still drawn through the share.
    graph.setHidden(new Set(['s1']));
    frame();
    graph.setHidden(new Set());
    frame();
    expect(sets.some(own)).toBe(false);
    expect(scene.children.length).toBe(4);
    // A ray finds a copy through the share (its own meshes are no target that answers), as the set's.
    const box = sets[1]!.copyBox(3)!;
    const top = box.getCenter(new THREE.Vector3()).setY(box.max.y + 5);
    const hits = new THREE.Raycaster(top, new THREE.Vector3(0, -1, 0)).intersectObjects(graph.pickables(), true).filter((h) => h.object.visible);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.object === sets[1]!.group)).toBe(true);
    expect(sets[1]!.copyOf(hits[0]!.object, hits[0]!.instanceId!)).not.toBeNull();
    // Its entity moved: its parked meshes are placed all the same, and its copies written again where they now stand.
    graph.world.setLocal('s0', [-26, 0, -4], [0, 0.38268343, 0, 0.92387953], [1.5, 1.5, 1.5]);
    frame();
    frame();
    const sel = selectOnPage({ occ } as unknown as Stage);
    const moved = sel.emitted.filter((e) => e.sharedAt === Math.min(...sel.emitted.map((x) => x.sharedAt)));
    expect(moved.length).toBeGreaterThan(0);
    for (const e of sel.emitted) expect(sharedPlaceOf({ occ } as unknown as Stage, e).distanceTo(e.world)).toBeLessThan(1e-3);
    const at = new THREE.Vector3().setFromMatrixPosition(sets[0]!.meshes[0]!.matrixWorld);
    expect(at.distanceTo(new THREE.Vector3(-26, 0, -4))).toBeLessThan(1e-4);
    // A set leaving the share draws its own meshes: back in the walk.
    sets[2]!.member.leaveShare();
    expect(own(sets[2]!)).toBe(true);
    expect(own(sets[0]!) || own(sets[1]!)).toBe(false);
    frame();
    frame();
    expect(sets[2]!.meshes.some((m) => m.visible)).toBe(true);
    // The share let go (its last sets leave): every own mesh comes back, and the renderer is told that its draws are gone.
    let gone = 0;
    for (const m of view) m.addEventListener('dispose', () => void (gone += 1));
    shares.dispose();
    expect(sets.every(own)).toBe(true);
    expect(gone).toBe(view.length);
    occ.dispose();
  });
});

describe('a set\'s cull as the view moves (its share of the page\'s work)', () => {
  it('asks its end only when what the end reads changed: none on a still or moving view', () => {
    const s = stage(false);
    const band = { metresPerSize: 40, min: 20, max: 400, share: 0.1, fadeS: 0.5 };
    let asked = 0;
    const stamps = Array.from({ length: 12 }, () => 1);
    for (let i = 0; i < 12; i += 1) {
      s.add(i % MODELS, scattered(-60 + i * 10, -20, 10, i), {
        endOf: () => {
          asked += 1;
          return band;
        },
        endStamp: () => stamps[i]!,
      });
    }
    const cam = benchCamera();
    const frame = (): number => {
      asked = 0;
      s.frame(cam);
      return asked;
    };
    expect(frame()).toBe(12);
    expect(frame()).toBe(0);
    for (let k = 0; k < 5; k += 1) {
      cam.position.x += 3;
      expect(frame()).toBe(0);
    }
    // Two sets' scenes changed (their stamps): those two ask again, each in its turn.
    stamps[3] = 2;
    stamps[5] = 7;
    let again = 0;
    for (let k = 0; k < VIEW_REST_TURNS; k += 1) again += frame();
    expect(again).toBe(2);
    expect(frame()).toBe(0);
    s.occ.dispose();
  });

  it('tests its blocks against the view only where the set\'s sphere crosses it: a set wholly in view tests none on a moving view', () => {
    const s = stage(false);
    // Ten small sets well inside the view, one spread far across its left edge.
    for (let i = 0; i < 10; i += 1) s.add(i, scattered(-30 + i * 6, 0, 4, i));
    const wide = s.add(10, scattered(-600, -100, 1200, 99));
    const cam = benchCamera();
    s.frame(cam);
    const sides = s.culler.view.parts.map((part) => vi.spyOn(part, 'side'));
    const tests = (): number => sides.reduce((n, side) => n + side.mock.calls.length, 0);
    const counts: number[] = [];
    // Each step past the band the view is guarded by.
    for (let k = 0; k < 4; k += 1) {
      cam.position.x += 1;
      for (const side of sides) side.mockClear();
      s.frame(cam);
      counts.push(tests());
    }
    const blocks = wide.chunks;
    expect(blocks).toBeGreaterThan(1);
    // Each set one test of its sphere a frame; only the wide one tests its blocks.
    for (const n of counts) expect(n).toBe(11 + blocks);
    // Within the band nothing is tested again; the eye the copies' programs read still follows the camera.
    for (const side of sides) side.mockClear();
    cam.position.x += 0.1;
    s.frame(cam);
    expect(tests()).toBe(0);
    cam.position.x += 0.9;
    s.frame(cam);
    expect(tests()).toBe(11 + blocks);
    // Every set in view is listed (two levels of two meshes: four rows each).
    expect(s.occ.diagnostics().copies.rows).toBe(4 * 11);
    for (const side of sides) side.mockRestore();
    s.occ.dispose();
  });

  it('a caster behind the camera is still listed where the key light\'s maps take casters, and only there', () => {
    const rowsFor = (across: number, casts: boolean): number => {
      const s = stage(false);
      const set = s.add(0, scattered(-10, 190, 20, 1));
      for (const m of set.meshes) m.castShadow = casts;
      // The key light straight down over the eye: the set lies about 60 m across it.
      s.culler.view.setShadowCover({ point: [0, 30, 140], direction: [0, -1, 0], across });
      const cam = benchCamera();
      s.frame(cam);
      s.frame(cam);
      const rows = s.occ.diagnostics().copies.rows;
      s.occ.dispose();
      return rows;
    };
    expect(rowsFor(120, true)).toBeGreaterThan(0);
    expect(rowsFor(10, true)).toBe(0);
    expect(rowsFor(120, false)).toBe(0);
  });

  it('collapses shared draw meshes to a single noop entry in ViewCuller while preserving inView reporting', () => {
    const s = stage(true);
    const cam = benchCamera();
    for (let i = 0; i < 4; i += 1) s.add(0, scattered(-20 + i * 10, -10, 10, i));
    s.frame(cam);
    s.frame(cam);
    const shareGroup = s.scene.children.find((o) => o.name.startsWith('share:'))!;
    expect(shareGroup.children.length).toBeGreaterThan(1);
    const groups = new Set(shareGroup.children.map((m) => (m.userData['__tlViewCull'] as { group?: unknown }).group));
    expect(groups.size).toBe(1);
    expect([...groups][0]).toBeDefined();
    // diagnostics.draws holds the 4 sets plus only 1 shared noop item (not 1 per shared mesh).
    expect(s.culler.diagnostics().draws).toBe(5);
    const firstProbe = (shareGroup.children[0]!.userData['__tlViewCull'] as { inView: number }).inView;
    expect(typeof firstProbe).toBe('number');
    s.occ.dispose();
  });

  it('keeps sets with assigned graph material bookkeeping shared while rejecting per-object overrides and runtime values', () => {
    const s = stage(true);
    const cam = benchCamera();
    const sharedMat = new MeshStandardNodeMaterial();
    const sharedGeom = new THREE.BoxGeometry(2, 2, 2);
    const originalMat = new THREE.MeshStandardMaterial();
    const makeMarkedSet = (x: number, extra: Record<string, unknown> = {}): GpuCopySetHandle => {
      const root = new THREE.Group();
      const mesh = new THREE.Mesh(sharedGeom, sharedMat);
      root.add(mesh);
      const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, scattered(x, -10, 4, x), COPIES, `marked-${x}`, { chunkSize: 32, tuning: TUNING });
      for (const m of set.meshes) {
        m.userData[SOURCE_MATERIAL_KEY] = originalMat;
        m.userData[MATERIAL_IDS_KEY] = { 'digest-atlas': 'mat-atlas-1' };
        Object.assign(m.userData, extra);
      }
      const holder = new THREE.Group();
      s.scene.add(holder);
      holder.add(set.group);
      s.culler.listed(set.group);
      return set;
    };

    const setA = makeMarkedSet(0);
    const setB = makeMarkedSet(10);
    const keyA = setA.shareKey();
    const keyB = setB.shareKey();
    expect(keyA).not.toBeNull();
    expect(keyB).toBe(keyA);

    const shareA = s.shares.join(`m-graph|${keyA}`, setA.member);
    const shareB = s.shares.join(`m-graph|${keyB}`, setB.member);
    setA.joinShare(shareA);
    setB.joinShare(shareB);
    expect(shareB).toBe(shareA);
    for (const m of shareA.meshes) m.onBeforeRender(null as never, s.scene, cam, m.geometry, sharedMat, null as never);
    s.frame(cam);
    expect(s.shares.size).toBe(1);
    const copiesDiag = s.occ.diagnostics().copies;
    expect(copiesDiag.shared).toBe(2);
    expect(copiesDiag.models).toBe(1);
    expect(copiesDiag.rows).toBe(1);

    const setOverride = makeMarkedSet(20, { [OVERRIDES_KEY]: { 'digest-atlas': { rough: 0.9 } } });
    const setRuntime = makeMarkedSet(30, { [RUNTIME_VALUES_KEY]: { values: { 'mat-atlas-1': { rough: 0.3 } }, data: {} } });
    expect(setOverride.shareKey()).toBeNull();
    expect(setRuntime.shareKey()).toBeNull();

    setOverride.dispose();
    setRuntime.dispose();
    s.occ.dispose();
  });
});

describe('sets of a share the table has not taken yet', () => {
  /** Sets whose shares wait (their programs are not built), and how many blocks were tested against the view in a frame. */
  function waiting() {
    const s = stage(true, () => undefined);
    const sets = Array.from({ length: 6 }, (_, i) => s.add(i % 3, scattered(-30 + i * 10, -40, 8, i)));
    const cam = benchCamera();
    s.frame(cam);
    const sides = [...s.culler.view.parts, s.culler.view].map((view) => vi.spyOn(view, 'side'));
    const frame = (): number => {
      for (const side of sides) side.mockClear();
      s.frame(cam);
      return sides.reduce((n, side) => n + side.mock.calls.length, 0);
    };
    const wanted = (model: number): boolean => {
      const shares = [...(s.shares as unknown as { byKey: Map<string, { draws: { wants: number }[] }> }).byKey];
      return shares.some(([key, share]) => key.startsWith(`m${model}|`) && share.draws.some((d) => d.wants > 0));
    };
    return { s, sets, cam, frame, wanted };
  }

  it('rest while the camera stays in the held view\'s band, and are listed again past it, at a jump and at another lens', () => {
    const { s, cam, frame, wanted } = waiting();
    expect(frame()).toBe(0);
    let tested = 0;
    for (let k = 0; k < 7; k += 1) {
      cam.position.x += 0.05;
      tested += frame();
    }
    expect(tested).toBe(0);
    cam.position.x += 0.6;
    expect(frame()).toBe(6);
    expect(wanted(0)).toBe(true);
    // Far away (nothing of them in view) and back: decided in the frame it happens.
    cam.position.x += 5000;
    expect(frame()).toBeGreaterThan(0);
    expect([0, 1, 2].map(wanted)).toEqual([false, false, false]);
    cam.position.x -= 5000;
    expect(frame()).toBeGreaterThan(0);
    expect([0, 1, 2].map(wanted)).toEqual([true, true, true]);
    // The window resized.
    (cam as THREE.PerspectiveCamera).aspect *= 1.5;
    (cam as THREE.PerspectiveCamera).updateProjectionMatrix();
    expect(frame()).toBeGreaterThan(0);
    s.occ.dispose();
  });

  it('are listed again a share at a time while the camera walks on, and hold all the while what it sees', () => {
    const { s, sets, cam, frame, wanted } = waiting();
    const partOf = (set: GpuCopySetHandle): number | undefined => (set.meshes[0]!.userData[VIEW_CULL_KEY] as ViewCullable).group!.rest!.part;
    // The two sets of a model are culled in one picture: its draws know one view they were made for.
    for (let i = 0; i < 3; i += 1) expect(partOf(sets[i]!)).toBe(partOf(sets[i + 3]!));
    expect(new Set(sets.map(partOf)).size).toBeGreaterThan(1);
    const pictures = [];
    for (let k = 0; k < 90; k += 1) {
      cam.position.x += 0.05;
      pictures.push(frame());
      expect([0, 1, 2].map(wanted)).toEqual([true, true, true]);
    }
    expect(Math.max(...pictures)).toBeLessThan(6);
    // 4.5 m in bands of 0.75 m, one taken a little early here and there.
    const all = pictures.reduce((a, b) => a + b, 0);
    expect(all).toBeGreaterThanOrEqual(6 * 5);
    expect(all).toBeLessThanOrEqual(6 * 8);
    s.occ.dispose();
  });

  it('one whose copies changed, that moved, came, went or left its share is listed at once while the view is held', () => {
    const { s, sets, frame, wanted } = waiting();
    frame();
    const far = scattered(-10, 9000, 8, 1);
    const away = (set: GpuCopySetHandle): void => set.setCopies!(Array.from({ length: COPIES }, (_, index) => ({ index, transform: Array.from(far.subarray(index * INSTANCE_FLOATS, (index + 1) * INSTANCE_FLOATS)) })));
    // Both sets of model 0 out of view, by their copies and by their holder.
    away(sets[0]!);
    expect([frame(), wanted(0)]).toEqual([1, true]);
    const holder = sets[3]!.group.parent!;
    holder.position.z = 9000;
    s.culler.moved(sets[3]!.group);
    expect([frame(), wanted(0)]).toEqual([1, false]);
    // One more of the model, in view: listed in its first frame.
    const more = s.add(0, scattered(0, -40, 8, 7));
    expect(frame()).toBeGreaterThan(0);
    expect(wanted(0)).toBe(true);
    s.remove(more);
    expect([frame(), wanted(0)]).toEqual([0, false]);
    // On its own meshes again its list is what the view sees: made for the exact view, every frame it moves.
    sets[1]!.member.leaveShare();
    expect(frame()).toBeGreaterThan(0);
    expect(sets[1]!.meshes.some((m) => m.visible)).toBe(true);
    s.occ.dispose();
  });

  it('are taken as they were once their share is drawn: the rows listed are those of sets never held', () => {
    const held: WarmDraw[] = [];
    const s = stage(true, (d) => held.push(d));
    const plain = stage(true);
    const cam = benchCamera();
    for (const x of [s, plain]) for (let i = 0; i < 6; i += 1) x.add(i % 3, scattered(-30 + i * 10, -40, 8, i));
    for (let k = 0; k < 5; k += 1) s.frame(cam);
    for (const d of held) {
      d.wanted();
      d.release();
    }
    for (let k = 0; k < VIEW_REST_TURNS + 1; k += 1) for (const x of [s, plain]) x.frame(cam);
    const lists = (x: Stage): string[] => selectOnPage(x).emitted.map((e) => `${e.world.toArray().map((v) => v.toFixed(3)).join()} ${e.front}`).sort();
    expect(lists(s)).toEqual(lists(plain));
    expect(s.occ.diagnostics().copies.rows).toBe(plain.occ.diagnostics().copies.rows);
    s.occ.dispose();
    plain.occ.dispose();
  });
});
