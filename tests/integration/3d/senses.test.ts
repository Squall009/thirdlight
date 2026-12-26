/**
 * Those who notice others by themselves (the `senses` component) and places
 * to hide (`ctx.nav.findPlaces`) in the whole game: the production host with
 * the Rapier port, in the page and in the simulation worker.
 *
 * A guard sees the player come past an opening in a wall, tells another one,
 * and goes to where they were when they are out of sight; glass does not hide
 * anybody. Somebody finds cover behind a low wall. A save has a guard know
 * what it knew, and the worker computes what the page does.
 */
import { describe, expect, it } from 'vitest';

import { onStep, play } from './bodies-kit';
import { block, holdMove, STAND_Y, T, type Any } from './character-kit';

const EAST = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
/** An adult who looks east. */
const guard = (id: string, at: number[], more: Any = {}): Any => ({ id, components: { transform: T(at, EAST), characterBody: {}, senses: {}, ...more } });
/** A wall along x = 0 with an opening of 1.2 m at z = 0, 3 m high. */
const WALL = [block('north', [0, 1.5, -10.3], [0.1, 1.5, 9.7]), block('south', [0, 1.5, 10.3], [0.1, 1.5, 9.7])];
/** What the one who carries the script is told, in the order it comes, each with the step it is read in. */
const TOLD = `for (const e of ctx.events) if (['noticed', 'lost', 'forgotten', 'heard'].includes(e.type)) note(ctx.entityId, [...(ctx.save.get(ctx.entityId) ?? []), { ...e, now: s }]);`;
const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);

describe('a guard', () => {
  // The player walks north along the other side of the wall, 4 m from it, past the opening.
  const past = { start: [4, STAND_Y, 4], replay: holdMove(480, 0, 1) };
  const script = onStep(`
    ${TOLD}
    for (const e of ctx.events) {
      if (e.type === 'noticed' && state.told !== true) { state.told = ctx.senses.tell('mate', e.other); note('best', ctx.senses.best('guard')); note('there', at('player-0001').position); note('mate', ctx.senses.best('mate')); }
      if (e.type === 'lost') ctx.walker.go('guard', e.at);
    }
  `);

  it('sees the player pass an opening, tells the other one, and goes where they were last', async () => {
    const people = [guard('guard', [-5, STAND_Y, 0], { walker: {} }), guard('mate', [-9, STAND_Y, 6])];
    const page = await play('single', [...WALL, ...people], 1400, { ...past, script, on: ['guard'], watch: ['guard'] });
    expect(page.errors).toEqual([]);
    const { guard: told, best, there, mate } = page.notes;
    // Where it goes to it sees them again: they have stopped behind the wall.
    expect(told.map((e: Any) => [e.type, e.entity, e.other])).toEqual(['noticed', 'lost', 'noticed'].map((type) => [type, 'guard', 'player-0001']));
    const [noticed, lost] = told;
    expect(noticed.now).toBe(noticed.stepIndex + 1);
    // Through the opening it sees no further to the side than a metre and a half over there.
    expect(Math.abs(noticed.at[2])).toBeLessThan(1.6);
    expect(noticed.at[0]).toBeCloseTo(4, 1);
    expect(noticed.at[1]).toBeCloseTo(0, 1);
    expect(best).toMatchObject({ other: 'player-0001', seen: true, sure: 1, by: 'sight', since: 0 });
    expect(flat(best.at, there)).toBeLessThan(0.01);
    expect(best.height).toBeGreaterThan(1.7);
    expect(best.velocity[2]).toBeCloseTo(-2, 1);
    // Half a second after they were gone it still knew where they went.
    expect(lost.at[2]).toBeLessThan(-1.5);
    expect(lost.at[2]).toBeGreaterThan(-4);
    expect(flat(page.watched('guard').at(-1)!.position, lost.at)).toBeLessThan(0.2);
    expect(mate).toMatchObject({ other: 'player-0001', seen: false, sure: 1, by: 'told' });
    expect(flat(mate.at, noticed.at)).toBeLessThan(0.1);
    const worker = await play('worker', [...WALL, ...people], 1400, { ...past, script, on: ['guard'] });
    expect(worker.errors).toEqual([]);
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests).toEqual(page.digests);
  });

  it('sees nobody through a wall, but through glass, and whoever crosses in front of it further off is no wall either', async () => {
    const pane = (sight?: string): Any => {
      const b = block('pane', [0, 1.5, 0], [0.05, 1.5, 0.6]);
      return { ...b, components: { ...b.components, collider: { ...b.components.collider, ...(sight !== undefined ? { sight } : {}) } } };
    };
    const notices = async (...more: Any[]): Promise<string[]> => {
      const r = await play('single', [...WALL, guard('guard', [-5, STAND_Y, 0]), ...more], 480, { ...past, script: onStep(TOLD), on: ['guard'] });
      expect(r.errors).toEqual([]);
      return (r.notes.guard ?? []).map((e: Any) => e.type);
    };
    const [wall, glass, people] = await Promise.all([notices(pane()), notices(pane('pass')), notices({ id: 'other', components: { transform: T([-2, STAND_Y, 0]), characterBody: {} } })]);
    expect(wall).toEqual([]);
    expect(glass).toEqual(['noticed', 'lost']);
    expect(people).toEqual(['noticed', 'lost']);
  });

  it('hears a shot through the wall, less far than in the open, and knows who fired', async () => {
    const shot = onStep(`
      ${TOLD}
      if (s === 10 && ctx.entityId === 'far') ctx.senses.noise([4, 1.4, 12], 16, 'shot', 'player-0001');
      if (s === 60) note('best', ctx.senses.best('near'));
    `);
    const r = await play('single', [...WALL, guard('near', [-2, STAND_Y, 10]), guard('far', [-9, STAND_Y, 12]), guard('open', [15, STAND_Y, 12])], 90, { start: [4, STAND_Y, 12], script: shot, on: ['near', 'far', 'open'] });
    expect(r.errors).toEqual([]);
    const heard = { type: 'heard', other: 'player-0001', name: 'shot', at: [4, 1.4, 12] };
    expect(r.notes.near[0]).toMatchObject({ ...heard, entity: 'near' });
    expect(r.notes.open[0]).toMatchObject({ ...heard, entity: 'open' });
    expect(r.notes.far).toBeUndefined();
    expect(r.notes.best).toMatchObject({ other: 'player-0001', seen: false, sure: expect.closeTo(0.48, 1), by: 'hearing' });
  });

  it('looks out for whoever has a tag it is told of, and for nobody else', async () => {
    const dog = (id: string, at: number[], tags: number): Any => ({ id, tags, components: { transform: T(at), characterBody: { capsule: { radius: 0.15, height: 0.6 }, length: 0.7 } } });
    const level = [guard('guard', [-5, STAND_Y, 0], { senses: { players: false, tags: ['stray'] } }), dog('pet', [0, 0.31, 1], 1), dog('stray', [0, 0.31, -1], 2)];
    const r = await play('single', level, 200, { start: [2, STAND_Y, 0], tags: ['pet', 'stray'], script: onStep(`${TOLD} if (s === 180) note('all', ctx.senses.all('guard').map((o) => o.other));`), on: ['guard'] });
    expect(r.errors).toEqual([]);
    expect(r.notes.guard.map((e: Any) => [e.type, e.other])).toEqual([['noticed', 'stray']]);
    expect(r.notes.all).toEqual(['stray']);
  });

  it('knows after a load what it knew when the game was saved', async () => {
    const r = await play('single', [...WALL, guard('guard', [-5, STAND_Y, 0])], 1300, {
      ...past, saves: true,
      script: onStep(`
        const best = () => ctx.senses.best('guard');
        if (s === 600) { note('saved', best()); ctx.saves.save(1); }
        if (s === 620) ctx.senses.forget('guard');
        if (s === 640) { state.forgot = best(); ctx.saves.load(1); }
        for (const x of ctx.saves.results()) if (x.op === 'load') note('loaded', { ok: x.ok, forgot: state.forgot, best: best() });
      `),
    });
    expect(r.errors).toEqual([]);
    const { saved, loaded } = r.notes;
    expect(loaded).toMatchObject({ ok: true, forgot: null });
    expect(loaded.best).toMatchObject({ other: saved.other, seen: false, sure: 1, at: saved.at, height: saved.height, by: 'sight' });
    expect(Math.abs(loaded.best.since - saved.since)).toBeLessThan(0.1);
  });
});

