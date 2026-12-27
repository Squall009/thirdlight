/**
 * The page's side of the players at one machine: who the devices play for
 * and how many more may come, a press that joins, and a runtime in a worker
 * reached the same way.
 */
import { describe, expect, it, vi } from 'vitest';
import { resolvePlayers, type PlayersConfig } from '@thirdlight/project-model';
import type { LocalPlayers } from '@thirdlight/input';
import type { PlayersControl, PlayerView, Runtime, RuntimeSnapshot } from '@thirdlight/runtime';

import { createHostPlayers, localPlayersOf, placedCharacters, playersObservation, remotePlayers } from './host-players';
import type { SimCommand } from './sim-protocol';
import { ViewsShown } from './sim-views';

const player = (slot: number, local = true): PlayerView => ({ slot, id: `p-${slot}`, name: '', local, entityId: null });

describe('who may still come', () => {
  const room = (config: PlayersConfig, view: readonly PlayerView[]): LocalPlayers => localPlayersOf(resolvePlayers(config)!, view.filter((p) => p.local).map((p) => p.slot), view.length);

  it('is what is left at this machine and in the game, the smaller', () => {
    expect(room({ max: 4 }, [player(1)])).toEqual({ slots: [1], room: 3, joinAction: null });
    expect(room({ max: 8, local: 2 }, [player(3), player(4, false)])).toEqual({ slots: [3], room: 1, joinAction: null });
    expect(room({ max: 4, local: 4 }, [player(1), player(2, false), player(3, false)])).toMatchObject({ slots: [1], room: 1 });
    expect(room({ max: 2 }, [player(1), player(2)])).toMatchObject({ slots: [1, 2], room: 0 });
  });

  it('is nobody where scripts let players in; the join action goes along', () => {
    expect(room({ max: 4, join: 'script' }, [player(1)])).toMatchObject({ room: 0 });
    expect(room({ max: 4, joinAction: 'enter' }, [])).toEqual({ slots: [], room: 4, joinAction: 'enter' });
  });
});

describe('the host', () => {
  const setup = (players?: PlayersConfig) => {
    const state = { view: [player(1)] as readonly PlayerView[], here: [1] as readonly number[], joined: 0, presses: 0, told: [] as (LocalPlayers | null)[], refuse: null as string | null };
    const control = { view: () => state.view, here: () => state.here, join: () => ((state.joined += 1), state.refuse) } as unknown as PlayersControl;
    const frame = createHostPlayers({ ...(players !== undefined ? { players } : {}) } as RuntimeSnapshot, {
      setPlayers: (p) => void state.told.push(p),
      takeJoins: () => state.presses,
    });
    return { state, frame: () => frame({ players: control } as unknown as Runtime) };
  };

  it('tells the devices who plays here every frame, the same object until that changes, and lets a press in', () => {
    const { state, frame } = setup({ max: 3 });
    frame();
    frame();
    expect(state.told[0]).toEqual({ slots: [1], room: 2, joinAction: null });
    expect(state.told[1]).toBe(state.told[0]);
    state.presses = 2;
    frame();
    expect(state.joined).toBe(2);
    state.presses = 0;
    state.view = [player(1), player(2)];
    state.here = [1, 2];
    frame();
    expect(state.told.at(-1)).toEqual({ slots: [1, 2], room: 1, joinAction: null });
    // Somebody took the number the first gave back: the first is who has been here longest.
    state.view = [player(1), player(2)];
    state.here = [2, 1];
    frame();
    expect(state.told.at(-1)).toMatchObject({ slots: [2, 1] });
  });

  it('says why somebody did not join', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { state, frame } = setup({ max: 2 });
    Object.assign(state, { presses: 1, refuse: 'the game is full' });
    frame();
    expect(warn.mock.calls[0]![0]).toContain('the game is full');
    warn.mockRestore();
  });

  it('leaves the devices of a game without player settings alone', () => {
    const { state, frame } = setup();
    state.presses = 1;
    frame();
    expect([state.told, state.joined]).toEqual([[], 0]);
  });
});

