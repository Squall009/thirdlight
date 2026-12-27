/**
 * Several players in one frame: the other players' input by slot and the
 * roster entries (join, leave, drive), their strict checks, and that both
 * replay from a recording as they were.
 */
import { MAX_PLAYERS } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { createRecordedActionSource, validateActionFrame, type ActionFrame } from './actions';
import { MAX_PLAYER_NAME, MAX_ROSTER_ENTRIES, validateRosterEntry, type RosterEntry } from '@thirdlight/project-model';

const accepted = (raw: unknown, previous?: ActionFrame): ActionFrame => {
  const r = validateActionFrame(raw, undefined, previous);
  if (!r.ok) throw new Error(`${r.field}: ${r.message}`);
  return r.frame;
};
const refusedAt = (raw: unknown): string => {
  const r = validateActionFrame(raw);
  return r.ok ? 'accepted' : r.field;
};
const move = (v: number): Record<string, unknown> => ({ move: { v, x: v, y: 0, p: 'none' } });

describe("a frame's players", () => {
  it('holds the same parts a frame has for its own player, frozen', () => {
    const f = accepted({ stepIndex: 4, actions: move(1), players: { '2': { actions: move(-1), pointer: { x: 0.5, y: 0.5 }, press: { device: 'gamepad', code: 'button9' } }, '7': {} } });
    expect(f.actions?.['move']?.v).toBe(1);
    expect(f.players?.['2']?.actions?.['move']?.v).toBe(-1);
    expect(f.players?.['2']?.press).toEqual({ device: 'gamepad', code: 'button9' });
    expect(f.players?.['7']).toEqual({});
    const touched = accepted({ stepIndex: 5, touch: [{ id: 1, x: 0, y: 1 }], players: { '2': { touch: [{ id: 0, x: 0.5, y: 0.5, dx: -0.1, dy: 0.1 }, { id: 1, x: 1, y: 1 }] } } });
    expect([touched.touch, touched.players!['2']!.touch]).toEqual([[{ id: 1, x: 0, y: 1 }], [{ id: 0, x: 0.5, y: 0.5, dx: -0.1, dy: 0.1 }, { id: 1, x: 1, y: 1 }]]);
    expect(Object.isFrozen(f.players) && Object.isFrozen(f.players!['2']) && Object.isFrozen(f.players!['2']!.actions)).toBe(true);
  });

  it('keeps what did not change from the last frame, so steady input makes nothing new', () => {
    const a = accepted({ stepIndex: 1, players: { '2': { actions: move(1) } } });
    const b = accepted({ stepIndex: 2, players: { '2': { actions: move(1) } } }, a);
    const c = accepted({ stepIndex: 3, players: { '2': { actions: move(0) } } }, b);
    expect(b.players!['2']).toBe(a.players!['2']);
    expect(c.players!['2']).not.toBe(b.players!['2']);
  });

  it('refuses a slot outside the game, an unknown part and a bad value, naming where', () => {
    expect(refusedAt({ stepIndex: 0, players: [] })).toBe('players');
    for (const key of ['0', String(MAX_PLAYERS + 1), '02', 'two', '-1']) expect(refusedAt({ stepIndex: 0, players: { [key]: {} } })).toBe(`players/${key}`);
    expect(refusedAt({ stepIndex: 0, players: { '2': { commands: [] } } })).toBe('players/2/commands');
    expect(refusedAt({ stepIndex: 0, players: { '2': { actions: { move: { v: 99, p: 'none' } } } } })).toBe('players/2/actions/move');
    expect(refusedAt({ stepIndex: 0, players: { '2': { pointer: { x: 2, y: 0 } } } })).toBe('players/2/pointer/x');
    expect(refusedAt({ stepIndex: 0, players: { '2': { press: { device: 'pad', code: 'a' } } } })).toBe('players/2/press/device');
    expect(refusedAt({ stepIndex: 0, players: { '2': { touch: [{ id: 0, x: 0.5, y: 0.5 }, { id: 1, x: 1.5, y: 0.5 }] } } })).toBe('players/2/touch/1');
    expect(refusedAt({ stepIndex: 0, touch: [{ id: 0, x: 0.5, y: 0.5, force: 1 }] })).toBe('touch/0/force');
    expect(refusedAt({ stepIndex: 0, touch: Array.from({ length: 3 }, (_, id) => ({ id, x: 0.5, y: 0.5 })) })).toBe('touch');
  });
});

describe("a frame's roster", () => {
  const join: RosterEntry = { op: 'join', slot: 2, id: 'local-2', name: 'Ann', local: true };

  it('carries joins, leaves and which character a player drives, in order', () => {
    const roster: RosterEntry[] = [join, { op: 'join', slot: 3, id: 'peer:9', name: '', local: false, character: 'given' }, { op: 'drive', slot: 3, entityId: 'spawn-4' }, { op: 'drive', slot: 2, entityId: null }, { op: 'leave', slot: 3 }];
    const f = accepted({ stepIndex: 0, roster });
    expect(f.roster).toEqual(roster);
    expect(f.roster!.every((e) => Object.isFrozen(e))).toBe(true);
  });

  it('refuses what is not one of them', () => {
    const at = (e: unknown): string => {
      const r = validateRosterEntry(e);
      return r.ok ? 'accepted' : r.field;
    };
    expect(at(join)).toBe('accepted');
    expect(at({ op: 'kick', slot: 1 })).toBe('op');
    expect(at({ ...join, slot: 0 })).toBe('slot');
    expect(at({ ...join, slot: MAX_PLAYERS + 1 })).toBe('slot');
    expect(at({ ...join, id: '' })).toBe('id');
    expect(at({ ...join, id: 'a b' })).toBe('id');
    expect(at({ ...join, name: 'n'.repeat(MAX_PLAYER_NAME + 1) })).toBe('name');
    expect(at({ ...join, name: 'a\nb' })).toBe('name');
    expect(at({ ...join, local: 1 })).toBe('local');
    expect(at({ ...join, character: 'spawned' })).toBe('character');
    expect(at({ ...join, team: 1 })).toBe('team');
    expect(at({ op: 'leave', slot: 2, id: 'x' })).toBe('id');
    expect(at({ op: 'drive', slot: 2 })).toBe('entityId');
    expect(refusedAt({ stepIndex: 0, roster: Array.from({ length: MAX_ROSTER_ENTRIES + 1 }, () => join) })).toBe('roster');
    expect(refusedAt({ stepIndex: 0, roster: [join, { op: 'leave' }] })).toBe('roster/1/slot');
  });

  it('holds a whole game coming in at once', () => {
    const all = Array.from({ length: MAX_PLAYERS }, (_, i) => ({ op: 'join', slot: i + 1, id: `p${i}`, name: '', local: false }) as const);
    const given = all.map((e) => ({ op: 'drive', slot: e.slot, entityId: `spawn-${e.slot}` }) as const);
    expect(accepted({ stepIndex: 0, roster: [...all, ...given] }).roster).toHaveLength(2 * MAX_PLAYERS);
  });
});

it('a recording gives both back at the step they happened', () => {
  const frame: ActionFrame = { stepIndex: 6, players: { '2': { actions: { jump: { v: 1, p: 'pressed' } } } }, roster: [{ op: 'join', slot: 2, id: 'local-2', name: '', local: true }] };
  const source = createRecordedActionSource([frame]);
  expect(source.sample(5)).toEqual({ stepIndex: 5 });
  expect(source.sample(6)).toEqual(frame);
});
