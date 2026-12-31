/**
 * Fog's march against its CPU reference (the same steps over numbers, `CPU_FOG_OPS`) on made windows: a box standing
 * in the air ends where its gas ends (the fog no longer runs on to the scene behind); its edge and a fog body's
 * soft rim thin with no step between neighbouring rays; from inside a small blob the far scene is clear; a patchy
 * fog body's densities show through; the detail noise breaks a slab up around its mean; the sun's reads through
 * the gas darken the fog under thicker fog; a ray's colour is fog-light.ts's term exactly; the window's outer texel
 * fades to none. Below full size, the composite over what the texels marched to keeps a post one pixel wide in front of
 * fog. Then the stage as the post stack takes it: not in the stack without gas, in it with. The programs'
 * texture counts are voxel-texture-units.test.ts's.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { texture, uniform, vec4 } from 'three/tsl';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import { fogBodySpec, fogDensityAt } from '@thirdlight/voxel';

import { buildPostPipeline, type PostPlan } from './environment-nodes';
import { FOG_LAMBERT, fogLight, gasLitColour } from './fog-light';
import { FogEmptyAir } from './fog-empty-air';
import { CPU_FOG_OPS, FOG_THIN_SUN, fogFinestStep, fogLongestRead, FogMarch, fogMarchReference, fogNoiseFactor, fogRaySteps, fogStepsAtOnce, fogSunRead, fogSunWhole, fogTexelDepth, fogTexelWeight, fogThinFromUrl, fogThinGas, fogThinStep, fogWindowDensity, type FogMarchCase, type FogSlotLook, type FogWindowBytes } from './fog-march';
import { gasSource, marchWith } from './fog-march-fixture';
import { wgslRenderer } from './test-wgsl';
import type { FogDensityWindow } from './fog-density-window';

const o = CPU_FOG_OPS;
/** The bench's 0.5 m texels, 48 × 24 × 48 of them, the texture's corner placed off its origin (a toroidal window). */
const SIZE = [48, 24, 48] as const;
const TEXEL_M = 0.5;
const PHASE = [13, 5, 29] as const;
const MIST: FogSlotLook = { colour: [0.8, 0.85, 0.9], perMetre: 0.5, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 };
const SLOTS = new Map([[1, MIST]]);

/** A window whose texel (x, y, z) holds `density(x, y, z)` (0 … 15) of slot 1. */
function windowOf(density: (x: number, y: number, z: number) => number): FogWindowBytes {
  const [nx, ny, nz] = SIZE;
  const data = new Uint8Array(nx * ny * nz * 2);
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const d = density(x, y, z);
        if (d <= 0) continue;
        const t = (x + PHASE[0]) % nx + nx * (((y + PHASE[1]) % ny) + ny * ((z + PHASE[2]) % nz));
        data[2 * t] = Math.round((d / 15) * 255);
        data[2 * t + 1] = 1;
      }
  return { size: SIZE, texelM: TEXEL_M, boxMin: [0, 0, 0], phase: PHASE, data };
}

const inBox = (x: number, lo: number, hi: number): boolean => x >= lo && x < hi;
/** A 4 m cube of full mist standing free: texels 16–24 on x and z, 8–16 up (metres 8–12, 4–8). */
const CUBE = windowOf((x, y, z) => (inBox(x, 16, 24) && inBox(y, 8, 16) && inBox(z, 16, 24) ? 15 : 0));

const SUN: readonly [number, number, number] = [1.2, 1.2, 1.2];
const AMBIENT: readonly [number, number, number] = [0.4, 0.45, 0.5];

function ray(eye: readonly [number, number, number], dir: readonly [number, number, number], sceneM: number, extra: Partial<FogMarchCase> = {}): FogMarchCase {
  const l = Math.hypot(...dir);
  return { eye, dir: [dir[0] / l, dir[1] / l, dir[2] / l], sceneM, steps: 64, jitter: 0.5, sunSamples: 0, sun: SUN, ambient: AMBIENT, ...extra };
}

const opacity = (win: FogWindowBytes, c: FogMarchCase): number => 1 - fogMarchReference(win, SLOTS, c).through;

