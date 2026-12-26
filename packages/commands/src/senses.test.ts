/**
 * The `senses` component through the commands: `setComponent` stores it
 * canonical, refuses bad values, and undo/redo restore it.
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
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x72400 + counter).toString(16).padStart(32, '0')}`, args });
  const result = out.result as unknown as { ok: boolean; error?: { code: string } };
  return { state: ((out as { state?: State }).state ?? state) as State, ok: result.ok, code: result.error?.code ?? '' };
}
const ok = (state: State, op: string, args: Record<string, unknown>): State => {
  const r = run(state, op, args);
  expect(r.ok, r.code).toBe(true);
  return r.state;
};
const set = (value: unknown): Record<string, unknown> => ({ entityId: 'box-0001', component: 'senses', value });
const sensesOf = (s: State): unknown => (s.scene.entities.find((e) => e.id === 'box-0001')!.components as Record<string, unknown>)['senses'];

describe('senses (setComponent)', () => {
  it('stores them canonical, refuses what are none, undoes and redoes', () => {
    let s = ok(createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State, 'setComponent', set({}));
    expect(sensesOf(s)).toEqual({});
    s = ok(s, 'setComponent', set({ tags: ['people'], angle: 90, sight: 12 }));
    expect(JSON.stringify(sensesOf(s))).toBe('{"sight":12,"angle":90,"tags":["people"]}');
    for (const value of [{ sight: -1 }, { hearing: 'well' }, { players: 1 }, { tags: ['two words'] }, { smell: 1 }]) expect(['field_value', 'field_type', 'field_unexpected']).toContain(run(s, 'setComponent', set(value)).code);
    const undone = ok(s, 'undo', {});
    expect(sensesOf(undone)).toEqual({});
    expect(sensesOf(ok(undone, 'redo', {}))).toEqual({ sight: 12, angle: 90, tags: ['people'] });
    expect(sensesOf(ok(undone, 'setComponent', set(null)))).toBeUndefined();
  });
});
