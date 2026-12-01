/**
 * The fluid's waves (project-model `waveAt`, `waveHeightAt`) and the wind's
 * gust term they are driven by (`windGust`, `WindScroll`, `sampleWindNoise`):
 * the same bits on two runs and in a `worker_threads` worker (the game's
 * simulation runs in a worker); a still fluid with no wind, or one with no
 * amplitude, exactly flat; the wind's direction turning the waves, measured
 * from the height field's gradient; the gust read equal to the noise bytes
 * where it lands on a texel. The CPU answers at a fixed table of points,
 * times, winds and blocks are the committed fixture
 * `tests/fixtures/fluid-waves/parity.json`, which the fluid shader's parity
 * test reads; it is made again here and compared, so it cannot drift
 * (TL_WRITE_FIXTURE=1 writes it after a deliberate change).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import {
  FLUID_DEFAULTS,
  makeWindNoise,
  orderWindZones,
  placeWindZone,
  sampleWindNoise,
  waveAt,
  waveHeightAt,
  windAt,
  windGust,
  WIND_DEFAULTS,
  WIND_LAYER_SHARE,
  WIND_NOISE_TEXELS,
  WIND_SECOND_LAYER_SHIFT,
  WindScroll,
  windValues,
  type FluidWaves,
  type WaveWind,
  type WindConfig,
  type WindZoneComponent,
} from '../packages/project-model/src/index';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'fluid-waves', 'parity.json');

const DEFAULTS: FluidWaves = { ...FLUID_DEFAULTS.waves } as FluidWaves;
const BLOCKS: Record<string, FluidWaves> = {
  defaults: DEFAULTS,
  swell: { amplitude: 0.8, wavelength: 20, steepness: 0.7, count: 8, windTurn: 0.5, windDrive: 2 },
  pond: { amplitude: 0.03, wavelength: 1.5, steepness: 0, count: 2, windTurn: 1, windDrive: 1 },
};
const WINDS: Record<string, WaveWind> = {
  east: { dirX: 1, dirZ: 0, amount: 0.9 },
  gale: { dirX: 0.6, dirZ: -0.8, amount: 2.4 },
  calm: { dirX: 0, dirZ: 1, amount: 0 },
};
const POINTS: readonly (readonly [number, number])[] = [[0, 0], [3.25, -7.5], [1234.5, 987.25], [-4096.125, 2048.75]];
const TIMES = [0, 1.5, 3600.25];

/** A gust case: a global wind, zones (a world matrix each), a point and a clock. */
const GUST_WINDS: Record<string, WindConfig> = {
  breeze: { direction: [1, 0], strength: 0.5, gust: 0.4, gustFrequency: 0.3, turbulence: 0.3 },
  storm: { direction: [0.6, -0.8], strength: 1.2, gust: 0.8, gustFrequency: 0.5, turbulence: 0.3, scale: 35, speed: 9, octave: { scale: 0.4, speed: 2 } },
};
const at = (x: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1];
const GUST_ZONES: readonly { key: string; zone: WindZoneComponent; matrix: number[] }[] = [
  { key: 'gully', zone: { shape: 'sphere', radius: 30, blend: 10, direction: [0, 1], speed: 14, scale: 12, strength: 2 }, matrix: at(40, 0) },
];
const GUST_POINTS: readonly (readonly [number, number])[] = [[0, 0], [40, 0], [28, 6], [-310.5, 77.25]];

function gustCase(wind: WindConfig, x: number, z: number, seconds: number): Record<string, unknown> {
  const g = windValues(wind);
  const octave = wind.octave ?? WIND_DEFAULTS.octave;
  const scroll = [...new WindScroll().tick(g, octave, seconds)];
  const zones = orderWindZones(GUST_ZONES.map((z) => placeWindZone(z.zone, z.key, z.matrix)));
  const point = windAt(g, zones, x, z);
  const pattern = windGust(makeWindNoise(), WIND_NOISE_TEXELS, g, octave, scroll, point, x, z, seconds);
  return { x, z, seconds, scroll, point: { ...point }, pattern, amount: point.strength + point.gust * pattern };
}

/** The table the shader's parity test reads, made from the functions now. */
function parityTable(): Record<string, unknown> {
  const waves: unknown[] = [];
  for (const [block, w] of Object.entries(BLOCKS)) {
    for (const [windName, wind] of Object.entries(WINDS)) {
      for (const [x, z] of POINTS) for (const t of TIMES) waves.push({ block, wind: windName, x, z, seconds: t, answer: { ...waveAt(w, wind, x, z, t) } });
    }
  }
  const gusts: unknown[] = [];
  for (const [name, wind] of Object.entries(GUST_WINDS)) for (const [x, z] of GUST_POINTS) for (const t of TIMES) gusts.push({ wind: name, ...gustCase(wind, x, z, t) });
  return {
    about: 'CPU answers of project-model waveAt (still-surface point, wind given) and windGust (the engine noise, scroll from a WindScroll anchored at the clock, zones as listed) for the fluid shader parity test.',
    blocks: BLOCKS,
    winds: WINDS,
    gustWinds: GUST_WINDS,
    gustZones: GUST_ZONES,
    waves,
    gusts,
  };
}

