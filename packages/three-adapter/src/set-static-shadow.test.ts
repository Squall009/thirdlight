/**
 * Instance sets in the key light's cached static shadow map: real copy sets (`copies-gpu.ts`) adopted by the real
 * culled-instance table (`occlusion-instances.ts`), culled by the real view culler, their static casting decided by
 * the sets themselves (`set-static-cast.ts`), and the real cached shadow node (`cached-shadow.ts`) choosing when its
 * static map is drawn and what each map's pass draws. The renderer is one that builds and dispatches nothing: three's
 * shadow node runs its pass, and a pass is the walk three's renderer makes (visible meshes in the camera's layers,
 * through the pass's render-object function), with each draw's own `onBeforeRender`. Counts, never time: the clock
 * the sets and the map's arrivals are timed by is the test's.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, RenderTarget, WebGPUCoordinateSystem } from 'three/webgpu';
import { positionLocal } from 'three/tsl';
import { describe, expect, it, vi } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { CachedShadowNode, type CachedShadowCounts } from './cached-shadow';
import { buildGpuCopySet, type CopyBandEnd, type GpuCopySetHandle, type GpuCopySetOptions } from './copies-gpu';
import { ModelShares } from './copy-share';
import { LodTuning } from './lod-switch';
import { InstanceOcclusion } from './occlusion-instances';
import { STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { SetStaticCast, type SetCasterCounts } from './set-static-cast';
import { MERGE_QUIET_MS, STATIC_KEY } from './static-merge';
import { wgslRenderer } from './test-wgsl';
import { nextGuardPart, restTurns, STATIC_SHADOW_CAMERA_KEY, VIEW_CULL_KEY, ViewCuller, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';
import { shadowInside } from './shadow-renderer-fixture';

const COPIES = 12;
const MATERIAL = new MeshStandardNodeMaterial();
/** Copies end at 10 m a metre of the model's size (2 m: 20 m), within 15…60 m: the eye's circle round the walker moves blocks across it. */
const BAND: CopyBandEnd = { metresPerSize: 10, min: 15, max: 60, share: 0.2, fadeS: 0.25 };
/** The walker the follow camera turns round, and the sun. */
const WALKER = new THREE.Vector3(0, 0, 0);
const SUN = new THREE.Vector3(-0.4, -0.8, -0.45).normalize();
/** A low sun behind the follow camera (at angle 0): what stands behind the camera throws its shadow into the view. */
const LOW_SUN = new THREE.Vector3(-0.1, -0.3, -0.95).normalize();
const FRAME_MS = 33;

/** A model of two levels (a box, a smaller box from 30 on), two meshes a level. */
function template(material: THREE.Material = MATERIAL): ModelInstance {
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  for (const [size, at] of [[2, 0], [1.6, 30]] as const) {
    const level = new THREE.Group();
    level.add(new THREE.Mesh(new THREE.BoxGeometry(size, size, size), material), new THREE.Mesh(new THREE.BoxGeometry(size / 2, size * 2, size / 2), material));
    lod.addLevel(level, at);
  }
  root.add(lod);
  return { glbRoot: root } as unknown as ModelInstance;
}

/** `COPIES` copies in a square of side `side` round (x, z) (a fixed hash: the same every run). */
function scattered(x: number, z: number, side: number, seed: number): Float32Array {
  const f = new Float32Array(COPIES * INSTANCE_FLOATS);
  const unit = (k: number): number => {
    const s = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let c = 0; c < COPIES; c += 1) f.set([x + (unit(c * 2) - 0.5) * side, 0, z + (unit(c * 2 + 1) - 0.5) * side, 0, 0, 0, 1, 1, 1, 1], c * INSTANCE_FLOATS);
  return f;
}

interface PassDraw {
  readonly mesh: THREE.Object3D;
  readonly instances: number;
}

/**
 * A scene with the culled table, the view culler, the key light's cached shadow node and a follow camera, and a
 * frame in the adapter's order: the view culled, the table written, the maps placed and rolled, the shadow drawn
 * (the static map when due, the dynamic one always), then the view's draws.
 */
