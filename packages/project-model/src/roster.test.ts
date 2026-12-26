/**
 * Who comes into a game and who is there when it starts, as tools and
 * recordings say it: the short forms are completed, everything else is
 * checked as an input frame's entries are.
 */
import { describe, expect, it } from 'vitest';

import { recordingFileParts } from './recording-file';
import { completeRosterEntry, localJoin, startingRoster } from './roster';

const field = (r: { ok: boolean; field?: string }): string => (r.ok ? 'ok' : r.field!);

describe('an entry as a tool writes it', () => {
  it('a join needs its slot alone and is then a player at this machine; the rest is as written', () => {
    expect(completeRosterEntry({ op: 'join', slot: 2 })).toEqual({ ok: true, entry: { op: 'join', slot: 2, id: 'local-2', name: '', local: true } });
    expect(completeRosterEntry({ op: 'join', slot: 5, name: 'Bo', id: 'net-7', local: false, character: 'given' })).toEqual({ ok: true, entry: { op: 'join', slot: 5, id: 'net-7', name: 'Bo', local: false, character: 'given' } });
    expect(completeRosterEntry({ op: 'leave', slot: 2 })).toEqual({ ok: true, entry: { op: 'leave', slot: 2 } });
    expect(completeRosterEntry({ op: 'drive', slot: 2, entityId: 'cart' })).toEqual({ ok: true, entry: { op: 'drive', slot: 2, entityId: 'cart' } });
    expect([{ op: 'join' }, { op: 'join', slot: 2, colour: 'red' }, { op: 'leave', slot: 2, name: 'Bo' }, 'join'].map((e) => field(completeRosterEntry(e)))).toEqual(['slot', 'colour', 'name', '']);
  });
});

describe('who is there when a game starts', () => {
  it('is a number of players at this machine, or each of them', () => {
    expect(startingRoster(2)).toEqual({ ok: true, players: [localJoin(1), localJoin(2)] });
    expect(startingRoster(0)).toEqual({ ok: true, players: [] });
    expect(startingRoster([{ slot: 3, name: 'Cy' }, { slot: 1 }])).toEqual({ ok: true, players: [localJoin(3, 'Cy'), localJoin(1)] });
  });

  it('names what is wrong', () => {
    expect([5, -1, 1.5, 'two', [{}], [{ slot: 1 }, { slot: 1 }], [{ slot: 2, name: 5 }]].map((v) => field(startingRoster(v)))).toEqual(['', '', '', '', '0/slot', '1/slot', '0/name']);
  });

  it('is in a recording\'s header; one that cannot be read leaves the start arguments without it', () => {
    const system = { browser: 'other', os: 'other' } as const;
    const players = [localJoin(1), localJoin(2, 'Bo')];
    expect(recordingFileParts({ start: { system, players }, frames: [] }).start).toEqual({ system, players });
    expect(recordingFileParts({ start: { system, players: 'two' }, frames: [] }).start).toEqual({ system });
    expect(recordingFileParts({ start: { system }, frames: [] }).start).toEqual({ system });
  });
});
