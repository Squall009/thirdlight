/**
 * Many copy sets in a scene, few in view: what a frame costs follows the sets some pass needs. Real copy sets
 * (`copies-gpu.ts`) adopted by the real culled-instance table (`occlusion-instances.ts`, its copy rows), culled by the
 * real view culler; a frame's draws are the meshes three's walk would draw (visible down from the scene), counted per
 * pass, and its selection entries the table's rows and lists.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { buildGpuCopySet, type CopyBandEnd, type GpuCopySetHandle, type GpuCopySetOptions } from './copies-gpu';
import { InstanceOcclusion } from './occlusion-instances';
import { wgslRenderer } from './test-wgsl';
import { VIEW_CULL_KEY, VIEW_REST_TURNS, ViewCuller, type ShadowCover, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';

const TILE = 256;
const COPIES = 20;
const MATERIAL = new MeshStandardNodeMaterial();

/** A model of two levels (a box, a smaller box from 30 on), two meshes a level. */
function template(): ModelInstance {
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  for (const [size, at] of [[2, 0], [1.6, 30]] as const) {
    const level = new THREE.Group();
    level.add(new THREE.Mesh(new THREE.BoxGeometry(size, size, size), MATERIAL), new THREE.Mesh(new THREE.BoxGeometry(size / 2, size * 2, size / 2), MATERIAL));
    lod.addLevel(level, at);
  }
  root.add(lod);
  return { glbRoot: root } as unknown as ModelInstance;
}

/** `COPIES` copies scattered over the square of side `side` at (x0, z0) (a fixed hash: the same every run). */
function scattered(x0: number, z0: number, side: number, seed: number): Float32Array {
  const f = new Float32Array(COPIES * INSTANCE_FLOATS);
  const unit = (k: number): number => {
    const s = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let c = 0; c < COPIES; c += 1) f.set([x0 + unit(c * 2) * side, 0, z0 + unit(c * 2 + 1) * side, 0, 0, 0, 1, 1, 1, 1], c * INSTANCE_FLOATS);
  return f;
}

/** A scene with the culled table attached, the view culler hearing its sets, and a frame as the adapter runs one (`tells`: its sets tell the table when they have news; else it asks them every frame). */
function stage(tells = true): {
  scene: THREE.Scene;
  occ: InstanceOcclusion;
  culler: ViewCuller;
  add(floats: Float32Array, options?: GpuCopySetOptions, cast?: boolean, model?: ModelInstance): GpuCopySetHandle;
  frame(cam: THREE.Camera, cover?: ShadowCover | null, localShadows?: boolean): { view: THREE.Mesh[]; shadow: THREE.Mesh[] };
} {
  const scene = new THREE.Scene();
  // A renderer that builds and dispatches nothing (no device here): the counts are the page's, not the GPU's.
  const renderer = wgslRenderer();
  (renderer as unknown as { compute: () => void }).compute = () => undefined;
  const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true });
  occ.attach(scene);
  const culler = new ViewCuller();
  const sets: GpuCopySetHandle[] = [];
  /** What three's walk draws: the meshes visible down from the scene (a shadow pass: those of them that cast). */
  const drawn = (): THREE.Mesh[] => {
    const out: THREE.Mesh[] = [];
    scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh === true) out.push(o as THREE.Mesh);
    });
    return out;
  };
  return {
    scene,
    occ,
    culler,
    add(floats, options = {}, cast = false, model = template()) {
      const set = buildGpuCopySet(model, floats, floats.length / INSTANCE_FLOATS, `set-${sets.length}`, { chunkSize: 32, ...options });
      if (!tells) delete (set.member.sourceForShare() as { told?: unknown }).told;
      for (const m of set.meshes) m.castShadow = cast;
      scene.add(set.group);
      culler.listed(set.group);
      // Every set is adopted by the table first (as a precompile draws each set once).
      for (const m of set.meshes) m.onBeforeRender(null as never, scene, new THREE.PerspectiveCamera(), m.geometry, MATERIAL, null as never);
      sets.push(set);
      return set;
    },
    frame(cam, cover = null, localShadows = false) {
      scene.updateMatrixWorld(true);
      cam.updateMatrixWorld(true);
      culler.view.setShadowCover(cover, localShadows);
      culler.update(cam);
      occ.update([], cam, undefined, culler.view);
      const view = drawn();
      for (const m of view) m.onBeforeRender(null as never, scene, cam, m.geometry, MATERIAL, null as never);
      return { view, shadow: view.filter((m) => m.castShadow) };
    },
  };
}