function stage(opts: { statics: boolean; sun?: THREE.Vector3 }) {
  const sun = opts.sun ?? SUN;
  const scene = new THREE.Scene();
  const renderer = wgslRenderer();
  const r = renderer as unknown as {
    compute: () => void;
    shadowMap: { enabled: boolean };
    render: (s: THREE.Scene, c: THREE.Camera) => void;
    renderObject: (o: THREE.Object3D, s: THREE.Scene, c: THREE.Camera, g: THREE.BufferGeometry, m: THREE.Material, group: unknown) => void;
    getRenderObjectFunction(): ((...a: unknown[]) => void) | null;
  };
  r.compute = () => undefined;
  r.shadowMap.enabled = true;
  /** What each shadow pass drew this frame: the static map's, the dynamic map's. */
  let drawn: { static: PassDraw[]; dynamic: PassDraw[] } = { static: [], dynamic: [] };
  r.renderObject = (o, s, c, g, m, group) => {
    o.onBeforeRender(renderer as never, s, c, g, m, group as never);
    const instances = (g as THREE.InstancedBufferGeometry).instanceCount ?? 1;
    (c.userData[STATIC_SHADOW_CAMERA_KEY] === true ? drawn.static : drawn.dynamic).push({ mesh: o, instances });
  };
  // Three's walk: visible meshes in the camera's layers, through the pass's render-object function.
  r.render = (s, c) => {
    const fn = r.getRenderObjectFunction();
    s.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh !== true || !c.layers.test(o.layers)) return;
      const material = (s.overrideMaterial ?? mesh.material) as THREE.Material;
      if (fn !== null) fn(o, s, c, mesh.geometry, material, null, null, null, 'shadow');
      else r.renderObject(o, s, c, mesh.geometry, material, null);
    });
  };
  const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true });
  occ.attach(scene);
  const clock = { now: 1000 };
  const culler = new ViewCuller(() => clock.now);
  const revision = new StaticShadowRevision(() => clock.now);
  const light = new THREE.DirectionalLight();
  light.castShadow = true;
  const node = new CachedShadowNode(light, revision, { mapSize: 1024, halfExtent: 60, near: 0.5, far: 400, distance: 200, bias: 0, normalBias: 0, turnDegrees: 0.25 });
  const builder = { renderer, camera: { coordinateSystem: WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new RenderTarget(w, h) };
  node.setup(builder);
  // The dynamic map's target, which a receiver's program build makes (none is built here).
  shadowInside<{ dynamicNode: { ensureTarget(b: unknown): void } }>(node).dynamicNode.ensureTarget(builder);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000);
  // One LOD tuning for the scene's sets, as the realization's (a share's key holds it).
  const tuning = new LodTuning();
  const shares = new ModelShares({ place: (root, shown) => (shown ? scene.add(root) : root.removeFromParent()), tuningRevision: () => 0, staticShadows: opts.statics ? revision : null });
  let frameId = 0;
  const sets: GpuCopySetHandle[] = [];
  return {
    camera: cam,
    scene,
    revision,
    clock,
    sets,
    culler,
    occ,
    shares,
    add(floats: Float32Array, options: GpuCopySetOptions = {}, material?: THREE.Material, model?: ModelInstance): GpuCopySetHandle {
      const set = buildGpuCopySet(model ?? template(material), floats, floats.length / INSTANCE_FLOATS, `set-${sets.length}`, { chunkSize: 8, end: BAND, tuning, ...(opts.statics ? { staticShadows: revision } : {}), ...options });
      for (const m of set.drawMeshes) {
        m.castShadow = true;
        // Today's static marks (a static entity's sets), for the comparison without the sets' own casting.
        if (!opts.statics) m.userData[STATIC_KEY] = 'main';
      }
      scene.add(set.group);
      culler.listed(set.group);
      sets.push(set);
      // Sets of one model draw through its shared draws (one model's sets with nothing of their own), as the realization joins them.
      const key = model !== undefined ? set.shareKey() : null;
      if (key !== null) set.joinShare(shares.join(key, set.member));
      return set;
    },
    remove(set: GpuCopySetHandle): void {
      culler.unlisted(set.group);
      set.dispose();
    },
    /** One frame with the follow camera `deg` round the walker at `at` (4.5 m behind it, 2.2 m up, looking at it). */
    frame(deg: number, hasLocalShadows = false, others: readonly THREE.Camera[] = [], at: THREE.Vector3 = WALKER): { draws: { static: PassDraw[]; dynamic: PassDraw[] }; shadow: CachedShadowCounts } {
      const a = THREE.MathUtils.degToRad(deg);
      cam.position.set(at.x + Math.sin(a) * 4.5, 2.2, at.z + Math.cos(a) * 4.5);
      cam.lookAt(at.x - Math.sin(a) * 10, 1, at.z - Math.cos(a) * 10);
      scene.updateMatrixWorld(true);
      cam.updateMatrixWorld(true);
      culler.view.setShadowCover({ point: [at.x, at.y, at.z], direction: [sun.x, sun.y, sun.z], across: Math.SQRT2 * node.coverHalf() }, hasLocalShadows);
      culler.update(cam);
      occ.update([], cam, undefined, culler.view);
      node.follow(at, at, sun);
      node.roll();
      drawn = { static: [], dynamic: [] };
      node.updateBefore({ renderer, scene, camera: cam, frameId: (frameId += 1) });
      const out = drawn;
      // Other views' renders inside this one's (a mirror, a probe's face), and the view's own render going on after each.
      for (const camera of others) {
        node.updateBefore({ renderer, scene, camera, frameId });
        node.updateBefore({ renderer, scene, camera: cam, frameId });
      }
      // The view's draws (their own `onBeforeRender`, as the view's passes would call it).
      scene.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh === true) m.onBeforeRender(renderer as never, scene, cam, m.geometry, MATERIAL, null as never);
      });
      clock.now += FRAME_MS;
      return { draws: out, shadow: node.diagnostics() };
    },
    counts(): SetCasterCounts {
      const out: SetCasterCounts = { static: 0, moved: 0, ownShadow: 0, unplaced: 0 };
      for (const s of sets) s.casterCounts(out);
      return out;
    },
    dispose(): void {
      node.dispose();
      occ.dispose();
    },
  };
}

