import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { halfOf } from './half-floats';

describe('half floats out of floats', () => {
  it('are the ones three makes, over every exponent and sign', () => {
    const f = new Float32Array(1);
    const bits = new Uint32Array(f.buffer);
    let seed = 11;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const { toHalfFloat } = THREE.DataUtils;
    const at = (v: number): number => ((f[0] = v), halfOf(f[0], bits[0]!));
    for (let e = -30; e <= 15; e += 1) {
      for (let k = 0; k < 200; k += 1) {
        const v = (1 + rnd()) * 2 ** e * (k % 2 === 0 ? 1 : -1);
        f[0] = v;
        if (Math.abs(f[0]) > 65504) continue;
        expect(at(v), String(v)).toBe(toHalfFloat(f[0]));
      }
    }
    for (const v of [0, 1, -1, 0.5, 65504, -65504, 2 ** -14, 2 ** -24, 2 ** -25]) expect(at(v), String(v)).toBe(toHalfFloat(v));
  });

  it('are at most the largest one, and 0 for what is no number', () => {
    const f = new Float32Array(1);
    const bits = new Uint32Array(f.buffer);
    const back = (v: number): number => ((f[0] = v), THREE.DataUtils.fromHalfFloat(halfOf(f[0], bits[0]!)));
    expect([back(1e6), back(-1e6), back(Infinity), back(NaN)]).toEqual([65504, -65504, 65504, 0]);
  });
});