describe('fog\'s march (CPU reference)', () => {
  it('a box standing in the air ends where its gas ends: the fog behind it is none, not the scene\'s distance\'s', () => {
    // Through the cube's middle along x: about 4 m of mist at 0.5 a metre.
    const far = opacity(CUBE, ray([1, 6, 10], [1, 0, 0], 200));
    const justBehind = opacity(CUBE, ray([1, 6, 10], [1, 0, 0], 9));
    expect(far).toBeGreaterThan(1 - Math.exp(-0.5 * 3.5));
    expect(far).toBeLessThan(1 - Math.exp(-0.5 * 4.5));
    // The scene 1 m past the box's far face or 190 m past it: the same fog.
    expect(Math.abs(far - opacity(CUBE, ray([1, 6, 10], [1, 0, 0], 12.5)))).toBeLessThan(0.01);
    // The scene 2 m into the box: thinner, the march stops at the scene.
    expect(justBehind).toBeLessThan(far - 0.1);
    // A hull read to the scene behind (the draw this replaces) would have drawn it nearly opaque: exp(−0.5 × 64).
    expect(far).toBeLessThan(0.9);
    // Missing the box: nothing, however far the scene.
    expect(opacity(CUBE, ray([1, 10, 10], [1, 0, 0], 200))).toBe(0);
  });

  it('thins over the box\'s edge in about a texel with no step between rays 5 cm apart (a cell\'s face would drop it all in one)', () => {
    const across: number[] = [];
    for (let y = 7; y <= 9; y += 0.05) across.push(opacity(CUBE, ray([1, y, 10], [1, 0, 0], 200)));
    // From the full bank (inside) to none (above), monotonic and continuous.
    expect(across[0]).toBeGreaterThan(0.8);
    expect(across.at(-1)).toBe(0);
    for (let i = 1; i < across.length; i++) {
      expect(across[i]!).toBeLessThanOrEqual(across[i - 1]! + 1e-9);
      expect(across[i - 1]! - across[i]!).toBeLessThan(0.2);
    }
    // The thinning takes about a texel: neither a cell's hard face nor a long smear.
    const mid = across.filter((a) => a > 0.05 && a < across[0]! - 0.05).length * 0.05;
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(1.2);
  });

  it('a fog body\'s soft rim shows no step: rays down through it across the rim change by a little each', () => {
    // A body 12 m across standing at (12, 0, 12), 4 m high, fading over 2 m (the brush's and bodies' soft rim), in 0.5 m cells.
    const body = fogBodySpec([12, 0, 12], [12, 4, 12], 1, 15, 2, TEXEL_M);
    const win = windowOf((x, y, z) => Math.max(0, fogDensityAt(body, x, y, z)));
    const rim: number[] = [];
    for (let x = 4; x <= 10; x += 0.1) rim.push(opacity(win, ray([x, 11, 12.3], [0, -1, 0], 11)));
    expect(rim[0]).toBe(0);
    expect(rim.at(-1)).toBeGreaterThan(0.6);
    for (let i = 1; i < rim.length; i++) expect(Math.abs(rim[i]! - rim[i - 1]!)).toBeLessThan(0.06);
  });

  it('from inside a small blob the far scene is clear: only the metre of it the ray crosses fogs it', () => {
    // A 2 m blob of full mist with the eye in its middle; the scene 50 m away.
    const blob = windowOf((x, y, z) => (inBox(x, 22, 26) && inBox(y, 10, 14) && inBox(z, 22, 26) ? 15 : 0));
    const a = opacity(blob, ray([12, 6, 12], [1, 0.1, 0.3], 50));
    expect(a).toBeGreaterThan(1 - Math.exp(-0.5 * 0.6));
    expect(a).toBeLessThan(1 - Math.exp(-0.5 * 2));
    // A slab of the eye's run drawn to the scene (the layer this replaces): exp(−0.5 × 50) let through.
    expect(1 - a).toBeGreaterThan(0.5);
  });

  it('a patchy fog body\'s densities show through: rays down through a cleared column pass clear, through a full one they fog; an even body\'s rays agree', () => {
    const at: [number, number][] = [];
    for (let x = 5; x <= 19; x += 1.5) for (let z = 5; z <= 19; z += 1.5) at.push([x, z]);
    const columns = (patchiness: number): { op: number[]; sum: number[] } => {
      const body = fogBodySpec([12, 0, 12], [16, 4, 16], 1, 12, 0, TEXEL_M, { patchiness, metres: 3 });
      const win = windowOf((x, y, z) => Math.max(0, fogDensityAt(body, x, y, z)));
      const op = at.map(([x, z]) => opacity(win, ray([x, 11, z], [0, -1, 0], 11)));
      const sum = at.map(([x, z]) => {
        let s = 0;
        for (let y = 0; y < 8; y++) s += Math.max(0, fogDensityAt(body, Math.floor(x / TEXEL_M), y, Math.floor(z / TEXEL_M)));
        return s;
      });
      return { op, sum };
    };
    const even = columns(0);
    expect(Math.max(...even.op) - Math.min(...even.op)).toBeLessThan(0.02);
    const patchy = columns(0.6);
    expect(Math.max(...patchy.op) - Math.min(...patchy.op)).toBeGreaterThan(0.15);
    // The thickest column fogs more than the thinnest, and a column the patches cleared lets the ground through.
    const thick = patchy.sum.indexOf(Math.max(...patchy.sum));
    const thin = patchy.sum.indexOf(Math.min(...patchy.sum));
    expect(patchy.sum[thin]).toBe(0);
    expect(patchy.op[thick]!).toBeGreaterThan(patchy.op[thin]! + 0.1);
  });

  it('the detail noise breaks a slab up around its mean, at the engine\'s one strength; no noise without a size', () => {
    expect([fogNoiseFactor(o, 0.5, 1), fogNoiseFactor(o, 0, 0), fogNoiseFactor(o, 1, 0)]).toEqual([1, 1, 1]);
    expect(fogNoiseFactor(o, 1, 1)).toBeCloseTo(1.7, 9);
    expect(fogNoiseFactor(o, 0, 1)).toBeCloseTo(0.3, 9);
    const slab = windowOf((_x, y) => (inBox(y, 4, 12) ? 15 : 0));
    const noisy = new Map([[1, { ...MIST, noiseMetres: 2 }]]);
    // A noise of the point's place on its 2 m lattice: 0 or 1 by the lattice cell's parity.
    const noise = (p: readonly number[]): number => (Math.floor(p[0]!) + Math.floor(p[2]!)) % 2 === 0 ? 1 : 0;
    const down = (x: number, z: number, slots: ReadonlyMap<number, FogSlotLook>): number => 1 - fogMarchReference(slab, slots, ray([x, 11, z], [0, -1, 0], 11, { noise })).through;
    const plain = down(9, 9, SLOTS);
    // A thick place (noise 1) and a thin one (noise 0): extinction × 1.7 and × 0.3 of the plain slab's.
    const thick = down(9, 9, noisy);
    const thin = down(11, 9, noisy);
    expect(-Math.log(1 - thick) / -Math.log(1 - plain)).toBeCloseTo(1.7, 2);
    expect(-Math.log(1 - thin) / -Math.log(1 - plain)).toBeCloseTo(0.3, 2);
  });

  it('reads toward the sun at medium and high: fog under thicker fog is darker than near its top; none at low', () => {
    const slab = windowOf((_x, y) => (inBox(y, 2, 18) ? 15 : 0));
    const lit = (y: number, sunSamples: number): number => {
      const r = fogMarchReference(slab, SLOTS, ray([12, y, 1], [0, 0, 1], 3, { sunSamples, sunDir: [0, 1, 0] }));
      return r.colour[0] / (1 - r.through);
    };
    // Medium's two reads and high's four: deeper is darker, and four reach further.
    expect(lit(3, 2)).toBeLessThan(lit(8.5, 2) - 0.01);
    expect(lit(3, 4)).toBeLessThan(lit(3, 2));
    // At low the sun is read once a ray (no shafts): the same at any depth.
    expect(lit(3, 0)).toBeCloseTo(lit(8.5, 0), 9);
  });

  it('a ray\'s colour is fog-light.ts\'s term: the gas\'s lit colour in the sun and the ambient, by its opacity; glow adds by it', () => {
    for (const look of [MIST, { ...MIST, lit: 0 }, { ...MIST, lit: 0.5, glow: 2 }]) {
      const r = fogMarchReference(CUBE, new Map([[1, look]]), ray([1, 6, 10], [1, 0, 0], 200, { shadeAt: () => 0.25 }));
      const W = 1 - r.through;
      for (let c = 0; c < 3; c++) {
        const want = gasLitColour(CPU_SCALAR_OPS, look.colour[c]!, fogLight(CPU_SCALAR_OPS, SUN[c]!, 0.25, AMBIENT[c]!), look.lit, look.glow) * W;
        expect(r.colour[c]).toBeCloseTo(want, 9);
      }
    }
    expect(FOG_LAMBERT).toBeCloseTo(1 / Math.PI, 12);
  });

  it('fades the window\'s outer texel to none, so a filtered read never reaches across the texture\'s seam', () => {
    const full = windowOf(() => 15);
    expect(fogWindowDensity(full, [10, 10, 10])).toBeCloseTo(1, 9);
    // A ray along the window's floor: under half a texel in, no gas; a texel and a half in, all of it.
    const along = (y: number): number => opacity(full, ray([0.25, y, 0.25], [1, 0, 1], 20, { steps: 32 }));
    expect(along(0.2)).toBe(0);
    expect(along(0.8)).toBeGreaterThan(0.9);
  });
});

