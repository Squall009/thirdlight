/**
 * Who is in the game (joins, leaves, reconnects, limits) and each player's
 * own frame of a step, with no player number that has to be there.
 */
import { resolvePlayers } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { validateActionFrame, type ActionFrame } from './actions';
import { mapActions, PlayerFrames } from './player-frames';
import { localJoin } from '@thirdlight/project-model';
import { ONE_PLAYER, PlayerRoster, startingPlayers } from './player-roster';

const frame = (raw: Record<string, unknown>): ActionFrame => {
  const r = validateActionFrame({ stepIndex: 1, ...raw });
  if (!r.ok) throw new Error(`${r.field}: ${r.message}`);
  return r.frame;
};
const moveBy = (v: number): Record<string, unknown> => ({ move: { v, p: 'none' } });
const remote = (slot: number, id: string) => ({ op: 'join', slot, id, name: id, local: false }) as const;

describe('PlayerRoster', () => {
  it('starts with the players at this machine: one without player settings, as many as the settings say with them', () => {
    expect(new PlayerRoster(ONE_PLAYER, startingPlayers(null)).list).toEqual([{ slot: 1, id: 'local-1', name: '', local: true }]);
    expect(startingPlayers(resolvePlayers({ max: 4, start: 2 })).map((e) => e.slot)).toEqual([1, 2]);
    expect(startingPlayers(resolvePlayers({ max: 4, start: 0 }))).toEqual([]);
  });

  it('lists everybody by slot and those at this machine apart, whichever slots they have', () => {
    const r = new PlayerRoster({ max: 8, local: 2 });
    expect(r.firstLocal).toBeNull();
    for (const e of [localJoin(3, 'Ann'), remote(1, 'steam:7'), localJoin(5)]) expect(r.apply(e)).toBeNull();
    expect(r.list.map((s) => s.slot)).toEqual([1, 3, 5]);
    expect(r.local.map((s) => s.slot)).toEqual([3, 5]);
    expect(r.firstLocal).toBe(3);
    expect(r.freeSlot()).toBe(2);
    expect(r.apply({ op: 'leave', slot: 3 })).toBeNull();
    expect(r.firstLocal).toBe(5);
    expect(r.freeSlot()).toBe(2);
  });

  it('has the one who has been at this machine longest first, whatever their number, also once it is read back', () => {
    const r = new PlayerRoster({ max: 8, local: 3 }, [localJoin(1), localJoin(2)]);
    r.apply({ op: 'leave', slot: 1 });
    const alone = r.localSlots;
    expect(alone).toEqual([2]);
    // Whoever sits down now gets the number that is free, and is not the first.
    r.apply(localJoin(1));
    expect([r.firstLocal, r.localSlots]).toEqual([2, [2, 1]]);
    expect(r.list.map((s) => s.slot)).toEqual([1, 2]);
    // What they drive, or a name that changed, does not make them somebody who just came.
    const both = r.localSlots;
    r.apply({ op: 'drive', slot: 2, entityId: 'boat' });
    r.apply(localJoin(2, 'Ann'));
    r.apply(remote(7, 'far'));
    expect(r.localSlots).toBe(both);
    // The entries that bring everybody in keep it, so a recording that begins here has the same first.
    const again = new PlayerRoster(r.limits, r.joins());
    expect(again.localSlots).toEqual([2, 1]);
    expect(again.list.map((s) => s.name)).toEqual(['', 'Ann', 'far']);
  });

  it('refuses what the settings do not allow and says why, changing nothing', () => {
    const r = new PlayerRoster({ max: 3, local: 1 }, [localJoin(1)]);
    const before = r.list;
    expect(r.localProblem()).toMatch(/at most 1 player plays on one machine/);
    expect(r.apply(localJoin(2))).toMatch(/one machine/);
    expect(r.apply(remote(4, 'x'))).toMatch(/slot 4 is over the 3/);
    expect(r.apply(remote(1, 'x'))).toMatch(/taken/);
    expect(r.apply({ op: 'leave', slot: 2 })).toMatch(/not in the game/);
    expect(r.apply({ op: 'drive', slot: 2, entityId: 'car' })).toMatch(/not in the game/);
    expect(r.list).toBe(before);
    for (const slot of [2, 3]) expect(r.apply(remote(slot, `p${slot}`))).toBeNull();
    expect(r.freeSlot()).toBeNull();
  });

  it('takes the same person back on their slot with what they drove', () => {
    const r = new PlayerRoster({ max: 3, local: 1 }, [remote(2, 'ann')]);
    r.apply({ op: 'drive', slot: 2, entityId: 'boat' });
    expect(r.apply({ ...remote(2, 'ann'), name: 'Ann B', character: 'given' })).toBeNull();
    expect(r.get(2)).toEqual({ slot: 2, id: 'ann', name: 'Ann B', local: false, given: true, drives: 'boat' });
    // Told nothing any more, they play their own character again (one who is handed theirs has none until then).
    r.forgetDrive(2);
    expect(r.get(2)).toEqual({ slot: 2, id: 'ann', name: 'Ann B', local: false, given: true });
  });
});

describe('PlayerFrames', () => {
  it('is the step frame itself in a game of one player', () => {
    const frames = new PlayerFrames();
    const f = frame({ actions: moveBy(1) });
    frames.begin(f, 1);
    expect(frames.of(1)).toBe(f);
  });

  it("gives each player their own input and everything else of the step's frame", () => {
    const frames = new PlayerFrames();
    const f = frame({ actions: moveBy(1), players: { '1': { actions: moveBy(-1) } }, commands: [{ name: 'heal', args: {} }] });
    // The first local player is the third: the frame's own actions are theirs, player 1 is somewhere else.
    frames.begin(f, 3);
    expect(frames.of(3)).toBe(f);
    expect(frames.of(1).actions?.['move']?.v).toBe(-1);
    expect(frames.of(1).commands).toBe(f.commands);
    expect(frames.of(1)).toBe(frames.of(1));
    // Somebody who sent nothing, and nobody at all: every action at rest.
    expect(frames.of(2).actions).toBeUndefined();
    expect(frames.of(null).actions).toBeUndefined();
  });

  it('takes the listed input of the first local player over the frame’s own fields', () => {
    const frames = new PlayerFrames();
    frames.begin(frame({ actions: moveBy(1), players: { '2': { actions: moveBy(0.5) } } }), 2);
    expect(frames.of(2).actions?.['move']?.v).toBe(0.5);
  });
});

describe('mapActions', () => {
  it('passes every player’s actions through a change and keeps what it left alone', () => {
    const f = frame({ actions: moveBy(1), players: { '2': { actions: moveBy(-1) }, '3': {} } });
    expect(mapActions(f, (a) => a)).toBe(f);
    const out = mapActions(f, (a, slot) => (slot === 2 ? { ...a, move: { v: 0, p: 'none' } } : a));
    expect(out.actions).toBe(f.actions);
    expect(out.players?.['2']?.actions?.['move']?.v).toBe(0);
    expect(out.players?.['3']).toBe(f.players?.['3']);
  });
});
