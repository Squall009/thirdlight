/** Controllers that play a sprite's animations: what they refuse, their stored form, their graph, and which objects may have one. */
import { describe, expect, it } from 'vitest';

import { animatorFamily, animatorsForRuntime, canonicalAnimatorController, validateAnimatorController, type AnimatorController } from './animator';
import { animatorGraphOf, applyAnimatorGraph } from './animator-graph';
import type { ModelErrorV2, ModelErrorV3 } from './errors';
import { applyGraphOps, validateGraphData, type GraphOp } from './graph';
import { GRAPH_KINDS } from './graph-kinds';
import { validateSceneV4 } from './scene-v3';

type State = AnimatorController['states'][number];
const plays = (id: string, animation: string, extra: Partial<State> = {}): State => ({ id, name: id, motion: { kind: 'sprite', animation }, speed: 1, loop: true, ...extra });
const hero = (extra: Record<string, unknown> = {}): AnimatorController =>
  ({
    controllerId: 'hero',
    name: 'Hero',
    parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'hit', type: 'trigger' }],
    states: [plays('idle', 'Idle'), plays('walk', 'Walk', { speedParameter: 'speed' }), plays('attack', 'Attack', { loop: false })],
    transitions: [
      { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.1 }], duration: 0 },
      { from: '*', to: 'attack', conditions: [{ parameter: 'hit', op: 'trigger' }], duration: 0 },
      { from: 'attack', to: 'idle', conditions: [], duration: 0, exitTime: 1 },
    ],
    entry: 'idle',
    events: [],
    ...extra,
  }) as AnimatorController;
