/**
 * Test support: a TSL expression evaluated on the CPU node by node, the way
 * the GPU runs the WGSL three makes of it (no WebGPU device runs in Node).
 * The fluid shader's waves and the ripple field's step are checked with it
 * against their CPU answers.
 */
import type { N } from '../../packages/three-adapter/src/effects-tsl';

/**
 * Evaluates a TSL expression on the CPU, node by node, the way the GPU runs its WGSL: the node kinds the wave sum is
 * made of (constants, uniforms, operators, maths, selects). `round` each result (Math.fround: the GPU's 32 bits;
 * identity: doubles). Anything else is refused, so the test cannot pass over a node it does not know.
 */
export function evaluate(node: N, round: (v: number) => number, memo = new Map<unknown, number | boolean>()): number | boolean {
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
      const ops: Record<string, () => number | boolean> = { '+': () => r(a + b), '-': () => r(a - b), '*': () => r(a * b), '/': () => r(a / b), '>': () => a > b, '<': () => a < b, '==': () => a === b, '>=': () => a >= b, '<=': () => a <= b, '||': () => Boolean(a) || Boolean(b) };
      if (ops[node.op] === undefined) throw new Error(`operator ${node.op}`);
      out = ops[node.op]!();
      break;
    }
    case 'MathNode': {
      const a = e('aNode');
      const b = node.bNode != null ? e('bNode') : 0;
      const m: Record<string, () => number> = { negate: () => -a, sin: () => Math.sin(a), cos: () => Math.cos(a), sqrt: () => Math.sqrt(a), floor: () => Math.floor(a), min: () => Math.min(a, b), max: () => Math.max(a, b), pow: () => Math.pow(a, b), abs: () => Math.abs(a), ceil: () => Math.ceil(a), clamp: () => Math.min(Math.max(a, b), e('cNode')) };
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