describe('a march at half size laid over the picture', () => {
  const PIXELS = 24;
  /** Fog that thickens with the way through it, as a pixel sees it before a thing `z` metres off. */
  const fogTo = (z: number): number => 1 - Math.exp(-z / 20);
  /** The most a pixel's fog, from the four half-size texels round it, is off what a march of its own would give. */
  const worst = (depth: (x: number, y: number) => number): number => {
    const half = PIXELS / 2;
    const texels = Array.from({ length: half * half }, (_, t) => {
      const [x, y] = [t % half, Math.floor(t / half)];
      const four = [depth(2 * x, 2 * y), depth(2 * x + 1, 2 * y), depth(2 * x, 2 * y + 1), depth(2 * x + 1, 2 * y + 1)] as const;
      return fogTexelDepth(o, [...four], (x + y) % 2 === 1);
    });
    let most = 0;
    for (let y = 1; y < PIXELS - 1; y++)
      for (let x = 1; x < PIXELS - 1; x++) {
        const [px, py] = [(x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5];
        const [ix, iy] = [Math.floor(px), Math.floor(py)];
        let [sum, weight] = [0, 0];
        for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
          const end = texels[ix + cx + half * (iy + cy)]!;
          const near = (cx === 1 ? px - ix : 1 - px + ix) * (cy === 1 ? py - iy : 1 - py + iy);
          const w = fogTexelWeight(o, near, end, depth(x, y));
          sum += w * fogTo(end);
          weight += w;
        }
        most = Math.max(most, Math.abs(sum / weight - fogTo(depth(x, y))));
      }
    return most;
  };

  it('keeps the fog of a thing one pixel wide and of what is beside it: a post, a rail, a gap, railings, leaves', () => {
    const shapes: Record<string, (x: number, y: number, at: number) => boolean> = {
      post: (x, _, at) => x === at,
      rail: (_, y, at) => y === at,
      "wall's edge": (x, _, at) => x > at,
      railings: (x, _, at) => x % 2 === at % 2,
      leaves: (x, y, at) => (x * 7919 + y * 104729 + at * 31) % 97 < 20,
    };
    // To the thing and past it: 0.22 and 0.86 of the fog. With the texels' own middles alone a post on an even column was
    // 0.64 off, and half of the pixels between railings.
    for (const [name, on] of Object.entries(shapes))
      for (const at of [8, 9, 10, 11]) {
        expect(worst((x, y) => (on(x, y, at) ? 5 : 40)), `${name} at ${at}`).toBeLessThan(0.02);
        expect(worst((x, y) => (on(x, y, at) ? 40 : 5)), `${name} at ${at}, a gap`).toBeLessThan(0.02);
      }
    // A branch along the squares' diagonal is found where it crosses both colours: at one of two places next to each other.
    const branch = (at: number): number => worst((x, y) => (x - y === at ? 5 : 40));
    for (const at of [-1, 1, 3]) expect(Math.min(branch(at), branch(at + 1))).toBeLessThan(0.02);
    // A floor running away from the eye.
    expect(worst((_, y) => 5 + y / 4)).toBeLessThan(0.01);
  });
});

