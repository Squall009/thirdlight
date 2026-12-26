/**
 * What makes near water and far water one surface, run on the CPU node by
 * node (the way the GPU runs its WGSL; the programs themselves are compiled
 * by voxel-far-liquid.test.ts): a pixel near the hand-over is drawn by one
 * of the two, never by none; both draw the same waves there, the far water's
 * own straying and chop beginning only past it; a wave leaves a pixel too
 * wide for it and its slopes go into the roughness, no more and no less than
 * they were; waves the surface is not raised by show an eye low over them the
 * slopes that raised ones would; far water no eye sees through is told from the rest by one rule
 * for the pixels and for the rectangles left out, so none goes undrawn.
 */
import { FLUID_DEFAULTS, NUMBER_MATH, waveFractions, waveHeightScale, waveSum, WAVE_SET } from '@thirdlight/project-model';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { ditherThreshold } from '../packages/three-adapter/src/dither-fade';
import type { N } from '../packages/three-adapter/src/effects-tsl';
import { bandWaves, farKeeps, nearKeeps } from '../packages/three-adapter/src/fluid-band';
import { farFluidDeep, farFluidRectHolds } from '../packages/three-adapter/src/fluid-far-shader';
import { chopTile, CHOP_TILE_TEXELS, farChop, strayWaves } from '../packages/three-adapter/src/fluid-far-waves';
import { alongView2, facingEye, fluidFootprint, footprintAlong, footprintOn, raisedView, rougher, shownShare } from '../packages/three-adapter/src/fluid-filter';
import { FluidUniforms, pixelWaves } from '../packages/three-adapter/src/fluid-shader';
import { evaluate, evaluateVector } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const { float, vec2, vec3 } = TSL;
const same = (v: number): number => v;
const num = (n: N, memo?: Map<unknown, number | number[]>): number => evaluate(n, same, new Map(memo)) as number;
const yes = (n: N, memo?: Map<unknown, number | number[]>): boolean => evaluate(n, same, new Map(memo)) as boolean;

const END = 43.2;
const band = { end: float(END), eye: vec2(10, -5) };
/** A place `d` metres from the band's eye. */
const at = (d: number, turn = 0.7): [number, number, number] => [10 + d * Math.cos(turn), 2, -5 + d * Math.sin(turn)];

/** The page's camera at (0, `height`, 0), 60° high, over a picture `rows` pixels high. */
function seen(height: number, rows = 480): Map<unknown, number | number[]> {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.updateProjectionMatrix();
  return new Map<unknown, number | number[]>([
    [TSL.cameraPosition, [0, height, 0]],
    [TSL.cameraProjectionMatrix, camera.projectionMatrix.toArray()],
    [TSL.screenSize, [(rows * 16) / 9, rows]],
  ]);
}

/** A footprint of `across` by `along` metres, the view along x and down by `rise` metres a metre. */
const footprint = (across: number, along: number, rise = 1) => ({ across2: float(across * across), along2: float(along * along), dirX: float(1), dirZ: float(0), rise: float(rise) });
const env = { time: float(0), wind: () => TSL.vec4(1, 0, 0.6, 0) };

