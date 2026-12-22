/**
 * Change tracking of the surface cache's light: the scheduler on its own
 * (nearest first, waiting units moved forward, settled detection, the work
 * count following measured GPU time) and the page's host fed real engine
 * data (a `BlockGrid`, a `TerrainField`, a static model's bricks), where
 * every change path marks the units its light reaches and nothing else;
 * and where surfaces' colours changed, the probes there are marked again
 * once a frame has written the new colours (their bounce reads them).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PROBE_SPACING, buildDistanceBrickSet, encodeDistanceBricks } from '@thirdlight/project-model';

import { SurfaceCacheHost, markTexturesLost } from './surface-cache-host';
import { PROBE_FLOATS, PROBE_MAX_UPDATES, PROBE_UPDATES_AT } from './surface-probes';
import { SurfaceChanges, SUN_STEP_RADIANS, joinBoxes, type CacheLight } from './surface-changes';
import { RELIGHT_MIN_TEXELS, RELIGHT_START_TEXELS, SurfaceRelight, type RelightUnit } from './surface-relight';
import { LIGHT_RAYS, SUN_RAYS, lightFrameOf, packLightFrame, raysAtLevel } from './surface-light-pass';
import { bounceRayMetres } from './tracer-scene';

const unitAt = (key: string, x: number, texels = 100): RelightUnit => ({ key, min: [x, 0, 0], max: [x + 1, 1, 1], texels });

describe('surface relight: the scheduler', () => {
  it('lights stale texels nearest the eye first, a frame\'s count at a time, and moves long-waiting units forward', () => {
    const r = new SurfaceRelight(1.5);
    for (const x of [40, 10, 25, 2]) r.add(unitAt(`u${x}`, x, 30000));
    expect(r.order([0, 0, 0])).toEqual(['u2', 'u10', 'u25', 'u40']);
    // 32k texels: the nearest whole, then part of the next.
    const s1 = r.plan([0, 0, 0], 0);
    expect(s1.map((s) => [s.unit.key, s.from, s.to])).toEqual([['u2', 0, 30000], ['u10', 0, RELIGHT_START_TEXELS - 30000]]);
    // The next frame goes on where it stopped.
    const s2 = r.plan([0, 0, 0], 16);
    expect(s2[0]).toMatchObject({ from: RELIGHT_START_TEXELS - 30000, to: 30000 });
    expect(s2[0]!.unit.key).toBe('u10');
    expect(s2[1]).toMatchObject({ from: 0, to: RELIGHT_START_TEXELS - (30000 - (RELIGHT_START_TEXELS - 30000)) });
    expect(s2[1]!.unit.key).toBe('u25');
    // A unit marked again part-way starts over.
    r.markUnit('u25');
    const s3 = r.plan([0, 0, 0], 32);
    expect(s3[0]!.unit.key).toBe('u25');
    expect(s3[0]).toMatchObject({ from: 0 });
    // A near unit marked every frame does not starve a far one: waiting halves its distance every 30 frames.
    const q = new SurfaceRelight(1.5);
    q.add(unitAt('near', 1, 40000));
    q.add(unitAt('far', 60, 1000));
    let farAt = -1;
    for (let f = 0; f < 400 && farAt < 0; f += 1) {
      q.markUnit('near');
      if (q.plan([0, 0, 0], f * 16).some((s) => s.unit.key === 'far')) farAt = f;
    }
    expect(farAt).toBeGreaterThan(30);
    expect(farAt).toBeLessThan(250);
  });

  it('settles when nothing is stale, times the change, and then costs nothing', () => {
    const r = new SurfaceRelight(1.5);
    for (let i = 0; i < 5; i += 1) r.add(unitAt(`u${i}`, i * 3, 20000));
    expect(r.isSettled).toBe(false);
    let frames = 0;
    for (let t = 100; !r.isSettled; t += 16) {
      r.plan([0, 0, 0], t);
      frames += 1;
    }
    // 100,000 texels at 32k a frame.
    expect(frames).toBe(4);
    const d = r.diagnostics();
    expect(d).toMatchObject({ settled: true, stalePages: 0, staleTexels: 0, lastSettleFrames: 4, relitTexels: 100000 });
    expect(d.lastSettleMs).toBe(48);
    expect(r.plan([0, 0, 0], 200)).toEqual([]);
    // A mark wakes it; not live (the low tier, no pass) hands out nothing but keeps the marks.
    r.markBox([3, 0, 0], [7, 1, 1]);
    expect(r.diagnostics()).toMatchObject({ settled: false, stalePages: 2 });
    r.setBudget(0);
    expect(r.plan([0, 0, 0], 216)).toEqual([]);
    expect(r.diagnostics()).toMatchObject({ live: false, stalePages: 2 });
  });

  it('texels a pass hands back wait again from where it stopped, and every texel is lit once', () => {
    const r = new SurfaceRelight(1.5);
    for (let i = 0; i < 4; i += 1) r.add(unitAt(`u${i}`, i * 3, 5000));
    const lit = new Map<string, number[]>();
    for (let f = 0; f < 100 && !r.isSettled; f += 1) {
      const slices = r.plan([0, 0, 0], f * 16);
      // The pass lights 3,000 texels a frame, the rest go back.
      let left = 3000;
      const back = [];
      for (const s of slices) {
        const take = Math.max(0, Math.min(left, s.to - s.from));
        left -= take;
        const got = lit.get(s.unit.key) ?? new Array<number>(5000).fill(0);
        for (let i = s.from; i < s.from + take; i += 1) got[i]! += 1;
        lit.set(s.unit.key, got);
        if (take < s.to - s.from) back.push({ unit: s.unit, from: s.from + take, to: s.to });
      }
      r.giveBack(back);
    }
    expect(r.isSettled).toBe(true);
    for (const [, n] of lit) expect(n.every((v) => v === 1)).toBe(true);
    expect(lit.size).toBe(4);
    expect(r.diagnostics().relitTexels).toBe(20000);
  });

  it('takes as many texels a frame as the measured GPU time fits in the budget', () => {
    const r = new SurfaceRelight(1.5);
    expect(r.diagnostics().texelsPerFrame).toBe(RELIGHT_START_TEXELS);
    // 3 ms for 32k: half as many next.
    r.report(3, 32768);
    expect(r.diagnostics().texelsPerFrame).toBe(16384);
    // Cheaper work moves it back up, smoothly.
    let last = 16384;
    for (let i = 0; i < 40; i += 1) {
      r.report(0.75, 16384);
      const n = r.diagnostics().texelsPerFrame;
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    expect(last).toBeGreaterThan(32000);
    expect(last).toBeLessThanOrEqual(32768);
    // Never below the smallest dispatch worth making; a higher tier's budget takes more.
    r.report(500, 4096);
    expect(r.diagnostics().texelsPerFrame).toBe(RELIGHT_MIN_TEXELS);
    const hi = new SurfaceRelight(3);
    hi.report(1.5, 32768);
    expect(hi.diagnostics().texelsPerFrame).toBe(65536);
    expect(hi.diagnostics().msUsed).toBe(1.5);
  });
});

const lamp = (over: Partial<CacheLight> = {}): CacheLight => ({ id: 'lamp', kind: 'point', on: true, position: [8, 2, 8], direction: [0, -1, 0], color: [10, 9, 8], range: 6, cone: 0, penumbra: 0, ...over });
const sun = (dir: readonly number[], over: Partial<CacheLight> = {}): CacheLight => ({ id: 'sun', kind: 'directional', on: true, position: [0, 0, 0], direction: dir, color: [3, 3, 3], range: 0, cone: 0, penumbra: 0, ...over });

describe('surface relight: changes as marks', () => {
  /** A row of units 4 m apart along x, all lit. */
  function settledRow(): { r: SurfaceRelight; c: SurfaceChanges; stale: () => string[] } {
    const r = new SurfaceRelight(1.5);
    for (let i = 0; i < 20; i += 1) r.add({ key: `u${i}`, min: [i * 4, 0, 0], max: [i * 4 + 4, 4, 4], texels: 10 });
    const c = new SurfaceChanges(r);
    const settle = (): void => {
      for (let f = 0; !r.isSettled; f += 1) r.plan([0, 0, 0], f);
    };
    settle();
    const stale = (): string[] => {
      const out: string[] = [];
      for (let i = 0; i < 20; i += 1) if (r.isStale(`u${i}`)) out.push(`u${i}`);
      settle();
      return out;
    };
    return { r, c, stale };
  }

  it('a lamp switched, recoloured or moved marks what it reaches, where it was and where it is', () => {
    const { c, stale } = settledRow();
    c.setLights([lamp()]);
    // Reach 6 m round x = 8: units over x 2 … 14.
    expect(stale()).toEqual(['u0', 'u1', 'u2', 'u3']);
    c.setLights([lamp()]);
    expect(stale()).toEqual([]);
    // Under 2 % is no change.
    c.setLights([lamp({ color: [10.1, 9, 8] })]);
    expect(stale()).toEqual([]);
    c.setLights([lamp({ on: false })]);
    expect(stale()).toEqual(['u0', 'u1', 'u2', 'u3']);
    c.setLights([lamp({ on: false, color: [1, 1, 1] })]);
    expect(stale()).toEqual([]);
    c.setLights([lamp()]);
    stale();
    c.setLights([lamp({ position: [40, 2, 2] })]);
    expect(stale()).toEqual(['u0', 'u1', 'u2', 'u3', 'u8', 'u9', 'u10', 'u11']);
    // A light with no range reaches as far as its intensity carries.
    // Where it was (6 m round x = 40) and where it reaches now (2 m).
    c.setLights([lamp({ position: [40, 2, 2], range: 0, color: [0.04, 0.04, 0.04] })]);
    expect(stale()).toEqual(['u8', 'u9', 'u10', 'u11']);
    // Gone: what it reached.
    c.setLights([]);
    expect(stale()).toEqual(['u9', 'u10']);
  });

  it('a light marks only the flat units facing it', () => {
    const r = new SurfaceRelight(1.5);
    // A wall's two faces at x = 10: one facing −x, one +x.
    r.add({ key: 'west', min: [10, 0, 0], max: [10, 3, 4], texels: 10, plane: [-1, 0, 0, -10] });
    r.add({ key: 'east', min: [10, 0, 0], max: [10, 3, 4], texels: 10, plane: [1, 0, 0, 10] });
    for (let f = 0; !r.isSettled; f += 1) r.plan([0, 0, 0], f);
    const c = new SurfaceChanges(r);
    c.setLights([lamp({ position: [6, 2, 2] })]);
    expect(['west', 'east'].filter((k) => r.isStale(k))).toEqual(['west']);
  });

  it('the sun marks everything, but only once it has turned a step', () => {
    const { c, stale } = settledRow();
    c.setLights([sun([0, 1, 0])]);
    expect(stale()).toHaveLength(20);
    const turned = (a: number): number[] => [Math.sin(a), Math.cos(a), 0];
    c.setLights([sun(turned(SUN_STEP_RADIANS * 0.6))]);
    expect(stale()).toEqual([]);
    // The turn adds up from the light last computed.
    c.setLights([sun(turned(SUN_STEP_RADIANS * 1.1))]);
    expect(stale()).toHaveLength(20);
    c.setLights([sun(turned(SUN_STEP_RADIANS * 1.1), { color: [2, 2, 2] })]);
    expect(stale()).toHaveLength(20);
  });

  it('changed geometry marks itself and bounced light\'s reach, the lights touching it, and its shadow away from the sun', () => {
    const { c, stale } = settledRow();
    const reach = bounceRayMetres(DEFAULT_PROBE_SPACING);
    expect(reach).toBe(4);
    c.geometryChanged([41, 0, 0], [42, 1, 1]);
    // 37 … 46: units 9 … 11.
    expect(stale()).toEqual(['u9', 'u10', 'u11']);
    // A lamp touching it: all it reaches.
    c.setLights([lamp({ position: [44, 2, 2], range: 10 })]);
    stale();
    c.geometryChanged([41, 0, 0], [42, 1, 1]);
    expect(stale()).toEqual(['u8', 'u9', 'u10', 'u11', 'u12', 'u13']);
    // A low sun from +x (the lamp gone): the shadow falls toward −x, down to the floor (y 0) from 3 m up at
    // sine 0.5, 5.2 m along x: 35.8 … 42, unit 8 besides the reach's 9 … 11.
    c.setLights([sun([Math.sqrt(0.75), 0.5, 0])]);
    stale();
    c.geometryChanged([41, 2, 0], [42, 3, 1]);
    expect(stale()).toEqual(['u8', 'u9', 'u10', 'u11']);
    c.geometryChanged([61, 2, 0], [62, 3, 1]);
    expect(stale()).toEqual(['u13', 'u14', 'u15', 'u16']);
  });

  it('thousands of boxes changed at once are marked as a few that hold them, each lamp once', () => {
    const { r, c, stale } = settledRow();
    c.setLights([lamp({ position: [44, 2, 2], range: 10 })]);
    stale();
    const boxes = Array.from({ length: 3000 }, (_, i) => ({ min: [(i % 80), (i % 7), i % 90], max: [(i % 80) + 1, (i % 7) + 1, (i % 90) + 1] }));
    const before = r.diagnostics().marks;
    c.geometriesChanged(boxes);
    expect(r.diagnostics().marks - before).toBeLessThanOrEqual(33);
    expect(stale()).toHaveLength(20);
    const joined = joinBoxes(boxes, 32);
    for (const b of boxes) expect(joined.some((j) => [0, 1, 2].every((k) => j.min[k]! <= b.min[k]! && j.max[k]! >= b.max[k]!))).toBe(true);
    // Few enough: as they are.
    expect(joinBoxes(boxes.slice(0, 32), 32)).toEqual(boxes.slice(0, 32));
  });
});
