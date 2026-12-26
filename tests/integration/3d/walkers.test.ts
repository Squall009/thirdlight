/**
 * Characters that walk by themselves (the `walker` component) in the whole
 * game: the production host with the Rapier port, in the page and in the
 * simulation worker.
 *
 * A script sends them, or their patrol does; they find the way through the
 * level the physics world is made of, over steps and ramps, and round each
 * other. The player bumps into them, throws them, is followed by them and
 * shuts a door before them. A save has them on their way again, a run started
 * over repeats the first one, and the worker computes what the page does.
 */
import { describe, expect, it } from 'vitest';

import type { Mode } from '../m22-worker/harness';
import { onStep, play, transformOf } from './bodies-kit';
import { block, holdMove, HZ, STAND_Y, T, tiltZ, type Any, type Run } from './character-kit';

/** An adult who walks by themselves. */
const person = (id: string, at: number[], more: Any = {}, body: Any = {}): Any => ({ id, components: { transform: T(at), characterBody: body, walker: {}, ...more } });
/** A wall along x = 0 with an opening of 1.2 m at z = 0. */
const WALL = [block('north', [0, 1, -10.3], [0.1, 1, 9.7]), block('south', [0, 1, 15.3], [0.1, 1, 14.7])];
const patrol = (waypoints: number[][], speed = 1.4): Any => ({ patrol: { mode: 'waypoints', waypoints, speed } });

const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
/** rad about +Y: the way something turned about the upright faces. */
const yaw = (q: readonly number[]): number => 2 * Math.atan2(q[1]!, q[3]!);
/** Where somebody came through the wall (z). */
const throughAt = (r: Run, id: string): number => {
  const way = r.watched(id);
  const i = way.findIndex((s, k) => k > 0 && Math.sign(way[k - 1]!.position[0]!) !== Math.sign(s.position[0]!));
  return way[i]?.position[2] ?? expect.fail(`"${id}" never came through the wall`);
};
/** The nearest any two of them came to each other (m). */
const nearest = (r: Run, ids: readonly string[]): number => {
  let least = Infinity;
  const ways = ids.map((id) => r.watched(id));
  for (let s = 0; s < ways[0]!.length; s += 1) for (let a = 1; a < ids.length; a += 1) for (let b = 0; b < a; b += 1) least = Math.min(least, flat(ways[a]![s]!.position, ways[b]![s]!.position));
  return least;
};

