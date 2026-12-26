/** Matching states: what they take and refuse, their stored form, which clips they count, and their graph. */
import { describe, expect, it } from 'vitest';

import { animatorAssetIds, animatorMatches, animatorsForRuntime, canonicalAnimatorController, MATCH_BLEND, MATCH_USE_LABELS, MATCH_USES, MAX_MATCH_CLIPS, validateAnimatorController, type AnimatorController, type AnimatorMatchMotion } from './animator';
import { animatorGraphOf, applyAnimatorGraph } from './animator-graph';
import type { ModelErrorV2 } from './errors';
import { applyGraphOps, validateGraphData, type GraphOp } from './graph';
import { GRAPH_KINDS } from './graph-kinds';
import { PARKOUR_MOVES } from './controller-parkour';

const clip = (name: string, assetId = 'moves') => ({ assetId, clip: name, duration: 2 });
const set = (extra: Record<string, unknown> = {}): AnimatorMatchMotion => ({ kind: 'match', clips: [clip('Stand'), clip('Walk'), clip('Run', 'more-moves')], ...extra }) as AnimatorMatchMotion;
const mover = (motion: unknown = set(), extra: Record<string, unknown> = {}): AnimatorController =>
  ({
    controllerId: 'mover',
    name: 'Mover',
    parameters: [{ name: 'grounded', type: 'bool', default: true }],
    states: [
      { id: 'ground', name: 'On the ground', motion, speed: 1, loop: true },
      { id: 'fall', name: 'Fall', motion: { kind: 'clip', clip: clip('Fall', 'hero') }, speed: 1, loop: true },
    ],
    transitions: [
      { from: 'ground', to: 'fall', conditions: [{ parameter: 'grounded', op: 'false' }], duration: 0.1 },
      { from: 'fall', to: 'ground', conditions: [{ parameter: 'grounded', op: 'true' }], duration: 0.1 },
    ],
    entry: 'ground',
    events: [],
    ...extra,
  }) as AnimatorController;
