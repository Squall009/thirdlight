/**
 * The players of a game through the commands: `setPlayers` (the whole block;
 * the prefab it names must exist and be a player; undo and redo; null makes
 * it a game of one player again), and a prefab the players use stays.
 */
import { describe, expect, it } from 'vitest';
import type { PlayersConfig, SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState, MutationSuccess, SetPlayersChange } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { state: State; result: Record<string, unknown> } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x2c4f0 + counter).toString(16).padStart(32, '0')}`, args });
  return { state: ((out as { state?: State }).state ?? state) as State, result: out.result as unknown as Record<string, unknown> };
}
function ok(state: State, op: string, args: Record<string, unknown>): { state: State; result: MutationSuccess } {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(true);
  return { state: r.state, result: r.result as unknown as MutationSuccess };
}
function refused(state: State, args: Record<string, unknown>, op = 'setPlayers'): { code: string; path?: string } {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result).slice(0, 400)).toBe(false);
  return r.result['error'] as { code: string; path?: string };
}
const playersOf = (s: State): PlayersConfig | undefined => (s.content as { players?: PlayersConfig }).players;
const start = (): State => createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;

describe('setPlayers', () => {
  it('sets the whole block (canonical), undoes and redoes; null removes it', () => {
    const set = ok(start(), 'setPlayers', { players: { start: 2, local: 2, max: 8 } });
    expect(JSON.stringify(playersOf(set.state))).toBe('{"max":8,"local":2,"start":2}');
    expect(set.result.change).toEqual({ type: 'setPlayers', previous: null, next: { max: 8, local: 2, start: 2 } });
    const undone = ok(set.state, 'undo', {}).state;
    expect(playersOf(undone)).toBeUndefined();
    const redone = ok(undone, 'redo', {}).state;
    expect(playersOf(redone)).toEqual({ max: 8, local: 2, start: 2 });
    const cleared = ok(redone, 'setPlayers', { players: null });
    expect(playersOf(cleared.state)).toBeUndefined();
    expect((cleared.result.change as SetPlayersChange).previous).toEqual({ max: 8, local: 2, start: 2 });
  });

  it('refuses a bad shape with the path in the arguments', () => {
    const s = start();
    expect(refused(s, {})).toMatchObject({ code: 'field_missing', path: '/args/players' });
    expect(refused(s, { players: 2 })).toMatchObject({ code: 'field_type', path: '/args/players' });
    expect(refused(s, { players: { max: 2 }, also: 1 })).toMatchObject({ code: 'field_unexpected', path: '/args/also' });
    expect(refused(s, { players: { max: 65 } })).toMatchObject({ code: 'field_value', path: '/args/players/max' });
  });

  it('names a prefab that is a player, and that prefab cannot be deleted while it does', () => {
    let s = start();
    expect(refused(s, { players: { max: 2, character: 'nobody' } }).code).toBe('reference_missing');
    const made = ok(s, 'createEntity', { parentId: null, kind: 'group', name: 'Hero', transform: { position: [40, 1, 0] }, components: { controller: {} } });
    const id = made.result.createdId!;
    s = ok(made.state, 'createPrefab', { sourceEntityId: id, prefabId: 'hero', displayName: 'Hero' }).state;
    s = ok(s, 'setPlayers', { players: { max: 2, character: 'hero' } }).state;
    expect(playersOf(s)?.character).toBe('hero');
    expect(run(s, 'deletePrefab', { prefabId: 'hero' }).result.ok).toBe(false);
  });
});
