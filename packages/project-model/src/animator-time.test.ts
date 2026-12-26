/** States whose time follows a parameter: which parameters and states may, their stored form, and their graph. */
import { describe, expect, it } from 'vitest';

import { animatorsForRuntime, canonicalAnimatorController, validateAnimatorController, type AnimatorController, type AnimatorMotion, type AnimatorState } from './animator';
import { animatorGraphOf, applyAnimatorGraph } from './animator-graph';
import type { ModelErrorV2 } from './errors';
import { applyGraphOps, validateGraphData, type GraphOp } from './graph';
import { GRAPH_KINDS } from './graph-kinds';

const clip = (name: string) => ({ assetId: 'hero', clip: name, duration: 2 });
const CLIP: AnimatorMotion = { kind: 'clip', clip: clip('Climb') };
const TREE: AnimatorMotion = { kind: 'blend1d', parameter: 'side', children: [{ threshold: -1, clip: clip('Left') }, { threshold: 1, clip: clip('Right') }] };
const climber = (motion: AnimatorMotion, timeParameter: string | null = 'done', extra: Partial<AnimatorState> = {}): AnimatorController => ({
  controllerId: 'climber',
  name: 'Climber',
  parameters: [{ name: 'done', type: 'float', default: 0 }, { name: 'side', type: 'float', default: 0 }, { name: 'move', type: 'int', default: 0 }],
  states: [{ id: 'climb', name: 'Climb', motion, speed: 1, ...(timeParameter !== null ? { timeParameter } : {}), loop: false, ...extra }],
  transitions: [],
  entry: 'climb',
  events: [],
});
const problems = (c: AnimatorController): string[] => {
  const errors: ModelErrorV2[] = [];
  validateAnimatorController(c, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};

describe('a state whose time follows a parameter', () => {
  it('plays a clip or a blend tree, by a float parameter, and is stored and given to the game with it', () => {
    for (const motion of [CLIP, TREE]) {
      expect(problems(climber(motion))).toEqual([]);
      expect(canonicalAnimatorController(climber(motion)).states[0]!.timeParameter).toBe('done');
      expect(animatorsForRuntime([climber(motion)])[0]!.states[0]!.timeParameter).toBe('done');
    }
    expect(canonicalAnimatorController(climber(CLIP, null)).states[0]).not.toHaveProperty('timeParameter');
    for (const name of ['nobody', 'move']) expect(problems(climber(CLIP, name))).toEqual(['reference_missing /states/0/timeParameter']);
  });

  it('is none that keeps its own time', () => {
    expect(problems(climber({ kind: 'match', clips: [clip('Walk')] }))).toEqual(['field_value /states/0/timeParameter']);
    const sprite = climber({ kind: 'sprite', animation: 'Walk' });
    expect(problems(sprite)).toEqual(['field_value /states/0/timeParameter']);
    const under: AnimatorController = { ...climber(CLIP), layers: [{ name: 'Arms', mask: [], weight: 1, states: [{ ...climber({ kind: 'empty' }).states[0]!, id: 'none' }], transitions: [], entry: 'none' }] };
    expect(problems(under)).toEqual(['field_value /layers/0/states/0/timeParameter']);
  });

  it('is set and taken off in the graph', () => {
    const target = { controllerId: 'climber', layer: 0 };
    const edited = (c: AnimatorController, ops: GraphOp[]): AnimatorController => {
      const view = animatorGraphOf(c, target)!;
      const applied = applyGraphOps(view.graph, ops);
      if (!applied.ok) throw new Error(applied.error.message);
      const errors: ModelErrorV2[] = [];
      validateGraphData(GRAPH_KINDS[view.kindId]!, applied.graph, '', errors);
      expect(errors).toEqual([]);
      const made = applyAnimatorGraph(c, target, applied.graph);
      if (!made.ok) throw new Error(made.message);
      return made.controller;
    };
    const node = (c: AnimatorController) => animatorGraphOf(c, target)!.graph.nodes.find((n) => n.id === 'climb')!;
    const timed = climber(TREE);
    expect(node(timed).data!['timeParameter']).toBe('done');
    const { timeParameter: _, ...data } = node(timed).data!;
    const free = edited(timed, [{ op: 'setNodeData', id: 'climb', data }]);
    expect(free.states[0]).not.toHaveProperty('timeParameter');
    expect(edited(free, [{ op: 'setNodeData', id: 'climb', data: { ...data, timeParameter: 'side' } }]).states[0]).toMatchObject({ motion: TREE, timeParameter: 'side' });
  });
});
