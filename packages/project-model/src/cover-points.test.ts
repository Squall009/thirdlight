/**
 * Cover point sets: on one floor the points are the stored bake's copies
 * (place, normal, spacing); under a ceiling every floor gets its own; the
 * format reads back what was baked, sorted so a share is a prefix. On a
 * plain surface (a floor and a roof over half of it).
 */
import { describe, expect, it } from 'vitest';

import { COVER_POINT_FLOATS, COVER_POINT_STEPS, bakeCoverPoints, coverPointAt, coverPointCopy, CoverCopyReader, coverPointNormal, coverPointsBelow, type CoverPointSet } from './cover-points';
import { bakeScatterCell, type ScatterGround, type ScatterRect, type ScatterSurface, type ScatterRule } from './scatter';

const ORIGIN = [10, 2, -5];
/** The 16 × 16 m square the surface covers, from the origin. */
const RECT: ScatterRect = [ORIGIN[0]!, ORIGIN[2]!, ORIGIN[0]! + 16, ORIGIN[2]! + 16];

/**
 * A plain surface over the square: a `floor` ground 1 m over the origin and,
 * when `roof`, a `stone` roof 5 m over it across x < 8 (local), with the
 * floor under it (no walls).
 */
function surface(roof: boolean): ScatterSurface {
  const ground = (x: number, z: number, y: number, block: string): ScatterGround => ({ x, y, z, slope: 0, wall: false, nx: 0, ny: 1, nz: 0, block, cavity: () => 0, layer: (l) => (l === 0 ? 1 : 0) });
  const inside = (x: number, z: number): boolean => x >= RECT[0] && x < RECT[2] && z >= RECT[1] && z < RECT[3];
  const roofed = (x: number): boolean => roof && x - ORIGIN[0]! < 8;
  return {
    at: (x, z) => (!inside(x, z) ? null : roofed(x) ? ground(x, z, ORIGIN[1]! + 5, 'stone') : ground(x, z, ORIGIN[1]! + 1, 'floor')),
    under: (x, z, y) => (inside(x, z) && roofed(x) && y > ORIGIN[1]! + 1 + 1e-6 ? ground(x, z, ORIGIN[1]! + 1, 'floor') : null),
  };
}

const MOSS: ScatterRule = { id: 'moss', asset: { assetId: 'moss' }, density: 6, cover: true, blocks: ['floor'], scale: [0.5, 1.5], align: 1 };