describe('the hand-over of near water to far water', () => {
  it('draws every pixel of it once: the far water keeps exactly those the near water lets go, all of either past the band', () => {
    for (const d of [0, 20, 34, 35, 37, 39, 41, 43, 43.3, 60]) {
      const world = vec3(...at(d));
      const near = nearKeeps(band, world, float(1));
      const far = farKeeps(band, world, float(0));
      let kept = 0;
      for (let i = 0; i < 64; i++) {
        const memo = new Map<unknown, number>([[ditherThreshold, (i + 0.5) / 64]]);
        const [n, f] = [yes(near, memo), yes(far, memo)];
        expect(n !== f, `${d} m, threshold ${i}`).toBe(true);
        kept += n ? 1 : 0;
        // Water the far field does not hold stays whole.
        expect(yes(nearKeeps(band, world, float(0)), memo)).toBe(true);
      }
      if (d <= 0.88 * END) expect(kept, `${d} m: all near`).toBe(64);
      else if (d >= END) expect(kept, `${d} m: all far`).toBe(0);
      else if (d <= 41) expect(kept, `${d} m: some of each`).toBeGreaterThan(0);
    }
    // Where the near water may lie farther off than the far (at another height), the far one begins sooner: no gap.
    const memo = new Map<unknown, number>([[ditherThreshold, 0.9]]);
    expect([yes(farKeeps(band, vec3(...at(36)), float(0)), memo), yes(farKeeps(band, vec3(...at(36)), float(4)), memo)]).toEqual([false, true]);
  });

  it("lays the near water's waves flat before any of it goes, and leaves them whole near the eye", () => {
    const share = (d: number): number => num(bandWaves(band, vec3(...at(d))));
    expect([share(0), share(0.7 * END), share(0.88 * END), share(END)]).toEqual([1, 1, 0, 0]);
    expect(share(0.79 * END)).toBeGreaterThan(0.3);
    expect(share(0.79 * END)).toBeLessThan(0.7);
  });

  it('draws the same waves on both sides, the far water straying from them and its chop coming in only past it', () => {
    const p = new FluidUniforms();
    const far = (d: number) => strayWaves(p, env, band, vec2(at(d)[0], at(d)[2]));
    const hidden = (d: number): number => num(farChop(env, far(d), p, float(0.1), vec2(at(d)[0], at(d)[2]), vec2(1, 0), footprint(500, 5000)).hidden);
    for (const d of [0.8 * END, 0.95 * END]) {
      expect(evaluateVector(far(d).at)).toEqual([at(d)[0], at(d)[2]]);
      expect(WAVE_SET.map((_, i) => num(far(d).swell(i)))).toEqual(WAVE_SET.map(() => 1));
      expect(hidden(d)).toBe(0);
    }
    // At the band's end, where the near water's last pixels go, less than a hundredth of the way.
    expect(num(far(END).chop)).toBeLessThan(0.01);
    expect(num(far(END).stray)).toBe(0);
    // Well past it the waves bend, come in groups and give half their height to the chop, which is about as steep.
    const out = far(4 * END);
    expect(num(out.stray)).toBe(1);
    const moved = evaluateVector(out.at).map((v, i) => Math.abs(v - [at(4 * END)[0], at(4 * END)[2]][i]!));
    expect(Math.max(...moved)).toBeGreaterThan(0);
    expect(Math.max(...moved)).toBeLessThanOrEqual(FLUID_DEFAULTS.waves.wavelength);
    const swells = WAVE_SET.map((_, i) => num(out.swell(i)));
    for (const s of swells) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(1);
    }
    expect(Math.max(...swells) - Math.min(...swells)).toBeGreaterThan(0.1);
    expect(Math.sqrt(hidden(4 * END))).toBeGreaterThan(0.05);
    expect(Math.sqrt(hidden(4 * END))).toBeLessThan(0.2);
    // Where no near water ends (none is drawn), the far waves stray by a distance of their own.
    const none = strayWaves(p, env, { end: float(1e8), eye: vec2(10, -5) }, vec2(at(400)[0], at(400)[2]));
    expect(num(none.stray)).toBe(1);
  });
});