/** The view the bench stands at: 30 m up in the first row of tiles, looking south and a little down. */
function benchCamera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 5000);
  cam.position.set(0, 30, 140);
  cam.rotation.set((-12 * Math.PI) / 180, 0, 0);
  return cam;
}

const meshesOf = (sets: readonly GpuCopySetHandle[]): Set<THREE.Mesh> => new Set(sets.flatMap((s) => s.meshes));

describe('copy sets out of view cost no draws and no selection', () => {
  it('300 sets over 2 km, 10 of them before the view: the draws and the table\'s rows are the 10 sets\'', () => {
    const s = stage();
    const seen: GpuCopySetHandle[] = [];
    const behind: GpuCopySetHandle[] = [];
    // Ten sets in front of the camera (south of it, within its frustum), 290 over the tiles north of it (behind it).
    for (let i = 0; i < 10; i += 1) seen.push(s.add(scattered(-40 + (i % 5) * 16, 20 + Math.floor(i / 5) * 30, 12, i)));
    for (let i = 0; i < 290; i += 1) behind.push(s.add(scattered(((i % 8) - 4) * TILE, 200 + (Math.floor(i / 8) % 7) * TILE, TILE, 100 + i)));
    const cam = benchCamera();
    let f = s.frame(cam);
    f = s.frame(cam);
    const own = meshesOf(seen);
    // Every set in view draws, nothing of the others does: each view draw is one of the ten's (at most all their meshes).
    expect(f.view.every((m) => own.has(m))).toBe(true);
    expect(new Set(seen.filter((set) => set.meshes.some((m) => f.view.includes(m)))).size).toBe(10);
    expect(f.view.length).toBeLessThanOrEqual(10 * 4);
    expect(behind.every((set) => set.meshes.every((m) => !m.visible))).toBe(true);
    // The table lists the ten sets' rows only (each of their four meshes a row; their lists: two levels each).
    const d = s.occ.diagnostics().copies;
    expect(d.sets).toBe(300);
    expect([d.rows, d.lists]).toEqual([10 * 4, 10 * 2]);
    // Turned round, the view sees the others: they draw and are listed, the ten no more.
    cam.rotation.set((-12 * Math.PI) / 180, Math.PI, 0);
    f = s.frame(cam);
    f = s.frame(cam);
    expect(f.view.some((m) => own.has(m))).toBe(false);
    expect(s.occ.diagnostics().copies.rows).toBeGreaterThan(10 * 4);
    s.occ.dispose();
  });

  it('a set that casts, behind the camera where the key light\'s maps take casters, still draws for the shadow pass; one past them does not', () => {
    const s = stage();
    const near = s.add(scattered(-10, 170, 20, 1), {}, true);
    const far = s.add(scattered(-10, 1170, 20, 2), {}, true);
    const plain = s.add(scattered(-10, 170, 20, 3), {}, false);
    const cam = benchCamera();
    const d = new THREE.Vector3(-0.45, -0.75, -0.5).normalize();
    const cover: ShadowCover = { point: [0, 0, 140], direction: [d.x, d.y, d.z], across: 140 };
    let f = s.frame(cam, cover);
    f = s.frame(cam, cover);
    expect(near.meshes.filter((m) => f.shadow.includes(m)).length).toBeGreaterThan(0);
    expect(far.meshes.some((m) => f.view.includes(m))).toBe(false);
    // One that does not cast is needed by no pass there.
    expect(plain.meshes.some((m) => f.view.includes(m))).toBe(false);
    // Without a key light shadow (no cover), a caster is not bounded by one: every candidate draws for the shadow cameras.
    f = s.frame(cam, null);
    expect(far.meshes.filter((m) => f.shadow.includes(m)).length).toBeGreaterThan(0);
    s.occ.dispose();
  });
});

