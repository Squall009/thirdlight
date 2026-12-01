/**
 * The waves' wind on the simulation thread (`RuntimeVoxels.wavesAt`, its
 * `WaveWind`): the scene's wind with the winds scripts set blended over it
 * (`ctx.environment.setWind`), the loaded wind zones where their objects
 * stand now, the gust pattern from the shared bytes and scroll, at the
 * step's clock; the answer is project-model's wave function in that wind,
 * bit for bit, and two runs of the same steps agree.
 */
import { describe, expect, it } from 'vitest';
import { FLUID_DEFAULTS, makeWindNoise, orderWindZones, placeWindZone, waveHeightAt, windAt, windGust, WIND_DEFAULTS, WIND_NOISE_TEXELS, WindScroll, windValues, DEFAULT_WIND, type EntityV3, type FluidWaves, type WindConfig, type WindZoneComponent } from '@thirdlight/project-model';

import { EnvironmentDirector } from './environment-director';
import { RuntimeVoxels } from './voxel-worlds';
import type { WorldTransform } from './world-transform';

const HZ = 60;
const WAVES: FluidWaves = { ...FLUID_DEFAULTS.waves } as FluidWaves;
const ZONE: WindZoneComponent = { shape: 'sphere', radius: 30, blend: 10, direction: [0, 1], strength: 2, speed: 14 };

function setup(): { rv: RuntimeVoxels; env: EnvironmentDirector; pose: { x: number } } {
  const env = new EnvironmentDirector(HZ, [], () => undefined);
  const pose = { x: 40 };
  const rv = new RuntimeVoxels(null, undefined, {
    camera: () => null,
    positionOf: () => [0, 0, 0],
    characters: () => [],
    worldTransform: (id): WorldTransform | undefined => (id === 'gully' ? { position: [pose.x, 3, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } : undefined),
    propShape: () => null,
    windBlend: () => env.windView(),
    warn: () => undefined,
  });
  rv.add([{ id: 'gully', components: { windZone: ZONE } }] as unknown as EntityV3[]);
  return { rv, env, pose };
}

/** The answer made by hand from the project-model parts: the wind at the point, its gusts from a scroll anchored at the clock. */
function direct(wind: WindConfig, zoneX: number | null, x: number, z: number, seconds: number) {
  const g = windValues(wind);
  const octave = wind.octave ?? WIND_DEFAULTS.octave;
  const scroll = new WindScroll().tick(g, octave, seconds);
  const zones = zoneX === null ? [] : orderWindZones([placeWindZone(ZONE, 'gully', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, zoneX, 3, 0, 1])]);
  const p = windAt(g, zones, x, z);
  const pattern = windGust(makeWindNoise(), WIND_NOISE_TEXELS, g, octave, scroll, p, x, z, seconds);
  return waveHeightAt(WAVES, { dirX: p.dirX, dirZ: p.dirZ, amount: p.strength + p.gust * pattern }, x, z, seconds);
}

/** Equal within float noise: a scroll carried from an earlier clock is the anchored one to rounding. */
function close(a: ReturnType<typeof waveHeightAt>, b: ReturnType<typeof waveHeightAt>): void {
  for (const k of ['height', 'dx', 'dz', 'nx', 'ny', 'nz'] as const) expect(a[k]).toBeCloseTo(b[k], 9);
}

describe('the waves on the simulation thread', () => {
  it('reads the scene wind, the zones where they stand now and the step clock: the wave function bit for bit', () => {
    const { rv, pose } = setup();
    rv.beginStep(90, HZ);
    // Outside the zone and inside it (its direction turns the waves there).
    for (const [x, z] of [[-60, 5], [40, 0], [28, 6]] as const) expect(rv.wavesAt(WAVES, x, z)).toEqual(direct(DEFAULT_WIND, 40, x, z, 1.5));
    expect(rv.waves.windAt(40, 0, 1.5).dirZ).toBe(1);
    expect(rv.waves.windAt(40, 0, 1.5).deviation).toBe(1);
    // The zone's object moves: the next step reads it where it is.
    pose.x = 140;
    rv.beginStep(91, HZ);
    close(rv.wavesAt(WAVES, 40, 0), direct(DEFAULT_WIND, 140, 40, 0, 91 / HZ));
    expect(rv.waves.windAt(40, 0, 91 / HZ).deviation).toBe(0);
    // Its object leaves: no zone.
    rv.remove(new Set(['gully']));
    rv.beginStep(92, HZ);
    close(rv.wavesAt(WAVES, 140, 0), direct(DEFAULT_WIND, null, 140, 0, 92 / HZ));
    rv.dispose();
  });

  it('follows the wind scripts set (setWind), and the scene\'s own when a host gives it', () => {
    const { rv, env } = setup();
    rv.remove(new Set(['gully']));
    env.api.setWind({ direction: [0, -1], strength: 3 }, {});
    env.step();
    rv.beginStep(30, HZ);
    const w = rv.waves.windAt(-60, 5, 0.5);
    expect([w.dirX, w.dirZ, w.strength]).toEqual([0, -1, 3]);
    expect(rv.wavesAt(WAVES, -60, 5)).toEqual(direct({ ...DEFAULT_WIND, direction: [0, -1], strength: 3, speed: DEFAULT_WIND.gustFrequency * WIND_DEFAULTS.scale, scale: WIND_DEFAULTS.scale, octave: WIND_DEFAULTS.octave }, null, -60, 5, 0.5));
    // A still scene with no script wind: flat water.
    const calm = setup();
    calm.rv.remove(new Set(['gully']));
    calm.rv.waves.setSceneWind({ direction: [1, 0], strength: 0, gust: 0, gustFrequency: 0.3, turbulence: 0 });
    calm.rv.beginStep(10, HZ);
    const flat = calm.rv.wavesAt(WAVES, 3, 4);
    expect([flat.height, flat.nx, flat.ny, flat.nz]).toEqual([0, 0, 1, 0]);
    rv.dispose();
    calm.rv.dispose();
  });

  it('two runs of the same steps give the same bits', () => {
    const run = (): number[] => {
      const { rv, env, pose } = setup();
      const out: number[] = [];
      for (let s = 0; s < 120; s += 1) {
        if (s === 30) env.api.setWind({ direction: [0.6, 0.8], gust: 2 }, { blend: 1 });
        env.step();
        pose.x = 40 + s * 0.25;
        rv.beginStep(s, HZ);
        const a = rv.wavesAt(WAVES, 30 + (s % 7), (s % 5) - 2);
        out.push(a.height, a.dx, a.dz, a.nx, a.ny, a.nz);
      }
      rv.dispose();
      return out;
    };
    const a = run();
    // Equal bits: Object.is tells -0 from 0 and NaN from NaN, as a byte compare would.
    const b = run();
    expect(b.length).toBe(a.length);
    expect(b.every((v, i) => Object.is(v, a[i]))).toBe(true);
    expect(new Set(a.filter((_, i) => i % 6 === 0)).size).toBeGreaterThan(100);
  });
});