describe('what an observer sees of the players', () => {
  const hero = { id: 'hero', components: { controller: {} } };
  const runtime = (entities: readonly object[], view: readonly PlayerView[]) => ({
    getInterpolatedState: () => ({ ok: true, state: { transforms: [{ id: 'hero', position: [1, 2, 3] }, { id: 'spawn-1', position: [4, 5, 6] }] } }),
    sceneSet: () => ({ batches: [{ entities }] }),
    players: { view: () => view },
  }) as unknown as Runtime;
  const snapshot = (players?: PlayersConfig) => ({ scene: { entities: [hero] }, ...(players !== undefined ? { players } : {}) }) as unknown as RuntimeSnapshot;

  it('a game of one player: where their object is, and no list', () => {
    expect(playersObservation(snapshot(), runtime([hero], []))).toEqual({ player: { x: 1, y: 2, z: 3 } });
  });

  it('several placed characters are listed in order', () => {
    expect(playersObservation(snapshot(), runtime([hero, { ...hero, id: 'spawn-1' }], [])).players).toEqual([{ id: 'hero', x: 1, y: 2, z: 3 }, { id: 'spawn-1', x: 4, y: 5, z: 6 }]);
  });

  it('who plays, with the object they drive and where it is', () => {
    const seen = playersObservation(snapshot({ max: 4 }), runtime([hero], [{ ...player(1), entityId: 'hero' }, { ...player(2), entityId: 'spawn-1' }, player(3)]));
    expect(seen.player).toEqual({ x: 1, y: 2, z: 3 });
    expect(seen.playing!.map(({ slot, x, y, z }) => [slot, x, y, z])).toEqual([[1, 1, 2, 3], [2, 4, 5, 6], [3, undefined, undefined, undefined]]);
  });
});

describe('the placed characters', () => {
  const of = (id: string, slot?: number): object => ({ id, components: { controller: slot === undefined ? {} : { player: slot } } });
  const setup = (players: PlayersConfig) => {
    const now = { view: [{ ...player(2), entityId: 'two' }] as readonly PlayerView[], set: { batches: [{ entities: [of('one'), of('two', 2), of('three', 3), { id: 'cart', components: {} }] }] } };
    const read = placedCharacters({ scene: { entities: [of('one')] }, players } as unknown as RuntimeSnapshot, { sceneSet: () => now.set, players: { view: () => now.view } } as unknown as Runtime);
    return { now, read, lists: () => [[...read().players], [...read().away]] };
  };

  it('are the players\' own, and away while nobody plays them', () => {
    const s = setup({ max: 4 });
    expect(s.lists()).toEqual([['one', 'two', 'three'], ['one', 'three']]);
    expect(s.read()).toBe(s.read());
    // Somebody comes and drives a cart, somebody else drives the third.
    s.now.view = [{ ...player(2), entityId: 'three' }, { ...player(1), entityId: 'cart' }];
    expect(s.lists()).toEqual([['one', 'two', 'three'], []]);
    s.now.set = { batches: [{ entities: [of('four', 4)] }] };
    expect(s.lists()).toEqual([['one', 'four'], ['four']]);
  });

  it('one that stays in the game without a player is nobody\'s then', () => {
    const s = setup({ max: 4, unplayed: 'stay' });
    expect(s.lists()).toEqual([['two'], []]);
    s.now.view = [player(1)];
    expect(s.lists()).toEqual([['one'], []]);
  });
});

it('a runtime in a worker is told what its own would be; what is wrong is said here', () => {
  const sent: SimCommand[] = [];
  let gone = false;
  const view = [player(1)];
  const players = remotePlayers({ players: view, here: [1], views: new ViewsShown() }, (c) => void sent.push(c), () => gone);
  expect(players.view()).toBe(view);
  expect(players.here()).toEqual([1]);
  expect(players.views()).toEqual([{ id: 'main', slot: null }]);
  expect(players.queue({ op: 'leave', slot: 2 })).toBeNull();
  expect(players.join('Ana')).toBeNull();
  expect(players.join()).toBeNull();
  expect(players.queue({ op: 'join', slot: 0 })).toMatch(/slot/);
  expect(players.join('x'.repeat(200))).toMatch(/name/);
  expect(sent).toEqual([{ op: 'playerEntry', entry: { op: 'leave', slot: 2 } }, { op: 'playerJoin', name: 'Ana' }, { op: 'playerJoin' }]);
  gone = true;
  expect(players.join()).toMatch(/ended/);
  expect(sent).toHaveLength(3);
});
