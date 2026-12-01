/**
 * The fluid shader's waves against the CPU's: the TSL its vertex stage is
 * built from (three-adapter `fluidWaveSum`, over project-model's one wave
 * sum) evaluated on the CPU node by node, the way the GPU runs its WGSL,
 * against the committed answers of project-model `waveAt`
 * (`tests/fixtures/fluid-waves/parity.json`, tests/fluid-waves.test.ts).
 * No WebGPU device runs in Node: the WGSL itself is compiled by
 * fluid-shader.test.ts, not run.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FLUID_DEFAULTS, NUMBER_MATH, waveFractions, waveHeightScale, waveSum, type FluidWaves, type WaveInputs } from '@thirdlight/project-model';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { fluidWaveSum, TSL_WAVE_MATH } from '../packages/three-adapter/src/fluid-shader';

const TSL: N = TSLTyped;
const ROOT = join(__dirname, '..');
const FIXTURE = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'fluid-waves', 'parity.json'), 'utf8')) as {
  blocks: Record<string, FluidWaves>;
  winds: Record<string, { dirX: number; dirZ: number; amount: number }>;
  waves: { block: string; wind: string; x: number; z: number; seconds: number; answer: Record<'height' | 'dx' | 'dz' | 'nx' | 'ny' | 'nz', number> }[];
};

/**
 * Evaluates a TSL expression on the CPU, node by node, the way the GPU runs its WGSL: the node kinds the wave sum is
 * made of (constants, uniforms, operators, maths, selects). `round` each result (Math.fround: the GPU's 32 bits;
 * identity: doubles). Anything else is refused, so the test cannot pass over a node it does not know.
 */
function evaluate(node: N, round: (v: number) => number, memo = new Map<unknown, number | boolean>()): number | boolean {
  if (memo.has(node)) return memo.get(node)!;
  const r = (v: number): number => round(v);
  const e = (k: string): number => evaluate(node[k], round, memo) as number;
  let out: number | boolean;
  switch (node.constructor.name) {
    case 'ConstNode':
    case 'UniformNode':
      out = r(node.value as number);
      break;
    case 'ConvertNode':
      out = e('node');
      break;
    case 'ConditionalNode':
      out = evaluate(node.condNode, round, memo) ? e('ifNode') : e('elseNode');
      break;
    case 'OperatorNode': {
      const a = e('aNode');
      const b = e('bNode');
      const ops: Record<string, () => number | boolean> = { '+': () => r(a + b), '-': () => r(a - b), '*': () => r(a * b), '/': () => r(a / b), '>': () => a > b, '<': () => a < b, '==': () => a === b };
      if (ops[node.op] === undefined) throw new Error(`operator ${node.op}`);
      out = ops[node.op]!();
      break;
    }
    case 'MathNode': {
      const a = e('aNode');
      const b = node.bNode != null ? e('bNode') : 0;
      const m: Record<string, () => number> = { negate: () => -a, sin: () => Math.sin(a), cos: () => Math.cos(a), sqrt: () => Math.sqrt(a), floor: () => Math.floor(a), min: () => Math.min(a, b), max: () => Math.max(a, b), pow: () => Math.pow(a, b) };
      if (m[node.method] === undefined) throw new Error(`math ${node.method}`);
      out = r(m[node.method]!());
      break;
    }
    default:
      throw new Error(`node ${node.constructor.name}`);
  }
  memo.set(node, out);
  return out;
}

/** The shader's wave sum for a fixture row as TSL nodes (its inputs uniforms), every row of the set with the count's switch. */
function shaderWaves(block: FluidWaves, wind: { dirX: number; dirZ: number; amount: number }, x: number, z: number, seconds: number): Record<string, N> {
  const u = (v: number): N => TSL.uniform(v);
  const w: WaveInputs<N> = { amplitude: u(block.amplitude), wavelength: u(block.wavelength), steepness: u(block.steepness), count: u(block.count), windTurn: u(block.windTurn), windDrive: u(block.windDrive) };
  // Each wave's place in its period as the page works it out before a render (double precision), handed in as a uniform.
  const fractions = waveFractions(block.wavelength, seconds);
  return fluidWaveSum(w, u(wind.dirX), u(wind.dirZ), u(wind.amount), u(x), u(z), (i) => u(fractions[i]!)) as unknown as Record<string, N>;
}

const KEYS = ['height', 'dx', 'dz', 'nx', 'ny', 'nz'] as const;

describe('the fluid shader\'s waves', () => {
  it("draws project-model's waves: its TSL, run on the CPU in doubles, gives the committed CPU answers bit for bit, and in 32 bits within a stated bound", () => {
    expect(FIXTURE.waves.length).toBe(108);
    let worst = 0;
    for (const row of FIXTURE.waves) {
      const nodes = shaderWaves(FIXTURE.blocks[row.block]!, FIXTURE.winds[row.wind]!, row.x, row.z, row.seconds);
      const f64 = KEYS.map((k) => evaluate(nodes[k], (v) => v) as number);
      // Bit for bit (a flat answer's zeros may carry a sign: the shader sums every row, the CPU returns early).
      KEYS.forEach((k, i) => expect(Math.abs(f64[i]! - row.answer[k]), `${row.block} ${row.wind} ${row.x},${row.z} @${row.seconds} ${k}`).toBe(0));
      // The GPU's 32 bits: within 1 % of the swell's height scale and 0.01 of the normal, 4 km out an hour in.
      const scale = Math.max(waveHeightScale(NUMBER_MATH, FIXTURE.blocks[row.block]!, FIXTURE.winds[row.wind]!.amount), 1e-6);
      const f32 = KEYS.map((k) => evaluate(nodes[k], Math.fround) as number);
      KEYS.forEach((k, i) => {
        const d = Math.abs(f32[i]! - row.answer[k]) / (i < 3 ? scale : 1);
        worst = Math.max(worst, d);
        expect(d, `${row.block} ${row.wind} ${row.x},${row.z} @${row.seconds} ${k} (32 bits)`).toBeLessThan(0.01);
      });
    }
    expect(worst).toBeGreaterThan(0);
  });

  it('switches off the rows past a fluid\'s count, and reads zero to the power zero as one (WGSL leaves it undefined)', () => {
    const block = { ...FLUID_DEFAULTS.waves, count: 2 } as FluidWaves;
    const n2 = shaderWaves(block, { dirX: 1, dirZ: 0, amount: 0.7 }, 3, 4, 2);
    const cpu = waveSum(NUMBER_MATH, block, waveHeightScale(NUMBER_MATH, block, 0.7), 1, 0, 3, 4, 2, 2);
    expect(evaluate(n2['height'], (v) => v)).toBe(cpu.height);
    const still = { ...FLUID_DEFAULTS.waves, windDrive: 0 } as FluidWaves;
    expect(evaluate(waveHeightScale(TSL_WAVE_MATH, { ...Object.fromEntries(Object.entries(still).map(([k, v]) => [k, TSL.uniform(v)])) } as never, TSL.uniform(0)), (v) => v)).toBe(still.amplitude);
  });

});