describe('waves too short for a pixel', () => {
  const wind = { x: 0.8, z: 0.6, amount: 0.7 };
  const fluid = { ...FLUID_DEFAULTS.waves, amplitude: 0.3, wavelength: 8, count: 6, steepness: 0.5 };
  const uniforms = (): FluidUniforms => {
    const p = new FluidUniforms();
    const u = p.waves as unknown as Record<string, { value: number }>;
    for (const [k, v] of Object.entries(fluid)) if (u[k] !== undefined) u[k]!.value = v;
    return p;
  };
  const fractions = waveFractions(fluid.wavelength, 3.7);
  /** The waves at a pixel of footprint `foot`, over (x, z), on a surface raised by all of them but the share `flat`. */
  const drawn = (x: number, z: number, foot: ReturnType<typeof footprint>, flat = 0) => {
    const p = uniforms();
    p.fraction = (_clock: N, i: number) => float(fractions[i]!);
    return pixelWaves(p, env, WAVE_SET.length, vec2(x, z), vec3(wind.x, wind.z, wind.amount), float(1), foot, float(0), float(flat));
  };
  /** The slopes along x and z, squared and summed, of a unit normal. */
  const slope2 = (n: readonly number[]): number => (n[0]! / n[1]!) ** 2 + (n[2]! / n[1]!) ** 2;

  it('are drawn whole where it is narrow, as the vertices move', () => {
    for (const [x, z] of [[0, 0], [3.2, -7.1], [120.5, 44]] as const) {
      const w = drawn(x, z, footprint(0.01, 0.05));
      const cpu = waveSum(NUMBER_MATH, fluid, waveHeightScale(NUMBER_MATH, fluid, wind.amount), wind.x, wind.z, x, z, 3.7, fluid.count);
      evaluateVector(w.normal).forEach((v, i) => expect(v).toBeCloseTo([cpu.nx, cpu.ny, cpu.nz][i]!, 6));
      expect([num(w.hidden), num(w.flat2)]).toEqual([0, 0]);
    }
  });

  it('leave its normal and widen its roughness by the slopes they had, longest last', () => {
    // The spread of the slopes over a stretch of water, from the narrowest pixel.
    let mean = 0;
    let alongView = 0;
    const n = 24;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const normal = evaluateVector(drawn(i * 5.37, j * 4.91, footprint(0.01, 0.01)).normal);
        mean += slope2(normal) / (n * n);
        alongView += (normal[0]! / normal[1]!) ** 2 / (n * n);
      }
    }
    const flat = drawn(7, 9, footprint(50, 50));
    expect(evaluateVector(flat.normal)).toEqual([0, 1, 0]);
    expect(num(flat.hidden)).toBeGreaterThan(mean * 0.75);
    expect(num(flat.hidden)).toBeLessThan(mean * 1.25);
    // Along the view, those of the waves the pixel hides and, at a low view, of the waves it shows that the surface is
    // not raised by; from above a ray's one step to those has shown them as they are.
    for (const w of [flat, drawn(7, 9, footprint(50, 50), 1), drawn(7, 9, footprint(0.01, 0.01, 1e-4), 1)]) {
      expect(num(w.flat2)).toBeGreaterThan(alongView * 0.75);
      expect(num(w.flat2)).toBeLessThan(alongView * 1.25);
    }
    expect(num(drawn(7, 9, footprint(0.01, 0.01, 1e-4), 0.5).flat2)).toBeCloseTo(num(drawn(7, 9, footprint(0.01, 0.01, 1e-4), 1).flat2) / 2, 9);
    expect(num(drawn(7, 9, footprint(0.01, 0.01, 3), 1).flat2)).toBeLessThan(alongView * 0.05);
    // Between the two, some of the set each way.
    const some = drawn(7, 9, footprint(0.2, 2.2));
    expect(num(some.hidden)).toBeGreaterThan(0);
    expect(num(some.hidden)).toBeLessThan(num(flat.hidden));
    expect(num(rougher(float(0.08), float(0)))).toBeCloseTo(0.08, 9);
    expect(num(rougher(float(0.08), float(0.01)))).toBeCloseTo((0.08 ** 4 + 0.01) ** 0.25, 9);
  });

  it("counts a pixel's reach over the water: longer along the view the flatter it looks, and a wave across the view stays longer", () => {
    const foot = (d: number, height: number) => {
      const f = fluidFootprint(vec3(d, 0, 0));
      return { across: Math.sqrt(num(f.across2, seen(height))), along: Math.sqrt(num(f.along2, seen(height))) };
    };
    const [low, high] = [foot(40, 2), foot(40, 20)];
    expect(low.along / low.across).toBeCloseTo(Math.hypot(40, 2) / 2, 3);
    expect(high.along / high.across).toBeCloseTo(Math.hypot(40, 20) / 20, 3);
    expect(foot(80, 2).across / low.across).toBeCloseTo(Math.hypot(80, 2) / Math.hypot(40, 2), 6);
    // Half as many pixels high, twice the reach.
    expect(Math.sqrt(num(fluidFootprint(vec3(40, 0, 0)).across2, seen(2, 240)))).toBeCloseTo(low.across * 2, 9);
    const f = footprint(0.1, 3);
    expect(num(footprintAlong(f, alongView2(f, float(1), float(0))))).toBeCloseTo(9, 9);
    expect(num(footprintAlong(f, alongView2(f, float(0), float(1))))).toBeCloseTo(0.01, 9);
    expect(num(fluidFootprint(vec3(40, 0, 0)).rise, seen(20))).toBeCloseTo(0.5, 9);
    // Whole up to a quarter of its length, gone at half.
    expect([0.24, 0.51].map((s) => num(shownShare(float(s * s), float(1))))).toEqual([1, 0]);
  });
});