describe('the steps and reads a ray is spared', () => {
  it('a ray takes the tier\'s steps where they lie apart, fewer over a short span, in whole runs, and all of them with sparing off', () => {
    const steps = (span: number, finest: number): number => fogRaySteps(CPU_FOG_OPS, span, finest, 64);
    expect([200, 32, 31.9, 8, 7.9, 0.1].map((m) => steps(m, 0.5))).toEqual([64, 64, 64, 20, 16, 4]);
    expect([200, 8, 0.1].map((m) => steps(m, 0))).toEqual([64, 64, 64]);
    for (let m = 0.05; m < 40; m += 0.37) expect(m / steps(m, 0.5)).toBeLessThanOrEqual(Math.max(0.5, m / 64));
  });

  it('dense gas and fine noise keep the steps closer', () => {
    expect(fogFinestStep(0.5, [{ perMetre: 0.0092, noiseMetres: 9 }, { perMetre: 0.08, noiseMetres: 2.5 }])).toBe(0.5);
    expect(fogFinestStep(0.5, [{ perMetre: 1, noiseMetres: 0 }])).toBeCloseTo(0.1);
    expect(fogFinestStep(0.5, [{ perMetre: 0, noiseMetres: 0.8 }])).toBeCloseTo(0.2);
    expect(fogFinestStep(1, [])).toBe(1);
  });

  it('a gas so thin that a step of it cannot be told is read less often: by what a read stands for and glows, by its noise, a block at the most', () => {
    const haze = { perMetre: 0.0092, glow: 0, noiseMetres: 9 };
    expect(fogThinStep(0.5, haze)).toBeCloseTo(0.02 / 0.0092);
    expect(fogThinStep(0.5, { ...haze, glow: 3 })).toBeCloseTo(0.02 / 0.0092 / 3);
    expect(fogThinStep(0.5, { ...haze, noiseMetres: 6 })).toBeCloseTo(1.5);
    expect(fogThinStep(0.5, { ...haze, perMetre: 0.001, noiseMetres: 0 })).toBe(4);
    expect([haze, { ...haze, glow: 3 }, { ...haze, noiseMetres: 3.9 }, { ...haze, perMetre: 0.08 }].map((g) => fogThinGas(0.5, g))).toEqual([true, false, false, false]);
    expect(['', '?fogThin=off', '?fogThin=0.01', '?fogThin=on'].map(fogThinFromUrl)).toEqual([0.02, 0, 0.01, 0.02]);
  });

  it('one read stands for as many steps as thin gas allows, as long as they stay clear of any other', () => {
    expect([[2.17, 1], [2.17, 0.5], [2.17, 1.6], [2.17, 3], [0, 0.5]].map(([thin, dt]) => fogLongestRead(o, thin!, dt!))).toEqual([2, 4, 1, 1, 1]);
    // Steps of a quarter of a block: in a block with such gas none, half a block free beside one, two whole ones three away.
    expect([0, 1, 2, 3, 15].map((clear) => fogStepsAtOnce(o, clear, 0.25, 100))).toEqual([1, 2, 4, 8, 56]);
    expect([0, 1, 2, 3].map((clear) => fogStepsAtOnce(o, clear, 0.25, 4))).toEqual([1, 2, 4, 4]);
    expect([1, 2, 3].map((clear) => fogStepsAtOnce(o, clear, 1.2, 4))).toEqual([1, 1, 1]);
  });

  it('a ray reads thin gas less often, but every step near another gas, and no step twice or not at all', () => {
    // Haze everywhere, and a puff of mist (slot 2) floating in it.
    const win = windowOf(() => 12);
    const inPuff = (x: number, y: number, z: number): boolean => inBox(x, 20, 27) && inBox(y, 8, 14) && inBox(z, 38, 43);
    for (let z = 0; z < SIZE[2]; z++) for (let y = 0; y < SIZE[1]; y++) for (let x = 0; x < SIZE[0]; x++) if (inPuff(x, y, z)) win.data[2 * (((x + PHASE[0]) % SIZE[0]) + SIZE[0] * (((y + PHASE[1]) % SIZE[1]) + SIZE[1] * ((z + PHASE[2]) % SIZE[2]))) + 1] = 2;
    const air = new FogEmptyAir(SIZE);
    air.filled(win.data, { lo: [0, 0, 0], hi: SIZE }, Uint8Array.of(0, 0, 1));
    air.settle();
    const haze: FogSlotLook = { ...MIST, perMetre: 0.0092 };
    const slots = new Map([[1, haze], [2, MIST]]);
    const [finestM, thinM] = [fogFinestStep(TEXEL_M, [haze, MIST]), fogThinStep(TEXEL_M, haze)];
    let s = 5;
    const next = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
    const inside = (v: number, n: number): number => 1 + v * (n * TEXEL_M - 2);
    const count = { through: 0, thin: 0, reads: 0, steps: 0 };
    for (let k = 0; k < 900; k++) {
      const eye = [inside(next(), SIZE[0]), inside(next(), SIZE[1]), inside(next(), SIZE[2])] as const;
      const to = [inside(next(), SIZE[0]), inside(next(), SIZE[1]), inside(next(), SIZE[2])] as const;
      const way = to.map((v, a) => v - eye[a]!) as [number, number, number];
      const read = (thin: number): { places: number[]; through: number } => {
        const places: number[] = [];
        // (Every read of gas asks for the shade at its place once.)
        const shadeAt = (p: readonly number[]): number => {
          places.push(Math.hypot(...p.map((v, a) => v - eye[a]!)));
          return 1;
        };
        const jitter = 0.1 + 0.8 * ((k * 0.618) % 1);
        return { places, through: fogMarchReference(win, slots, ray(eye, way, Math.hypot(...way), { jitter, far: air.far, finestM, thinM: thin, sunSamples: 1, sunDir: [0, 1, 0], shadeAt })).through };
      };
      const [all, got] = [read(0), read(thinM)];
      // An even haze: the ray lets through exactly what it does with every step read, so each is counted once, and those in the puff's reach at their own places.
      expect(got.through, `ray ${k}`).toBeCloseTo(all.through, 12);
      const near = all.places.filter((m) => {
        const w = eye.map((v, a) => (v + (way[a]! / Math.hypot(...way)) * m) / TEXEL_M);
        return w[0]! > 19.5 && w[0]! < 27.5 && w[1]! > 7.5 && w[1]! < 14.5 && w[2]! > 37.5 && w[2]! < 43.5;
      });
      for (const m of near) expect(got.places.some((v) => Math.abs(v - m) < 1e-9), `ray ${k}, ${m} m`).toBe(true);
      if (near.length > 0) count.through++;
      else if (got.places.length <= Math.ceil(all.places.length / fogLongestRead(o, thinM, Math.hypot(...way) / all.places.length)) + 1) count.thin++;
      count.reads += got.places.length;
      count.steps += all.places.length;
    }
    expect(count.through).toBeGreaterThan(30);
    expect(count.thin, JSON.stringify(count)).toBeGreaterThan(200);
    expect(count.reads / count.steps).toBeLessThan(0.45);
  });

  it('a read that stands for several steps lies where the pixel\'s offset falls in all of them, so none of the way is left out', () => {
    const win = windowOf(() => 12);
    const air = new FogEmptyAir(SIZE);
    air.filled(win.data, { lo: [0, 0, 0], hi: SIZE }, Uint8Array.of(0, 0));
    air.settle();
    const slots = new Map([[1, { ...MIST, perMetre: 0.0092 }]]);
    // Haze alone over 16 m in 64 steps, a read allowed to stand for a metre: sixteen reads, each in its own metre.
    const places = (jitter: number): number[] => {
      const at: number[] = [];
      const shadeAt = (p: readonly number[]): number => (at.push(p[2]! - 2), 1);
      fogMarchReference(win, slots, ray([8, 4, 2], [0, 0, 1], 16, { jitter, far: air.far, thinM: 1, sunSamples: 1, sunDir: [0, 1, 0], shadeAt }));
      return at;
    };
    for (const jitter of [0.25, 0.75]) {
      const at = places(jitter);
      expect(at).toHaveLength(16);
      for (const [n, m] of at.entries()) expect(m).toBeCloseTo(n + jitter, 6);
    }
  });

  it('the march is told the thin gases\' step, and to look for others only where there are some', () => {
    const haze: FogSlotLook = { ...MIST, perMetre: 0.0092, noiseMetres: 9 };
    const told = (looks: readonly FogSlotLook[], set: (m: FogMarch) => void = () => undefined): number[] => {
      const { march } = marchWith(LIGHTING_TIER_SETTINGS.high.fog, { ...gasSource(new Map(looks.map((l, k) => [40 + k, l]))) });
      set(march);
      (march.current()!.window!.phase.value as THREE.Vector4).w = 0.5;
      march.update(new THREE.PerspectiveCamera(), null);
      const at = [march.u.finestM.value as number, march.u.thinM.value as number];
      march.dispose();
      return at;
    };
    const step = 0.02 / 0.0092;
    expect(told([haze])).toEqual([step, step]);
    expect(told([haze, MIST])).toEqual([0.2, step]);
    expect(told([haze, { ...haze, noiseMetres: 6 }, MIST])).toEqual([0.2, 1.5]);
    expect(told([MIST])).toEqual([0.2, 0]);
    expect(told([haze, MIST], (m) => (m.thinDepth = 0))).toEqual([0.2, 0]);
    expect(told([haze, MIST], (m) => (m.thinDepth = 0.01))).toEqual([0.2, step / 2]);
    expect(told([haze, MIST], (m) => (m.spares = false))).toEqual([0, 0]);
  });

  it('one read toward the sun covers the length of those it stands for', () => {
    for (const n of [1, 2, 4]) {
      const all = Array.from({ length: n }, (_, k) => fogSunRead(k));
      expect(fogSunWhole(n).len).toBe(all.reduce((sum, r) => sum + r.len, 0));
      expect(fogSunWhole(n).at).toBe(all.at(-1)!.at + all.at(-1)!.len / 2 - fogSunWhole(n).len / 2);
    }
  });

  it('the picture stays: over the pixels\' offsets a spared ray\'s fog is what all the steps give, thin haze and thick banks alike', () => {
    const gases: readonly (readonly [string, FogSlotLook])[] = [
      ['haze', { ...MIST, perMetre: 0.0092, noiseMetres: 9 }],
      ['a bank', { ...MIST, perMetre: 0.08, noiseMetres: 2.5 }],
      ['mist', { ...MIST, noiseMetres: 0 }],
    ];
    // Patches, thinner toward the top, and a wall's shadow lying across them.
    const win = windowOf((x, y, z) => Math.max(0, Math.round((9 + 5 * Math.sin(x / 3) * Math.cos(z / 4)) * (1 - y / 16))));
    const shadeAt = (p: readonly number[]): number => (p[0]! + p[1]! > 9 ? 1 : 0);
    const noise = (p: readonly number[]): number => 0.5 + 0.5 * Math.sin(p[0]! * 2.1 + p[1]!) * Math.sin(p[2]! * 1.7);
    const tried = new Set<number>();
    for (const [name, look] of gases) {
      const slots = new Map([[1, look]]);
      const spares = [{ finestM: fogFinestStep(TEXEL_M, [look]), thinSun: FOG_THIN_SUN }];
      if (fogThinGas(TEXEL_M, look)) spares.push({ finestM: fogThinStep(TEXEL_M, look), thinSun: FOG_THIN_SUN });
      for (const dir of [[1, 0.1, 0.4], [1, -0.05, 1], [0.3, 0.2, 1]] as const)
        for (const sceneM of [2, 5, 11]) {
          const mean = (extra: Partial<FogMarchCase>): number[] => {
            const sum = [0, 0, 0, 0];
            for (let k = 0; k < 16; k++) {
              const r = fogMarchReference(win, slots, ray([2, 2, 2], dir, sceneM, { jitter: (k + 0.5) / 16, sunSamples: 4, sunDir: [0.48, 0.8, 0.36], shadeAt, noise, ...extra }));
              [...r.colour, r.through].forEach((v, a) => (sum[a] = sum[a]! + v / 16));
            }
            return sum;
          };
          const all = mean({});
          for (const spare of spares) mean(spare).forEach((v, a) => expect(Math.abs(v - all[a]!), `${name} ${dir.join()} ${sceneM} m, steps of ${spare.finestM} m`).toBeLessThan(1 / 255));
          tried.add(spares.length);
        }
    }
    expect([...tried]).toEqual([2, 1]);
  });
});

