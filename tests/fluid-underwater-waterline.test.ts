/**
 * The underwater view's waterline against the CPU's waves: the height the pass splits the screen at
 * (three-adapter `Underwater.waterlineNode`: the still surface plus project-model's waves over a world point) at the
 * near-plane points of sample columns across a camera's screen, evaluated on the CPU node by node the way the GPU
 * runs its WGSL (tests/support/tsl-cpu.ts), equals the surface plus project-model `waveHeightAt` (what `ctx.water`
 * reads) bit for bit in doubles and within a stated bound in 32 bits; which rows of a column lie under it.
 * No WebGPU device runs in Node: the pass's WGSL is compiled by fluid-underwater.test.ts, not run.
 */
import { NUMBER_MATH, resolveVoxelFluid, waveFractions, waveHeightAt, waveHeightScale, type FluidWaves } from '@thirdlight/project-model';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { Underwater } from '../packages/three-adapter/src/fluid-underwater';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;

const BLOCKS: Record<string, FluidWaves> = {
  swell: { amplitude: 0.8, wavelength: 20, steepness: 0.7, count: 8, windTurn: 0.5, windDrive: 2 },
  lake: { amplitude: 0.05, wavelength: 4, steepness: 0.3, count: 4, windTurn: 1, windDrive: 1 },
};
const WIND = { dirX: 0.6, dirZ: -0.8, amount: 0.9 };
const LEVEL = 12.25;

/** The pass's waterline height over (x, z) at `seconds` as a node, its inputs uniforms (the page's wind and wave fractions handed in). */
function waterline(uw: Underwater, x: number, z: number, block: FluidWaves, seconds: number): N {
  const u = (v: number): N => TSL.uniform(v);
  const fractions = waveFractions(block.wavelength, seconds);
  return uw.waterlineNode(u(x), u(z), (i) => u(fractions[i]!));
}

describe("the underwater view's waterline", () => {
  it("splits the screen at the waves' height over each near-plane point: the CPU's waveHeightAt bit for bit in doubles, within 1 % of the swell in 32 bits", () => {
    // The wind the pass reads at a point, as the material library's sample gives it (direction x, z, strength).
    const uw = new Underwater({ time: TSL.uniform(0), wind: () => ({ x: TSL.uniform(WIND.dirX), y: TSL.uniform(WIND.dirZ), z: TSL.uniform(WIND.amount) }) });
    uw.u.level.value = LEVEL;
    let worst = 0;
    let under = 0;
    let over = 0;
    for (const [name, block] of Object.entries(BLOCKS)) {
      uw.fluid.set(resolveVoxelFluid({ waves: block }), null);
      for (const seconds of [0, 7.3, 3600.25]) {
        // A camera at the still surface, 4 km out, looking along the horizon: its near plane straddles the waves.
        const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
        camera.position.set(4000.3, LEVEL + 0.01, -1200.7);
        camera.rotation.set(0, 0.7, 0);
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
        for (let col = 0; col <= 8; col++) {
          const ndcX = -1 + col / 4;
          const top = new THREE.Vector3(ndcX, 1, -1).unproject(camera);
          // The waves vary across x and z only: one height a column (the near plane's columns are vertical lines).
          const node = waterline(uw, top.x, top.z, block, seconds);
          const want = LEVEL + waveHeightAt(block, WIND, top.x, top.z, seconds).height;
          const f64 = evaluate(node, (v) => v) as number;
          expect(Math.abs(f64 - want), `${name} @${seconds} column ${col}`).toBe(0);
          const f32 = evaluate(node, Math.fround) as number;
          const d = Math.abs(f32 - want) / Math.max(waveHeightScale(NUMBER_MATH, block, WIND.amount), 1e-6);
          worst = Math.max(worst, d);
          expect(d, `${name} @${seconds} column ${col} (32 bits)`).toBeLessThan(0.01);
          // Rows of the column: under the waterline where the near plane's point lies below the CPU's height there.
          for (let row = 0; row <= 8; row++) {
            const p = new THREE.Vector3(ndcX, -1 + row / 4, -1).unproject(camera);
            const isUnder = p.y < (f32 as number);
            expect(isUnder, `${name} @${seconds} column ${col} row ${row}`).toBe(p.y < want);
            if (isUnder) under++;
            else over++;
          }
        }
      }
    }
    // The near plane straddles the surface: rows on both sides, and the 32-bit run differs from doubles somewhere.
    expect(under).toBeGreaterThan(20);
    expect(over).toBeGreaterThan(20);
    expect(worst).toBeGreaterThan(0);
  });
});