const problems = (c: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateAnimatorController(c, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};

describe('a matching state', () => {
  it('needs only its clips; its bones, fade and feet may be set', () => {
    expect(problems(mover())).toEqual([]);
    const whole = set({ root: 'root', feet: ['foot_L', 'foot_R'], blend: 0.3, plantFeet: false });
    expect(problems(mover(whole))).toEqual([]);
    // Its stored form and what the game gets keep every field.
    expect(canonicalAnimatorController(mover(whole)).states[0]!.motion).toEqual(whole);
    expect(canonicalAnimatorController(mover()).states[0]!.motion).toEqual(set());
    expect(animatorsForRuntime([mover(whole)])[0]!.states[0]!.motion).toEqual(whole);
  });

  it('refuses no clips, a clip twice, bones without names and fades out of range', () => {
    const wrong = (extra: Record<string, unknown>): string[] => problems(mover(set(extra)));
    expect(wrong({ clips: [] })).toEqual(['field_value /states/0/motion/clips']);
    expect(wrong({ clips: Array.from({ length: MAX_MATCH_CLIPS + 1 }, (_, i) => clip(`c${i}`)) })).toEqual(['field_value /states/0/motion/clips']);
    expect(wrong({ clips: [clip('Walk'), clip('Walk')] })).toEqual(['field_value /states/0/motion/clips/1']);
    expect(wrong({ clips: [clip('Walk'), clip('Walk', 'more-moves')] })).toEqual([]);
    expect(wrong({ clips: [{ ...clip('Walk'), duration: 0 }] })).toEqual(['field_value /states/0/motion/clips/0/duration']);
    expect(wrong({ root: '' })).toEqual(['field_value /states/0/motion/root']);
    for (const feet of [['foot_L'], ['foot_L', 'foot_L'], ['foot_L', 3], 'foot_L']) expect(wrong({ feet })).toEqual(['field_value /states/0/motion/feet']);
    expect(wrong({ blend: MATCH_BLEND.max + 0.1 })).toEqual(['field_value /states/0/motion/blend']);
    expect(wrong({ plantFeet: 1 })).toEqual(['field_type /states/0/motion/plantFeet']);
    expect(wrong({ parameter: 'speed' })).toEqual(['field_unexpected /states/0/motion/parameter']);
  });

  it('says of a clip what it is for, when that is not going about on foot', () => {
    const used = set({ clips: [clip('Walk'), ...MATCH_USES.map((use) => ({ ...clip(`For ${use}`), use }))] });
    expect(problems(mover(used))).toEqual([]);
    expect(canonicalAnimatorController(mover(used)).states[0]!.motion).toEqual(used);
    expect(animatorsForRuntime([mover(used)])[0]!.states[0]!.motion).toEqual(used);
    expect(problems(mover(set({ clips: [clip('Walk'), { ...clip('Jump'), use: 'dance' }] })))).toEqual(['field_value /states/0/motion/clips/1/use']);
    // Whatever a controller does with its hands has clips of its own, and a name in the editor.
    for (const move of PARKOUR_MOVES) expect(MATCH_USES).toContain(move);
    expect(Object.keys(MATCH_USE_LABELS)).toEqual([...MATCH_USES]);
    // Only a matching set asks for it.
    expect(problems(mover({ kind: 'clip', clip: { ...clip('Walk'), use: 'vault' } }))).toEqual(['field_unexpected /states/0/motion/clip/use']);
  });

  it('is for the base layer of a model', () => {
    const layer = { name: 'Arms', mask: ['spine'], weight: 1, states: [{ id: 'arms', name: 'Arms', motion: set(), speed: 1, loop: true }], transitions: [], entry: 'arms' };
    const errors: ModelErrorV2[] = [];
    validateAnimatorController(mover(undefined, { layers: [layer] }), '', errors);
    expect(errors.map((e) => `${e.path}: ${e.message}`)).toEqual(['/layers/0/states/0/motion/kind: motion kind is clip or blend1d or empty (a matching state moves the whole body: it is for the base layer)']);
  });

  it('counts as its clips do: the assets it needs, and a rig in the game', () => {
    expect(animatorAssetIds(mover())).toEqual(['hero', 'more-moves', 'moves']);
    expect(animatorMatches(mover())).toBe(true);
    expect(animatorMatches(mover({ kind: 'clip', clip: clip('Walk') }))).toBe(false);
  });
});

describe('its node', () => {
  const layer = { controllerId: 'mover', layer: 0 };
  const edit = (c: AnimatorController, ops: GraphOp[]): ReturnType<typeof applyAnimatorGraph> => {
    const view = animatorGraphOf(c, layer)!;
    const applied = applyGraphOps(view.graph, ops);
    if (!applied.ok) throw new Error(applied.error.message);
    const errors: ModelErrorV2[] = [];
    validateGraphData(GRAPH_KINDS[view.kindId]!, applied.graph, '', errors);
    return errors.length > 0 ? { ok: false, message: errors[0]!.message } : applyAnimatorGraph(c, layer, applied.graph);
  };
  const done = (r: ReturnType<typeof applyAnimatorGraph>): AnimatorController => {
    if (!r.ok) throw new Error(r.message);
    return r.controller;
  };

  it('shows its name and speed, and an edit of it keeps the clips and the bones', () => {
    const whole = set({ root: 'root', feet: ['foot_L', 'foot_R'], blend: 0.3, plantFeet: false });
    const c = canonicalAnimatorController(mover(whole));
    const node = animatorGraphOf(c, layer)!.graph.nodes.find((n) => n.id === 'ground')!;
    expect(node).toMatchObject({ type: 'match', data: { name: 'On the ground' } });
    const next = done(edit(c, [{ op: 'setNodeData', id: 'ground', data: { name: 'Moving', speed: 1.2 } }]));
    expect(next.states[0]).toMatchObject({ name: 'Moving', speed: 1.2, loop: true, motion: whole });
  });

  it('added to a graph, starts with the first clip there is', () => {
    const next = done(edit(canonicalAnimatorController(mover({ kind: 'clip', clip: clip('Walk') })), [{ op: 'addNodes', nodes: [{ id: 'moving', type: 'match', position: [0, 0] }] }]));
    expect(next.states.find((s) => s.id === 'moving')).toMatchObject({ name: 'Motion matching', motion: { kind: 'match', clips: [clip('Walk')] } });
  });
});