describe('somebody a script sends', () => {
  it('goes round the wall to where they were sent, and their script hears that they are there; where nobody gets, that they are not', async () => {
    const script = `
export default {
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 10) ctx.save.set('sent', ctx.walker.go('npc', [3, 0, 4]));
    for (const e of ctx.events) {
      if (e.type === 'arrived') { ctx.save.set('there', { e, now: ctx.stepIndex }); ctx.walker.go('npc', [3, 0, 60], 3); }
      if (e.type === 'blocked') ctx.save.set('not', { e, get: ctx.walker.get('npc') });
    }
  },
};`;
    const r = await play('single', [...WALL, person('npc', [-3, STAND_Y, 4])], 2400, { script, on: ['npc'], watch: ['npc'] });
    expect(r.errors).toEqual([]);
    expect(r.notes.sent).toBe(true);
    expect(Math.abs(throughAt(r, 'npc'))).toBeLessThanOrEqual(0.31);
    const { there, not } = r.notes;
    expect(there.e).toEqual({ type: 'arrived', entity: 'npc', stepIndex: there.now - 1 });
    expect(flat(r.watched('npc')[there.now - 1]!.position, [3, 0, 4])).toBeLessThanOrEqual(0.1);
    // The floor ends at z = 30: they wait at its edge.
    expect(not).toEqual({ e: { type: 'blocked', entity: 'npc', stepIndex: expect.any(Number) }, get: { status: 'blocked', speed: expect.any(Number), left: null, to: [3, 0, 60] } });
    const end = transformOf(r, 'npc').position;
    expect(end[2]).toBeGreaterThan(29);
    expect(end[1]).toBeCloseTo(0.9, 2);
    await r.h.dispose();
  });

  it('comes up a flight of steps and down a ramp as high as the floor is, with gravity and without', async () => {
    const flight = [0, 1, 2, 3].map((i) => block(`step-${i}`, [1.2 + i * 0.4, 0.1 + i * 0.1, 0], [0.2, 0.1 + i * 0.1, 1.5]));
    // The landing is 0.8 m up; the ramp goes down 20 degrees from it.
    const down = (20 * Math.PI) / 180;
    const long = 0.8 / Math.sin(down) / 2;
    const ramp = block('ramp', [4.6 + long * Math.cos(down) - 0.1 * Math.sin(down), 0.4 - 0.1 * Math.cos(down), 0], [long, 0.1, 1.5], tiltZ(-20));
    const level = [...flight, block('landing', [3.7, 0.4, 0], [0.9, 0.4, 1.5]), ramp];
    const r = await play('single', [...level, person('floats', [-1, STAND_Y, 0.6]), person('falls', [-1, STAND_Y, -0.6], { gravity: {} })], 1200, {
      script: onStep(`if (s === 10) { ctx.walker.go('floats', [9, 0, 0.6]); ctx.walker.go('falls', [9, 0, -0.6]); }`), watch: ['floats', 'falls'],
    });
    expect(r.errors).toEqual([]);
    for (const id of ['floats', 'falls']) {
      const way = r.watched(id);
      expect(flat(way.at(-1)!.position, [9, 0, id === 'floats' ? 0.6 : -0.6]), id).toBeLessThanOrEqual(0.1);
      const height = (x: number): number => way.find((s) => s.position[0]! >= x)!.position[1]! - 0.9;
      expect(height(0), id).toBeCloseTo(0, 2);
      expect(height(3.7), id).toBeCloseTo(0.8, 2);
      expect(height(4.6 + long * Math.cos(down)), id).toBeCloseTo(0.4, 1);
      expect(height(8.5), id).toBeCloseTo(0, 2);
      // Not at one stroke: 3 m/s at most, or half as steep again as they go.
      expect(Math.max(...way.slice(1).map((s, i) => Math.abs(s.position[1]! - way[i]!.position[1]!))), id).toBeLessThan(0.03);
    }
    await r.h.dispose();
  });

  it('follows the player at their pace through the door and round a corner', async () => {
    const r = await play('single', [...WALL, person('dog', [-6, STAND_Y, 0])], 1100, {
      watch: ['dog'], start: [-4, STAND_Y, 0],
      replay: holdMove(1100, 0, 0, (i) => (i < 480 ? { moveX: 1 } : i < 900 ? { moveY: 1 } : {})),
      script: onStep(`ctx.walker.go('dog', at('player-0001').position, 2.8, 1); if (s === 1090) note('end', ctx.walker.get('dog').status);`),
    });
    expect(r.errors).toEqual([]);
    const far = r.watched('dog').map((s, i) => flat(s.position, r.path[i]!));
    expect(Math.abs(throughAt(r, 'dog'))).toBeLessThanOrEqual(0.31);
    expect(Math.min(...far)).toBeGreaterThan(0.9);
    // Caught up after a few metres, never more than a pace behind from there on.
    expect(Math.max(...far.slice(400))).toBeLessThan(1.5);
    const steps = r.watched('dog').slice(1).map((s, i) => flat(s.position, r.watched('dog')[i]!.position) * HZ);
    expect(Math.min(...steps.slice(200, 880))).toBeGreaterThan(0.5);
    expect(r.notes.end).toBe('arrived');
    await r.h.dispose();
  });

  it('takes the other way when a door shuts before them, waits where there is none, and goes on when it opens', async () => {
    const door = { id: 'door', components: { transform: T([0, 5, 0]), box: { size: [0.2, 2, 1.2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 0.1, hy: 1, hz: 0.6 } } } };
    const shut = (from: number, to: number): string => `
export default {
  step(state, ctx) {
    const s = ctx.stepIndex;
    if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: 'door', position: { y: s >= ${from} && s < ${to} ? 1 : 5 } });
    if (ctx.phase !== 'intent') return;
    if (s === 10) ctx.walker.go('npc', [4, 0, 0]);
    const { status } = ctx.walker.get('npc');
    if (status !== ctx.save.get('was')) { ctx.save.set('was', status); ctx.save.set('all', [...(ctx.save.get('all') ?? []), status]); }
  },
};`;
    const go = (level: Any[], from: number, to: number, steps: number): Promise<Run & { notes: Any }> => play('single', [...level, door, person('npc', [-4, STAND_Y, 0])], steps, { script: shut(from, to), on: ['door'], owns: true, watch: ['npc'] });
    const [round, waits] = await Promise.all([
      // A second opening, 6 m to the side.
      go([block('north', [0, 1, -3.1], [0.1, 1, 2.5]), block('far', [0, 1, -18.6], [0.1, 1, 11.4]), WALL[1]!], 200, 1e9, 1900),
      go([block('north', [0, 1, -15.3], [0.1, 1, 14.7]), WALL[1]!], 200, 900, 1500),
    ]);
    expect(round.errors).toEqual([]);
    expect(throughAt(round, 'npc')).toBeLessThan(-5.7);
    expect(throughAt(round, 'npc')).toBeGreaterThan(-7.1);
    expect(round.notes.all).toEqual(['idle', 'walking', 'arrived']);
    expect(waits.errors).toEqual([]);
    expect(waits.notes.all).toEqual(['idle', 'walking', 'blocked', 'walking', 'arrived']);
    const before = waits.watched('npc')[890]!.position;
    expect(before[0]).toBeLessThan(-0.3);
    expect(before[0]).toBeGreaterThan(-1.5);
    expect(Math.abs(throughAt(waits, 'npc'))).toBeLessThanOrEqual(0.31);
    await round.h.dispose();
    await waits.h.dispose();
  });

  it('on patrol goes round the wall between its waypoints; a script has them in between, and gives them back', async () => {
    const r = await play('single', [...WALL, person('npc', [-2, STAND_Y, 3], patrol([[4, 0, 0]]))], 3000, {
      watch: ['npc'],
      script: onStep(`
        if (s === 900) note('sent', [ctx.walker.go('npc', [3, 0, -4]), ctx.patrol.get('npc').active]);
        if (s === 1500) note('back', [ctx.walker.get('npc').status, at('npc').position, ctx.patrol.setActive('npc', true)]);
        if (s === 2990) note('end', [ctx.patrol.get('npc').active, ctx.walker.get('npc').status]);
      `),
    });
    expect(r.errors).toEqual([]);
    const way = r.watched('npc').map((s) => s.position);
    // Through the opening each time: from where they stand to 4 m further on, and back.
    const crossed = way.flatMap((p, i) => (i > 0 && Math.sign(way[i - 1]![0]!) !== Math.sign(p[0]!) ? [p[2]!] : []));
    expect(crossed.length).toBeGreaterThanOrEqual(2);
    for (const z of crossed) expect(Math.abs(z)).toBeLessThanOrEqual(0.31);
    expect(Math.min(...way.slice(0, 900).map((p) => flat(p, [2, 0, 3])))).toBeLessThanOrEqual(0.1);
    expect(r.notes.sent).toEqual([true, false]);
    expect(r.notes.back[0]).toBe('arrived');
    expect(flat(r.notes.back[1], [3, 0, -4])).toBeLessThanOrEqual(0.1);
    expect(r.notes.back[2]).toBe(true);
    expect(r.notes.end).toEqual([true, 'walking']);
    expect(Math.min(...way.slice(1500).map((p) => flat(p, [2, 0, 3])))).toBeLessThanOrEqual(0.1);
    await r.h.dispose();
  });
});

