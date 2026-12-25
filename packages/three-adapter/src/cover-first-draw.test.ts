/**
 * Ground cover's first draw builds no program in a drawn frame: the real cover view (voxel worlds' cover, its point
 * atlas, its rows of the culled-instance table) with the page's real program warmer, run frame by frame in the
 * adapter's order (the views write their draws, the warmer holds what is new, a wanted precompile holds the
 * present). three builds a draw's program the first time it is drawn or compiled while shown in the scene; so a
 * draw shown in a presented frame whose program no precompile built before is a program built on a drawn frame.
 * Counts only.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COVER_POINT_FLOATS, COVER_POINT_STEPS, type CoverPointSet, type ScatterRule } from '@thirdlight/project-model';
import { FRAME_SLICE_DEFAULTS, frameArbiter } from '@thirdlight/shared';
import type { ChunkCoverWire } from '@thirdlight/voxel';

import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import type { CopyRowsSource } from './copy-rows';
import { COPY_ROW_KEY } from './copy-rows-draw';
import { unhurriedCover } from './cover-row-fixture';
import { CoverView } from './cover-view';
import { programKeyOf, ProgramWarmer } from './program-warmer';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';

const EDGE = 32;
const SIDE = 16;
const GRASS = { id: 's0', asset: { assetId: 'tuft' }, density: 4, cover: true } as unknown as ScatterRule;
const FLOWER = { id: 's1', asset: { assetId: 'flower' }, density: 1, cover: true } as unknown as ScatterRule;

function pointSet(n: number, cx: number, cz: number): CoverPointSet {
  const data = new Float32Array(n * COVER_POINT_FLOATS);
  for (let i = 0; i < n; i += 1) {
    const t = Math.floor((i * 255) / Math.max(1, n - 1));
    data.set([((i * 977) % COVER_POINT_STEPS) + ((i * 1499) % COVER_POINT_STEPS) * COVER_POINT_STEPS, 4.5, t + ((i * 37) % 256) * 256 + ((i * 91) % 256) * 65536, 127 + 127 * 256], i * COVER_POINT_FLOATS);
  }
  return { x0: cx * SIDE, z0: cz * SIDE, w: SIDE, d: SIDE, low: 4.5, high: 4.5, count: n, data };
}

const wire = (cx: number, cz: number, rule: ScatterRule, species: number, n: number): ChunkCoverWire => ({ cx, cz, sets: [{ dressing: 'meadow', species, rule, points: pointSet(n, cx, cz) }] } as unknown as ChunkCoverWire);

function model(): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5), new MeshStandardNodeMaterial()));
  return { glbRoot: root } as unknown as ModelInstance;
}

function view(x: number, z: number): CullView {
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  cam.position.set(x, 6, z);
  cam.lookAt(x + 10, 4, z);
  cam.updateMatrixWorld();
  const v = new CullView();
  v.set(cam);
  return v;
}

/** The scene's culled-instance table as the rows see it (what it took). */
function fakeTable(taken: CopyRowsSource[]): Record<string, unknown> {
  return { adoptCopies: (src: CopyRowsSource) => (taken.push(src), true), forgetCopies: () => undefined, copySets: { rowOf: () => ({}) }, copyBuffers: () => ({}), drawCopies: () => undefined };
}

/**
 * The page in the adapter's frame order, with three's rule for when a program is built: what a cover draw's program
 * is keyed by (a row draw's by its material and layout, `programKeyOf`, which rules of one model share; a ring
 * draw's by its mesh), the keys a precompile built, and the cover draws a presented frame showed.
 */