/** Sets round the walker at the copies' end (18–26 m): the eye's 4.5 m circle carries blocks across it as it turns. */
function ring(s: ReturnType<typeof stage>, n: number): GpuCopySetHandle[] {
  const out: GpuCopySetHandle[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2;
    const d = 18 + (i % 3) * 4;
    out.push(s.add(scattered(Math.sin(a) * d, Math.cos(a) * d, 6, i + 1)));
  }
  return out;
}

/** A 360° turn in 10° steps from `from` degrees; the static map's draws by cause over it. */
function turn(s: ReturnType<typeof stage>, from = 0): { draws: number; staticBy: CachedShadowCounts['staticBy'] } {
  const before = s.frame(from).shadow.staticTotal;
  let last = s.frame(from).shadow;
  for (let k = 1; k <= 36; k += 1) last = s.frame(from + k * 10).shadow;
  return { draws: last.staticTotal - before, staticBy: last.staticBy };
}

describe('instance sets in the cached static shadow map', () => {
  it('turning in place draws the static map 0 times once settled: every static set in reach is in it, hidden by the view or not', () => {
    const s = stage({ statics: true });
    const sets = ring(s, 24);
    // Settle: the first drawing, the sets' arrival once quiet.
    for (let i = 0; i < 40; i += 1) s.frame(0);
    expect(s.counts()).toEqual({ static: sets.length * 4, moved: 0, ownShadow: 0, unplaced: 0 });
    const settled = s.frame(0).shadow.staticBy;
    const r = turn(s);
    expect(r.draws).toBe(0);
    expect(r.staticBy).toEqual(settled);
    expect(r.staticBy.missed).toBe(0);
    // Each set drew every copy into the static map (its most detailed level's two meshes), whatever the view hid.
    const t = s.frame(0).shadow.staticTotal;
    s.revision.bump();
    const f = s.frame(0);
    expect(f.shadow.staticTotal - t).toBe(1);
    const drawnSets = new Set(f.draws.static.filter((d) => d.instances === COPIES).map((d) => d.mesh.parent));
    expect(drawnSets.size).toBe(sets.length);
    // The dynamic map draws none of them (they are in the static map), and waits for nothing.
    expect(f.draws.dynamic.filter((d) => d.mesh.userData[STATIC_CASTER_KEY] === true)).toEqual([]);
    expect(f.shadow.waiting).toBe(0);
    s.dispose();
  });

  /** One level of detail: what a view needs of a set of these is told without how far each of its copies is. */
  const single = (): ModelInstance => ({ glbRoot: new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), MATERIAL)) }) as unknown as ModelInstance;

  /** Two stages with the sets of `fill`, those of the second culled for every view; and what each draws of a frame. */
  function pair(fill: (s: ReturnType<typeof stage>) => void): { stages: ReturnType<typeof stage>[]; frame(deg: number, at: THREE.Vector3, local?: boolean): { static: string; dynamic: string; shown: string; listed: number }[] } {
    const stages = [true, false].map((tells) => {
      // Both begin with the same part of the view: a set of the one is culled in the same frames as its twin.
      while (nextGuardPart() !== 0);
      const s = stage({ statics: true });
      fill(s);
      if (!tells) for (const set of s.sets) delete (set.group.children.map((o) => o.userData[VIEW_CULL_KEY] as ViewCullable | undefined).find((c) => c !== undefined)!.group as { asBefore?: unknown }).asBefore;
      return s;
    });
    return {
      stages,
      frame: (deg, at, local = false) =>
        stages.map((s) => {
          const { draws } = s.frame(deg, local, [], at);
          const names = new Map<THREE.Object3D, number>();
          s.scene.traverse((o) => names.set(o, names.size));
          const cast = (list: readonly PassDraw[]): string => list.map((d) => `${names.get(d.mesh)}x${d.instances}`).sort().join(' ');
          const shown = [...names.keys()].filter((o) => (o as THREE.Mesh).isMesh === true && o.visible).map((o) => `${names.get(o)}@${String(((o as THREE.Mesh).geometry as THREE.BufferGeometry & { indirectOffset?: number }).indirectOffset)}`);
          return { static: cast(draws.static), dynamic: cast(draws.dynamic), shown: shown.join(' '), listed: s.occ.diagnostics().copies.lists };
        }),
    };
  }

  it('sets at rest cast and are seen while the camera goes on as if each were culled for every view', () => {
    // 80 sets over 300 m, some seen wherever they stand and some of three ends; every third draws through the shared draws of its model's three.
    const { stages, frame } = pair((s) => {
      const models = Array.from({ length: 9 }, (_, i) => (i % 3 === 0 ? template() : single()));
      for (let i = 0; i < 80; i += 1) {
        const of = i % 3 === 0 ? (i / 3) % 9 : null;
        const seenAfar = of === null ? i % 4 === 3 : of % 2 === 1;
        const end = seenAfar ? { metresPerSize: 1000, max: 1000 } : { metresPerSize: 8 + (i % 3) * 20, max: 90 };
        s.add(scattered(((i * 37) % 80) * 3.75 - 150, ((i * 53) % 80) * 3.75 - 150, 8, i + 1), { end: { ...BAND, ...end } }, undefined, of === null ? undefined : models[of]);
      }
    });
    const at = new THREE.Vector3(-120, 0, -120);
    for (let i = 0; i < 40; i += 1) frame(0, at);
    let deg = 0, changes = 0, was = '';
    // At the end one of each model's three is moved: none of theirs stays in the static map until it was still for a
    // while (which those at rest find in their turns, and no more in the same frame).
    const still = Math.floor(MERGE_QUIET_MS / FRAME_MS);
    for (let i = 0; i < 500 + still; i += 1) {
      deg += i % 100 < 50 ? 3 : -1;
      at.x += 0.45;
      at.z += i % 200 < 100 ? 0.6 : 0.2;
      if (i >= 500 && i < 509)
        for (const s of stages) {
          const { group } = s.sets[(i - 500) * 3]!;
          group.position.x += 1;
          // (As the scene's matrices tell it.)
          s.culler.moved(group);
        }
      const [a, b] = frame(deg, at, i % 60 > 45);
      expect(a, `frame ${i}`).toEqual(b);
      const now = JSON.stringify(a);
      if (now !== was) changes += 1;
      was = now;
    }
    expect(changes).toBeGreaterThan(50);
    stages.forEach((s) => s.dispose());
  });

  it('are not culled again for a static map that is drawn again and holds of them what it held', () => {
    const s = stage({ statics: true });
    ring(s, 24);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const stamp = s.revision.drawnStamp;
    const sides = [...s.culler.view.parts, s.culler.view].map((view) => vi.spyOn(view, 'side'));
    // (Long enough for each of those at rest to have its turn, twice.)
    for (let i = 0; i < 2 * restTurns(); i += 1) {
      s.revision.bump();
      expect(s.frame(0).draws.dynamic.filter((d) => d.mesh.userData[STATIC_CASTER_KEY] === true)).toEqual([]);
    }
    expect(s.revision.drawnStamp).toBeGreaterThan(stamp + restTurns());
    for (const side of sides) expect(side).not.toHaveBeenCalled();
    s.dispose();
  });

  it('let a level go that is shown only a while longer, though the camera stands still by then and each map holds what it held', () => {
    // (Seen wherever they stand: the walker goes from beside them to where they show their coarser level.)
    const { stages, frame } = pair((s) => {
      for (let i = 0; i < 12; i += 1) s.add(scattered(-20 + (i % 4) * 9, -12 - i * 3, 8, i + 1), { end: { ...BAND, metresPerSize: 1000, max: 1000 } });
    });
    for (let i = 0; i < 40; i += 1) frame(0, new THREE.Vector3(0, 0, 0));
    const near = frame(0, new THREE.Vector3(0, 0, 0))[0]!.shown;
    const away = new THREE.Vector3(0, 0, 90);
    const [first] = frame(0, away);
    // Longer than a level stays shown after it is no longer seen, and each has its turn after.
    for (let i = 0; i < 60 + restTurns(); i += 1) {
      for (const s of stages) s.revision.bump();
      frame(0, away);
    }
    const [a, b] = frame(0, away);
    expect(a).toEqual(b);
    expect(a!.shown).not.toBe(near);
    expect(a!.shown.split(' ').length).toBeLessThan(first!.shown.split(' ').length);
    stages.forEach((s) => s.dispose());
  });

  it('the same sets marked static as today (their entity), without their own casting: what the view hid is drawn over the map as turning shows it', () => {
    const s = stage({ statics: false });
    ring(s, 24);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const r = turn(s);
    // What was measured in a town: the dynamic pass meets static draws the map was drawn without.
    expect(r.staticBy.added).toBeGreaterThan(0);
    expect(r.draws).toBeGreaterThan(0);
    // They alone are drawn: nothing the map holds is drawn again for them.
    expect(r.staticBy.missed).toBe(0);
    expect(r.staticBy.change).toBe(0);
    s.dispose();
  });

  it('a set arriving within reach casts through the dynamic map, and is drawn into the static map once after arrivals are quiet', () => {
    const s = stage({ statics: true });
    ring(s, 12);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const before = s.frame(0).shadow;
    const late = s.add(scattered(6, -10, 6, 99));
    const quietFrames = Math.ceil(MERGE_QUIET_MS / FRAME_MS);
    let waited = 0;
    let byWithin = before.staticBy.within;
    let total = before.staticTotal;
    let drawnAt = -1;
    for (let i = 0; i < quietFrames + 10; i += 1) {
      const f = s.frame(0);
      if (f.shadow.staticTotal !== total) drawnAt = i;
      total = f.shadow.staticTotal;
      if (drawnAt < 0 && f.draws.dynamic.some((d) => d.mesh.parent === late.group && d.instances > 0)) waited += 1;
      byWithin = f.shadow.staticBy.within;
    }
    // Exactly one drawing, after the quiet time (counted as a change within reach), and none caused by a miss.
    expect(total - before.staticTotal).toBe(1);
    expect(drawnAt).toBeGreaterThanOrEqual(quietFrames - 1);
    expect(byWithin - before.staticBy.within).toBe(1);
    expect(s.frame(0).shadow.staticBy.missed).toBe(before.staticBy.missed);
    // Until then its shadow came from the dynamic map; after, the static map holds it and the dynamic map leaves it out.
    expect(waited).toBeGreaterThan(quietFrames / 2);
    const after = s.frame(0);
    expect(after.draws.dynamic.some((d) => d.mesh.parent === late.group)).toBe(false);
    expect(after.shadow.waiting).toBe(0);
    s.dispose();
  });

  it('static models attached one after another draw the static map once, not once each: each casts from its first frame, and the lamps hear where it stands', () => {
    const s = stage({ statics: true });
    ring(s, 12);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const before = s.frame(0).shadow.staticTotal;
    s.revision.takeLocal();
    const revision = s.revision.value;
    for (let n = 0; n < 8; n += 1) {
      const model = new THREE.Group();
      model.position.set(n - 4, 0, -6);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), MATERIAL);
      wall.position.y = 1;
      wall.castShadow = true;
      wall.userData[STATIC_KEY] = 'main';
      // A pane of it casts nothing: it is no change of any shadow.
      const pane = new THREE.Mesh(wall.geometry, MATERIAL);
      pane.userData[STATIC_KEY] = 'main';
      model.add(wall, pane);
      s.scene.add(model);
      model.updateMatrixWorld(true);
      s.revision.arrivedUnder(model);
      const f = s.frame(0);
      expect(f.draws.dynamic.some((d) => d.mesh === wall), `model ${n}'s first frame`).toBe(true);
      expect(f.shadow.staticTotal).toBe(before);
      const { spheres, all } = s.revision.takeLocal();
      expect([all, spheres.length / 4]).toEqual([false, 1]);
      expect(Array.from(spheres).slice(0, 3)).toEqual([n - 4, 1, -6]);
    }
    expect(s.revision.value, 'none of them a change anywhere').toBe(revision);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    expect(s.frame(0).shadow.staticTotal - before).toBe(1);
    expect(s.frame(0).draws.dynamic.some((d) => d.mesh.userData[STATIC_KEY] === 'main')).toBe(false);
    s.dispose();
  });

  it('a set let go within reach draws the static map once; one let go past its reach draws nothing', () => {
    const s = stage({ statics: true });
    const sets = ring(s, 12);
    const far = s.add(scattered(400, 400, 6, 77));
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const total = (): number => s.frame(0).shadow.staticTotal;
    const t0 = total();
    s.remove(sets[3]!);
    // Drawn again in the next frame, once.
    expect(total() - t0).toBe(1);
    for (let i = 0; i < 20; i += 1) s.frame(0);
    const t1 = total();
    expect(t1 - t0).toBe(1);
    s.remove(far);
    for (let i = 0; i < 20; i += 1) s.frame(0);
    expect(total()).toBe(t1);
    s.dispose();
  });

  it('a set whose material moves its own shadow (wind) casts through the dynamic map every frame, counted by its reason', () => {
    const s = stage({ statics: true });
    ring(s, 6);
    const swaying = new MeshStandardNodeMaterial();
    swaying.positionNode = positionLocal;
    const wind = s.add(scattered(-8, -12, 6, 55), {}, swaying);
    for (let i = 0; i < 40; i += 1) s.frame(0);
    expect(s.counts()).toEqual({ static: 6 * 4, moved: 0, ownShadow: 4, unplaced: 0 });
    const t = s.frame(0).shadow.staticTotal;
    const f = s.frame(0);
    expect(f.draws.dynamic.filter((d) => d.mesh.parent === wind.group && d.instances > 0).length).toBeGreaterThan(0);
    expect(f.shadow.staticTotal).toBe(t);
    // Not a static caster waiting for the map: it never joins it.
    expect(f.shadow.waiting).toBe(0);
    s.dispose();
  });

  it('a set that moves by itself is never static; a set whose holder moved leaves the static map once and returns after the quiet time', () => {
    const s = stage({ statics: true });
    ring(s, 6);
    const moving = s.add(scattered(10, -10, 6, 66), { movesByItself: true });
    const held = s.add(scattered(-10, 10, 6, 67));
    for (let i = 0; i < 40; i += 1) s.frame(0);
    expect(s.counts()).toEqual({ static: 7 * 4, moved: 4, ownShadow: 0, unplaced: 0 });
    expect(moving.drawMeshes.some((m) => m.userData[STATIC_CASTER_KEY] === true)).toBe(false);
    const t0 = s.frame(0).shadow.staticTotal;
    // A script moves the holder: out of the static map at once (drawn once without it), dynamic while it moves.
    held.group.position.x += 2;
    for (let i = 0; i < 3; i += 1) s.frame(0);
    expect(s.frame(0).shadow.staticTotal - t0).toBe(1);
    expect(s.counts().moved).toBe(8);
    // Still again: back in the static map once the quiet time and the arrivals' quiet have passed, drawn once.
    for (let i = 0; i < Math.ceil((2 * MERGE_QUIET_MS) / FRAME_MS) + 5; i += 1) s.frame(0);
    expect(s.frame(0).shadow.staticTotal - t0).toBe(2);
    expect(s.counts()).toEqual({ static: 7 * 4, moved: 4, ownShadow: 0, unplaced: 0 });
    s.dispose();
  });

  it('a model\'s shared draws cast into the static map only while every member does', () => {
    const s = stage({ statics: true });
    const model = template();
    const still = s.add(scattered(12, -12, 6, 21), {}, undefined, model);
    const moving = s.add(scattered(-12, -12, 6, 22), {}, undefined, model);
    // A script moves what one of them stands on, every frame.
    const frame = (): ReturnType<typeof s.frame> => {
      moving.group.position.x += 0.01;
      return s.frame(0);
    };
    for (let i = 0; i < 40; i += 1) frame();
    // Both members draw through one share.
    expect(s.scene.children.filter((c) => c.name.startsWith('share:')).length).toBe(1);
    const shared = (d: PassDraw): boolean => d.mesh.parent !== still.group && d.mesh.parent !== moving.group && d.mesh.parent?.name.startsWith('share:') === true;
    let f = frame();
    // One member moves: the shared draws cast through the dynamic map, the static map holds none of them.
    expect(f.draws.dynamic.filter((d) => shared(d) && d.instances > 0).length).toBeGreaterThan(0);
    expect(f.draws.dynamic.some((d) => shared(d) && d.mesh.userData[STATIC_CASTER_KEY] === true)).toBe(false);
    const t0 = f.shadow.staticTotal;
    // It goes: every member left is still, the shared draws join the static map (drawn once, after arrivals are quiet).
    s.remove(moving);
    for (let i = 0; i < Math.ceil(MERGE_QUIET_MS / FRAME_MS) + 10; i += 1) s.frame(0);
    f = s.frame(0);
    expect(f.draws.dynamic.some((d) => shared(d))).toBe(false);
    expect(f.shadow.staticTotal - t0).toBeGreaterThanOrEqual(1);
    const t1 = f.shadow.staticTotal;
    s.revision.bump();
    f = s.frame(0);
    expect(f.shadow.staticTotal - t1).toBe(1);
    expect(f.draws.static.filter((d) => shared(d) && d.instances > 0).length).toBeGreaterThan(0);
    s.dispose();
  });

  it('hides offscreen static copy sets from view and dynamic passes when no local shadows exist while keeping them in static shadow passes', () => {
    const s = stage({ statics: true });
    // Camera at deg=0 sits at z=+4.5 looking toward -Z; z=+20 is behind the camera and inside shadowCover (halfExtent=60).
    const unshared = s.add(scattered(0, 20, 4, 31));
    const sharedModel = template();
    const sharedA = s.add(scattered(4, 20, 4, 32), {}, undefined, sharedModel);
    const dynamicOffscreen = s.add(scattered(-4, 20, 4, 33), { movesByItself: true });
    const nearOffscreen = s.add(scattered(0, 18, 4, 34), { shadowDistance: 40 });
    for (const m of nearOffscreen.nearShadows) m.castShadow = true;
    for (let i = 0; i < 40; i += 1) s.frame(0, false);

    // Unshared and shared static draws are hidden from normal walks yet still placed for the static shadow pass.
    const shareGroup = s.scene.children.find((c) => c.name.startsWith('share:'))!;
    const shareMeshes = shareGroup.children as THREE.Mesh[];
    expect(unshared.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(shareMeshes.every((m) => !m.visible)).toBe(true);
    // Dynamic and near-shadow offscreen draws remain wanted (visible); nearOffscreen's own non-near draws are hidden.
    expect(dynamicOffscreen.drawMeshes.some((m) => m.visible)).toBe(true);
    expect(nearOffscreen.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(nearOffscreen.nearShadows.length).toBeGreaterThan(0);
    expect(nearOffscreen.nearShadows.some((m) => m.visible)).toBe(true);

    // Forcing a static redraw proves both the unshared set and the share still cast into the static map.
    s.revision.bump();
    const fStatic = s.frame(0, false);
    expect(fStatic.draws.static.some((d) => d.mesh.parent === unshared.group && d.instances > 0)).toBe(true);
    expect(fStatic.draws.static.some((d) => d.mesh.parent === shareGroup && d.instances > 0)).toBe(true);
    expect(fStatic.draws.dynamic.some((d) => d.mesh.parent === unshared.group)).toBe(false);
    expect(fStatic.draws.dynamic.some((d) => d.mesh.parent === shareGroup)).toBe(false);

    // Enabling local shadows bumps CullView.stamp and makes both offscreen static sets visible again.
    const stampBefore = s.culler.view.stamp;
    s.frame(0, true);
    expect(s.culler.view.stamp).toBeGreaterThan(stampBefore);
    expect(unshared.drawMeshes.some((m) => m.visible)).toBe(true);
    expect(shareMeshes.some((m) => m.visible)).toBe(true);
    void sharedA;
    s.dispose();
  });

  it('skips lit work on static-key-only non-near lists while keeping static casts and near-shadow lists active', () => {
    const s = stage({ statics: true });
    // Place sets at z=-12 inside view frustum at deg=0 and inside shadowCover (halfExtent=60).
    const staticSet = s.add(scattered(0, -12, 4, 41));
    // Both far enough behind the turned camera to be past the band its view is guarded by.
    const nearSet = s.add(scattered(0, -14, 4, 42), { shadowDistance: 40 });
    for (const m of nearSet.nearShadows) m.castShadow = true;
    for (let i = 0; i < 40; i += 1) s.frame(0, false);

    // Visible in view when facing them (nView > 0 even though non-near nCand is skipped).
    expect(staticSet.drawMeshes.some((m) => m.visible)).toBe(true);
    expect(nearSet.nearShadows.some((m) => m.visible)).toBe(true);

    // Turn 180 deg so sets are offscreen: static non-near draws hide (nCand = 0), near shadow draws stay visible (reach < Infinity).
    s.frame(180, false);
    expect(staticSet.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(nearSet.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(nearSet.nearShadows.some((m) => m.visible)).toBe(true);

    // Static shadow redraw still draws staticSet (nAll > 0 for staticAll).
    s.revision.bump();
    const fStatic = s.frame(180, false);
    expect(fStatic.draws.static.some((d) => d.mesh.parent === staticSet.group && d.instances > 0)).toBe(true);

    // Enabling local shadows restores nCand for offscreen non-near static sets.
    s.frame(180, true);
    expect(staticSet.drawMeshes.some((m) => m.visible)).toBe(true);
    s.dispose();
  });

  it('invalidates the SetStaticCast material cache on material swap, version bump, and castShadow toggle', () => {
    let now = 1000;
    const rev = new StaticShadowRevision(() => now);
    const plain = new MeshStandardNodeMaterial();
    const moving = new MeshStandardNodeMaterial();
    moving.positionNode = positionLocal;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), plain);
    mesh.castShadow = true;
    const draws = [{ mesh, near: false, list: { staticAll: true } }];
    const cast = new SetStaticCast(rev, false, draws);
    const sphere = (out: THREE.Sphere): THREE.Sphere => out.set(new THREE.Vector3(), 1);

    // Steady plain casting material joins static map after quiet period.
    cast.sync(false, true, true, sphere);
    now += MERGE_QUIET_MS + 10;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(true);

    // Swapping to a material whose positionNode moves its shadow leaves the static map immediately.
    mesh.material = moving;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(false);

    // Swapping back to plain rejoins once settled.
    mesh.material = plain;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(true);

    // Adding positionNode in place and bumping version (`needsUpdate = true`) invalidates the cache entry.
    plain.positionNode = positionLocal;
    plain.needsUpdate = true;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(false);

    // Clearing positionNode and bumping version restores casting.
    plain.positionNode = null;
    plain.needsUpdate = true;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(true);

    // Toggling castShadow off leaves the static map; toggling back on restores it.
    mesh.castShadow = false;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(false);
    mesh.castShadow = true;
    cast.sync(false, true, true, sphere);
    expect(cast.static).toBe(true);
  });

  it('keeps wind-swayed draws behind the camera visible to the dynamic shadow pass while hiding their static trunk draws', () => {
    const s = stage({ statics: true, sun: LOW_SUN });
    const trunkMat = new MeshStandardNodeMaterial();
    const leafMat = new MeshStandardNodeMaterial();
    leafMat.positionNode = positionLocal;
    const treeTemplate = (): ModelInstance => {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1), trunkMat));
      root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), leafMat));
      return { glbRoot: root } as unknown as ModelInstance;
    };
    // Place both an unshared tree set and a shared tree set behind the camera (z=+20) inside shadow cover.
    const unshared = s.add(scattered(-5, 20, 4, 51), {}, undefined, undefined);
    const windUnshared = s.add(scattered(-10, 20, 4, 52));
    // Replace the second draw mesh's material with wind-swayed material to simulate trunk + canopy.
    windUnshared.drawMeshes[1]!.material = leafMat;
    const sharedModel = treeTemplate();
    const sharedSet = s.add(scattered(8, 20, 4, 53), {}, undefined, sharedModel);
    const shareGroup = s.scene.children.find((c) => c.name.startsWith('share:'))!;
    const shareMeshes = shareGroup.children as THREE.Mesh[];

    for (let i = 0; i < 40; i += 1) s.frame(0, false);

    const trunkMesh = windUnshared.drawMeshes[0]!;
    const leafMesh = windUnshared.drawMeshes[1]!;
    expect(unshared.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(trunkMesh.visible).toBe(false);
    expect(leafMesh.visible).toBe(true);

    const shareTrunk = shareMeshes.find((m) => m.material === trunkMat)!;
    const shareLeaf = shareMeshes.find((m) => m.material === leafMat)!;
    expect(shareTrunk.visible).toBe(false);
    expect(shareLeaf.visible).toBe(true);

    s.revision.bump();
    const f = s.frame(0, false);
    expect(f.draws.static.some((d) => d.mesh === trunkMesh && d.instances > 0)).toBe(true);
    expect(f.draws.dynamic.some((d) => d.mesh === leafMesh && d.instances > 0)).toBe(true);
    expect(f.draws.static.some((d) => d.mesh === shareTrunk && d.instances > 0)).toBe(true);
    expect(f.draws.dynamic.some((d) => d.mesh === shareLeaf && d.instances > 0)).toBe(true);
    void sharedSet;
    s.dispose();
  });

  it('keeps newly arrived static sets behind the camera in the dynamic pass until the static map actually draws them', () => {
    const s = stage({ statics: true, sun: LOW_SUN });
    // Warm up the static map first with an initial scene frame.
    s.frame(0, false);

    const unshared = s.add(scattered(-6, 20, 4, 61));
    const sharedModel = template();
    const shared = s.add(scattered(6, 20, 4, 62), {}, undefined, sharedModel);
    const shareGroup = s.scene.children.find((c) => c.name.startsWith('share:'))!;
    const shareMeshes = shareGroup.children as THREE.Mesh[];

    // During the quiet/arrival hold window, neither set is in the static map yet, so both MUST stay in the dynamic pass.
    const fHold = s.frame(0, false);
    expect(unshared.drawMeshes.some((m) => m.visible)).toBe(true);
    expect(shareMeshes.some((m) => m.visible)).toBe(true);
    expect(fHold.draws.dynamic.some((d) => d.mesh.parent === unshared.group && d.instances > 0)).toBe(true);
    expect(fHold.draws.dynamic.some((d) => d.mesh.parent === shareGroup && d.instances > 0)).toBe(true);

    // Wait past the arrival quiet period and let the static map redraw, then confirm they move off the dynamic pass.
    for (let i = 0; i < Math.ceil(MERGE_QUIET_MS / FRAME_MS) + 10; i += 1) s.frame(0, false);
    const fAfter = s.frame(0, false);
    expect(unshared.drawMeshes.every((m) => !m.visible)).toBe(true);
    expect(shareMeshes.every((m) => !m.visible)).toBe(true);
    expect(fAfter.draws.dynamic.some((d) => d.mesh.parent === unshared.group)).toBe(false);
    expect(fAfter.draws.dynamic.some((d) => d.mesh.parent === shareGroup)).toBe(false);

    s.revision.bump();
    const fStatic = s.frame(0, false);
    expect(fStatic.draws.static.some((d) => d.mesh.parent === unshared.group && d.instances > 0)).toBe(true);
    expect(fStatic.draws.static.some((d) => d.mesh.parent === shareGroup && d.instances > 0)).toBe(true);
    void shared;
    s.dispose();
  });

  it('draws a moving caster only where its shadow may fall in the view, and the static map whole', () => {
    const s = stage({ statics: true });
    const leafMat = new MeshStandardNodeMaterial();
    leafMat.positionNode = positionLocal;
    // Behind the camera with the sun high (its shadow falls behind the camera too), and ahead of it.
    const behind = s.add(scattered(-10, 20, 4, 52));
    const ahead = s.add(scattered(0, -16, 4, 53));
    for (const set of [behind, ahead]) set.drawMeshes[1]!.material = leafMat;
    for (let i = 0; i < 40; i += 1) s.frame(0);
    s.revision.bump();
    const f = s.frame(0);
    const drew = (draws: readonly PassDraw[], m: THREE.Object3D): boolean => draws.some((d) => d.mesh === m && d.instances > 0);
    expect(behind.drawMeshes[1]!.visible).toBe(true);
    expect([drew(f.draws.dynamic, behind.drawMeshes[1]!), drew(f.draws.dynamic, ahead.drawMeshes[1]!)]).toEqual([false, true]);
    // What the view reads of the map says nothing about the static one: it stays right for every way the view turns.
    expect([drew(f.draws.static, behind.drawMeshes[0]!), drew(f.draws.static, ahead.drawMeshes[0]!)]).toEqual([true, true]);
    expect(f.shadow.viewShare).toBeGreaterThan(0);
    expect(f.shadow.viewShare).toBeLessThan(0.6);
    // Turned round, it is the other way about.
    const back = s.frame(180);
    expect([drew(back.draws.dynamic, behind.drawMeshes[1]!), drew(back.draws.dynamic, ahead.drawMeshes[1]!)]).toEqual([true, false]);
    s.dispose();
  });

  it('draws the moving map for each view of a frame, and again for a view whose render goes on after another', () => {
    const s = stage({ statics: true });
    s.add(scattered(0, -12, 4, 53));
    for (let i = 0; i < 40; i += 1) s.frame(0);
    const total = (): number => s.frame(0).shadow.dynamicTotal;
    const one = total();
    expect(total() - one).toBe(1);
    const mirror = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    mirror.position.set(0, 3, -4);
    mirror.lookAt(0, 0, 20);
    mirror.updateMatrixWorld(true);
    // The view, the mirror, and the view again when its render goes on.
    expect(s.frame(0, false, [mirror]).shadow.dynamicTotal - (one + 1)).toBe(3);
    // A view whose render goes on with none in between keeps its part.
    expect(s.frame(0, false, [s.camera]).shadow.dynamicTotal - (one + 4)).toBe(1);
    s.dispose();
  });
});