describe('cover', () => {
  it('is found behind a low wall for one who crouches: no line from the other\'s eyes reaches them there, and from the place beside it they see them', async () => {
    const level = [block('low', [2, 0.61, 0], [0.15, 0.61, 1.5]), block('high', [2, 1.3, -6], [0.15, 1.3, 1.5])];
    const script = onStep(`
      const EYES = [9, 1.67, 0], CHEST = [9, 1.2, 0];
      if (s === 10) { state.low = ctx.nav.findPlaces([-3, 0, 0], { hiddenFrom: [EYES], low: 1.15, sees: [CHEST], within: 12, count: 4 }); state.up = ctx.nav.findPlaces([-3, 0, 0], { hiddenFrom: [EYES], within: 12 }); }
      for (const a of ctx.nav.places) {
        const free = (from, to) => { const d = [0, 1, 2].map((k) => to[k] - from[k]); const long = Math.hypot(...d); return ctx.physics.raycast(from, d.map((v) => v / long), long - 0.01) === null; };
        const body = (p, tall) => [[0, 0.93], [0.25, 0.65], [-0.25, 0.65], [0, 0.25]].map(([side, up]) => free(EYES, [p[0], p[1] + up * tall, p[2] + side]));
        note(a.search === state.low ? 'low' : 'up', { now: s, places: a.places.map((p) => ({ ...p, shows: body(p.at, a.search === state.low ? 1.15 : 1.8), sees: p.look && free([p.look[0], p.look[1] + 1.67, p.look[2]], CHEST) })) });
      }
    `);
    const page = await play('single', level, 150, { script });
    expect(page.errors).toEqual([]);
    const { low, up } = page.notes;
    expect(low.now).toBeLessThan(120);
    expect(low.places.length).toBeGreaterThanOrEqual(2);
    for (const p of low.places) {
      expect(p.shows).toEqual([false, false, false, false]);
      expect(p.sees).toBe(true);
    }
    expect(low.places[0].at[0]).toBeGreaterThan(0.8);
    expect(low.places[0].at[0]).toBeLessThan(1.6);
    // Standing up one hides behind the high one, which is further away.
    expect(up.places).toHaveLength(1);
    expect(up.places[0].shows).toEqual([false, false, false, false]);
    expect(up.places[0].at[2]).toBeLessThan(-3.5);
    expect(up.places[0].look).toBeNull();
    const worker = await play('worker', level, 150, { script });
    expect(worker.errors).toEqual([]);
    expect(worker.notes).toEqual(page.notes);
  });
});