describe('waves in the normal alone', () => {
  it('are read where the view ray meets them raised: before the level from above, and never out of their order at a low view', () => {
    // One wave across the view, 0.12 steep.
    const [length, steep] = [8, 0.12];
    const k = (2 * Math.PI) / length;
    const height = (x: number): number => (steep / k) * Math.sin(k * x);
    const spread2 = steep ** 2 / 2;
    const met = (x: number, rise: number, below = 0): number => x - evaluateVector(raisedView(footprint(0.1, 1, rise), float(spread2), float(height(x)), float(0), float(0), float(below)).shift)[0]!;
    let [off, level] = [0, 0];
    for (let x = 0; x < length; x += 0.25) {
      // The ray that comes to the level at x is height / rise before it where it is as high as the wave.
      const at = met(x, 0.6);
      off = Math.max(off, Math.abs(at + height(at) / 0.6 - x));
      level = Math.max(level, Math.abs(height(x) / 0.6));
      expect(met(x, 0.6, 1) - x, 'an eye under the water looks up at it from the other side').toBeCloseTo(x - at, 9);
    }
    expect(off, 'one step leaves less than a quarter of what it takes away').toBeLessThan(level * 0.25);
    for (const rise of [1e-3, 0.03, 0.1, 0.3]) for (let x = 0; x < length; x += 0.25) expect(met(x + 0.25, rise)).toBeGreaterThan(met(x, rise));
    // What it leaves for the normal to show: all along the water, nothing looking down.
    const left = (rise: number): number => num(raisedView(footprint(0.1, 1, rise), float(spread2), float(0), float(0), float(0), float(0)).left);
    expect([left(0), left(20)].map((v) => Math.round(v * 1000) / 1000)).toEqual([1, 0]);
  });

  it('take a pixel no longer for the slope it lies on than that is: shorter where it leans to the eye, the level its own', () => {
    const along = (away: number, spread = 0): number => Math.sqrt(num(footprintOn(footprint(0.1, 0.1 * Math.hypot(1, 5), 0.2), vec3(away, 1, 0), float(spread), float(0)).along2));
    expect(along(0)).toBeCloseTo(0.1 * Math.hypot(1, 5), 6);
    expect(along(-0.2)).toBeCloseTo(along(0) / 2, 6);
    expect(along(0.1)).toBeCloseTo(along(0) * 2, 6);
    expect(along(-5)).toBeCloseTo(0.1, 6);
    // Past edge on, only as long as the spread of the slopes lets it be seen.
    expect(along(0.4, 0.01)).toBeLessThan(along(0.4));
    expect(along(0.4, 0.01)).toBeGreaterThan(along(0));
  });

  /** How squarely a slope of `away` (metres down a metre, away from an eye that looks down by `rise`) faces the eye, once turned to what is seen of a spread of `sigma`. */
  const faces = (away: number, rise: number, sigma: number, below = 0): number => {
    const n = evaluateVector(facingEye(vec3(away, 1, 0.1), footprint(0.1, 1, rise), float(sigma * sigma), float(below)));
    expect(Math.hypot(...n)).toBeCloseTo(1, 9);
    expect(n[2]! / n[1]!, 'nothing across the view turns').toBeCloseTo(0.1, 9);
    return rise - (below === 1 ? -1 : 1) * (n[0]! / n[1]!);
  };

  it('are turned to the slopes an eye low over them sees, never away from it, and left as they are under a high one', () => {
    for (const rise of [0.02, 0.1, 0.3, 1]) {
      const sigma = 0.15;
      // Every slope counted by the picture it fills, against every slope of the flat surface turned.
      let [fills, seenMean, drawnMean, all] = [0, 0, 0, 0];
      for (let i = -400; i <= 400; i++) {
        const away = (i / 100) * sigma;
        const weight = Math.exp(-0.5 * (away / sigma) ** 2);
        const facing = Math.max(rise - away, 0);
        fills += weight * facing;
        seenMean += weight * facing * facing;
        all += weight;
        const drawn = faces(away, rise, sigma);
        expect(drawn).toBeGreaterThan(0);
        drawnMean += weight * drawn;
      }
      expect(drawnMean / all / (seenMean / fills), `an eye ${rise} high a metre`).toBeGreaterThan(0.87);
      expect(drawnMean / all / (seenMean / fills), `an eye ${rise} high a metre`).toBeLessThan(1.02);
    }
    expect(faces(0.1, 20, 0.15)).toBeCloseTo(19.9, 2);
    // Calm water, and waves the surface is raised by, stay as they are; one that faces away is seen edge on.
    expect(faces(0.1, 0.3, 0)).toBeCloseTo(0.2, 9);
    expect(faces(0.4, 0.3, 0)).toBeCloseTo(0, 9);
    // An eye under the surface sees more of what leans from it above.
    expect(faces(0.1, 0.3, 0.15, 1)).toBeCloseTo(faces(-0.1, 0.3, 0.15), 9);
  });
});

