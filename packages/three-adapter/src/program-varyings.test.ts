/** What a program hands to its pixels fits the graphics card, and arrives as it was. */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { fitVaryings, installFittingVaryings, VARYINGS_ANYWHERE } from './program-varyings';
import { wgslOf, wgslRenderer } from './test-wgsl';

const TSL: N = TSLTyped;

/** The program of a face seen from both sides that is handed `smooth` values spread over it and `whole` that are not. */
function program(smooth: readonly (1 | 2 | 3 | 4)[], whole: number, card?: number): string {
  const r = wgslRenderer();
  if (card !== undefined) {
    Object.assign((r as unknown as { backend: object }).backend, { device: { limits: { maxInterStageShaderVariables: card } } });
    expect(installFittingVaryings(r)).toBe(true);
    expect(installFittingVaryings(r)).toBe(false);
  }
  let sum: N = TSL.float(TSL.frontFacing);
  smooth.forEach((n, i) => {
    const value = TSL.vec4(TSL.positionLocal, 1).mul(i + 1);
    const v = TSL.varying([value.x, value.xy, value.xyz, value][n - 1], `smooth${i}`);
    sum = sum.add(n === 1 ? v : TSL.dot(v, v));
  });
  // (Some of them whole numbers, some not.)
  for (let i = 0; i < whole; i += 1) sum = sum.add(TSL.float(TSL.varying((i % 2 === 0 ? TSL.uint(TSL.positionLocal.x) : TSL.positionLocal.y).add(i), `whole${i}`).setInterpolation('flat')));
  const m = new MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  m.colorNode = TSL.vec4(sum, 0, 0, 1);
  return wgslOf(r, new THREE.Scene(), new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));
}

const NUMBERS: Readonly<Record<string, number>> = { f32: 1, u32: 1, 'vec2<f32>': 2, 'vec3<f32>': 3, 'vec4<f32>': 4, 'vec4<u32>': 4 };

interface Taken {
  readonly place: number;
  readonly spread: string;
  readonly type: string;
}

/** What a program's pixels take, by name. */
const takenBy = (text: string): Map<string, Taken> =>
  new Map([.../@fragment\s+fn main\( ([\s\S]*?) \) ->/.exec(text)![1]!.matchAll(/@location\( (\d+) \)( @interpolate\([^)]*\))? (\w+) : ([\w<>]+)/g)].map((m) => [m[3]!, { place: Number(m[1]), spread: (m[2] ?? '').trim(), type: m[4]! }]));

/** What its vertices hand on, by name. */
const givenBy = (text: string): Map<string, Taken> =>
  new Map([.../struct VaryingsStruct \{([^}]*)\}/.exec(text)![1]!.matchAll(/@location\( (\d+) \)( @interpolate\([^)]*\))? (\w+) : ([\w<>]+)/g)].map((m) => [m[3]!, { place: Number(m[1]), spread: (m[2] ?? '').trim(), type: m[4]! }]));

/** The value of its own that the pixels' `name` holds: written to where it is read from, spread as `like` and of its type (null: none, or another's). */
function arrives(text: string, name: string, like: Taken): boolean {
  const own = takenBy(text).get(name);
  if (own !== undefined) return own.type === like.type && own.spread === like.spread && text.includes(`varyings.${name} = `);
  const read = new RegExp(`let ${name} = (tlPacked\\d+)\\.([xyzw]+);`).exec(text);
  const from = read === null ? undefined : takenBy(text).get(read[1]!);
  const parts = read === null ? null : new RegExp(`varyings\\.${read[1]!} = [\\w<>]+\\( (.*) \\);`).exec(text);
  if (read === null || from === undefined || parts === null) return false;
  let at = 0;
  for (const part of parts[1]!.split(', ')) {
    const loose = /^tlLoose\.(\w+)$/.exec(part)?.[1];
    const type = loose === undefined ? null : new RegExp(`\\t${loose} : ([\\w<>]+)`).exec(/struct LooseVaryings \{([^}]*)\}/.exec(text)![1]!)![1]!;
    const n = type === null ? 1 : NUMBERS[type]!;
    if (loose === name) return type === like.type && from.spread === like.spread && read[2] === 'xyzw'.slice(at, at + n) && from.type.includes(type.replace(/^vec\d<|>$/g, '')) && text.includes(`tlLoose.${name} = `);
    at += n;
  }
  return false;
}

describe('what a program hands to its pixels', () => {
  const many = [3, 3, 3, 2, 2, 2, 1, 1, 1, 1, 4, 2] as const;

  it('takes no more places than the card has, and each value arrives as it was', () => {
    const plain = takenBy(program(many, 5));
    expect(plain.size).toBeGreaterThan(VARYINGS_ANYWHERE);
    const text = program(many, 5, VARYINGS_ANYWHERE);
    const taken = takenBy(text);
    // (Which side of the face it is on takes a place as well.)
    expect(taken.size + 1).toBeLessThanOrEqual(VARYINGS_ANYWHERE);
    expect([...taken.values()].map((t) => t.place)).toEqual([...taken.values()].map((_, i) => i));
    expect(givenBy(text)).toEqual(taken);
    expect([...plain].filter(([name, like]) => !arrives(text, name, like)).map(([name]) => name)).toEqual([]);
    // Nothing is written to a place that is gone, and none is left out.
    expect([...text.matchAll(/varyings\.(\w+) =/g)].map((m) => m[1]!).sort()).toEqual([...taken.keys(), 'builtinClipSpace'].sort());
  });

  it('is as three wrote it where the card takes them all', () => {
    const plain = program(many, 5);
    expect(program(many, 5, 28)).toBe(plain);
    // (15 and the side of the face, and one more.)
    const most = [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 1, 1] as const;
    expect(program(most, 2, VARYINGS_ANYWHERE)).toBe(program(most, 2));
    expect(program(most, 3, VARYINGS_ANYWHERE)).not.toBe(program(most, 3));
  });

  it('stays as it was where nothing can travel together', () => {
    const whole = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4] as const;
    const plain = program(whole, 0);
    expect(program(whole, 0, VARYINGS_ANYWHERE)).toBe(plain);
    expect(fitVaryings('', '', VARYINGS_ANYWHERE)).toBeNull();
  });
});
