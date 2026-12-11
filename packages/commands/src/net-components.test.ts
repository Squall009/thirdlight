/**
 * The networked-object components through the commands: `setComponent` stores
 * a `netObject` and a `netTransform` canonical (field by field, in the field
 * order, whatever order they were sent in), refuses bad values, refuses a
 * networked transform on an object with no network identity, and undo/redo
 * restore them; removing them goes back to the object as it was.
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
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x54900 + counter).toString(16).padStart(32, '0')}`, args });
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

describe('netObject and netTransform (setComponent)', () => {
  it('stores them canonical, refuses bad values and a transform with no identity, undoes and redoes', () => {
    let s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    // No identity yet: a networked transform is refused.
    expect(refused(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { ground: true } })).toBe('component_missing');
    s = ok(s, 'setComponent', { entityId: 'box-0001', component: 'netObject', value: { netId: 42, space: 'game' } });
    expect(JSON.stringify(comp(s, 'box-0001', 'netObject'))).toBe('{"space":"game","netId":42}');
    s = ok(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { ground: false, snap: 3, delay: 0.15 } });
    expect(JSON.stringify(comp(s, 'box-0001', 'netTransform'))).toBe('{"delay":0.15,"snap":3,"ground":false}');
    for (const value of [{ space: 'Game', netId: 1 }, { space: 'game', netId: -1 }, { space: 'game', netId: 1.5 }, { space: 'game', netId: 2 ** 32 }, { space: 'game' }, { space: 'game', netId: 1, extra: 1 }]) {
      expect(['field_value', 'field_missing', 'field_unexpected']).toContain(refused(s, 'setComponent', { entityId: 'group-0001', component: 'netObject', value }));
    }
    expect(refused(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { delay: 5 } })).toBe('field_value');
    // The animator's parameter names, prediction and its correction, stored in field order; "" names no parameter.
    const fed = ok(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { correctTime: 0.3, predict: true, movingParam: '', speedParam: 'walkSpeed', correctDistance: 1.5, delay: 0.15 } });
    expect(JSON.stringify(comp(fed, 'box-0001', 'netTransform'))).toBe('{"delay":0.15,"snap":3,"ground":false,"speedParam":"walkSpeed","movingParam":"","predict":true,"correctDistance":1.5,"correctTime":0.3}');
    expect(refused(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { speedParam: '9lives' } })).toBe('field_value');
    expect(refused(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { correctTime: 3 } })).toBe('field_value');
    expect(refused(s, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: { ground: 1 } })).toBe('field_type');
    const undone = ok(s, 'undo', {});
    expect(comp(undone, 'box-0001', 'netTransform')).toBeUndefined();
    expect(comp(undone, 'box-0001', 'netObject')).toEqual({ space: 'game', netId: 42 });
    const redone = ok(undone, 'redo', {});
    expect(comp(redone, 'box-0001', 'netTransform')).toEqual({ delay: 0.15, snap: 3, ground: false });
    const gone = ok(ok(redone, 'setComponent', { entityId: 'box-0001', component: 'netTransform', value: null }), 'setComponent', { entityId: 'box-0001', component: 'netObject', value: null });
    expect(comp(gone, 'box-0001', 'netObject')).toBeUndefined();
  });
});