const clip: State['motion'] = { kind: 'clip', clip: { assetId: 'rig', clip: 'run', duration: 1 } };
const problems = (c: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateAnimatorController(c, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};

describe('a controller of sprite animations', () => {
  it('has states, parameters, transitions with exit times and speeds, like a model\'s', () => {
    expect(problems(hero())).toEqual([]);
    expect(animatorFamily(hero())).toBe('sprite');
    expect(animatorFamily(hero({ states: [{ ...plays('idle', ''), motion: clip }] }))).toBe('model');
    // Its stored form and what the game gets keep the animations' names.
    expect(canonicalAnimatorController(hero()).states.map((s) => s.motion)).toEqual([{ kind: 'sprite', animation: 'Idle' }, { kind: 'sprite', animation: 'Walk' }, { kind: 'sprite', animation: 'Attack' }]);
    expect(animatorsForRuntime([hero({ layout: { entry: [0, 0] } })])).toEqual([canonicalAnimatorController(hero())]);
  });

  it('plays nothing but a sprite\'s animations, and a model\'s plays none of them', () => {
    expect(problems(hero({ states: [plays('idle', 'Idle'), { ...plays('walk', ''), motion: clip }, plays('attack', 'Attack')] }))).toEqual(['field_value /states/1/motion/kind']);
    expect(problems(hero({ states: [plays('idle', 'Idle'), { ...plays('walk', ''), motion: { kind: 'empty' } }, plays('attack', 'Attack')] }))).toEqual(['field_value /states/1/motion/kind']);
    expect(problems(hero({ states: [{ ...plays('idle', ''), motion: clip }, plays('walk', 'Walk'), { ...plays('attack', ''), motion: clip }] }))).toEqual(['field_value /states/1/motion/kind']);
    expect(problems(hero({ states: [plays('idle', ''), plays('walk', 'Walk'), { ...plays('attack', 'Attack'), motion: { kind: 'sprite', animation: 'Attack', sheet: 'hero' } }] }))).toEqual(['field_value /states/0/motion/animation', 'field_unexpected /states/2/motion/sheet']);
  });

  it('mixes no pictures: no crossfade, layer, morph target or clip event', () => {
    const [toWalk, ...others] = hero().transitions;
    expect(problems(hero({ transitions: [{ ...toWalk, duration: 0.1 }, ...others] }))).toEqual(['field_value /transitions/0/duration']);
    expect(problems(hero({ transitions: [{ ...toWalk, interruption: 'source' }, ...others] }))).toEqual(['field_unexpected /transitions/0/interruption']);
    const layer = { name: 'Arms', mask: [], weight: 1, states: [{ ...plays('wave', 'Wave') }], transitions: [], entry: 'wave' };
    expect(problems(hero({ layers: [layer] }))).toEqual(['field_unexpected /layers']);
    expect(problems(hero({ morphs: [{ target: 'smile', parameter: 'speed' }] }))).toEqual(['field_unexpected /morphs']);
    expect(problems(hero({ events: [{ assetId: 'rig', clip: 'Walk', time: 0, name: 'step' }] }))).toEqual(['field_unexpected /events']);
    // A layer of a model's controller cannot play them either.
    expect(problems(hero({ states: [{ ...plays('idle', ''), motion: clip }], transitions: [], layers: [layer] }))).toEqual(['field_value /layers/0/states/0/motion/kind']);
  });
});

describe('its graph', () => {
  const target = { controllerId: 'hero', layer: 0 };
  const edited = (c: AnimatorController, ops: GraphOp[]): ReturnType<typeof applyAnimatorGraph> => {
    const { graph, kindId } = animatorGraphOf(c, target)!;
    const applied = applyGraphOps(graph, ops);
    if (!applied.ok) throw new Error(applied.error.message);
    const errors: ModelErrorV2[] = [];
    validateGraphData(GRAPH_KINDS[kindId]!, applied.graph, '', errors);
    return errors.length > 0 ? { ok: false, message: errors[0]!.message } : applyAnimatorGraph(c, target, applied.graph);
  };

  it('is of its own kind, with one node a state, and is written back as it was read', () => {
    const { graph, kindId } = animatorGraphOf(hero(), target)!;
    expect(kindId).toBe('animator-sprite');
    expect(graph.nodes.map((n) => `${n.id}:${n.type}`).sort()).toEqual(['ANY:any', 'ENTRY:entry', 'attack:sprite', 'idle:sprite', 'walk:sprite']);
    expect(graph.nodes.find((n) => n.id === 'walk')!.data).toEqual({ name: 'walk', speedParameter: 'speed', animation: 'Walk' });
    const r = edited(hero(), []);
    if (!r.ok) throw new Error(r.message);
    expect(r.controller.states.map((s) => [s.id, s.motion, s.loop, s.speedParameter])).toEqual(hero().states.map((s) => [s.id, s.motion, s.loop, s.speedParameter]));
    expect(r.controller.transitions).toEqual(hero().transitions);
  });

  it('takes new states and wires: a new wire cuts at the end of the state it leaves', () => {
    const wire = Object.fromEntries([['id', 'E1'], ['from', { node: 'walk', port: 'out' }], ['to', { node: 'sit', port: 'in' }]]);
    const r = edited(hero(), [{ op: 'addNodes', nodes: [{ id: 'sit', type: 'sprite', position: [500, 0], data: { animation: 'Sit' } }, { id: 'rest', type: 'sprite', position: [500, 200] }] }, { op: 'connect', edges: [wire as never] }]);
    if (!r.ok) throw new Error(r.message);
    expect(r.controller.states.slice(3).map((s) => [s.name, s.motion])).toEqual([['Idle', { kind: 'sprite', animation: 'Idle' }], ['Sit', { kind: 'sprite', animation: 'Sit' }]]);
    expect(r.controller.transitions.at(-1)).toEqual({ from: 'walk', to: 'sit', conditions: [], duration: 0, exitTime: 1 });
    // A clip has no place in it.
    expect(edited(hero(), [{ op: 'addNodes', nodes: [{ id: 'run', type: 'state', position: [0, 0], data: { clip: 'run' } }] }])).toMatchObject({ ok: false });
  });
});

describe('the objects it plays on', () => {
  const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const problemsOf = (components: Record<string, unknown>): string[] => {
    const r = validateSceneV4({ schemaVersion: 4, sceneId: 'town', revision: 1, entities: [{ id: 'hero', components: { transform: T, ...components } }] });
    return r.ok ? [] : (r.errors as ModelErrorV3[]).map((e) => `${e.code} ${e.path}`);
  };

  it('are models and sprites; a look-at turns a model\'s bones only', () => {
    const sprite = { sheet: 'hero' };
    const lookAt = { head: { bone: 'Head', yaw: 60, pitch: 30 } };
    expect(problemsOf({ sprite, animator: { controller: 'hero', parameters: { speed: 1 }, randomStart: true } })).toEqual([]);
    expect(problemsOf({ animator: { controller: 'hero' } })).toEqual(['component_missing /entities/0/components/animator']);
    expect(problemsOf({ sprite, animator: { controller: 'hero', lookAt } })).toEqual(['component_conflict /entities/0/components/animator/lookAt']);
  });
});