/** Every number of a table, as bits (equal bits, not close values). */
function bitsOf(values: readonly number[]): string {
  return Buffer.from(Float64Array.from(values).buffer).toString('hex');
}

function sweep(): number[] {
  const out: number[] = [];
  for (const w of Object.values(BLOCKS)) {
    for (const wind of Object.values(WINDS)) {
      for (let i = 0; i < 64; i += 1) {
        const a = waveHeightAt(w, wind, i * 1.37 - 40, i * -2.11 + 17, i * 0.73);
        out.push(a.height, a.dx, a.dz, a.nx, a.ny, a.nz);
      }
    }
  }
  return out;
}

/** The height field's gradient energy along x and z over a patch (central differences of `waveHeightAt`). */
function gradientEnergy(w: FluidWaves, wind: WaveWind, seconds: number): { x: number; z: number } {
  const e = 0.01;
  let ex = 0;
  let ez = 0;
  for (let j = 0; j < 24; j += 1) {
    for (let i = 0; i < 24; i += 1) {
      const x = i * 0.53;
      const z = j * 0.47;
      const gx = (waveHeightAt(w, wind, x + e, z, seconds).height - waveHeightAt(w, wind, x - e, z, seconds).height) / (2 * e);
      const gz = (waveHeightAt(w, wind, x, z + e, seconds).height - waveHeightAt(w, wind, x, z - e, seconds).height) / (2 * e);
      ex += gx * gx;
      ez += gz * gz;
    }
  }
  return { x: ex, z: ez };
}