describe("the far water's chop", () => {
  it('is a tile of slopes that meets itself at its edges, level on the whole, its spread one, most of it across the wind', () => {
    const { x, y } = chopTile();
    const n = CHOP_TILE_TEXELS;
    const mean = (a: Float32Array): number => a.reduce((s, v) => s + v, 0) / a.length;
    const square = (a: Float32Array): number => a.reduce((s, v) => s + v * v, 0) / a.length;
    expect(Math.abs(mean(x)) + Math.abs(mean(y))).toBeLessThan(1e-4);
    expect(square(x) + square(y)).toBeCloseTo(1, 4);
    expect(square(x)).toBeGreaterThan(square(y));
    // The step over its edge is no larger than those inside it.
    const step = (at: (i: number) => [number, number]): number => {
      let s = 0;
      for (let i = 0; i < n; i++) s += (x[at(i)[0]]! - x[at(i)[1]]!) ** 2 / n;
      return Math.sqrt(s);
    };
    const inside = step((i) => [i * n + 40, i * n + 41]);
    expect(step((i) => [i * n + n - 1, i * n])).toBeLessThan(inside * 1.5);
    expect(step((i) => [(n - 1) * n + i, i])).toBeLessThan(inside * 1.5);
    // Within what its texels hold (the steepest crossings clipped, hardly any).
    expect([...x, ...y].filter((v) => Math.abs(v) > 4).length / (2 * n * n)).toBeLessThan(1e-4);
  });
});

describe('far water no eye sees through', () => {
  it('is drawn by a rectangle that is not left out, whatever part each of its pixels is of', () => {
    const p = new FluidUniforms();
    const u = p as unknown as Record<'absorption' | 'scattering', { value: number }>;
    let seed = 3;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let [deeps, clears, dropped] = [0, 0, 0];
    for (let q = 0; q < 160; q++) {
      u.absorption.value = 0.05 + next() * 1.5;
      u.scattering.value = next() * 0.4;
      const height = q % 10 === 0 ? -1 - next() * 5 : 0.2 + next() ** 2 * 60;
      const x0 = -40 + next() * 400;
      const z0 = -40 + next() * 400;
      const [w, d] = [2 + next() * 120, 2 + next() * 120];
      const depths = [0, 1, 2, 3].map(() => 0.25 + next() ** 2 * 12);
      const near = Math.hypot(Math.max(x0, -(x0 + w), 0), Math.max(z0, -(z0 + d), 0));
      const far = Math.hypot(Math.max(Math.abs(x0), Math.abs(x0 + w)), Math.max(Math.abs(z0), Math.abs(z0 + d)));
      const rect = { near: float(near), far: float(far), height: float(height), least: float(Math.min(...depths)), most: float(Math.max(...depths)) };
      const holds = { deep: yes(farFluidRectHolds(p, rect, 'deep')), clear: yes(farFluidRectHolds(p, rect, 'clear')) };
      dropped += (holds.deep ? 0 : 1) + (holds.clear ? 0 : 1);
      for (let i = 0; i < 12; i++) {
        const [s, t] = [i === 0 ? 0 : next(), i === 1 ? 1 : next()];
        const [x, z] = [x0 + w * s, z0 + d * t];
        const depth = (depths[0]! * (1 - s) + depths[1]! * s) * (1 - t) + (depths[2]! * (1 - s) + depths[3]! * s) * t;
        const sine = Math.abs(height) / Math.hypot(height, x, z);
        const deep = height > 0 && yes(farFluidDeep(p, float(depth), float(sine)));
        if (deep) deeps++;
        else clears++;
        expect(holds[deep ? 'deep' : 'clear'], `rectangle ${q}, ${deep ? 'deep' : 'clear'} pixel ${i}`).toBe(true);
      }
    }
    // Both kinds were met, and most rectangles are of one part only (each other draw left them out).
    expect(Math.min(deeps, clears)).toBeGreaterThan(200);
    expect(dropped).toBeGreaterThan(60);
  });
});