describe('the march in the post stack', () => {
  it('is in the stack only while a view\'s window holds gas: no stage, no program; its key is the tier\'s row', () => {
    const march = new FogMarch(() => LIGHTING_TIER_SETTINGS.medium.fog);
    expect(march.included).toBe(false);
    expect(march.current()).toBeNull();
    const stage = march.stage();
    expect(stage.key).toBe(`${LIGHTING_TIER_SETTINGS.medium.fog.marchSteps}/${LIGHTING_TIER_SETTINGS.medium.fog.marchScale}/${LIGHTING_TIER_SETTINGS.medium.fog.sunSamples}/${LIGHTING_TIER_SETTINGS.medium.fog.lampStride}`);
    const plan = (fogMarch: PostPlan['fogMarch']): PostPlan => ({ ao: null, fogVolumes: false, fogMarch, dof: null, bloom: null, grading: null, aa: 'none', displayBackground: null, samples: 0, upscale: null });
    const r = wgslRenderer();
    const without = buildPostPipeline(r, new THREE.Scene(), new THREE.PerspectiveCamera(), plan(null));
    expect(without.passes).not.toContain('fogMarch');
    without.dispose();
    const withGas = buildPostPipeline(r, new THREE.Scene(), new THREE.PerspectiveCamera(), plan(stage));
    expect(withGas.passes.slice(0, 2)).toEqual(['render', 'fogMarch']);
    withGas.dispose();
    march.dispose();
  });

  it('is held at rest where gas may come: its pass is drawn a few times for its programs, then not until gas is near', () => {
    const march = new FogMarch(() => LIGHTING_TIER_SETTINGS.medium.fog);
    let gas = false;
    march.watch(() => [], { gas: () => gas, interactive: () => false });
    expect([march.included, march.expected]).toEqual([false, false]);
    gas = true;
    expect([march.included, march.expected]).toEqual([false, true]);
    const built = march.stage().build({ color: vec4(0), depth: texture(new THREE.Texture()), invProjection: uniform(new THREE.Matrix4()), cameraWorld: uniform(new THREE.Matrix4()), lights: () => [], scale: 1, temporal: false });
    // Its target holds the fog and, beside it, how far each texel marched.
    const { textures } = built.target.renderTarget as THREE.RenderTarget;
    expect(textures.map((t) => [t.format, t.type])).toEqual([[THREE.RGBAFormat, THREE.HalfFloatType], [THREE.RedFormat, THREE.HalfFloatType]]);
    // Each picture's few of its own (a target is drawn in the picture that was updated last).
    const eyes = [new THREE.PerspectiveCamera(), new THREE.PerspectiveCamera()];
    const drawn = (frames: number, of = eyes): boolean[][] => Array.from({ length: frames }, () => of.map((camera) => (march.update(camera, null), built.target.autoUpdate as boolean)));
    expect(drawn(4, eyes.slice(0, 1)).flat()).toEqual([true, true, true, true]);
    expect(drawn(5)).toEqual([...Array.from({ length: 4 }, () => [false, true]), [false, false]]);
    built.dispose();
    march.dispose();
  });

  it('reads a blank texture once the drawn window is gone, never the texture it disposed', () => {
    const march = new FogMarch(() => LIGHTING_TIER_SETTINGS.medium.fog);
    const texture = new THREE.Data3DTexture(new Uint8Array(2 * 8), 2, 2, 2);
    const window = {
      texture,
      gasChunks: 1,
      size: [2, 2, 2],
      box: { value: new THREE.Vector4() },
      phase: { value: new THREE.Vector4() },
      slotMaterials: new Uint16Array(256),
      gasBounds: () => ({ lo: [0, 0, 0], hi: [0, 0, 0] }),
    };
    const source = { window: window as unknown as FogDensityWindow | null, root: new THREE.Object3D(), originM: () => [0, 0, 0] as const, overlay: false, gasLook: () => ({ colour: [1, 1, 1] as const, perMetre: 1, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 }) };
    const off = march.watch(() => [source]);
    const read = (): unknown => (march as unknown as { windowTex: { value: unknown } }).windowTex.value;
    const blank = read();
    march.update(new THREE.PerspectiveCamera(), null);
    expect(read()).toBe(texture);
    source.window = null;
    texture.dispose();
    march.update(new THREE.PerspectiveCamera(), null);
    expect(march.u.active.value).toBe(0);
    expect(read()).toBe(blank);
    off();
    march.dispose();
  });
});
