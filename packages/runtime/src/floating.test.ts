/**
 * What the physics is told of the water round a loose body: the surface under
 * it as a small body and as a wide one feel it, how fast it rises, and what of
 * that is waves. The sea here is one wave running along x over a level the test
 * sets.
 */
import { describe, expect, it } from 'vitest';

import { Floating, RISE_MAX_MS, WIDE_M } from './floating';
import type { WaterAt } from './water-api';

const HZ = 60;
const SEA = 7;

/** A sea with waves `high` m high and `long` m long that go past at 2 m/s, its level at `level(step)`. */
function sea({ high = 0.5, long = 8, level = (): number => 0 }: { high?: number; long?: number; level?: (step: number) => number } = {}) {
  let step = 0;
  const k = (2 * Math.PI) / long;
  const wave = (x: number): number => high * Math.sin(k * (x - (2 * step) / HZ));
  const floating = new Floating({
    any: () => true,
    at: (x, y) => {
      const stillY = level(step);
      const surfaceY = stillY + wave(x);
      const slope = high * k * Math.cos(k * (x - (2 * step) / HZ));
      const l = Math.hypot(slope, 1);
      return { inFluid: y < surfaceY, material: SEA, surfaceY, stillY, depth: surfaceY - y, bedY: -10, flow: [0, 0, 0], speed: 0, normal: [-slope / l, 1 / l, 0], density: 1000 } satisfies WaterAt;
    },
    flowRateOf: () => 1,
    stirsOf: () => long / (2 * Math.PI),
    seen: () => {},
    ashore: () => {},
  });
  return {
    wave,
    /** The water round a body with its middle at (x, y) and its lowest point `down` under that, in the next step. */
    round(x: number, y: number, down: number, reach: number) {
      step += 1;
      return floating.before(step, HZ, () => 0)!('it', { x, y, z: 0 }, y - down, reach);
    },
  };
}

describe('the water round a loose body', () => {
  it('rises with the waves and with the level, and tells the one from the other', () => {
    // The level rises by 0.6 m a second.
    const s = sea({ level: (step) => (0.6 * step) / HZ });
    expect(s.round(1, 0, 0.3, 0.5)).toMatchObject({ rise: 0, heave: 0 });
    for (let i = 0; i < 100; i += 1) {
      const before = s.wave(1);
      const f = s.round(1, 0, 3, 0.5)!;
      expect(f.heave).toBeCloseTo((s.wave(1) - before) * HZ, 9);
      expect(f.rise).toBeCloseTo(f.heave + 0.6, 9);
    }
    expect(s.round(1, 0, 3, 0.5)!.stirs).toBeCloseTo(8 / (2 * Math.PI), 12);
  });

  it('is new to one that was not in it a step ago, and a jump of the level is no more than a fast rise', () => {
    const s = sea({ high: 0, level: (step) => (step < 4 ? 0 : 2) });
    s.round(0, 0, 0.3, 0.5);
    expect(s.round(0, 0, 0.3, 0.5)!.rise).toBe(0);
    s.round(0, 0, 0.3, 0.5);
    expect(s.round(0, 0, 0.3, 0.5)!.rise).toBe(RISE_MAX_MS);
    // Over the water for a step: where the surface was before says nothing now.
    expect(s.round(0, 9, 0.3, 0.5)).toBeNull();
    expect(s.round(0, 0, 0.3, 0.5)).toMatchObject({ rise: 0, heave: 0 });
  });

  it('carries a wide one by its ends when a trough runs through under its middle', () => {
    const s = sea({ long: 4 });
    const reach = 2.1;
    expect(reach).toBeGreaterThan(WIDE_M);
    // The middle of a trough in the step to come.
    const x = -1 + 2 / HZ;
    const f = s.round(x, -0.1, 0.2, reach)!;
    expect(s.wave(x)).toBeCloseTo(-0.5, 9);
    // The surface under its middle is lower than all of it, that under the whole of it is not.
    expect(f.surfaceY).toBeGreaterThan(-0.2);
    expect(f.normal.y).toBeCloseTo(1, 9);
    // A small one there is over the water.
    expect(s.round(x + 2 / HZ, -0.1, 0.2, 0.3)).toBeNull();
  });
});
