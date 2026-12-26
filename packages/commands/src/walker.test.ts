/**
 * The `walker` component through the commands: `setComponent` stores it
 * canonical, refuses bad values and an object something else moves step by
 * step, and undo/redo restore it.
 */
import { describe, expect, it } from 'vitest';
import type { SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { state: State; ok: boolean; code: string } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x71400 + counter).toString(16).padStart(32, '0')}`, args });
  const result = out.result as unknown as { ok: boolean; error?: { code: string } };
  return { state: ((out as { state?: State }).state ?? state) as State, ok: result.ok, code: result.error?.code ?? '' };
}
const ok = (state: State, op: string, args: Record<string, unknown>): State => {
  const r = run(state, op, args);
  expect(r.ok, r.code).toBe(true);
  return r.state;
};
const set = (component: string, value: unknown): Record<string, unknown> => ({ entityId: 'box-0001', component, value });
const walkerOf = (s: State): unknown => (s.scene.entities.find((e) => e.id === 'box-0001')!.components as Record<string, unknown>)['walker'];
const fresh = (): State => createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;

describe('walker (setComponent)', () => {
  it('stores it canonical, refuses what is none, undoes and redoes', () => {
    let s = ok(fresh(), 'setComponent', set('walker', {}));
    expect(walkerOf(s)).toEqual({});
    s = ok(s, 'setComponent', set('walker', { avoids: false, turnSpeed: 90, speed: 3.6 }));
    expect(JSON.stringify(walkerOf(s))).toBe('{"speed":3.6,"turnSpeed":90,"avoids":false}');
    for (const value of [{ speed: 0 }, { acceleration: 'quick' }, { avoids: 1 }, { radius: 0.3 }]) expect(['field_value', 'field_type', 'field_unexpected']).toContain(run(s, 'setComponent', set('walker', value)).code);
    const undone = ok(s, 'undo', {});
    expect(walkerOf(undone)).toEqual({});
    expect(walkerOf(ok(undone, 'redo', {}))).toEqual({ speed: 3.6, turnSpeed: 90, avoids: false });
    expect(walkerOf(ok(undone, 'setComponent', set('walker', null)))).toBeUndefined();
  });

  it('goes with a body and a patrol, not with a mover or a loose object', () => {
    let s = ok(fresh(), 'setComponent', set('characterBody', {}));
    s = ok(s, 'setComponent', set('walker', {}));
    s = ok(s, 'setComponent', set('patrol', { mode: 'waypoints', waypoints: [[2, 0, 0]], speed: 1 }));
    expect(walkerOf(s)).toEqual({});
    expect(run(ok(fresh(), 'setComponent', set('walker', {})), 'setComponent', set('mover', { waypoints: [[1, 0, 0]], speed: 1, mode: 'loop' })).code).toBe('component_conflict');
    const loose = ok(ok(fresh(), 'setComponent', set('collider', { shape: { type: 'capsule', radius: 0.3, height: 1.8 } })), 'setComponent', set('physicsBody', {}));
    expect(run(loose, 'setComponent', set('walker', {})).code).toBe('component_conflict');
  });
});