function page(opts: { warmed: boolean; scene: boolean }) {
  const scene = new THREE.Scene();
  const taken: CopyRowsSource[] = [];
  scene.userData[INSTANCE_CULLER_KEY] = fakeTable(taken);
  let wanted = false;
  const warmer = new ProgramWarmer({ idle: () => !wanted, want: () => void (wanted = true) });
  const models = new Map<string, ModelInstance>([['tuft', model()], ['flower', model()]]);
  const cover = new CoverView({
    template: (id) => models.get(id) ?? null,
    place: (root, on) => void (on ? scene.add(root) : root.removeFromParent()),
    ...(opts.warmed ? { warm: (d) => warmer.add(d) } : {}),
    ...(opts.scene ? { scene: () => scene } : {}),
  });
  const keyOf = (m: THREE.Mesh): string => (m.userData[COPY_ROW_KEY] !== undefined ? programKeyOf(m) : m.uuid);
  const built = new Set<string>();
  const count = { ahead: 0, drawn: 0, precompiles: 0, presents: 0, firstCover: -1, rings: 0 };
  /** The rings' draws the scene held at some frame, and those of them let go. */
  const rings = { drawn: new Set<THREE.Object3D>(), gone: new Set<THREE.Object3D>() };
  let frame = 0;
  const coverDraws = (): THREE.Mesh[] => {
    const out: THREE.Mesh[] = [];
    scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh === true && /^cover-(gpu|rows):/.test(o.name)) out.push(o as THREE.Mesh);
    });
    return out;
  };
  const step = (x: number, z: number): void => {
    frame += 1;
    cover.update(view(x, z));
    warmer.frame();
    scene.traverse((o) => {
      if (!o.name.startsWith('cover-gpu:')) return;
      count.rings += 1;
      if ((o as THREE.Mesh).isMesh !== true || rings.drawn.has(o)) return;
      rings.drawn.add(o);
      o.addEventListener('dispose', () => void rings.gone.add(o));
    });
    const shown = coverDraws();
    if (wanted) {
      // The precompile: every shown draw's program built, the present held.
      wanted = false;
      count.precompiles += 1;
      for (const m of shown) if (!built.has(keyOf(m))) (built.add(keyOf(m)), (count.ahead += 1));
      return;
    }
    count.presents += 1;
    // A ring's first draw offers the scene it draws in (where the path does not know it).
    for (const m of shown) (m.onBeforeRender as unknown as (r: unknown, s: THREE.Scene, c: THREE.Camera) => void)(null, scene, new THREE.PerspectiveCamera());
    if (shown.length > 0 && count.firstCover < 0) count.firstCover = frame;
    for (const m of shown) if (!built.has(keyOf(m))) (built.add(keyOf(m)), (count.drawn += 1));
  };
  return { cover, count, rings, step, taken, warmer };
}

/** Cover arriving the way a stop brings it: columns over several frames, a second species later, the atlas growing. */
function arrive(p: ReturnType<typeof page>): void {
  p.cover.voxels.receive('town', EDGE, [wire(0, 0, GRASS, 0, 300)]);
  for (let i = 0; i < 4; i++) p.step(-6, 8);
  p.cover.voxels.receive('town', EDGE, [wire(1, 0, GRASS, 0, 700), wire(0, 1, GRASS, 0, 900)]);
  for (let i = 0; i < 4; i++) p.step(-6, 8);
  p.cover.voxels.receive('town', EDGE, [wire(1, 1, FLOWER, 1, 200)]);
  for (let i = 0; i < 6; i++) p.step(-6, 8);
}

beforeEach(unhurriedCover);
afterEach(() => frameArbiter.install(FRAME_SLICE_DEFAULTS));

describe('ground cover\'s first draw', () => {
  it('builds its programs in a precompile before the first frame that draws cover, and none on or after it', () => {
    const p = page({ warmed: true, scene: true });
    arrive(p);
    const c = p.count;
    // Cover was drawn (both species' rows taken by the table), its programs all built ahead.
    expect(c.firstCover).toBeGreaterThan(0);
    expect(p.taken.length).toBeGreaterThanOrEqual(2);
    expect(c.ahead).toBeGreaterThan(0);
    expect(c.drawn).toBe(0);
    // No ring is made where the scene's table takes the rules: nothing of it to build or draw.
    expect(c.rings).toBe(0);
    // Two models, two programs: one precompile each, no more.
    expect(c.ahead).toBe(2);
    expect(c.precompiles).toBe(2);
    // Counted as cover by the warmer: one held draw a species.
    expect(p.warmer.stats().handed.cover).toBe(2);
    expect(p.cover.diagnostics().gpu!.rowRules).toBe(2);
    p.cover.dispose();
  });

  it('takes a species with its first sets (not before, at one block), and again only as its atlas grows', () => {
    const p = page({ warmed: true, scene: true });
    p.cover.voxels.receive('town', EDGE, [wire(0, 0, GRASS, 0, 300), wire(1, 0, GRASS, 0, 700), wire(0, 1, GRASS, 0, 900)]);
    for (let i = 0; i < 4; i++) p.step(-6, 8);
    // The three sets answered in one frame: taken once, at the size they need.
    expect(p.cover.diagnostics().gpu!.rowTakes).toBe(1);
    expect(p.taken[0]!.count).toBeGreaterThanOrEqual((2 + 3 + 4) * 256);
    p.cover.dispose();
  });

  it('without the scene or the warmer (the path before) builds them on drawn frames, rings first', () => {
    const p = page({ warmed: false, scene: false });
    arrive(p);
    expect(p.count.rings).toBeGreaterThan(0);
    expect(p.count.drawn).toBeGreaterThan(0);
    p.cover.dispose();
    // The renderer was told of every ring's draw that is gone (it keeps what it made for a draw until then).
    expect(p.rings.drawn.size).toBeGreaterThan(0);
    expect(p.rings.gone).toEqual(p.rings.drawn);
  });
});
