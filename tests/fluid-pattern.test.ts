/**
 * The fine pattern on fluids without a normal map (fluid-pattern.ts), run on
 * the CPU node by node: its tile meets itself wherever it comes round, over
 * the water and in time; read up close it runs over its texels as a smooth
 * curve, where a plain read would break at each; read far off it is the same
 * pattern; and what a pixel too wide for it puts into the roughness in its
 * place is what it draws.
 */
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { fluidPattern, PATTERN_CELLS, PATTERN_DEPTH, PATTERN_SIDE, PATTERN_TIME_CELLS, patternTile } from '../packages/three-adapter/src/fluid-pattern';
import { fluidDetail, FluidUniforms, patternLayers } from '../packages/three-adapter/src/fluid-shader';
import { evaluate, evaluateVector } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const { float, uniform, vec2, vec3 } = TSL;

/** A fixed run of numbers in 0 … 1. */
function lots(): () => number {
  let seed = 11;
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

/** The pattern read at a place and a time (its cells): one program, given each in turn. */
function reader(layer: 0 | 1, smooth: boolean): (x: number, y: number, time: number) => number[] {
  const [x, y, time] = [uniform(0), uniform(0), uniform(0)];
  const read = fluidPattern(vec2(x, y), time, layer, smooth);
  return (a, b, t) => {
    x.value = a;
    y.value = b;
    time.value = t;
    return evaluateVector(read);
  };
}

describe("the fluids' own fine pattern", () => {
  it('is a tile that meets itself at its edges and after its last moment, each value level on the whole and as strong as the next', () => {
    const tile = patternTile();
    const [n, deep] = [PATTERN_SIDE, PATTERN_DEPTH];
    const at = (x: number, y: number, t: number, v: number): number => tile[(((t % deep) * n + (y % n)) * n + (x % n)) * 3 + v]!;
    // The step from one texel to the next, squared, over a face of the tile: the one over its end against one inside it.
    const step = (i: number, way: 0 | 1 | 2): number => {
      const size = [n, n, deep][way]!;
      let s = 0;
      for (let a = 0; a < n; a += 3) {
        for (let b = 0; b < (way === 2 ? n : deep); b++) {
          const p = way === 0 ? [i, a, b] : way === 1 ? [a, i, b] : [a, b, i];
          const q = p.map((c, k) => (k === way ? (c + 1) % size : c));
          for (let v = 0; v < 3; v++) s += (at(q[0]!, q[1]!, q[2]!, v) - at(p[0]!, p[1]!, p[2]!, v)) ** 2;
        }
      }
      return s;
    };
    for (const way of [0, 1, 2] as const) {
      const end = [n, n, deep][way]! - 1;
      expect(step(end, way) / step((end - 1) / 2 - 0.5, way), `way ${way}`).toBeGreaterThan(0.5);
      expect(step(end, way) / step((end - 1) / 2 - 0.5, way), `way ${way}`).toBeLessThan(2);
    }
    const spread = [0, 1, 2].map((v) => {
      let [sum, square] = [0, 0];
      for (let i = v; i < tile.length; i += 3) {
        sum += tile[i]!;
        square += tile[i]! ** 2;
        expect(Math.abs(tile[i]!)).toBeLessThanOrEqual(1);
      }
      expect(Math.abs((sum * 3) / tile.length)).toBeLessThan(0.02);
      return Math.sqrt((square * 3) / tile.length);
    });
    expect(Math.max(...spread) / Math.min(...spread)).toBeLessThan(1.1);
  });

  it('comes round over the water and in time without a seam', () => {
    const next = lots();
    for (const smooth of [false, true]) {
      const read = reader(0, smooth);
      for (let i = 0; i < 20; i++) {
        const [x, y, t] = [next() * 40 - 20, next() * 40 - 20, next() * 5];
        const here = read(x, y, t);
        for (const [v, later] of read(x, y, t + PATTERN_TIME_CELLS).entries()) expect(later).toBeCloseTo(here[v]!, 5);
      }
      // Its own ways are turned from the world's: a tile's width along the first of them.
      const [ax, ay] = [Math.cos(0.46) * PATTERN_CELLS, -Math.sin(0.46) * PATTERN_CELLS];
      for (const [v, along] of read(3.3 + ax, 7.1 + ay, 0.4).entries()) expect(along).toBeCloseTo(read(3.3, 7.1, 0.4)[v]!, 5);
    }
  });

  it('is a smooth curve up close, where a plain read breaks at every texel, and the same pattern far off', () => {
    const next = lots();
    const [close, far] = [reader(1, true), reader(1, false)];
    // How much the slope along x changes from one small step to the next: at a break it changes all at once.
    const h = 1 / 400;
    const breaks = (read: typeof close): number => {
      let most = 0;
      for (let i = 0; i < 400; i++) {
        const x = 5 + i * h;
        const [a, b, c] = [read(x - h, 2.2, 0.7), read(x, 2.2, 0.7), read(x + h, 2.2, 0.7)];
        most = Math.max(most, Math.abs(a[0]! - 2 * b[0]! + c[0]!) / h);
      }
      return most;
    };
    expect(breaks(close)).toBeLessThan(breaks(far) / 5);
    let [off, all] = [0, 0];
    for (let i = 0; i < 400; i++) {
      const [x, y, t] = [next() * 30, next() * 30, next() * 2];
      const [a, b] = [close(x, y, t), far(x, y, t)];
      for (let v = 0; v < 3; v++) {
        off += (a[v]! - b[v]!) ** 2;
        all += b[v]! ** 2;
      }
    }
    expect(Math.sqrt(off / all)).toBeLessThan(0.1);
  });

  it('puts as much into the roughness where a pixel is too wide for it as it draws where one is not', () => {
    const p = new FluidUniforms();
    p.normalScale.value = 1;
    // A pixel a kilometre wide shows none of it.
    const wide = { across2: float(1e6), along2: float(1e6), dirX: float(1), dirZ: float(0), rise: float(1) };
    const env = { time: float(0), wind: () => TSL.vec4(1, 0, 0, 0) };
    const hidden = evaluate(fluidDetail(p, env, null, vec2(0, 0), null, wide, float(0)).hidden, (v) => v) as number;
    const next = lots();
    const [a, b, time, weight] = [uniform(0), uniform(0), uniform(0), uniform(0)];
    for (const smooth of [false, true]) {
      const drawn = patternLayers(vec2(a, b), vec2(a, b), time, vec2(weight, float(1).sub(weight)), smooth);
      let sum = 0;
      const n = 1500;
      for (let i = 0; i < n; i++) {
        [a.value, b.value, time.value, weight.value] = [next() * 200, next() * 200, next() * 2, next()];
        const [x, y] = evaluateVector(vec3(drawn)) as [number, number, number];
        sum += (x * x + y * y) / n;
      }
      expect(sum / hidden, smooth ? 'up close' : 'far off').toBeGreaterThan(0.88);
      expect(sum / hidden, smooth ? 'up close' : 'far off').toBeLessThan(1.14);
    }
  });
});
