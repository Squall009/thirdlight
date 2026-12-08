/**
 * The local lights in fog against their CPU twin (`fogLampsOf`) over real packs (`ClusterBuilder`, `ClusterTextures`,
 * `ClusterShadows`): three's falloff and a spot's cone, an area light by its centre rule, a shadowed spot behind a wall
 * gives none (one compare in a made atlas), a lamp outside fog's layer gives none, a gas with `lit` 0 is not lit by
 * them; a fog point placed through the pack's own matrices reads the same light from either camera's pack, and the
 * drawing camera's matrices on another camera's pack would not; the march's lamp stride: its read steps' weighed mean
 * stands for the ray; the programs' keys follow the clusters' `shadows` and `areas` flags alone. The far fog and the fog
 * volumes take the lamps once a pixel at the point they read the sun at (their CPU twins `farGasPixel`,
 * `fogVolumesAlong`): lit by a lamp there, unlit past its reach, and a far point past the clusters' last slice unlit.
 * The programs' texture counts are voxel-texture-units.test.ts's and fog-light.test.ts's.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';

import { ClusterBuilder, ClusterLights, type ClusterLightValue } from './cluster-build';
import { ClusterGpu } from './cluster-gpu';
import { ClusteredLights } from './cluster-lights';
import { CLUSTER_INDEX_WORDS, ClusterShadows, ClusterTextures, decodeClusterCell } from './cluster-pack';
import { FOG_LIGHT_LAYERS, fogClusterNodes, fogLampsOf, type FogLampPack } from './fog-lamps';
import { FOG_LAMBERT, fogLightKey, fogLightOf, fogLightSources, gasLitColourOf } from './fog-light';
import { FogMarch, fogLampPhase, fogLampStep, fogMarchReference, type FogMarchCase, type FogSlotLook, type FogWindowBytes } from './fog-march';
import { fogVolumesAlong, type FogVolumeShape } from './fog-volume-ray';
import { farGasPixel } from './voxel-far-gas';

type V3 = [number, number, number];

/** A camera at `at` looking at `target`, 16:9, 0.1–500 m. */
function camera(at: V3, target: V3): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  cam.position.set(...at);
  cam.lookAt(...target);
  cam.updateMatrixWorld();
  return cam;
}

/** `values` packed for `cam` as the frame does (its shadow records in `shadows`), read back as the twin reads a pack. */
function packFor(cam: THREE.PerspectiveCamera, values: readonly ClusterLightValue[], shadows = new ClusterShadows(), atlas?: FogLampPack['atlas']): FogLampPack {
  const lights = new ClusterLights();
  for (const v of values) lights.add(v);
  const build = new ClusterBuilder().build(lights, { view: cam.matrixWorldInverse.elements, projection: cam.projectionMatrix.elements, near: cam.near, far: cam.far }, CLUSTER_INDEX_WORDS);
  const tex = new ClusterTextures();
  const packed = tex.pack(build, lights, shadows);
  return { data: tex.data.slice(), grid: { ...build.grid }, listWord: packed.listWord, view: [...cam.matrixWorldInverse.elements], projection: [...cam.projectionMatrix.elements], ...(atlas !== undefined ? { atlas } : {}) };
}

const EYE = camera([0, 2, 10], [0, 2, 0]);
const lampAt = (p: FogLampPack, at: V3): number => fogLampsOf(p, at)[0];

