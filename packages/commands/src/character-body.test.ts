/**
 * The `characterBody` component through the commands: `setComponent` stores it
 * canonical (field by field, in the field order, whatever order it was sent
 * in), refuses bad values and an object that is a player or a loose object,
 * and undo/redo restore it.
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
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x61400 + counter).toString(16).padStart(32, '0')}`, args });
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
const set = (component: string, value: unknown, entityId = 'box-0001'): Record<string, unknown> => ({ entityId, component, value });

describe('characterBody (setComponent)', () => {
  it('stores it canonical, refuses what is no body, undoes and redoes', () => {
    let s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    s = ok(s, 'setComponent', set('characterBody', {}));
    expect(JSON.stringify(comp(s, 'box-0001', 'characterBody'))).toBe('{}');
    s = ok(s, 'setComponent', set('characterBody', { stepAside: 0.4, weight: 600, length: 2.3, capsule: { height: 1.5, radius: 0.35 } }));
    expect(JSON.stringify(comp(s, 'box-0001', 'characterBody'))).toBe('{"capsule":{"radius":0.35,"height":1.5},"length":2.3,"weight":600,"stepAside":0.4}');
    for (const value of [{ weight: 0 }, { capsule: { radius: 1, height: 1 } }, { givesWay: 1 }, { mass: 3 }]) {
      expect(['field_value', 'field_type', 'field_unexpected']).toContain(refused(s, 'setComponent', set('characterBody', value)));
    }
    const undone = ok(s, 'undo', {});
    expect(comp(undone, 'box-0001', 'characterBody')).toEqual({});
    const redone = ok(undone, 'redo', {});
    expect(comp(redone, 'box-0001', 'characterBody')).toMatchObject({ weight: 600, length: 2.3 });
    const gone = ok(redone, 'setComponent', set('characterBody', null));
    expect(comp(gone, 'box-0001', 'characterBody')).toBeUndefined();
  });

  it('goes on what walks or carries a collider, not on a player or a loose object', () => {
    let s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    s = ok(s, 'setComponent', set('characterBody', {}));
    s = ok(s, 'setComponent', set('collider', { shape: { type: 'capsule', radius: 0.3, height: 1.8 } }));
    expect(refused(s, 'setComponent', set('physicsBody', {}))).toBe('component_conflict');
    s = ok(s, 'setComponent', set('collider', null));
    s = ok(s, 'setComponent', set('patrol', { mode: 'waypoints', waypoints: [[2, 0, 0]], speed: 1 }));
    expect(comp(s, 'box-0001', 'characterBody')).toEqual({});
    const player = ok(s, 'setComponent', set('controller', {}, 'group-0000'));
    expect(refused(player, 'setComponent', set('characterBody', {}, 'group-0000'))).toBe('component_conflict');
  });
});
