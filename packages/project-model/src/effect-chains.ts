/**
 * An effect system's graph written as its four chains, for code that makes
 * effects (the fluids' effects, a content pack's builder): the blocks of a
 * chain in order, each wired after the one before it, laid out in columns as
 * the editor shows a new system.
 */
import type { GraphData, GraphValue } from './graph';

export interface EffectBlock {
  readonly type: string;
  readonly data?: Record<string, GraphValue>;
}

export type EffectChains = Partial<Record<(typeof CONTEXTS)[number], readonly EffectBlock[]>>;

const CONTEXTS = ['spawn', 'initialize', 'update', 'output'] as const;

export function effectGraphOfChains(chains: EffectChains): GraphData {
  const g: GraphData = { nodes: [], edges: [] };
  CONTEXTS.forEach((context, col) => {
    g.nodes.push({ id: context, type: context, position: [col * 320, 0] });
    let prev: string = context;
    (chains[context] ?? []).forEach((b, row) => {
      const id = `${context}-${row}`;
      g.nodes.push({ id, type: b.type, position: [col * 320, (row + 1) * 140], ...(b.data !== undefined ? { data: b.data } : {}) });
      g.edges.push({ id: `e${g.edges.length}`, from: { node: prev, port: 'then' }, to: { node: id, port: 'in' } });
      prev = id;
    });
  });
  return g;
}