describe('the local lights at a fog point (CPU twin over real packs)', () => {
  it('a point lamp falls off as three\'s lights do (inverse square, windowed to its reach) and gives nothing past it', () => {
    const pack = packFor(EYE, [{ kind: 'point', position: [0, 2, 0], reach: 8, color: [3, 3, 3] }]);
    // three's attenuation, decay 2 and a range of 8 m: 1 / d² × (1 − (d / 8)⁴)².
    const three = (d: number): number => (3 / (d * d)) * (1 - (d / 8) ** 4) ** 2;
    for (const d of [1, 2, 4, 7]) expect(lampAt(pack, [d, 2, 0])).toBeCloseTo(three(d), 5);
    expect(lampAt(pack, [8.5, 2, 0])).toBe(0);
    // A lamp without a range (three's distance 0): no window, the inverse square alone.
    const unbounded = packFor(EYE, [{ kind: 'point', position: [0, 2, 0], reach: 30, color: [3, 3, 3], unbounded: true }]);
    expect(lampAt(unbounded, [4, 2, 0])).toBeCloseTo(3 / 16, 5);
  });

  it('a spot lights fog inside its cone only, softened between its inner and outer cone as three\'s smoothstep', () => {
    // Shining straight down from 6 m: inner cone 20°, outer 30°.
    const pack = packFor(EYE, [{ kind: 'spot', position: [0, 6, 0], reach: 12, color: [2, 2, 2], direction: [0, -1, 0], cosOuter: Math.cos((30 * Math.PI) / 180), cosInner: Math.cos((20 * Math.PI) / 180) }]);
    const at = (deg: number): number => {
      const r = Math.tan((deg * Math.PI) / 180) * 4;
      return lampAt(pack, [r, 2, 0]) * ((4 / Math.cos((deg * Math.PI) / 180)) ** 2 / 2);
    };
    // Inside the inner cone the whole light (by the falloff alone), outside the outer none, between in between.
    expect(lampAt(pack, [0, 2, 0])).toBeCloseTo((2 / 16) * (1 - (4 / 12) ** 4) ** 2, 5);
    expect(at(35)).toBe(0);
    const mid = at(25);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8 * at(10));
  });

  it('an area light lights fog by its centre: its colour × the cosine from its facing over d², one side unless two-sided, never above its value at a half-size', () => {
    // A 1 × 1 m rect at (0, 2, 0) facing +x.
    const rect = (twoSided: boolean): FogLampPack => packFor(EYE, [{ kind: 'rect', position: [0, 2, 0], reach: 20, color: [4, 4, 4], direction: [1, 0, 0], u: [0, 0.5, 0], v: [0, 0, 0.5], twoSided }]);
    const one = rect(false);
    const window = (d: number): number => (1 - (d / 20) ** 4) ** 2;
    expect(lampAt(one, [3, 2, 0])).toBeCloseTo((4 / 9) * window(3), 5);
    // 45° off its facing: the cosine.
    expect(lampAt(one, [3, 2, 3])).toBeCloseTo(((4 * Math.SQRT1_2) / 18) * window(Math.hypot(3, 3)), 5);
    // Behind it nothing; a two-sided light the same both ways.
    expect(lampAt(one, [-3, 2, 0])).toBe(0);
    const two = rect(true);
    expect(lampAt(two, [-3, 2, 0])).toBeCloseTo(lampAt(two, [3, 2, 0]), 6);
    // 10 cm in front: the distance not taken below the half diagonal (0.5 m²), not 1 / 0.01.
    expect(lampAt(one, [0.1, 2, 0])).toBeCloseTo((4 / 0.5) * window(0.1), 4);
  });

  it('a shadowed spot lights the fog before a wall and none behind it (one compare in the atlas, the point where it is)', () => {
    // A spot at (0, 3, 0) shining along −z; a wall across its view 4 m away: the atlas holds the wall's depth everywhere.
    const shadowCam = new THREE.PerspectiveCamera(90, 1, 0.1, 20);
    shadowCam.position.set(0, 3, 0);
    shadowCam.lookAt(0, 3, -1);
    shadowCam.updateMatrixWorld();
    // World → the tile's texture coordinates (from the top left, a quarter of the atlas at its corner) and depth.
    const tile: [number, number, number] = [0.25, 0.5, 0.25];
    const toTile = new THREE.Matrix4().set(0.5 * tile[2], 0, 0, tile[0] + 0.5 * tile[2], 0, -0.5 * tile[2], 0, tile[1] + 0.5 * tile[2], 0, 0, 1, 0, 0, 0, 0, 1);
    const m = toTile.multiply(shadowCam.projectionMatrix).multiply(shadowCam.matrixWorldInverse);
    const wall = new THREE.Vector4(0, 3, -4, 1).applyMatrix4(m);
    const wallDepth = wall.z / wall.w;
    const shadows = new ClusterShadows();
    const slot = shadows.add({ matrix: m.elements, rect: tile, intensity: 1, near: 0.1, far: 20, bias: 0, normalBias: 0.05 });
    const spot: ClusterLightValue = { kind: 'spot', position: [0, 3, 0], reach: 15, color: [5, 5, 5], direction: [0, 0, -1], cosOuter: Math.cos(0.7), cosInner: Math.cos(0.5), shadow: slot };
    const atlas = { side: 2048, depthAt: () => wallDepth };
    const pack = packFor(camera([6, 3, 0], [0, 3, -4]), [spot], shadows, atlas);
    const unshadowed = packFor(camera([6, 3, 0], [0, 3, -4]), [{ ...spot, shadow: -1 }]);
    expect(lampAt(pack, [0, 3, -2])).toBeGreaterThan(0);
    expect(lampAt(pack, [0, 3, -2])).toBeCloseTo(lampAt(unshadowed, [0, 3, -2]), 6);
    expect(lampAt(pack, [0, 3, -6])).toBe(0);
    // Unshadowed, it lights the fog behind the wall too (as it lights surfaces there).
    expect(lampAt(unshadowed, [0, 3, -6])).toBeGreaterThan(0);
  });

  it('a lamp whose mask leaves out fog\'s layer gives none; the room it lights alone is not read', () => {
    const base: ClusterLightValue = { kind: 'point', position: [0, 2, 0], reach: 8, color: [1, 1, 1] };
    expect(lampAt(packFor(EYE, [{ ...base, mask: 0b110 }]), [2, 2, 0])).toBe(0);
    expect(lampAt(packFor(EYE, [{ ...base, mask: FOG_LIGHT_LAYERS }]), [2, 2, 0])).toBeGreaterThan(0);
    expect(lampAt(packFor(EYE, [{ ...base, room: 7 }]), [2, 2, 0])).toBeCloseTo(lampAt(packFor(EYE, [base]), [2, 2, 0]), 6);
  });

  it('a fog point placed through the pack\'s own matrices reads the same lamp from either camera\'s pack; another camera\'s matrices on it would not', () => {
    const lamps: ClusterLightValue[] = [
      { kind: 'point', position: [0, 2, 0], reach: 8, color: [3, 3, 3] },
      { kind: 'point', position: [5, 2, -3], reach: 6, color: [1, 2, 3] },
    ];
    const a = packFor(EYE, lamps);
    const second = camera([12, 6, -2], [0, 2, -1]);
    const b = packFor(second, lamps);
    const before = fogLampsOf(a, [1, 2.5, -1]);
    for (const p of [[1, 2.5, -1], [3, 2, -2], [0, 3, 1]] as V3[]) {
      const fromA = fogLampsOf(a, p);
      const fromB = fogLampsOf(b, p);
      for (let c = 0; c < 3; c++) expect(fromB[c]).toBeCloseTo(fromA[c]!, 5);
    }
    // Packing the second camera changed nothing of the first's.
    expect(fogLampsOf(a, [1, 2.5, -1])).toEqual(before);
    // The first camera's pack read through the second camera's matrices (a post pass placing points by its own camera).
    const wrong = fogLampsOf({ ...a, view: b.view, projection: b.projection }, [1, 2.5, -1]);
    expect(Math.abs(wrong[0] - before[0])).toBeGreaterThan(0.05);
  });

  it('the GPU lists keep the view matrix they were packed with, and fog\'s nodes take it with the projection at each render', () => {
    const gpu = new ClusterGpu(new ClusterTextures());
    const lights = new ClusterLights();
    lights.add({ kind: 'point', position: [0, 2, 0], reach: 8, color: [1, 1, 1] });
    const cam = camera([0, 2, 10], [0, 2, 0]);
    const build = new ClusterBuilder().build(lights, { view: cam.matrixWorldInverse.elements, projection: cam.projectionMatrix.elements, near: cam.near, far: cam.far }, CLUSTER_INDEX_WORDS);
    const tex = new ClusterTextures();
    gpu.upload(build.grid, tex, tex.pack(build, lights), cam.projectionMatrix.elements, cam.matrixWorldInverse.elements);
    expect(gpu.view.elements).toEqual(cam.matrixWorldInverse.elements);
    const clustered = new ClusteredLights(gpu);
    const t = fogClusterNodes(clustered);
    (t.view as unknown as { update(frame: unknown): void }).update({});
    expect((t.view.value as THREE.Matrix4).elements).toEqual(cam.matrixWorldInverse.elements);
    expect((t.projection.value as THREE.Matrix4).elements).toEqual(cam.projectionMatrix.elements);
    gpu.dispose();
  });
});