describe('what happens to them on the way', () => {
  it('the player runs into one who does not look out: they stagger, nobody passes through anybody, and they go on', async () => {
    const r = await play('single', [person('npc', [-4, STAND_Y, 0], { walker: { avoids: false } })], 1100, {
      controller: { runSpeed: 5 }, start: [0.1, STAND_Y, 5], watch: ['npc'],
      replay: holdMove(480, 0, 0, (i) => (i > 255 ? { moveY: 1, actions: { run: { v: 1, p: 'held' } } } as Any : {})),
      script: onStep(`if (s === 10) ctx.walker.go('npc', [6, 0, 0]); if (s > 300 && s < 460) { const v = ctx.walker.get('npc').speed; if (!(v >= state.least)) { state.least = v; note('slowest', v); } }`),
    });
    expect(r.errors).toEqual([]);
    const way = r.watched('npc');
    expect(Math.min(...way.map((s, i) => flat(s.position, r.path[i]!)))).toBeGreaterThan(0.6 - 0.005);
    // Pushed back a little, and hardly walking for a moment.
    expect(Math.max(...way.slice(1).map((s, i) => way[i]!.position[0]! - s.position[0]!))).toBeGreaterThan(0.003);
    expect(r.notes.slowest).toBeLessThan(0.5);
    expect(flat(way.at(-1)!.position, [6, 0, 0])).toBeLessThanOrEqual(0.1);
    await r.h.dispose();
  });

  it('one who does goes round a player who comes at them, in good time', async () => {
    const r = await play('single', [person('npc', [-6, STAND_Y, 0.05])], 1150, { start: [5, STAND_Y, 0], watch: ['npc'], replay: holdMove(500, -1, 0), script: onStep(`if (s === 10) ctx.walker.go('npc', [6, 0, 0]);`) });
    expect(r.errors).toEqual([]);
    const way = r.watched('npc');
    const gap = way.map((s, i) => flat(s.position, r.path[i]!));
    expect(Math.min(...gap)).toBeGreaterThan(0.62);
    // Already to the side when they are still two metres apart.
    const near = gap.findIndex((g) => g < 2);
    expect(Math.abs(way[near]!.position[2]! - 0.05)).toBeGreaterThan(0.15);
    // Nobody touched them, so nothing made them stagger: they never went back.
    expect(Math.min(...way.slice(1).map((s, i) => s.position[0]! - way[i]!.position[0]!))).toBeGreaterThanOrEqual(0);
    expect(flat(way.at(-1)!.position, [6, 0, 0])).toBeLessThanOrEqual(0.1);
    await r.h.dispose();
  });

  it('thrown, they fly, land, and go on from there', async () => {
    const r = await play('single', [person('npc', [-4, STAND_Y, 0])], 1500, {
      watch: ['npc'], script: onStep(`if (s === 10) ctx.walker.go('npc', [6, 0, 0]); if (s === 300) ctx.body.push('npc', [0, 200, 400]); if (s === 310) note('air', ctx.walker.get('npc')); if (s === 1490) note('end', ctx.walker.get('npc').status);`),
    });
    expect(r.errors).toEqual([]);
    const way = r.watched('npc').map((s) => s.position);
    expect(Math.max(...way.map((p) => p[1]!))).toBeGreaterThan(1.05);
    expect(Math.max(...way.map((p) => p[2]!))).toBeGreaterThan(3);
    // Up there they cannot walk.
    expect(r.notes.air).toMatchObject({ status: 'walking', speed: 0 });
    expect(way[320]![0]).toBeCloseTo(way[301]![0]!, 6);
    expect(r.notes.end).toBe('arrived');
    expect(way.at(-1)![1]).toBeCloseTo(0.9, 2);
    await r.h.dispose();
  });

  it('on a deck that moves they ride along, and walk to where they are sent on it, with gravity and without', async () => {
    const deck = { id: 'deck', components: { transform: T([-6, 0.3, 0]), box: { size: [6, 0.2, 3], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 3, hy: 0.1, hz: 1.5 } }, mover: { waypoints: [[0, 0, 6]], speed: 1, mode: 'pingpong' } } };
    const on = (id: string, z: number, more: Any = {}): Any => ({ ...person(id, [-2, 1.01, z], more), parentId: 'deck' });
    const r = await play('single', [deck, on('floats', -0.7), on('falls', 0.7, { gravity: {} })], 700, {
      watch: ['floats', 'falls'], start: [8, STAND_Y, 8],
      script: onStep(`if (s >= 200) { const [x, , z] = at('deck').position; ctx.walker.go('floats', [x + 2, 0.4, z - 0.7]); ctx.walker.go('falls', [x + 2, 0.4, z + 0.7]); }`),
    });
    expect(r.errors).toEqual([]);
    for (const [id, z] of [['floats', -0.7], ['falls', 0.7]] as const) {
      // As they stand on the deck.
      const way = r.watched(id).map((s) => s.position);
      expect(flat(way[190]!, [-2, 0, z]), id).toBeLessThan(0.02);
      expect(flat(way.at(-1)!, [2, 0, z]), id).toBeLessThan(0.45);
      // Never down through it, to the floor under it.
      expect(Math.min(...way.map((p) => p[1]!)), id).toBeGreaterThan(0.98);
    }
    await r.h.dispose();
  });

  it('a cow turns within its length, and comes through the opening past somebody who stands before it', async () => {
    const cow = person('cow', [-6, STAND_Y, 3], { walker: { speed: 1.2, turnSpeed: 120, acceleration: 2 } }, { capsule: { radius: 0.35, height: 1.4, offset: [0, -0.21] }, length: 2.3, weight: 600 });
    const by = person('by', [-2, STAND_Y, 0.2]);
    const r = await play('single', [...WALL, cow, by], 1900, { watch: ['cow', 'by'], script: onStep(`if (s === 10) ctx.walker.go('cow', [5, 0, -3]);`) });
    expect(r.errors).toEqual([]);
    expect(flat(r.watched('cow').at(-1)!.position, [5, 0, -3])).toBeLessThanOrEqual(0.1);
    expect(Math.abs(throughAt(r, 'cow'))).toBeLessThan(0.3);
    expect(r.watched('by').at(-1)!.position).toEqual([-2, STAND_Y, 0.2]);
    await r.h.dispose();
  });

  it('a model that turns to where its object goes faces that way, and what they are told to look at', async () => {
    const walker = { id: 'npc', components: { transform: T([-4, 0, 0]), walker: {} } };
    const model = { id: 'model', parentId: 'npc', components: { transform: T([0, 0, 0]), faceMovement: { mode: 'velocity', yawOffset: 0, turnSeconds: 0.2 } } };
    const r = await play('single', [walker, model], 900, { watch: ['npc', 'model'], script: onStep(`if (s === 10) ctx.walker.go('npc', [2, 0, 0]); if (s === 250) ctx.walker.face('npc', [at('npc').position[0], 0, -40]); if (s === 600) ctx.walker.face('npc', [2, 0, 40]);`) });
    expect(r.errors).toEqual([]);
    const facing = (s: number): number => yaw(r.watched('model')[s]!.rotation);
    expect(facing(200)).toBeCloseTo(Math.PI / 2, 2);
    expect(Math.abs(facing(330))).toBeCloseTo(Math.PI, 1);
    expect(flat(r.watched('npc')[590]!.position, [2, 0, 0])).toBeLessThanOrEqual(0.1);
    expect(Math.abs(facing(890))).toBeLessThan(0.02);
    expect(r.watched('npc').every((s) => s.rotation.every((q, k) => q === [0, 0, 0, 1][k]))).toBe(true);
    await r.h.dispose();
  });

  it('a save has them on their way again from where they were; who had not been anywhere stands where they belong', async () => {
    const people = [person('sent', [-6, STAND_Y, 0]), person('still', [-6, STAND_Y, 5]), person('beat', [-3, STAND_Y, 8], patrol([[3, 0, 0]]))];
    const r = await play('single', people, 1500, {
      saves: true, watch: ['sent', 'still', 'beat'],
      script: onStep(`
        const all = () => ['sent', 'still', 'beat'].map((id) => at(id));
        if (s === 10) ctx.walker.go('sent', [6, 0, 0]);
        if (s === 300) { note('saved', all()); ctx.saves.save(1); }
        if (s === 310) ctx.walker.go('still', [-6, 0, 9]);
        if (s === 700) { state.before = all(); ctx.saves.load(1); }
        for (const x of ctx.saves.results()) if (x.op === 'load') note('loaded', { ok: x.ok, before: state.before, at: all(), get: ['sent', 'still'].map((id) => ctx.walker.get(id)) });
      `),
    });
    expect(r.errors).toEqual([]);
    const { saved, loaded } = r.notes;
    expect(loaded.ok).toBe(true);
    for (const [i, id] of [[0, 'sent'], [1, 'still']] as const) {
      expect(flat(loaded.before[i].position, saved[i].position), id).toBeGreaterThan(2);
      expect(flat(loaded.at[i].position, saved[i].position), id).toBeLessThan(0.05);
      expect(yaw(loaded.at[i].rotation), id).toBeCloseTo(yaw(saved[i].rotation), 6);
    }
    expect(loaded.get[0]).toMatchObject({ status: 'walking', to: [6, 0, 0] });
    expect(loaded.get[1]).toEqual({ status: 'idle', speed: 0, left: null, to: null });
    expect(flat(r.watched('sent').at(-1)!.position, [6, 0, 0])).toBeLessThanOrEqual(0.1);
    // The one on patrol goes on with it.
    const beat = r.watched('beat').slice(720).map((s) => s.position[0]!);
    expect(Math.max(...beat) - Math.min(...beat)).toBeGreaterThan(2);
    await r.h.dispose();
  });
});