describe('cover point sets', () => {
  it('stand where the stored bake puts copies on one floor, spacing included', () => {
    const flat = surface(false);
    for (const rule of [MOSS, { ...MOSS, id: 'spaced', spacing: 0.6 }]) {
      const set = bakeCoverPoints(rule, flat, RECT, ORIGIN);
      const stored = bakeScatterCell([{ ...rule, cover: false }], flat, null, RECT, null, ORIGIN).cell.get(rule.id)!;
      expect(set.count).toBe(stored.copies.length / 10);
      expect(set.count).toBeGreaterThan(rule.spacing === undefined ? 1200 : 200);
      const step = 16 / (COVER_POINT_STEPS - 1);
      const key = (x: number, z: number): string => `${Math.round(x / step)},${Math.round(z / step)}`;
      const want = new Set<string>();
      for (let i = 0; i < stored.copies.length; i += 10) want.add(key(stored.copies[i]!, stored.copies[i + 2]!));
      for (let i = 0; i < set.count; i++) {
        const p = coverPointAt(set, i);
        expect(want.has(key(p.x, p.z))).toBe(true);
        expect(p.y).toBeCloseTo(1, 5);
        expect(p.normal[1]).toBeCloseTo(1, 2);
      }
    }
  });

  it('gives every floor under a ceiling its own points, the roof too, and the stored bake only the highest', () => {
    const cellar = surface(true);
    const any: ScatterRule = { ...MOSS, id: 'any', blocks: undefined };
    const all = bakeCoverPoints(any, cellar, RECT, ORIGIN);
    const ys = new Map<number, number>();
    for (let i = 0; i < all.count; i++) {
      const p = coverPointAt(all, i);
      ys.set(Math.round(p.y), (ys.get(Math.round(p.y)) ?? 0) + 1);
    }
    expect([...ys.keys()].sort()).toEqual([1, 5]);
    // About half the floor is roofed: the floor and the roof each take about half the column's points under it.
    expect(ys.get(5)! / all.count).toBeGreaterThan(0.25);
    expect(ys.get(1)! / all.count).toBeGreaterThan(0.6);
    expect(all.low).toBeCloseTo(1, 5);
    expect(all.high).toBeCloseTo(5, 5);
    const stored = bakeScatterCell([{ ...any, cover: false }], cellar, null, RECT, null, ORIGIN).cell.get('any')!;
    let roofed = 0;
    for (let i = 0; i < stored.copies.length; i += 10) if (stored.copies[i]! < 8 && Math.round(stored.copies[i + 1]!) === 1) roofed += 1;
    expect(roofed).toBe(0);
    // Moss names the floor: under the roof as in the open, never on the roof.
    const moss = bakeCoverPoints(MOSS, cellar, RECT, ORIGIN);
    let under = 0;
    for (let i = 0; i < moss.count; i++) {
      const p = coverPointAt(moss, i);
      expect(Math.round(p.y)).toBe(1);
      if (p.x < 8) under += 1;
    }
    expect(under / moss.count).toBeGreaterThan(0.4);
    expect(under / moss.count).toBeLessThan(0.6);
  });

  it('reads back sorted by threshold, a share being a prefix, the thresholds spread evenly', () => {
    const set = bakeCoverPoints(MOSS, surface(false), RECT, ORIGIN);
    let last = 0;
    for (let i = 0; i < set.count; i++) {
      const p = coverPointAt(set, i);
      expect(p.threshold).toBeGreaterThanOrEqual(last);
      last = p.threshold;
      expect(p.yaw).toBeGreaterThan(0);
      expect(p.yaw).toBeLessThan(1);
    }
    for (const k of [0, 0.1, 0.25, 0.5, 0.9, 1]) {
      const n = coverPointsBelow(set, k);
      for (let i = 0; i < set.count; i++) expect(coverPointAt(set, i).threshold < k).toBe(i < n);
      expect(Math.abs(n / set.count - k)).toBeLessThan(0.05);
    }
    // The data is whole numbers below 2^24 or a height: the texture as it is.
    for (let i = 0; i < set.count; i++) for (const k of [0, 2, 3]) expect(Number.isInteger(set.data[i * 4 + k]!) && set.data[i * 4 + k]! < 2 ** 24).toBe(true);
  });

  it('ends a column whose surface answers the same ground again (a top standing above its own floor)', () => {
    const g = { x: 0, y: 3, z: 0, slope: 0, wall: false, nx: 0, ny: 1, nz: 0, cavity: () => 0, layer: () => 0 };
    const same = { at: (x: number, z: number) => Object.assign(g, { x, z }), under: (x: number, z: number) => Object.assign(g, { x, z }) };
    const set = bakeCoverPoints({ ...MOSS, blocks: undefined }, same, [0, 0, 4, 4], [0, 0, 0]);
    // One point per candidate, about 6 a m² over the 16 m²: the column ended after its first ground.
    expect(set.count).toBeGreaterThan(80);
    expect(set.count).toBeLessThan(110);
  });

  it('keeps a normal to within a degree or so', () => {
    for (const n of [[0, 1, 0], [0.3, 0.9, 0.1], [-0.6, 0.5, 0.62], [0.9, 0.2, -0.38]]) {
      const len = Math.hypot(n[0]!, n[1]!, n[2]!);
      const u = [n[0]! / len, n[1]! / len, n[2]! / len];
      const s = Math.abs(u[0]!) + Math.abs(u[1]!) + Math.abs(u[2]!);
      const back = coverPointNormal(Math.round(((u[0]! / s) * 0.5 + 0.5) * 255), Math.round(((u[2]! / s) * 0.5 + 0.5) * 255));
      expect(Math.acos(Math.min(1, back[0] * u[0]! + back[1] * u[1]! + back[2] * u[2]!))).toBeLessThan(0.025);
    }
  });

  it('read many at a time are the same copies, for rules that lean, turn, hang and scale as they like', () => {
    let seed = 5;
    const byte = (from: number, to: number): number => from + (((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 12) % (to - from));
    const n = 3000;
    const data = new Float32Array(n * COVER_POINT_FLOATS);
    // Every place, height, threshold, turn and size; normals near up, and one in ten anywhere.
    for (let i = 0; i < n; i++) {
      const [u, v] = i % 10 === 0 ? [byte(0, 256), byte(0, 256)] : [byte(110, 146), byte(110, 146)];
      data.set([byte(0, COVER_POINT_STEPS) + byte(0, COVER_POINT_STEPS) * COVER_POINT_STEPS, byte(0, 4000) / 100, byte(0, 256) + byte(0, 256) * 256 + byte(0, 256) * 65536, u + v * 256], i * COVER_POINT_FLOATS);
    }
    const set: CoverPointSet = { x0: -32, z0: 48, w: 16, d: 16, low: 0, high: 40, count: n, data };
    for (const rule of [{}, { align: 1 }, { align: 0.4, yaw: 90, scale: [0.6, 1.8] as [number, number] }, { align: 1, hang: '-x' as const, yaw: 20 }, { hang: '+z' as const }]) {
      const r = new CoverCopyReader(rule);
      for (let i = 0; i < n; i++) {
        const p = coverPointAt(set, i);
        const c = coverPointCopy(p, rule);
        r.read(set, i);
        const got = [r.x, r.y, r.z, r.threshold, r.rx, r.ry, r.rz, r.rw, r.scale];
        [p.x, p.y, p.z, p.threshold, ...c.rotation, c.scale].forEach((want, k) => {
          if (Math.abs(got[k]! - want) > 1e-12) throw new Error(`point ${i}, value ${k}: ${got[k]} is not ${want} (${JSON.stringify(rule)})`);
        });
      }
    }
  });
});