/** An end by the copies' size. */
const band: CopyBandEnd = { metresPerSize: 10, min: 15, max: 60, share: 0.2, fadeS: 0.25 };

describe('copy sets end by their size', () => {
  // Ends at 10 m a metre of the model's size (2 m: 20 m), within 15…60 m.

  it('a set wholly past its end draws nothing and is not listed; within it, it draws', () => {
    const s = stage();
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
    cam.position.set(0, 2, 0);
    cam.lookAt(0, 2, -1);
    const past = s.add(scattered(-5, -200, 10, 1), { end: band });
    const within = s.add(scattered(-5, -20, 10, 2), { end: band });
    let f = s.frame(cam);
    f = s.frame(cam);
    expect(past.meshes.filter((m) => f.view.includes(m))).toEqual([]);
    expect(within.meshes.filter((m) => f.view.includes(m)).length).toBeGreaterThan(0);
    expect(s.occ.diagnostics().copies.rows).toBe(4);
    // The end asked at each cull (a quality level's draw distances): a longer end brings the far set in.
    let end: CopyBandEnd = band;
    const asked = s.add(scattered(-5, -200, 10, 3), { endOf: () => end });
    f = s.frame(cam);
    expect(asked.meshes.some((m) => f.view.includes(m))).toBe(false);
    end = { ...band, metresPerSize: 200, max: 1000 };
    // A set at rest is looked at in its turn.
    for (let k = 0; k < VIEW_REST_TURNS; k += 1) f = s.frame(cam);
    expect(asked.meshes.some((m) => f.view.includes(m))).toBe(true);
    s.occ.dispose();
  });

  it('a set with impostors draws its impostors past the impostor switch, out to its end; past the end nothing', () => {
    const s = stage();
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
    cam.position.set(0, 2, 0);
    cam.lookAt(0, 2, -1);
    const impostor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new MeshStandardNodeMaterial());
    // The impostor from a twentieth of the view's height (a 2 m model's sphere: about 40 m), the end at 500 m.
    const options = (): GpuCopySetOptions => ({ end: { ...band, metresPerSize: 250, max: 500 }, impostor: { mesh: impostor.clone(), size: 0.05 }, keepLastLevel: true });
    const farOut = s.add(scattered(-5, -300, 10, 1), options());
    const pastEnd = s.add(scattered(-5, -900, 10, 2), options());
    let f = s.frame(cam);
    f = s.frame(cam);
    const shown = farOut.meshes.filter((m) => f.view.includes(m));
    expect(shown.length).toBe(1);
    expect((shown[0]!.geometry as THREE.InstancedBufferGeometry).getAttribute('position').count).toBe(impostor.geometry.getAttribute('position').count);
    expect(pastEnd.meshes.filter((m) => f.view.includes(m))).toEqual([]);
    s.occ.dispose();
  });

  it('maintains wantedCount accurately across visibility transitions and reuses view.now in single-level rows fast path', () => {
    const s = stage();
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
    cam.position.set(0, 2, 0);
    cam.lookAt(0, 2, -1);
    const set = s.add(scattered(-5, -20, 10, 42), { end: band });
    const rowsSrc = set.member.sourceForShare();
    s.frame(cam);
    s.frame(cam);
    expect(rowsSrc.drawn!()).toBe(true);
    expect(set.meshes.some((m) => m.visible)).toBe(true);

    // Move camera well beyond the end band so every draw becomes unwanted.
    cam.position.set(0, 2, 500);
    s.frame(cam);
    expect(rowsSrc.drawn!()).toBe(false);
    expect(set.meshes.some((m) => m.visible)).toBe(false);

    // Single-level ungrouped template exercises the break-early rows fast path and reuses view.now.
    const singleRoot = new THREE.Group();
    singleRoot.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), MATERIAL));
    const singleSet = buildGpuCopySet({ glbRoot: singleRoot } as unknown as ModelInstance, scattered(-5, -20, 10, 77), COPIES, 'single', { chunkSize: 32, end: band });
    s.scene.add(singleSet.group);
    for (const m of singleSet.meshes) m.onBeforeRender(null as never, s.scene, cam, m.geometry, MATERIAL, null as never);
    const localCuller = new ViewCuller();
    localCuller.listed(singleSet.group);
    cam.position.set(0, 2, 0);
    cam.updateMatrixWorld(true);
    s.scene.updateMatrixWorld(true);
    localCuller.view.set(cam);
    localCuller.view.now = 123456;
    const spy = vi.spyOn(performance, 'now');
    const cullable = (singleSet.meshes[0]!.userData['__tlViewCull'] as { group: { cull(v: typeof localCuller.view): boolean } }).group;
    cullable.cull(localCuller.view);
    expect(singleSet.member.sourceForShare().drawn!()).toBe(true);
    expect(singleSet.meshes.every((m) => m.visible)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    s.occ.dispose();
  });
});