describe('the fluid waves', () => {
  it('gives the same bits on two runs and in a worker thread', async () => {
    const first = bitsOf(sweep());
    expect(bitsOf(sweep())).toBe(first);
    const bundle = await build({
      stdin: {
        contents: `
          import { parentPort } from 'node:worker_threads';
          import { FLUID_DEFAULTS, waveHeightAt } from './packages/project-model/src/index';
          const BLOCKS = ${JSON.stringify(Object.values(BLOCKS))};
          const WINDS = ${JSON.stringify(Object.values(WINDS))};
          const out = [];
          for (const w of BLOCKS) for (const wind of WINDS) for (let i = 0; i < 64; i += 1) {
            const a = waveHeightAt(w, wind, i * 1.37 - 40, i * -2.11 + 17, i * 0.73);
            out.push(a.height, a.dx, a.dz, a.nx, a.ny, a.nz);
          }
          void FLUID_DEFAULTS;
          parentPort.postMessage(new Float64Array(out));
        `,
        resolveDir: ROOT,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      write: false,
      logLevel: 'warning',
    });
    const code = bundle.outputFiles[0]!.text;
    const fromWorker = await new Promise<Float64Array>((resolve, reject) => {
      const worker = new Worker(code, { eval: true });
      worker.once('message', (m: Float64Array) => {
        void worker.terminate();
        resolve(m);
      });
      worker.once('error', reject);
    });
    expect(Buffer.from(fromWorker.buffer).toString('hex')).toBe(first);
  });

  it('is exactly flat for a still fluid with no wind, and for one with no amplitude in any wind', () => {
    const calm: WaveWind = { dirX: 0.6, dirZ: -0.8, amount: 0 };
    let checked = 0;
    for (const [x, z] of POINTS) {
      for (const t of TIMES) {
        for (const a of [waveHeightAt(DEFAULTS, calm, x, z, t), waveHeightAt({ ...BLOCKS['swell']!, amplitude: 0 }, WINDS['gale']!, x, z, t)]) {
          expect([a.height, a.dx, a.dz, a.nx, a.ny, a.nz]).toEqual([0, 0, 0, 0, 1, 0]);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(24);
    // And the same fluid in a breeze is not flat.
    expect(Math.abs(waveHeightAt(DEFAULTS, WINDS['east']!, 3.25, -7.5, 1.5).height)).toBeGreaterThan(1e-4);
  });

  it('turns the waves with the wind: the height field varies along the wind', () => {
    const fromX = gradientEnergy(DEFAULTS, { dirX: 1, dirZ: 0, amount: 1 }, 2);
    const fromZ = gradientEnergy(DEFAULTS, { dirX: 0, dirZ: 1, amount: 1 }, 2);
    expect(fromX.x).toBeGreaterThan(2 * fromX.z);
    expect(fromZ.z).toBeGreaterThan(2 * fromZ.x);
    // A block that does not turn with the wind keeps its own direction (+x) under a wind from +z.
    const fixed = gradientEnergy({ ...DEFAULTS, windTurn: 0 }, { dirX: 0, dirZ: 1, amount: 1 }, 2);
    expect(fixed.x).toBeGreaterThan(2 * fixed.z);
  });

  it('answers a normal that is the moved surface\'s own, and never folds it', () => {
    const w = BLOCKS['swell']!;
    const wind = WINDS['gale']!;
    const e = 1e-4;
    for (const [x, z] of [[1, 2], [7.5, -3], [-12, 9.25]] as const) {
      const p = (px: number, pz: number): number[] => {
        const a = waveAt(w, wind, px, pz, 4);
        return [px + a.dx, a.height, pz + a.dz];
      };
      const a = p(x, z);
      const bx = p(x + e, z);
      const bz = p(x, z + e);
      const tx = [bx[0]! - a[0]!, bx[1]! - a[1]!, bx[2]! - a[2]!];
      const tz = [bz[0]! - a[0]!, bz[1]! - a[1]!, bz[2]! - a[2]!];
      const n = [tz[1]! * tx[2]! - tz[2]! * tx[1]!, tz[2]! * tx[0]! - tz[0]! * tx[2]!, tz[0]! * tx[1]! - tz[1]! * tx[0]!];
      const len = Math.hypot(n[0]!, n[1]!, n[2]!);
      const got = waveAt(w, wind, x, z, 4);
      expect(got.nx).toBeCloseTo(n[0]! / len, 3);
      expect(got.ny).toBeCloseTo(n[1]! / len, 3);
      expect(got.nz).toBeCloseTo(n[2]! / len, 3);
      expect(got.ny).toBeGreaterThan(0);
    }
    // The point asked by a floating body lies over the world point it named (within millimetres of a 4.6 m swell).
    const h = waveHeightAt(w, wind, 5, 5, 4);
    const back = waveAt(w, wind, 5 - h.dx, 5 - h.dz, 4);
    expect(Math.abs(5 - h.dx + back.dx - 5)).toBeLessThan(2e-3);
  });
});

describe('the gust term', () => {
  const noise = makeWindNoise();
  const n = WIND_NOISE_TEXELS;

  it('reads the noise bytes as a GPU samples them: a texel centre is its byte, wrapped', () => {
    for (const [i, j] of [[0, 0], [17, 99], [127, 127], [64, 3]] as const) {
      const byte = noise[j * n + i]! / 255;
      expect(sampleWindNoise(noise, n, (i + 0.5) / n, (j + 0.5) / n)).toBe(byte);
      expect(sampleWindNoise(noise, n, (i + 0.5) / n + 3, (j + 0.5) / n - 2)).toBeCloseTo(byte, 12);
    }
    // Half way between two centres along u: their mean.
    expect(sampleWindNoise(noise, n, 11 / n, 4.5 / n)).toBeCloseTo((noise[4 * n + 10]! + noise[4 * n + 11]!) / 2 / 255, 12);
  });

  it('is the two layers read at the scrolled coordinate: on texel centres, the bytes there', () => {
    // A wind of 20 m size and 4 m/s along +x: the scroll at t is 0.2 t tile widths.
    const wind: WindConfig = { direction: [1, 0], strength: 1, gust: 1, gustFrequency: 0.2, turbulence: 0, scale: 20, speed: 4, octave: { scale: 0.5, speed: 1 } };
    const g = windValues(wind);
    const octave = wind.octave!;
    const t = 0.625;
    const scroll = new WindScroll().tick(g, octave, t);
    expect(scroll[0]).toBeCloseTo(0.125, 12);
    expect(scroll[2]).toBeCloseTo(0.25, 12);
    // x so the first layer's u lands on texel 40's centre: x/20 − 0.125 = 40.5/128.
    const x = (40.5 / n + 0.125) * 20;
    const z = (7.5 / n) * 20;
    const point = windAt(g, [], x, z);
    const got = windGust(noise, n, g, octave, scroll, point, x, z, t);
    const u2 = x / 10 - 0.25 + WIND_SECOND_LAYER_SHIFT[0];
    const v2 = z / 10 + WIND_SECOND_LAYER_SHIFT[1];
    const want = (noise[7 * n + 40]! / 255) * WIND_LAYER_SHARE[0] + sampleWindNoise(noise, n, u2, v2) * WIND_LAYER_SHARE[1];
    expect(got).toBeCloseTo(want, 12);
  });

  it('keeps its scroll through a change of wind: no jump', () => {
    const s = new WindScroll();
    const a = windValues(GUST_WINDS['breeze']!);
    const b = windValues(GUST_WINDS['storm']!);
    const o = WIND_DEFAULTS.octave;
    const before = s.tick(a, o, 10)[0]!;
    const after = s.tick(b, o, 10)[0]!;
    expect(after).toBe(before);
  });
});

describe('the parity fixture', () => {
  it('is what the functions answer now', () => {
    const table = parityTable();
    if (process.env['TL_WRITE_FIXTURE'] === '1') writeFileSync(FIXTURE, `${JSON.stringify(table, null, 1)}\n`);
    const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
    expect(JSON.parse(JSON.stringify(table))).toEqual(committed);
    expect((committed['waves'] as unknown[]).length).toBe(108);
    expect((committed['gusts'] as unknown[]).length).toBe(24);
  });
});