describe('a crowd', () => {
  /** Ten people, half of them on either side of the wall and sent to the other. */
  const CROWD = (): Any[] => Array.from({ length: 10 }, (_, i) => person(`p${i}`, [i < 5 ? -4 - (i % 2) : 4 + (i % 2), STAND_Y, ((i % 5) - 2) * 0.9]));
  const ids = CROWD().map((e) => e.id as string);

  it('comes through one door from both sides without anybody touching anybody', async () => {
    const r = await play('single', [...WALL, ...CROWD()], 3000, {
      watch: ids, script: onStep(`if (s === 10) for (let i = 0; i < 10; i += 1) ctx.walker.go('p' + i, [i < 5 ? 5 : -5, 0, (i % 5 - 2) * 1.1]);`),
    });
    expect(r.errors).toEqual([]);
    expect(nearest(r, ids)).toBeGreaterThan(0.57);
    ids.forEach((id, i) => {
      expect(flat(r.watched(id).at(-1)!.position, [i < 5 ? 5 : -5, 0, ((i % 5) - 2) * 1.1]), id).toBeLessThanOrEqual(0.1);
      expect(Math.abs(throughAt(r, id)), id).toBeLessThanOrEqual(0.31);
    });
    await r.h.dispose();
  });

  it('comes out the same in the page and in the worker, and again when the run starts over', async () => {
    // The first run ends in the middle of it; the two after it are the same one: the floors are known by then.
    const script = onStep(`
      const run = ctx.save.get('runs') ?? 0;
      state.n += 1;
      if (state.n === 5) for (let i = 0; i < 10; i += 1) ctx.walker.go('p' + i, [i < 5 ? 5 : -5, 0, (i % 5 - 2) * 1.1]);
      if (state.n === 200) ctx.body.push('p1', [0, 0, 90]);
      if (state.n === 150 || state.n === 420) note('run' + run + 'at' + state.n, ${JSON.stringify(ids)}.map((id) => at(id)));
      if (state.n === (run === 0 ? 260 : 430) && run < 2) { note('runs', run + 1); ctx.lifecycle.restart(); }
    `);
    const steps = 1130;
    const go = (mode: Mode): Promise<Run & { notes: Any }> => play(mode, [...WALL, ...CROWD()], steps, { script, start: [12, STAND_Y, 0] });
    const [page, worker] = await Promise.all([go('single'), go('worker')]);
    expect(page.errors).toEqual([]);
    expect(page.notes.run2at150).toEqual(page.notes.run1at150);
    expect(page.notes.run2at420).toEqual(page.notes.run1at420);
    // They are well on their way by then.
    expect(page.notes.run2at420.filter((t: Any, i: number) => flat(t.position, CROWD()[i].components.transform.position) > 2).length).toBeGreaterThan(5);
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests.slice(0, steps)).toEqual(page.digests.slice(0, steps));
    await page.h.dispose();
    await worker.h.dispose();
  });
});
