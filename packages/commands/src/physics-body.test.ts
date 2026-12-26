/**
 * The `physicsBody` component through the commands: `setComponent` stores it
 * canonical (field by field, in the field order, whatever order it was sent
 * in), refuses bad values, an object without a collider and one that a mover
 * drives, keeps the collider it stands on, and undo/redo restore it; the
 * controller's weight and push strength are set the same way.
 */
import { describe, expect, it } from 'vitest';
import type { SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { state: State; result: Record<string, unknown> } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x61200 + counter).toString(16).padStart(32, '0')}`, args });
  return { state: ((out as { state?: State }).state ?? state) as State, result: out.result as unknown as Record<string, unknown> };
}
function ok(state: State, op: string, args: Record<string, unknown>): State {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(true);
  return r.state;
}
function refused(state: State, op: string, args: Record<string, unknown>): string {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(false);
  return (r.result['error'] as { code: string }).code;
}
const comp = (s: State, id: string, name: string): unknown => (s.scene.entities.find((e) => e.id === id)?.components as Record<string, unknown> | undefined)?.[name];
const set = (component: string, value: unknown): Record<string, unknown> => ({ entityId: 'box-0001', component, value });

describe('physicsBody (setComponent)', () => {
  it('stores it canonical, refuses what is no body, undoes and redoes', () => {
    let s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    // Nothing to fall with yet.
    expect(refused(s, 'setComponent', set('physicsBody', {}))).toBe('component_missing');
    s = ok(s, 'setComponent', set('collider', { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }));
    s = ok(s, 'setComponent', set('physicsBody', {}));
    expect(JSON.stringify(comp(s, 'box-0001', 'physicsBody'))).toBe('{}');
    s = ok(s, 'setComponent', set('physicsBody', { turn: 'upright', bounce: 0.4, mass: 12 }));
    expect(JSON.stringify(comp(s, 'box-0001', 'physicsBody'))).toBe('{"mass":12,"bounce":0.4,"turn":"upright"}');
    for (const value of [{ mass: 0 }, { bounce: 2 }, { turn: 'sideways' }, { startAsleep: 1 }, { weight: 3 }]) {
      expect(['field_value', 'field_type', 'field_unexpected']).toContain(refused(s, 'setComponent', set('physicsBody', value)));
    }
    // It cannot be moved by waypoints too, and it does not outlive its collider.
    expect(refused(s, 'setComponent', set('mover', { waypoints: [[1, 0, 0]], speed: 1, mode: 'loop' }))).toBe('component_conflict');
    expect(refused(s, 'setComponent', set('collider', null))).toBe('component_missing');
    const undone = ok(s, 'undo', {});
    expect(comp(undone, 'box-0001', 'physicsBody')).toEqual({});
    const redone = ok(undone, 'redo', {});
    expect(comp(redone, 'box-0001', 'physicsBody')).toEqual({ mass: 12, bounce: 0.4, turn: 'upright' });
    const gone = ok(ok(redone, 'setComponent', set('physicsBody', null)), 'setComponent', set('collider', null));
    expect(comp(gone, 'box-0001', 'physicsBody')).toBeUndefined();
  });

  it('a controller takes what its character weighs and how hard it pushes', () => {
    const s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    const of = (value: unknown): Record<string, unknown> => ({ entityId: 'group-0000', component: 'controller', value });
    const heavy = ok(s, 'setComponent', of({ pushStrength: 250, weight: 140 }));
    expect(JSON.stringify(comp(heavy, 'group-0000', 'controller'))).toBe('{"weight":140,"pushStrength":250}');
    expect(refused(s, 'setComponent', of({ weight: 0 }))).toBe('field_value');
  });
});
