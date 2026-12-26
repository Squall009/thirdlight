/**
 * Online play through the commands: `setOnline` (the whole block; it needs a
 * game of several players; undo and redo; null: on one machine again), and
 * `sharing`, who decides an object, through `setComponent`.
 */
import { describe, expect, it } from 'vitest';
import type { OnlineConfig, SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState, MutationSuccess, SetOnlineChange } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { state: State; result: Record<string, unknown> } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x2d5f0 + counter).toString(16).padStart(32, '0')}`, args });
  return { state: ((out as { state?: State }).state ?? state) as State, result: out.result as unknown as Record<string, unknown> };
}
function ok(state: State, op: string, args: Record<string, unknown>): { state: State; result: MutationSuccess } {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(true);
  return { state: r.state, result: r.result as unknown as MutationSuccess };
}
function refused(state: State, op: string, args: Record<string, unknown>): { code: string; path?: string } {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(false);
  return r.result['error'] as { code: string; path?: string };
}
const onlineOf = (s: State): OnlineConfig | undefined => (s.content as { online?: OnlineConfig }).online;
const several = (): State => ok(createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State, 'setPlayers', { players: { max: 8 } }).state;

describe('setOnline', () => {
  it('sets the whole block (canonical), undoes and redoes; null removes it', () => {
    const block = { options: [{ default: 3, type: 'number', id: 'rounds' }], port: 4100 };
    const set = ok(several(), 'setOnline', { online: block });
    expect(JSON.stringify(onlineOf(set.state))).toBe('{"port":4100,"options":[{"id":"rounds","type":"number","default":3}]}');
    expect(set.result.change).toEqual({ type: 'setOnline', previous: null, next: block });
    const undone = ok(set.state, 'undo', {}).state;
    expect(onlineOf(undone)).toBeUndefined();
    const redone = ok(undone, 'redo', {}).state;
    expect(onlineOf(redone)).toEqual(block);
    const cleared = ok(redone, 'setOnline', { online: null });
    expect(onlineOf(cleared.state)).toBeUndefined();
    expect((cleared.result.change as SetOnlineChange).previous).toEqual(block);
  });

  it('refuses a bad shape with the path in the arguments', () => {
    const s = several();
    expect(refused(s, 'setOnline', {})).toMatchObject({ code: 'field_missing', path: '/args/online' });
    expect(refused(s, 'setOnline', { online: true })).toMatchObject({ code: 'field_type', path: '/args/online' });
    expect(refused(s, 'setOnline', { online: {}, also: 1 })).toMatchObject({ code: 'field_unexpected', path: '/args/also' });
    expect(refused(s, 'setOnline', { online: { options: [{ id: 'a', type: 'number', default: 'x' }] } })).toMatchObject({ code: 'field_value', path: '/args/online/options/0/default' });
  });

  it('needs a game of several players, and that game cannot become one for one while it is there', () => {
    const one = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
    expect(refused(one, 'setOnline', { online: {} }).code).toBe('reference_missing');
    const s = ok(several(), 'setOnline', { online: {} }).state;
    expect(refused(s, 'setPlayers', { players: null }).code).toBe('reference_missing');
    expect(refused(s, 'setPlayers', { players: { max: 1 } }).code).toBe('reference_missing');
    ok(ok(s, 'setOnline', { online: null }).state, 'setPlayers', { players: null });
  });
});

describe('sharing (setComponent)', () => {
  it('is added empty, says who decides the object, and goes again', () => {
    const made = ok(several(), 'createEntity', { parentId: null, kind: 'group', name: 'Door', transform: { position: [0, 0, 0] } });
    const id = made.result.createdId!;
    const of = (s: State): unknown => (s.scene.entities.find((e) => e.id === id)!.components as Record<string, unknown>)['sharing'];
    const added = ok(made.state, 'setComponent', { entityId: id, component: 'sharing', value: {} }).state;
    expect(of(added)).toEqual({});
    const set = ok(added, 'setComponent', { entityId: id, component: 'sharing', value: { by: 'player' } }).state;
    expect(of(set)).toEqual({ by: 'player' });
    expect(refused(set, 'setComponent', { entityId: id, component: 'sharing', value: { by: 'nobody' } }).code).toBe('field_value');
    expect(of(ok(set, 'setComponent', { entityId: id, component: 'sharing', value: { by: null } }).state)).toEqual({});
    expect(of(ok(set, 'setComponent', { entityId: id, component: 'sharing', value: null }).state)).toBeUndefined();
  });
});
