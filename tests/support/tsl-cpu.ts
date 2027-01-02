/**
 * Test support: a TSL expression evaluated on the CPU node by node, the way
 * the GPU runs the WGSL three makes of it (no WebGPU device runs in Node).
 * The fluid shader's waves and the ripple field's step are checked with it
 * against their CPU answers, and how a sprite stands to a light.
 */
import { LinearFilter, RedFormat, RepeatWrapping, RGBAFormat, RGFormat } from 'three';

import type { N } from '../../packages/three-adapter/src/effects-tsl';

/** What a node answers: a number, a yes or no, or a vector's or a matrix's numbers (by columns). */
type Value = number | boolean | number[];

const isMatrix = (v: Value): v is number[] => Array.isArray(v) && v.length === 16;
/** `f` of two values, number by number (a number beside a vector counts for each of its parts). */
const each = (a: Value, b: Value, f: (x: number, y: number) => number): Value => {
  if (!Array.isArray(a) && !Array.isArray(b)) return f(a as number, b as number);
  const n = Array.isArray(a) ? a.length : (b as number[]).length;
  const at = (v: Value, i: number): number => (Array.isArray(v) ? v[i]! : (v as number));
  return Array.from({ length: n }, (_, i) => f(at(a, i), at(b, i)));
};
const dot = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i]!, 0);
const timesColumn = (m: number[], v: number[]): number[] => [0, 1, 2, 3].map((r) => dot([m[r]!, m[4 + r]!, m[8 + r]!, m[12 + r]!], v));

/** A volume of bytes as the GPU's sampler reads it at `at` (0 … 1 across it): between its texels, and round and round. */
function volumeAt(t: { image: { data: ArrayLike<number>; width: number; height: number; depth: number }; magFilter: number; wrapS: number; wrapT: number; wrapR: number }, at: number[]): number[] {
  if (t.magFilter !== LinearFilter || [t.wrapS, t.wrapT, t.wrapR].some((w) => w !== RepeatWrapping)) throw new Error('a volume read another way');
  const { data, width, height, depth } = t.image;
  const size = [width, height, depth];
  const p = at.map((v, i) => v * size[i]! - 0.5);
  const out = [0, 0, 0, 0];
  for (let c = 0; c < 8; c++) {
    const up = [c & 1, (c >> 1) & 1, c >> 2];
    const [i, j, k] = up.map((u, a) => (((Math.floor(p[a]!) + u) % size[a]!) + size[a]!) % size[a]!) as [number, number, number];
    const share = up.reduce((s, u, a) => s * (u === 1 ? p[a]! - Math.floor(p[a]!) : 1 - p[a]! + Math.floor(p[a]!)), 1);
    for (let v = 0; v < 4; v++) out[v]! += (share * data[((k * height + j) * width + i) * 4 + v]!) / 255;
  }
  return out;
}

/** A texel of a volume of bytes as the GPU's load answers it, by its whole coordinates (one past the volume is refused: devices answer it each their own way). */
function texelAt(t: { image: { data: ArrayLike<number>; width: number; height: number; depth: number }; format: number }, at: number[]): number[] {
  const { data, width, height, depth } = t.image;
  const [x, y, z] = at as [number, number, number];
  const channels = t.format === RedFormat ? 1 : t.format === RGFormat ? 2 : t.format === RGBAFormat ? 4 : 0;
  if (channels === 0) throw new Error(`a volume of format ${t.format}`);
  if (at.some((v, i) => !Number.isInteger(v) || v < 0 || v >= [width, height, depth][i]!)) throw new Error(`a texel at ${at.join(', ')}`);
  return Array.from({ length: channels }, (_, c) => data[((z * height + y) * width + x) * channels + c]! / 255);
}

/** The numbers a constant or a uniform holds. */
function held(value: unknown): Value {
  const v = value as { toArray?(): number[] };
  return typeof v === 'object' && v !== null && v.toArray !== undefined ? v.toArray() : (value as number);
}

