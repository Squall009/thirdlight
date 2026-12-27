/**
 * The people of the street starter's street: they run from a bang or duck
 * where they stand and come back, the guard sees to who threw it, and they
 * have a day. At noon some sit down, somebody lights the lamps in the
 * evening, at night they are at home and another guard stands at the gate,
 * and in the morning they come out again. Nobody gets stuck. Played by a
 * player that presses what a person would, as in `street.test.ts`.
 */
import { expect, it } from 'vitest';

import { madeGame, type Any, type Game } from '../shooter/kit';
import { Player, type Doing, type Vec3 } from '../shooter/player';
import { AT_IT, RATE, apart, named, plays, scripted, stateOf, watched, without } from './street';

/** Who of the people gets nowhere for four seconds though they are walking somewhere. */
class Stuck {
  private readonly at = new Map<string, Vec3>();
  private readonly times = new Map<string, number>();
  readonly found = new Set<string>();

  constructor(private readonly p: Player, private readonly people: readonly Any[]) {}

  /** Twice a second. */
  look(): void {
    const { p } = this;
    if (p.frames.length % (RATE / 2) !== 0) return;
    for (const { id, name } of this.people) {
      const [at, was] = [p.where(id), this.at.get(id)];
      const still = was !== undefined && apart(at, was) < 0.12 && p.rt.chars.walkers.tells(id)[0] === 'walking' && !p.rt.hiddenEntities().has(id);
      this.at.set(id, at);
      this.times.set(id, still ? (this.times.get(id) ?? 0) + 1 : 0);
      if (this.times.get(id)! > 8) this.found.add(`${name} at ${at.map((v) => v.toFixed(1)).join(', ')}`);
    }
  }
}

/** A bang and what comes of it, and then a day by jumps; what is seen goes into `told`. */
function* day(p: Player, game: Game, told: Record<string, Any>): Doing {
  const people = scripted(game, 'town-person');
  const stuck = new Stuck(p, people);
  const watch = (doing: Doing, look: () => void = () => undefined): Doing => watched(doing, () => (stuck.look(), look()));
  const lamps = scripted(game, 'town-lamp').map((e) => e.components.behavior.values.glass as string);
  const lit = (): number => lamps.filter((id) => (p.rt.entityLooks().get(id)?.emissiveIntensity ?? 0) > 1).length;
  const isInside = (id: string): boolean => p.rt.hiddenEntities().has(id);
  const inside = (): number => people.filter((e) => isInside(e.id)).length;
  const does = (state: string): number => people.filter((e) => stateOf(p, e.id) === state && !isInside(e.id)).length;
  const [guard, nightGuard] = [named(game, 'Guard')[0]!.id, named(game, 'Night guard')[0]!.id];
  const post = p.where(guard);

  yield* watch(p.wait(3));
  const near = people.filter((e) => apart(p.where(e.id), p.at) < 14 && !isInside(e.id));
  const fear = new Map<string, string>();
  let guardComes = Infinity;
  yield* p.tap('throw');
  yield* watch(p.wait(14), () => {
    guardComes = Math.min(guardComes, apart(p.where(guard), p.at));
    for (const { id } of near) {
      const { state = '', layers = [] } = p.rt.animators.poseOf(id) ?? {};
      if (state === 'Cowers') fear.set(id, 'cowers');
      else if (layers.some((l: Any) => l.state === 'Starts') && !fear.has(id)) fear.set(id, 'starts');
    }
  });
  told.bang = { near: near.length, afraid: [...fear.values()], away: near.filter((e) => isInside(e.id) || apart(p.where(e.id), p.at) > 14).length };
  yield* watch(p.wait(26), () => void (guardComes = Math.min(guardComes, apart(p.where(guard), p.at))));
  told.after = { calm: near.filter((e) => AT_IT.includes(stateOf(p, e.id)) || stateOf(p, e.id) === 'On foot').length, guardComes, guardFromPost: apart(p.where(guard), post) };

  /** To the next hour, and what is seen a while later. */
  const later = function* (seconds: number): Doing {
    yield* watch(p.tap('time'));
    yield* watch(p.wait(seconds));
  };
  yield* later(9);
  told.noon = { clock: p.screen('town.clock'), sit: does('Sits'), lit: lit() };
  yield* later(12);
  told.evening = { clock: p.screen('town.clock'), lit: lit() };
  yield* later(4);
  told.night = { clock: p.screen('town.clock'), lit: lit(), inside: inside(), guardInside: isInside(guard), nightGuardFromPost: apart(p.where(nightGuard), post) };
  yield* later(1);
  const asleep = inside();
  yield* watch(p.wait(10));
  told.morning = { clock: p.screen('town.clock'), lit: lit(), outOfBed: asleep - inside(), work: does('Works') };
  told.stuck = [...stuck.found];
}

it('the street has people who run from a bang and come back, a guard who sees to it, and a day for everybody', async () => {
  const game = await madeGame('starter-street');
  try {
    const told: Record<string, Any> = {};
    const { errors, sounds } = await plays(game, new Player(game, (p) => day(p, game, told)), 100);
    expect(errors).toEqual([]);
    expect(sounds).toEqual(expect.arrayContaining(['bang', 'town-door-sound', 'town-lamp-sound', 'town-scream']));
    expect(without(game, sounds)).toEqual([]);
    expect(told.stuck).toEqual([]);

    // Everybody near is startled: most run away or into a house, and some duck where they stand.
    expect(told.bang.near).toBeGreaterThan(8);
    expect(told.bang.afraid.length).toBeGreaterThan(0.7 * told.bang.near);
    expect(told.bang.afraid).toContain('cowers');
    expect(told.bang.away).toBeGreaterThan(0.4 * told.bang.near);
    // The guard comes to whoever threw it and warns them; then he is on the long way back to the gate, and the others are at what they did.
    expect(told.after.guardComes).toBeLessThan(4);
    expect(told.after.guardFromPost).toBeLessThan(40);
    expect(told.after.calm).toBeGreaterThan(0.8 * told.bang.near);

    expect(told.noon).toEqual({ clock: expect.stringMatching(/^12:/), sit: expect.any(Number), lit: 0 });
    expect(told.noon.sit).toBeGreaterThan(3);
    // Two go from lamp to lamp; at night all burn, most people are at home and another guard is at the gate.
    expect(told.evening).toEqual({ clock: expect.stringMatching(/^18:/), lit: expect.any(Number) });
    expect(told.evening.lit).toBeGreaterThan(0);
    expect(told.evening.lit).toBeLessThan(12);
    expect(told.night).toEqual({ clock: expect.stringMatching(/^21:/), lit: 12, inside: expect.any(Number), guardInside: true, nightGuardFromPost: expect.any(Number) });
    expect(told.night.inside).toBeGreaterThan(30);
    expect(told.night.nightGuardFromPost).toBeLessThan(1.5);
    expect(told.morning).toEqual({ clock: expect.stringMatching(/^7:/), lit: 0, outOfBed: expect.any(Number), work: expect.any(Number) });
    expect(told.morning.outOfBed).toBeGreaterThan(5);
    expect(told.morning.work).toBeGreaterThan(0);
  } finally {
    game.dispose();
  }
}, 300_000);
