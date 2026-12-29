/**
 * What the wired inputs of an effect's blocks come to when nothing but the
 * play's parameters is in them: one value for all its particles, worked out
 * once here instead of by each of them. As the graphics card would, to the
 * last digit: every step in 32-bit floats.
 */
import type { CompiledNode, SystemProgram, WireSource } from '@thirdlight/effects';

import { hexLinear } from './effects-tsl';

type Values = readonly number[];

const WIDTH: Record<string, number> = { float: 1, vec3: 3, color: 4 };
const f32 = (v: Values): number[] => v.map(Math.fround);

/** A parameter of the play, as many numbers as its type has (null: there is none of that name). */
export type PlayParameter = (key: string) => Values | null;

function splat(d: unknown, type: string): number[] {
  const w = WIDTH[type] ?? 1;
  if (Array.isArray(d)) {
    const v = d as number[];
    return f32(w === 4 ? [v[0]!, v[1]!, v[2]!, v[3] ?? 1] : w === 3 ? v.slice(0, 3) : [v[0] ?? 0]);
  }
  const n = typeof d === 'number' ? d : 0;
  return f32(w === 1 ? [n] : w === 3 ? [n, n, n] : [n, n, n, 1]);
}

function convert(v: Values, from: string, to: string): Values {
  if (from === to) return v;
  if (from === 'float') return to === 'color' ? [v[0]!, v[0]!, v[0]!, 1] : [v[0]!, v[0]!, v[0]!];
  if (from === 'vec3' && to === 'color') return [...v, 1];
  if (from === 'color' && to === 'vec3') return v.slice(0, 3);
  return v;
}

/** What `wire` carries for a play with these parameters, by its port's type (null: it is not the same for all particles at all times). */
function wired(sys: SystemProgram, wire: WireSource, parameter: PlayParameter): Values | null {
  const v = output(sys, wire.nodeId, wire.portId, parameter);
  return v === null ? null : convert(v, wire.fromType, wire.toType);
}

function output(sys: SystemProgram, nodeId: string, portId: string, parameter: PlayParameter): Values | null {
  const n = sys.nodes.get(nodeId);
  if (n === undefined) return [0];
  const type = n.ports.outputs.find((p) => p.id === portId)?.type ?? 'float';
  const input = (id: string): Values | null => {
    const port = n.ports.inputs.find((p) => p.id === id);
    const w = n.wired[id];
    return w !== undefined ? wired(sys, w, parameter) : splat(port?.default, port?.type ?? 'float');
  };
  const each = (op: (a: number, b: number) => number): Values | null => {
    const [a, b] = [input('a'), input('b')];
    if (a === null || b === null) return null;
    // (One number goes with each of the other's.)
    const wide = a.length > b.length ? a : b;
    return f32(wide.map((_, i) => op(a.length === 1 ? a[0]! : a[i]!, b.length === 1 ? b[0]! : b[i]!)));
  };
  const f = n.fields;
  switch (n.type) {
    case 'value.float':
      return f32([Number(f['value'])]);
    case 'value.vec3':
      return f32((f['value'] as number[]).slice(0, 3));
    case 'value.color':
      return f32(hexLinear(String(f['color']), Number(f['alpha'])));
    case 'value.parameter':
      return parameter(String(f['key'])) ?? splat(0, type);
    case 'math.add':
      return each((a, b) => a + b);
    case 'math.subtract':
      return each((a, b) => a - b);
    case 'math.multiply':
      return each((a, b) => a * b);
    case 'math.min':
      return each(Math.min);
    case 'math.max':
      return each(Math.max);
    case 'math.combine': {
      const parts = [input('x'), input('y'), input('z')];
      return parts.some((p) => p === null) ? null : parts.map((p) => p![0]!);
    }
    case 'math.split': {
      const v = input('in');
      return v === null ? null : [v[portId === 'x' ? 0 : portId === 'y' ? 1 : 2]!];
    }
    // (Whatever differs from particle to particle or with time, and what the graphics card works out its own way.)
    default:
      return null;
  }
}

/** Number `key` of a block for a play, as the shaders' `num`, `vecOf` and `colOf` have it (null: {@link wired}). */
export function blockNumber(sys: SystemProgram, b: CompiledNode, key: string, parameter: PlayParameter): number | null {
  const w = b.wired[key];
  return w === undefined ? Number(b.fields[key]) : (wired(sys, w, parameter)?.[0] ?? null);
}

export function blockVector(sys: SystemProgram, b: CompiledNode, key: string, parameter: PlayParameter): Values | null {
  const w = b.wired[key];
  if (w === undefined) return (b.fields[key] as number[]).slice(0, 3);
  const v = wired(sys, w, parameter);
  return v === null ? null : w.toType === 'float' ? [v[0]!, v[0]!, v[0]!] : v.slice(0, 3);
}

export function blockColor(sys: SystemProgram, b: CompiledNode, key: string, parameter: PlayParameter): Values | null {
  const w = b.wired[key];
  if (w === undefined) return hexLinear(String(b.fields[key]), b.fields['alpha'] !== undefined ? Number(b.fields['alpha']) : 1);
  const v = wired(sys, w, parameter);
  return v === null ? null : w.toType === 'color' ? v : w.toType === 'vec3' ? [...v, 1] : [v[0]!, v[0]!, v[0]!, 1];
}