function run(node: N, round: (v: number) => number, memo: Map<unknown, Value>): Value {
  if (memo.has(node)) return memo.get(node)!;
  const r = (v: Value): Value => (Array.isArray(v) ? v.map(round) : typeof v === 'number' ? round(v) : v);
  const e = (k: string): Value => run(node[k], round, memo);
  let out: Value;
  switch (node.constructor.name) {
    case 'ConstNode':
    case 'UniformNode':
      out = r(held(node.value));
      break;
    case 'VarNode':
      out = e('node');
      break;
    case 'ConvertNode': {
      const v = e('node');
      const wide = /^[iu]?vec([234])/.exec(String(node.convertTo));
      out = wide !== null && !Array.isArray(v) ? Array.from({ length: Number(wide[1]) }, () => v as number) : v;
      break;
    }
    case 'JoinNode':
      out = (node.nodes as N[]).flatMap((n) => run(n, round, memo) as number | number[]);
      break;
    case 'SplitNode': {
      const v = e('node') as number[];
      const parts = [...String(node.components)].map((c) => v['xyzw'.indexOf(c)]!);
      out = parts.length === 1 ? parts[0]! : parts;
      break;
    }
    case 'ArrayElementNode': {
      const [m, i] = [e('node'), e('indexNode') as number];
      if (!isMatrix(m)) throw new Error('an element of what is no matrix');
      out = m.slice(i * 4, i * 4 + 4);
      break;
    }
    case 'TexelTexture3DNode':
      out = r((node.sampler === false ? texelAt : volumeAt)(node.value, e('uvNode') as number[]));
      break;
    case 'ConditionalNode':
      out = run(node.condNode, round, memo) ? e('ifNode') : e('elseNode');
      break;
    case 'OperatorNode': {
      const a = e('aNode');
      const b = node.bNode != null ? e('bNode') : 0;
      const ops: Record<string, () => Value> = {
        '+': () => each(a, b, (x, y) => x + y),
        '-': () => each(a, b, (x, y) => x - y),
        '*': () => (isMatrix(a) && Array.isArray(b) ? timesColumn(a, b) : each(a, b, (x, y) => x * y)),
        '/': () => each(a, b, (x, y) => x / y),
        '%': () => each(a, b, (x, y) => x % y),
        '>': () => a > b,
        '<': () => a < b,
        '==': () => a === b,
        '>=': () => a >= b,
        '<=': () => a <= b,
        '||': () => Boolean(a) || Boolean(b),
        '&&': () => Boolean(a) && Boolean(b),
        '!': () => !a,
      };
      if (ops[node.op] === undefined) throw new Error(`operator ${node.op}`);
      out = r(ops[node.op]!());
      break;
    }
    case 'MathNode': {
      const a = e('aNode');
      const b = node.bNode != null ? e('bNode') : 0;
      const one = (f: (x: number) => number) => (): Value => each(a, 0, (x) => f(x));
      const vectors = (): [number[], number[]] => [a as number[], b as number[]];
      const m: Record<string, () => Value> = {
        negate: one((x) => -x),
        sin: one(Math.sin),
        cos: one(Math.cos),
        sqrt: one(Math.sqrt),
        inversesqrt: one((x) => 1 / Math.sqrt(x)),
        log: one(Math.log),
        log2: one(Math.log2),
        exp2: one((x) => 2 ** x),
        exp: one(Math.exp),
        floor: one(Math.floor),
        ceil: one(Math.ceil),
        abs: one(Math.abs),
        min: () => each(a, b, Math.min),
        max: () => each(a, b, Math.max),
        oneMinus: () => each(a, 0, (x) => 1 - x),
        // (Halves go to the even number, as on the GPU.)
        round: () => each(a, 0, (x) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x))),
        pow: () => each(a, b, Math.pow),
        clamp: () => each(each(a, b, Math.max), e('cNode'), Math.min),
        mix: () => each(a, each(each(b, a, (x, y) => x - y), e('cNode'), (x, y) => x * y), (x, y) => x + y),
        smoothstep: () => {
          const t = each(each(e('cNode'), a, (x, y) => x - y), each(b, a, (x, y) => x - y), (x, y) => Math.min(Math.max(x / y, 0), 1));
          return each(t, 0, (x) => x * x * (3 - 2 * x));
        },
        step: () => each(a, b, (edge, x) => (x < edge ? 0 : 1)),
        dot: () => dot(...vectors()),
        length: () => Math.hypot(...(a as number[])),
        normalize: () => {
          const long = Math.hypot(...(a as number[]));
          return (a as number[]).map((x) => x / long);
        },
        cross: () => {
          const [u, v] = vectors();
          return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        },
      };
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

/**
 * Evaluates a TSL expression on the CPU, node by node, the way the GPU runs its WGSL: constants, uniforms, operators,
 * maths and selects, of numbers and of vectors. `round` each result (Math.fround: the GPU's 32 bits; identity:
 * doubles). Anything else is refused, so the test cannot pass over a node it does not know.
 */
export function evaluate(node: N, round: (v: number) => number, memo = new Map<unknown, Value>()): number | boolean {
  return run(node, round, memo) as number | boolean;
}

/** The numbers of a vector expression ({@link evaluate}). */
export function evaluateVector(node: N, round: (v: number) => number = (v) => v): number[] {
  return run(node, round, new Map()) as number[];
}