describe('copy sets at rest while the camera goes on', () => {
  /** A repeatable source of numbers in [0, 1). */
  const rng = (seed: number): (() => number) => {
    let s = seed;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  };
  const plain = (): ModelInstance => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), MATERIAL));
    return { glbRoot: root } as unknown as ModelInstance;
  };

  it('are drawn, seen and cast as if each were culled for every view, and hardly any is', () => {
    let clock = 1000;
    const time = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // The second one's sets cannot tell that another view needs the same of them.
    const stages = [true, false].map((tells) => {
      const s = stage();
      const r = rng(5);
      let culls = 0;
      const sets = Array.from({ length: 160 }, (_, i) => {
        const end = i % 3 === 0 ? {} : { end: { ...band, metresPerSize: 8 + 60 * r(), min: 10, max: 160 } };
        const set = s.add(scattered((r() - 0.5) * 500, (r() - 0.5) * 500, 5 + 60 * r(), i), end, i % 2 === 0, i % 4 === 1 ? template() : plain());
        const cullable = (set.group.children.map((o) => o.userData[VIEW_CULL_KEY] as { group?: ViewCullable } | undefined).find((c) => c !== undefined)!.group)! as { cull: ViewCullable['cull']; asBefore?: ViewCullable['asBefore'] };
        if (!tells) delete cullable.asBefore;
        const { cull } = cullable;
        cullable.cull = (view) => ((culls += 1), cull(view));
        return set;
      });
      return { s, sets, culls: () => { const n = culls; culls = 0; return n; } };
    });
    const r = rng(9);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 400);
    let yaw = 0, turn = 0, local = false;
    const point = [0, 0, 0] as [number, number, number];
    const cover = (): ShadowCover => ({ point: [...point], direction: [-0.36, -0.8, -0.48], across: 60 });
    const asked = [0, 0];
    let changes = 0;
    let was = '';
    const frames = 600;
    for (let frame = 0; frame < frames; frame += 1) {
      clock += 8;
      if (r() < 0.03) turn = (r() - 0.5) * 0.09;
      if (r() < 0.01) cam.fov = r() < 0.5 ? 60 : 35;
      if (r() < 0.01) local = !local;
      yaw += turn;
      cam.rotation.set(0, yaw, 0);
      cam.position.set(cam.position.x - Math.sin(yaw) * 0.5, 2, cam.position.z - Math.cos(yaw) * 0.5);
      if (Math.hypot(cam.position.x, cam.position.z) > 220) cam.position.multiplyScalar(-0.9);
      point[0] = cam.position.x;
      point[2] = cam.position.z;
      cam.updateProjectionMatrix();
      const now = stages.map(({ s, sets }) => {
        s.frame(cam, cover(), local);
        // What is drawn, and which of its copies the view's pass takes.
        return sets.map((set) => set.meshes.map((m) => (m.visible ? String((m.geometry as THREE.BufferGeometry & { indirectOffset?: number }).indirectOffset) : '-')).join(',')).join(' ');
      });
      expect(now[0], `frame ${frame}`).toBe(now[1]);
      if (now[0] !== was) changes += 1;
      was = now[0]!;
      stages.forEach((x, i) => (asked[i]! += x.culls()));
    }
    expect(changes).toBeGreaterThan(100);
    // (Each has its turn all the same.)
    const turns = (frames * 160) / VIEW_REST_TURNS;
    expect((asked[0]! - turns) * 10, 'culled beside its turn').toBeLessThan(asked[1]! - turns);
    for (const { s } of stages) s.occ.dispose();
    time.mockRestore();
  });
});

