/**
 * An online game between real games: a server with nobody at it and players
 * who come, move, leave and come back, over a line that takes its time.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, FRIEND, Party, STAND_Y, stick, T, type Any } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const HERO = { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } };
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const level = (more: Any = {}): Any => ({ entities: [FLOOR, HERO], settings: SETTINGS, content: { players: { max: 4, local: 2, character: 'friend' }, prefabs: [FRIEND], ...(more.content ?? {}) }, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'content')) });

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const far = (a: number[] | null, b: number[] | null): number => (a === null || b === null ? Infinity : Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!));

describe('players on a server', () => {
  it('come in, each with a character of their own that everybody sees move', async () => {
    party = await Party.of(level());
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.run(0.5);
    expect(server.rt.players.view()).toEqual([]);
    await party.gather(ann, bob);
    await party.run(1);
    for (const m of [server, ann, bob]) expect(m.rt.players.view().map((p: Any) => [p.slot, p.id, p.entityId !== null])).toEqual([[1, 'ann', true], [2, 'bob', true]]);
    expect(ann.rt.players.view().map((p: Any) => p.local)).toEqual([true, false]);
    expect(bob.rt.players.view().map((p: Any) => p.local)).toEqual([false, true]);
    // One character each, the same object on every machine.
    const [a, b] = [server.character(1)!, server.character(2)!];
    expect(a).toBe('hero-1');
    expect(b).not.toBe(a);
    for (const m of [ann, bob]) expect([m.character(1), m.character(2)]).toEqual([a, b]);

    const from = bob.at(b)!;
    bob.hold = { move: stick(1) };
    await party.run(1.5);
    bob.hold = {};
    await party.run(0.5);
    const to = bob.at(b)!;
    expect(to[0]! - from[0]!).toBeGreaterThan(4);
    for (const m of [server, ann]) expect(far(m.at(b), to)).toBeLessThan(0.02);
    for (const m of [server, bob]) expect(far(m.at(a), ann.at(a))).toBeLessThan(0.02);
    for (const m of [server, ann, bob]) expect(m.errors()).toEqual([]);
  });
});
