/**
 * The players of a game (`content.players`, the controller's `player`):
 * what is accepted, what is refused and why, the defaults, and that the
 * canonical forms keep every field.
 */
import { describe, expect, it } from 'vitest';

import { canonicalController, validateControllerComponent } from './components';
import { validateContentV4 } from './content';
import type { ModelErrorV2 } from './errors';
import { INPUT_PAD_SLOTS } from './input';
import { PLAYER_SCREEN_DEFAULTS } from './player-screens';
import { canonicalPlayers, controllerPlayerOf, MAX_LOCAL_PLAYERS, MAX_PLAYERS, resolvePlayers, validatePlayers, type PlayersConfig } from './players';

const problems = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validatePlayers(v, '/players', errors);
  return errors.map((e) => `${e.path} ${e.code}`);
};

describe('content.players', () => {
  it('takes a whole block and a block of nothing but the count', () => {
    expect(problems({ max: 1 })).toEqual([]);
    expect(problems({ max: MAX_PLAYERS })).toEqual([]);
    expect(problems({ max: 8, local: 4, start: 0, join: 'script', joinAction: 'join', character: 'hero', arrive: 'spawn', unplayed: 'stay' })).toEqual([]);
  });

  it('refuses a count outside the limits, and more on one machine than in the game', () => {
    expect(problems({})).toEqual(['/players/max field_missing']);
    for (const max of [0, MAX_PLAYERS + 1, 1.5, '2']) expect(problems({ max })).toEqual(['/players/max field_value']);
    expect(problems({ max: 8, local: MAX_LOCAL_PLAYERS + 1 })).toEqual(['/players/local field_value']);
    expect(problems({ max: 2, local: 3 })).toEqual(['/players/local field_value']);
    // Never more at the start than the machine takes.
    expect(problems({ max: 8, local: 2, start: 3 })).toEqual(['/players/start field_value']);
    expect(problems({ max: 2, start: 3 })).toEqual(['/players/start field_value']);
  });

  it('refuses unknown fields and values', () => {
    expect(problems([])).toEqual(['/players field_type']);
    expect(problems({ max: 2, split: true })).toEqual(['/players/split field_unexpected']);
    expect(problems({ max: 2, join: 'always', arrive: 'here', joinAction: 'two words', character: 'No Prefab', unplayed: 'asleep' })).toEqual(['/players/join field_value', '/players/joinAction field_value', '/players/character field_value', '/players/arrive field_value', '/players/unplayed field_value']);
  });

  it('fills in the defaults: as many on one machine as the game takes, one at the start, a press joins', () => {
    expect(resolvePlayers({ max: 2 })).toEqual({ max: 2, local: 2, start: 1, join: 'press', joinAction: null, character: null, arrive: 'beside', unplayed: 'away', screen: PLAYER_SCREEN_DEFAULTS });
    expect(resolvePlayers({ max: 64 }).local).toBe(MAX_LOCAL_PLAYERS);
    expect(resolvePlayers({ max: 8, local: 2, start: 2, join: 'script' })).toMatchObject({ local: 2, start: 2, join: 'script' });
  });

  it('a machine takes no more players than a browser has gamepads', () => {
    expect(MAX_LOCAL_PLAYERS).toBeLessThanOrEqual(INPUT_PAD_SLOTS);
  });

  it('keeps every field in one order', () => {
    const all: PlayersConfig = { unplayed: 'stay', arrive: 'spawn', character: 'hero', joinAction: 'join', join: 'script', start: 2, local: 3, max: 4 };
    expect(JSON.stringify(canonicalPlayers(all))).toBe('{"max":4,"local":3,"start":2,"join":"script","joinAction":"join","character":"hero","arrive":"spawn","unplayed":"stay"}');
  });
});

describe('the prefab a joining player plays as', () => {
  const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const prefab = (components: Record<string, unknown>): unknown => ({ prefabId: 'hero', displayName: 'Hero', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', name: 'Hero', parentLocalId: null, components: { transform: T, ...components } }] });
  const content = (players: unknown, prefabs: unknown[]): string[] => {
    const res = validateContentV4({ assets: [], prefabs, behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'main', name: 'Main' }], startScenes: ['main'], players });
    return res.ok ? [] : res.errors.map((e) => `${e.path} ${e.code}`);
  };

  it('exists and is a player', () => {
    expect(content({ max: 2, character: 'hero' }, [prefab({ controller: {} })])).toEqual([]);
    expect(content({ max: 2, character: 'hero' }, [])).toEqual(['/players/character reference_missing']);
    expect(content({ max: 2, character: 'hero' }, [prefab({})])).toEqual(['/players/character reference_missing']);
  });
});

describe("the controller's player", () => {
  const problemsOf = (v: unknown): string[] => {
    const errors: ModelErrorV2[] = [];
    validateControllerComponent({ player: v }, '/c', errors, 4);
    return errors.map((e) => e.path!);
  };

  it('is a slot of the game, the first when it is not said', () => {
    expect(problemsOf(1)).toEqual([]);
    expect(problemsOf(MAX_PLAYERS)).toEqual([]);
    for (const bad of [0, MAX_PLAYERS + 1, 1.5, '2', null]) expect(problemsOf(bad)).toEqual(['/c/player']);
    expect(controllerPlayerOf({})).toBe(1);
    expect(controllerPlayerOf(undefined)).toBe(1);
    expect(controllerPlayerOf({ player: 3 })).toBe(3);
  });

  it('is kept by the canonical controller, and absent stays absent', () => {
    expect(canonicalController({ player: 2, faceView: true })).toEqual({ faceView: true, player: 2 });
    expect(canonicalController({})).toEqual({});
  });
});