describe('copy sets tell when they have news', () => {
  /** What the pick and the passes read of the copies' rows: the copies, the selection's data and numbers, the rows. */
  const read = (occ: InstanceOcclusion): unknown[] => {
    const t = occ.copySets as unknown as { data: { array: Uint32Array }; floats: { array: Float32Array }; host: { matrices: { array: Float32Array } }; held: { rows: { row: number; copies: number; firstPass: boolean }[] } };
    return [t.data.array, t.floats.array, t.host.matrices.array, t.held.rows.map((r) => [r.row, r.copies, r.firstPass])];
  };

  it('and are asked only then: the table holds what it holds of sets it asks every frame, whatever changes', () => {
    const stages = [stage(), stage(false)].map((s) => {
      const sets = [0, 1, 2, 3].map((i) => s.add(scattered(-60 + i * 40, 20, 30, i + 1), i === 3 ? { end: { ...band, metresPerSize: 40 } } : {}));
      let asked = 0;
      for (const set of sets) {
        const src = set.member.sourceForShare() as { shown(): boolean };
        const shown = src.shown;
        src.shown = () => ((asked += 1), shown());
      }
      return { s, sets, cam: benchCamera(), asks: () => { const n = asked; asked = 0; return n; } };
    });
    type Stage = (typeof stages)[number];
    const frame = (what: string): number[] => {
      for (const x of stages) x.s.frame(x.cam);
      const [a, b] = stages.map((x) => read(x.s.occ));
      expect(a, what).toEqual(b);
      return stages.map((x) => x.asks());
    };
    /** `change` happens (to set `to`, if to one: it says so at once, whoever reads it next) and the frames after it. */
    const after = (what: string, to: number | null, change: (x: Stage) => void): void => {
      const was = structuredClone(read(stages[0]!.s.occ));
      const news = (): number[] => stages[0]!.sets.map((set) => set.member.sourceForShare().told!.news);
      const said = news();
      stages.forEach(change);
      expect(news().map((n, i) => n !== said[i]), `${what}: who has news`).toEqual(said.map((_, i) => i === to));
      frame(what);
      expect(read(stages[0]!.s.occ), `${what} changed something`).not.toEqual(was);
      for (let i = 0; i < VIEW_REST_TURNS; i += 1) frame(`${what}, then nothing`);
    };
    for (let i = 0; i < 2 * VIEW_REST_TURNS; i += 1) frame('first');
    expect([0, 1, 2, 3].map(() => frame('at rest')).reduce(([a, b], [c, d]) => [a! + c!, b! + d!], [0, 0]), 'each in its turn, against all of them each time').toEqual([4, 16]);
    after('a copy moved', 1, ({ sets }) => sets[1]!.setCopies([{ index: 3, transform: [-10, 1, 40, 0, 0, 0, 1, 2, 2, 2] }]));
    after('a copy came', 2, ({ sets }) => sets[2]!.setCopies([{ index: 5, presence: 7 }]));
    after('its holder moved', null, ({ s, sets }) => {
      sets[0]!.group.position.set(5, 0, 3);
      s.scene.updateMatrixWorld(true);
      s.culler.moved(sets[0]!.group);
    });
    after('the camera went on', null, ({ cam }) => void cam.position.add(new THREE.Vector3(30, 0, -90)));
    after('it left the scene', 1, ({ s, sets }) => {
      s.culler.unlisted(sets[1]!.group);
      s.scene.remove(sets[1]!.group);
    });
    after('it came back', 1, ({ s, sets }) => {
      s.scene.add(sets[1]!.group);
      s.culler.listed(sets[1]!.group);
    });
    for (const { s } of stages) s.occ.dispose();
  });
});