describe('the lamps in fog\'s term and march', () => {
  const MIST: FogSlotLook = { colour: [0.8, 0.85, 0.9], perMetre: 0.5, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 };
  /** 16 × 8 × 16 texels of 0.5 m, full mist everywhere. */
  const win: FogWindowBytes = { size: [16, 8, 16], texelM: 0.5, boxMin: [0, 0, 0], phase: [0, 0, 0], data: new Uint8Array(16 * 8 * 16 * 2).map((_, i) => (i % 2 === 0 ? 255 : 1)) };
  const night: Pick<FogMarchCase, 'sun' | 'ambient'> = { sun: [0, 0, 0], ambient: [0.01, 0.01, 0.012] };
  const ray = (extra: Partial<FogMarchCase>): FogMarchCase => ({ eye: [0.2, 2, 4], dir: [1, 0, 0], sceneM: 7, steps: 32, jitter: 0.3, sunSamples: 0, ...night, ...extra });
  /** A lamp's light over the ray: brighter toward x = 6 m. */
  const ramp = (p: readonly number[]): number[] => [0.2 * p[0]!, 0.2 * p[0]!, 0.2 * p[0]!];

  it('adds the lamps beside the sun and the ambient through the same Lambert factor; a gas with lit 0 is not lit by them', () => {
    const at = { sun: [0, 0, 0], shade: 1, flat: [0.02, 0.02, 0.02], covered: 0, indoorShare: 0.2, volume: null };
    const without = fogLightOf(at, CPU_SCALAR_OPS);
    const lit = fogLightOf({ ...at, lamps: [1, 0.5, 0.25] }, CPU_SCALAR_OPS);
    expect(lit.map((v, c) => v - without[c]!)).toEqual([1, 0.5, 0.25].map((v) => expect.closeTo(v * FOG_LAMBERT, 9)));
    expect(gasLitColourOf([0.8, 0.85, 0.9], lit, 0, 0, CPU_SCALAR_OPS)).toEqual([0.8, 0.85, 0.9]);
    // Through the march: a lit-0 gas draws the same with a lamp or without; a lit one brighter.
    const flat = new Map([[1, { ...MIST, lit: 0 }]]);
    expect(fogMarchReference(win, flat, ray({ lamps: ramp })).colour).toEqual(fogMarchReference(win, flat, ray({})).colour);
    const mist = new Map([[1, MIST]]);
    expect(fogMarchReference(win, mist, ray({ lamps: ramp })).colour[0]).toBeGreaterThan(fogMarchReference(win, mist, ray({})).colour[0] + 0.01);
  });

  it('reads the lamps every lampStride-th step, the read steps\' weighed mean standing for the ray; the frame moves which', () => {
    const mist = new Map([[1, MIST]]);
    const even = (): number[] => [0.3, 0.3, 0.3];
    // An even light: every stride draws it exactly as every step does.
    const one = fogMarchReference(win, mist, ray({ lamps: even, lampStride: 1 })).colour;
    for (const s of [2, 4]) fogMarchReference(win, mist, ray({ lamps: even, lampStride: s })).colour.forEach((v, c) => expect(v).toBeCloseTo(one[c]!, 9));
    // A light changing along the ray: stride 2 and 4 near every step's, and the steps read follow the offset.
    const full = fogMarchReference(win, mist, ray({ lamps: ramp, lampStride: 1 })).colour[0];
    const lampsOnly = (stride: number, frame: number): number => fogMarchReference(win, mist, ray({ lamps: ramp, lampStride: stride, frame })).colour[0] - fogMarchReference(win, mist, ray({})).colour[0];
    const ref = lampsOnly(1, 0);
    for (const s of [2, 4]) for (let f = 0; f < s; f++) expect(Math.abs(lampsOnly(s, f) - ref)).toBeLessThan(0.15 * ref);
    // Over a stride's frames the read steps cover every step once.
    const covered = (s: number): number[] => [...Array(8).keys()].filter((i) => [...Array(s).keys()].some((f) => fogLampStep(i, s, fogLampPhase(f, s))));
    expect([covered(2), covered(4)]).toEqual([[0, 1, 2, 3, 4, 5, 6, 7], [0, 1, 2, 3, 4, 5, 6, 7]]);
    expect(full).toBeGreaterThan(0);
    const read = (stride: number, frame: number): number[] => [...Array(8).keys()].filter((i) => fogLampStep(i, stride, fogLampPhase(frame, stride)));
    expect(read(1, 7)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(read(2, 0)).toEqual([0, 2, 4, 6]);
    expect(read(2, 1)).toEqual([1, 3, 5, 7]);
    expect(read(4, 2)).toEqual([2, 6]);
    expect(read(0, 3)).toEqual([]);
    // Stride 0: none read.
    expect(fogMarchReference(win, mist, ray({ lamps: ramp, lampStride: 0 })).colour).toEqual(fogMarchReference(win, mist, ray({})).colour);
  });

  it('fog programs key on the clusters\' shadows and areas flags alone, the march also on its row\'s lamp stride', () => {
    const clustered = new ClusteredLights(new ClusterGpu(new ClusterTextures()));
    const key = (): string => fogLightKey(fogLightSources([clustered]));
    expect(fogLightKey(fogLightSources([]))).toBe('---');
    expect(key()).toBe('---/c--');
    clustered.layered = true;
    clustered.cookies = true;
    clustered.uncached = true;
    expect(key()).toBe('---/c--');
    clustered.shadows = true;
    expect(key()).toBe('---/cs-');
    clustered.areas = true;
    expect(key()).toBe('---/csa');
    const row = LIGHTING_TIER_SETTINGS.low.fog;
    const march = new FogMarch(() => row);
    expect(march.stage().key).toBe(`${row.marchSteps}/${row.marchScale}/${row.sunSamples}/${row.lampStride}`);
    const strided = new FogMarch(() => ({ ...row, lampStride: row.lampStride === 1 ? 2 : 1 }));
    expect(strided.stage().key).not.toBe(march.stage().key);
    strided.dispose();
    march.dispose();
    clustered.gpu.dispose();
  });
});

describe('the far fog and the fog volumes take the lamps at their once-a-pixel point', () => {
  const COLOUR: V3 = [0.8, 0.85, 0.9];
  const night = { sun: [0, 0, 0], shade: 1, flat: [0.01, 0.01, 0.012], covered: 0, indoorShare: 0.2, volume: null };
  /** A fog point's drawn colour (a gas wholly lit) under the night look with `lamps` there. */
  const drawn = (lamps: readonly number[]): number => gasLitColourOf(COLOUR, fogLightOf({ ...night, lamps }, CPU_SCALAR_OPS), 1, 0, CPU_SCALAR_OPS)[0];
  const dark = drawn([0, 0, 0]);
  /** The cell `p` falls in for `pack` (−1: none), as the read finds it through the pack's own matrices. */
  const cellOf = (cam: THREE.PerspectiveCamera, pack: FogLampPack, p: V3): number => {
    const v = new THREE.Vector3(...p).applyMatrix4(cam.matrixWorldInverse);
    const c = v.clone().applyMatrix4(cam.projectionMatrix);
    return decodeClusterCell(pack.grid, c.x * 0.5 + 0.5, c.y * 0.5 + 0.5, -v.z);
  };

  it('the far fog is lit an optical metre into its box (the middle of a thinner span): by a lamp there, not by one whose reach ends short of it', () => {
    // From the eye along −z into a far bank 20 … 40 m ahead, extinction 0.5 a metre: lit 2 m in.
    const eye: V3 = [0, 2, 10];
    const dir: V3 = [0, 0, -1];
    const box = { lo: [-10, 0, -30], hi: [10, 6, -10] };
    const px = farGasPixel(eye, dir, box, 1, 0.5, null);
    expect(px.at.map((v) => +v.toFixed(6))).toEqual([0, 2, -12]);
    // A thin span (1 m deep) is lit at its middle.
    expect(farGasPixel(eye, dir, { lo: [-10, 0, -11], hi: [10, 6, -10] }, 1, 0.5, null).at[2]).toBeCloseTo(-10.5, 6);
    const lamp = (reach: number): ClusterLightValue => ({ kind: 'point', position: [0, 2, -15], reach, color: [3, 3, 3] });
    const near = packFor(EYE, [lamp(8)]);
    const lit = fogLampsOf(near, px.at);
    // Three's falloff at 3 m, windowed to 8 m.
    expect(lit[0]).toBeCloseTo((3 / 9) * (1 - (3 / 8) ** 4) ** 2, 5);
    expect(drawn(lit)).toBeGreaterThan(dark + 0.05);
    // The same lamp reaching 2.5 m: the point 3 m off takes none.
    expect(fogLampsOf(packFor(EYE, [lamp(2.5)]), px.at)).toEqual([0, 0, 0]);
  });

  it('a far fog point past the clusters\' last depth slice takes none: the cell lookup finds no cell there', () => {
    // A bank 300 … 320 m ahead; the clusters' slices end at the farthest packed lamp's reach (10 m ahead + 8).
    const px = farGasPixel([0, 2, 10], [0, 0, -1], { lo: [-50, 0, -310], hi: [50, 20, -290] }, 1, 0.5, null);
    const pack = packFor(EYE, [{ kind: 'point', position: [0, 2, 0], reach: 8, color: [3, 3, 3] }]);
    expect(cellOf(EYE, pack, [0, 2, 0])).toBeGreaterThanOrEqual(0);
    expect(cellOf(EYE, pack, px.at)).toBe(-1);
    expect(fogLampsOf(pack, px.at)).toEqual([0, 0, 0]);
    // An unbounded lamp (no range of its own) is packed to its reach as well: past it, still no cell.
    const unbounded = packFor(EYE, [{ kind: 'point', position: [0, 2, 0], reach: 60, color: [3, 3, 3], unbounded: true }]);
    expect(cellOf(EYE, unbounded, px.at)).toBe(-1);
    expect(fogLampsOf(unbounded, px.at)).toEqual([0, 0, 0]);
  });

  it('a fog volume is lit at the middle of its ray\'s fog (weighed by each volume\'s share): by a lamp there, not past its reach', () => {
    const box = (min: V3, max: V3, density: number, heightFalloff = 0): FogVolumeShape => ({ min, max, density, falloff: 0, heightFalloff });
    const a = box([-8, 0, -4], [8, 5, 4], 0.12);
    const origin: V3 = [-20, 2, 0];
    const dir: V3 = [1, 0, 0];
    // Through its 16 m: 0.12 × 16, read at its middle.
    const one = fogVolumesAlong([a], origin, dir, 100);
    expect(one.optical).toBeCloseTo(1.92, 9);
    expect(one.at).toEqual([0, 2, 0]);
    // A second volume four times as dense over 4 m: the point weighed by each one's share (x 0 and 22, equal shares).
    const two = fogVolumesAlong([a, box([20, 0, -4], [24, 5, 4], 0.48)], origin, dir, 100);
    expect(two.optical).toBeCloseTo(3.84, 9);
    expect(two.at![0]).toBeCloseTo(11, 9);
    // The ray ends at what it meets (12 m in): the span and its middle cut there; past the volumes, no fog and no point.
    expect(fogVolumesAlong([a], origin, dir, 16).at![0]).toBeCloseTo(-6, 9);
    expect(fogVolumesAlong([a], origin, dir, 10)).toEqual({ optical: 0, at: null });
    // The height falloff integrated in closed form, against small steps along a sloped ray.
    const sloped = box([-8, 0, -4], [8, 5, 4], 0.3, 0.6);
    const up: V3 = [0.8, 0.6, 0];
    const from: V3 = [-6, 0.5, 0];
    const exact = fogVolumesAlong([sloped], from, up, 100).optical;
    let sum = 0;
    const end = Math.min((8 - from[0]) / up[0], (5 - from[1]) / up[1]);
    const n = 20000;
    for (let i = 0; i < n; i++) sum += 0.3 * Math.exp(-0.6 * (from[1] + up[1] * ((i + 0.5) * end) / n)) * (end / n);
    expect(exact).toBeCloseTo(sum, 6);
    // The lamps at that point: a lamp 1 m off lights it, one reaching half a metre does not.
    const lamp = (reach: number): ClusterLightValue => ({ kind: 'point', position: [0, 2, 1], reach, color: [3, 3, 3] });
    const lit = fogLampsOf(packFor(EYE, [lamp(8)]), one.at!);
    expect(lit[0]).toBeCloseTo(3 * (1 - (1 / 8) ** 4) ** 2, 5);
    expect(drawn(lit)).toBeGreaterThan(dark + 0.5);
    expect(fogLampsOf(packFor(EYE, [lamp(0.5)]), one.at!)).toEqual([0, 0, 0]);
  });
});
