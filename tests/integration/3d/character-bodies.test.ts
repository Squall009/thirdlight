/**
 * People and animals that can be bumped into (the `characterBody` component)
 * in the whole game: the production host with the Rapier port, in the page
 * and in the simulation worker.
 *
 * Who is walked into gives way to the side they are on, as far as their
 * weight and the level let them, sways, and goes back to their place; who is
 * run into is thrown. A patrol, a mover and a script go on moving them
 * meanwhile. Scripts push them, blow them away, hear the bumps and take one
 * out of it. A save keeps who does not go back, a run started over repeats
 * the first one, and the worker computes what the page does.
 */
import { describe, expect, it } from 'vitest';

import type { Mode } from '../m22-worker/harness';
import { HEARS, onStep, play, transformOf } from './bodies-kit';
import { block, holdMove, HZ, STAND_Y, T, type Any, type Run, type WatchedStep } from './character-kit';

/** An adult (0.3 m across, 1.8 m tall round its origin, 75 kg) or what `body` says. */
const person = (id: string, at: number[], body: Any = {}, more: Any = {}): Any => ({ id, components: { transform: T(at), characterBody: body, ...more } });
const COW = { capsule: { radius: 0.35, height: 1.4, offset: [0, -0.21] }, length: 2.3, weight: 600 };
const HEN = { capsule: { radius: 0.12, height: 0.4, offset: [0, -0.71] }, weight: 2 };
const patrol = (waypoints: number[][], speed = 1.2): Any => ({ patrol: { mode: 'waypoints', waypoints, speed } });
/** Walking (2 m/s) or running (`RUN`: 5 m/s) along x. */
const walk = (steps: number, x = 1): Any[] => holdMove(steps, x, 0);
const run = (steps: number, x = 1): Any[] => holdMove(steps, x, 0, () => ({ actions: { run: { v: 1, p: 'held' } } }));
const RUN = { runSpeed: 5 };

const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
/** How far an object's own up leans from the world's (degrees). */
const lean = (q: readonly number[]): number => (Math.acos(Math.min(1, 1 - 2 * (q[0]! ** 2 + q[2]! ** 2))) * 180) / Math.PI;
const most = (list: readonly WatchedStep[], of: (s: WatchedStep) => number): number => Math.max(...list.map(of));
/** The nearest the player and a body came to each other (m, between their middles). */
const nearest = (r: Run, id: string): number => Math.min(...r.watched(id).map((s, i) => flat(s.position, r.path[i]!)));
/** The player's mean pace along x between two steps (m/s). */
const pace = (r: Run, from: number, to: number): number => ((r.path[to]![0]! - r.path[from]![0]!) * HZ) / (to - from);

describe('somebody a player walks into', () => {
  it('gives way to the side they are on, sways, and goes back to where they stood; nobody passes through anybody', async () => {
    const r = await play('single', [person('npc', [2, STAND_Y, 0.1])], 700, { start: [0, STAND_Y, 0], replay: walk(300), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    const npc = r.watched('npc');
    expect(nearest(r, 'npc')).toBeGreaterThan(0.6 - 0.005);
    // The player got past, and was hardly held up.
    expect(r.player.position[0]).toBeGreaterThan(4);
    const away = most(npc, (s) => flat(s.position, [2, 0, 0.1]));
    expect(away).toBeGreaterThan(0.3);
    expect(away).toBeLessThan(1);
    expect(most(npc, (s) => s.position[2]!)).toBeGreaterThan(0.3);
    // They sway as they are drawn; what scripts, rays and the physics find stays upright.
    expect(most(npc, (s) => lean(s.drawn.rotation))).toBeGreaterThan(4);
    expect(most(npc, (s) => lean(s.rotation))).toBe(0);
    const end = npc[npc.length - 1]!;
    expect(end.position).toEqual([2, STAND_Y, 0.1]);
    expect(end.drawn).toEqual({ position: end.position, rotation: [0, 0, 0, 1] });
    await r.h.dispose();
  });

  it('weighs: a hen hardly slows a player down, an adult does a little, a cow holds them up, and one who stands firm stops them', async () => {
    const slowest: number[] = [];
    const pushed: number[] = [];
    for (const body of [HEN, {}, COW, { givesWay: false }]) {
      const r = await play('single', [person('npc', [2, STAND_Y, 0], body)], 360, { start: [0, STAND_Y, 0], replay: walk(400), watch: ['npc'] });
      expect(r.errors).toEqual([]);
      slowest.push(Math.min(...Array.from({ length: 28 }, (_, i) => pace(r, 60 + i * 10, 80 + i * 10))));
      pushed.push(most(r.watched('npc'), (s) => flat(s.position, [2, 0, 0])));
      await r.h.dispose();
    }
    const [hen, adult, cow, guard] = slowest as [number, number, number, number];
    expect(hen).toBeGreaterThan(1.8);
    expect(adult).toBeLessThan(hen - 0.3);
    expect(adult).toBeGreaterThan(1);
    expect(cow).toBeLessThan(0.5);
    expect(cow).toBeGreaterThan(0.1);
    expect(guard).toBeCloseTo(0, 2);
    expect(pushed[3]).toBe(0);
    expect(pushed[2]).toBeGreaterThan(0.1);
  });

  it('is thrown when they are run into, and the runner stumbles; both hear of it', async () => {
    const r = await play('single', [person('npc', [3, STAND_Y, 0.05])], 700, {
      start: [0, STAND_Y, 0],
      controller: RUN,
      replay: run(240),
      watch: ['npc'],
      on: ['npc', 'player-0001'],
      script: HEARS,
    });
    expect(r.errors).toEqual([]);
    expect(r.notes.npc).toHaveLength(1);
    expect(r.notes['player-0001']).toHaveLength(1);
    const [theirs, players] = [r.notes.npc[0], r.notes['player-0001'][0]];
    expect(theirs).toMatchObject({ type: 'impact', entity: 'npc', other: 'player-0001' });
    expect(players).toMatchObject({ type: 'impact', entity: 'player-0001', other: 'npc', speed: theirs.speed, point: theirs.point });
    expect(theirs.speed).toBeGreaterThan(4.5);
    expect(theirs.normal[0]).toBeGreaterThan(0.9);
    expect(players.normal[0]).toBeCloseTo(-theirs.normal[0], 9);
    const away = most(r.watched('npc'), (s) => flat(s.position, [3, 0, 0.05]));
    expect(away).toBeGreaterThan(0.6);
    expect(away).toBeLessThan(1.6);
    expect(most(r.watched('npc'), (s) => lean(s.drawn.rotation))).toBeGreaterThan(9);
    // The runner is slower right after it, and soon as fast as before.
    const at = r.path.findIndex((p) => p[0]! > 2.4);
    expect(pace(r, at, at + 12)).toBeLessThan(4);
    expect(pace(r, at + 60, at + 90)).toBeCloseTo(5, 1);
    expect(r.watched('npc').at(-1)!.position).toEqual([3, STAND_Y, 0.05]);
    await r.h.dispose();
  });

  it('holds the player as long as they have nowhere to go: a wall behind them, an edge they do not step over', async () => {
    // A corridor's end: a wall right behind them and walls at both sides.
    const pen = [block('back', [3, 1, 0], [0.5, 1, 2]), block('left', [1.2, 1, 0.85], [1.3, 1, 0.5]), block('right', [1.2, 1, -0.85], [1.3, 1, 0.5])];
    const r = await play('single', [...pen, person('npc', [2.1, STAND_Y, 0])], 360, { start: [0, STAND_Y, 0], replay: walk(400), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    expect(nearest(r, 'npc')).toBeGreaterThan(0.6 - 0.01);
    expect(most(r.watched('npc'), (s) => s.position[0]!)).toBeLessThan(2.5 - 0.27);
    expect(r.player.position[0]).toBeLessThan(2.5 - 0.27 - 0.59);
    expect(pace(r, 300, 350)).toBeCloseTo(0, 2);
    await r.h.dispose();
    // A walkway two metres up, as wide as the two of them: along it and to its end, and never down.
    const high = await play('single', [block('walkway', [1.5, 1.9, 0], [2.5, 0.1, 0.4]), person('npc', [2, 2 + STAND_Y, 0])], 700, { start: [-0.5, 2 + STAND_Y, 0], replay: walk(700), watch: ['npc'] });
    expect(high.errors).toEqual([]);
    for (const s of high.watched('npc')) {
      expect(s.position[1]).toBeCloseTo(2 + STAND_Y, 5);
      expect(s.position[0]).toBeLessThan(4.01);
      expect(Math.abs(s.position[2]!)).toBeLessThan(0.41);
    }
    await high.h.dispose();
  });

  it('makes room before they touch when they look out, and stays put for who goes past anyway', async () => {
    const people = [person('sees', [3, STAND_Y, 0.1], { stepAside: 0.6 }), person('beside', [3, STAND_Y, -1], { stepAside: 0.6 })];
    const r = await play('single', people, 600, {
      start: [0, STAND_Y, 0],
      replay: walk(300),
      watch: ['sees', 'beside'],
      on: ['player-0001'],
      script: HEARS,
    });
    expect(r.errors).toEqual([]);
    expect(r.notes).toEqual({});
    expect(nearest(r, 'sees')).toBeGreaterThan(0.6);
    expect(most(r.watched('sees'), (s) => s.position[2]!)).toBeGreaterThan(0.55);
    expect(pace(r, 60, 240)).toBeCloseTo(2, 2);
    expect(most(r.watched('beside'), (s) => flat(s.position, [3, 0, -1]))).toBe(0);
    expect(r.watched('sees').at(-1)!.position).toEqual([3, STAND_Y, 0.1]);
    await r.h.dispose();
  });
});

describe('what moves somebody by itself', () => {
  /** A patrol to and fro across the player's way. */
  const PATROL = person('npc', [2, STAND_Y, -2.4], {}, patrol([[0, 0, 4.8]], 1.2));

  it('a patrol goes on while its walker is pushed, and has them back on their way', async () => {
    const steps = 900;
    const alone = await play('single', [PATROL], steps, { watch: ['npc'] });
    // The player crosses its way when it is there.
    const r = await play('single', [PATROL], steps, { start: [-1.7, STAND_Y, 0.1], replay: walk(500), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    const beside = r.watched('npc').map((s, i) => flat(s.position, alone.watched('npc')[i]!.position));
    expect(nearest(r, 'npc')).toBeGreaterThan(0.6 - 0.005);
    expect(Math.max(...beside)).toBeGreaterThan(0.2);
    expect(Math.max(...beside)).toBeLessThan(1.5);
    expect(r.watched('npc').at(-1)).toEqual(alone.watched('npc').at(-1));
    await alone.h.dispose();
    await r.h.dispose();
  });

  it('two patrols that meet head-on pass each other', async () => {
    const pair = [person('east', [-2, STAND_Y, 5], {}, patrol([[4, 0, 0]])), person('west', [2, STAND_Y, 5], {}, patrol([[-4, 0, 0]]))];
    const r = await play('single', pair, 700, { watch: ['east', 'west'] });
    expect(r.errors).toEqual([]);
    const [east, west] = [r.watched('east'), r.watched('west')];
    expect(Math.min(...east.map((s, i) => flat(s.position, west[i]!.position)))).toBeGreaterThan(0.6 - 0.01);
    // Both come to about the other's end of the way, and turn there.
    expect(most(east, (s) => s.position[0]!)).toBeGreaterThan(1.8);
    expect(most(west, (s) => -s.position[0]!)).toBeGreaterThan(1.8);
    await r.h.dispose();
  });

  it('takes their collider along, whether they go from edge to edge, between points or find their own way: a ray finds them where they are, and it never stands in their own', async () => {
    const collider = { shape: { type: 'capsule', radius: 0.3, height: 1.8 } };
    const three = [
      // Half a metre over the floor at first.
      person('edges', [0, STAND_Y + 0.5, 5], {}, { collider, gravity: {}, patrol: { mode: 'edges', speed: 1.2 } }),
      person('points', [0, STAND_Y, 8], {}, { collider, ...patrol([[3, 0, 0]]) }),
      person('feet', [0, STAND_Y, 11], {}, { collider, walker: {}, ...patrol([[3, 0, 0]]) }),
    ];
    const script = onStep(`
      if (s % 40 !== 39) return;
      const below = (id) => ctx.physics.raycast([at(id).position[0], 5, at(id).position[2]], [0, -1, 0], 9)?.entityId;
      note('found', [...(ctx.save.get('found') ?? []), ['edges', 'points', 'feet'].map(below).join(' ')]);
    `);
    const r = await play('single', [block('wall', [4, 1, 5], [0.1, 1, 1]), ...three], 900, { watch: ['edges', 'points', 'feet'], script });
    expect(r.errors).toEqual([]);
    expect(r.notes.found).toHaveLength(22);
    expect([...new Set(r.notes.found)]).toEqual(['edges points feet']);
    const [edges, points, feet] = ['edges', 'points', 'feet'].map((id) => r.watched(id));
    // To the wall, 0.3 m of them before it, and back.
    expect(most(edges!, (s) => s.position[0]!)).toBeGreaterThan(3.5);
    expect(most(edges!, (s) => s.position[0]!)).toBeLessThan(3.6);
    expect(edges!.at(-1)!.position[1]).toBeCloseTo(0.9, 3);
    for (const way of [points!, feet!]) expect(most(way, (s) => s.position[0]!)).toBeGreaterThan(2.9);
    for (const way of [edges!, points!, feet!]) expect(Math.min(...way.slice(way.findIndex((s) => s.position[0]! > 2.9)).map((s) => s.position[0]!))).toBeLessThan(0.5);
    await r.h.dispose();
  });

  it('stands still beside a player who took their place, and is back in it once they are gone', async () => {
    // The player comes to stand over their place, and walks on after a few seconds.
    const replay = holdMove(880, 1, 0, (i) => (i >= 163 && i < 640 ? { moveX: 0 } : {}));
    const script = onStep("if (s % 60 === 0) note('fast', [...(ctx.save.get('fast') ?? []), Math.hypot(...ctx.body.get('npc').velocity)]);");
    const r = await play('single', [person('npc', [0, STAND_Y, 0.05])], 1200, { start: [-2.5, STAND_Y, 0], replay, watch: ['npc'], script });
    expect(r.errors).toEqual([]);
    const npc = r.watched('npc');
    const beside = npc.slice(400, 600);
    expect(beside.slice(1).reduce((far, s, i) => far + flat(s.position, beside[i]!.position), 0)).toBeLessThan(0.03);
    expect(flat(beside[0]!.position, r.path[500]!)).toBeCloseTo(0.6, 1);
    // They do not walk on the spot for their animators either.
    expect(Math.max(...r.notes.fast.slice(7, 11))).toBeLessThan(0.05);
    expect(npc.at(-1)!.position).toEqual([0, STAND_Y, 0.05]);
    await r.h.dispose();
  });

  it('a walker goes round a player who stands in the way', async () => {
    const r = await play('single', [person('npc', [-2, STAND_Y, 0.05], {}, patrol([[4, 0, 0]]))], 700, { start: [0, STAND_Y, 0], watch: ['npc'] });
    expect(r.errors).toEqual([]);
    expect(nearest(r, 'npc')).toBeGreaterThan(0.6 - 0.01);
    expect(most(r.watched('npc'), (s) => s.position[0]!)).toBeCloseTo(2, 2);
    // Who stands there is hardly moved by it.
    expect(flat(r.player.position, [0, 0, 0])).toBeLessThan(0.15);
    await r.h.dispose();
  });

  it.each([
    // What the script takes its next step from, how fast that is along x (m/s), and whether it takes the push over (it goes on from where it was pushed to).
    ['on a path worked out from the time', '{ z: -2.4 + (1.2 * ctx.stepIndex) / 120 }', 0, false],
    ['along z from where it is', '{ z: ctx.world.transform(ctx.entityId).position[2] + 1.2 / 120 }', 0, false],
    ['aslant from where the step began', "{ x: ctx.entity(ctx.entityId).get('transform').position[0] + 0.1 / 120, z: ctx.entity(ctx.entityId).get('transform').position[2] + 1.2 / 120 }", 0.1, true],
    ['aslant from where it is now', '{ x: ctx.world.transform(ctx.entityId).position[0] + 0.1 / 120, z: ctx.world.transform(ctx.entityId).position[2] + 1.2 / 120 }', 0.1, true],
  ] as const)('a script that moves its own object %s can have it pushed, and never walks it double', async (_name, position, along, keeps) => {
    const script = `export default { step(_state, ctx) { if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: ${position} }); } };`;
    const r = await play('single', [person('npc', [2, STAND_Y, -2.4])], 700, { on: ['npc'], owns: true, script, start: [-1.7, STAND_Y, 0.1], replay: walk(500), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    const npc = r.watched('npc');
    expect(nearest(r, 'npc')).toBeGreaterThan(0.6 - 0.005);
    const side = npc.map((s, i) => s.position[0]! - 2 - (along * i) / HZ);
    expect(Math.max(...side)).toBeGreaterThan(0.1);
    // No step is longer than its own and a push's together.
    for (let i = 1; i < npc.length; i += 1) expect(flat(npc[i]!.position, npc[i - 1]!.position)).toBeLessThan((1.2 + 2.6) / HZ);
    // In the last second it walks on at its own pace, and nowhere else.
    const [from, to] = [npc.at(-1 - HZ)!.position, npc.at(-1)!.position];
    expect(to[2]! - from[2]!).toBeCloseTo(1.2, 6);
    expect(to[0]! - from[0]!).toBeCloseTo(along, 6);
    if (keeps) expect(side.at(-1)).toBeCloseTo(Math.max(...side), 1);
    else expect(to[0]).toBe(2);
    await r.h.dispose();
  });

  it('what turns to where it goes looks where its feet take it, not where it is pushed', async () => {
    const model = { id: 'model', parentId: 'npc', components: { transform: T([0, 0, 0]), faceMovement: { mode: 'velocity', yawOffset: 0, turnSeconds: 0.2 } } };
    const r = await play('single', [PATROL, model], 460, { start: [-1.7, STAND_Y, 0.1], replay: walk(500), watch: ['npc', 'model'] });
    expect(r.errors).toEqual([]);
    expect(most(r.watched('npc'), (s) => Math.abs(s.position[0]! - 2))).toBeGreaterThan(0.1);
    // It walks along +Z for the whole time.
    for (const s of r.watched('model')) expect(Math.abs(s.rotation[1]!)).toBeLessThan(1e-9);
    await r.h.dispose();
  });

  it('a lift takes them along, pushed or not: on it the two only feel what they do themselves', async () => {
    // A slab that goes 6 m/s along x, with somebody on it and the player beside them.
    const slab = block('slab', [-20, 0.4, 0], [2, 0.1, 2]);
    slab.components.mover = { waypoints: [[36, 0, 0]], speed: 6, mode: 'once' };
    const rider = { ...person('npc', [0.8, 0.1 + STAND_Y, 0.02]), parentId: 'slab' };
    const still = await play('single', [slab, rider], 400, { start: [-20, 0.5 + STAND_Y, 0], watch: ['npc'], on: ['player-0001'], script: HEARS });
    expect(still.errors).toEqual([]);
    expect(still.notes).toEqual({});
    expect(most(still.watched('npc'), (s) => flat(s.position, [0.8, 0, 0.02]))).toBe(0);
    expect(still.player.position[0]).toBeGreaterThan(-5);
    await still.h.dispose();
    const r = await play('single', [slab, rider], 700, { start: [-20, 0.5 + STAND_Y, 0], replay: walk(130), watch: ['npc'], on: ['player-0001'], script: HEARS });
    expect(r.errors).toEqual([]);
    // One bump, at a walk.
    expect(r.notes['player-0001']).toHaveLength(1);
    expect(r.notes['player-0001'][0].speed).toBeLessThan(2.2);
    const away = most(r.watched('npc'), (s) => flat(s.position, [0.8, 0, 0.02]));
    expect(away).toBeGreaterThan(0.15);
    expect(away).toBeLessThan(1);
    for (const s of r.watched('npc')) expect(s.position[1]).toBeCloseTo(0.1 + STAND_Y, 3);
    expect(r.watched('npc').at(-1)!.position).toEqual([0.8, 0.1 + STAND_Y, 0.02]);
    await r.h.dispose();
  });
});

describe('somebody who falls by themselves (gravity)', () => {
  /** A walkway two metres up, along x, open at its far end. */
  const HIGH = block('walkway', [1.5, 1, 0], [2.5, 1, 1]);
  const FALLER = person('npc', [3.4, 2 + STAND_Y, 0.05], {}, { gravity: {} });

  it('goes over an edge when they are thrown, and is back up there in the end; at a walk they are not pushed over it', async () => {
    const r = await play('single', [HIGH, FALLER], 2600, { script: onStep("if (s === 20) ctx.body.push('npc', [75 * 5, 0, 0]);"), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    const npc = r.watched('npc');
    expect(Math.min(...npc.map((s) => s.position[1]!))).toBeCloseTo(STAND_Y - 0.01, 1);
    expect(most(npc, (s) => s.position[0]!)).toBeGreaterThan(4);
    // Down there they cannot climb up again; after a while they are where the game put them.
    const end = npc.at(-1)!.position;
    expect(end[0]).toBeCloseTo(3.4, 6);
    expect(end[1]).toBeCloseTo(2 + 0.9, 1);
    expect(end[2]).toBeCloseTo(0.05, 6);
    await r.h.dispose();
    const slow = await play('single', [HIGH, FALLER], 500, { start: [-0.5, 2 + STAND_Y, 0], replay: walk(500), watch: ['npc'] });
    expect(slow.errors).toEqual([]);
    expect(Math.min(...slow.watched('npc').map((s) => s.position[1]!))).toBeGreaterThan(2 + 0.85);
    await slow.h.dispose();
  });

  it('is pushed up a kerb and walks down it again', async () => {
    const r = await play('single', [block('kerb', [4, 0.1, 0], [2, 0.1, 3]), person('npc', [1.6, STAND_Y, 0.02], {}, { gravity: {} })], 900, { start: [0, STAND_Y, 0], replay: walk(260), watch: ['npc'] });
    expect(r.errors).toEqual([]);
    const npc = r.watched('npc');
    const feet = (s: WatchedStep): number => s.position[1]! - 0.9;
    expect(most(npc, feet)).toBeGreaterThan(0.17);
    expect(most(npc, feet)).toBeLessThan(0.23);
    expect(feet(npc.at(-1)!)).toBeCloseTo(0, 1);
    expect(npc.at(-1)!.position[0]).toBeCloseTo(1.6, 6);
    await r.h.dispose();
  });
});

describe('people far from the player', () => {
  const ground = block('ground', [110, -0.5, 0], [20, 0.5, 20]);
  /** Two who walk to and fro on one line, 110 m from the player, and meet every 4 s; one with a model that turns to where it goes. */
  const pair = [person('east', [107.6, STAND_Y, 0.05], {}, patrol([[4.8, 0, 0]])), person('west', [112.4, STAND_Y, -0.05], {}, patrol([[-4.8, 0, 0]]))];
  const model: Any = { id: 'model', parentId: 'east', components: { transform: T([0, 0, 0]), faceMovement: { mode: 'velocity', yawOffset: 0, turnSeconds: 0.2 } } };
  const apart = (r: Run, from: number, to: number): number => Math.min(...r.watched('east').slice(from, to).map((s, i) => flat(s.position, r.watched('west')[from + i]!.position)));

  it('walk on as if nobody could be bumped into, seen by scripts and models as they are, until a player or a camera is there', async () => {
    const view: Any = { id: 'there', components: { transform: T([110, 6, 20]), virtualCamera: { rig: 'fixed', priority: 20, blend: 'cut', enabled: false } } };
    const script = onStep(`
      if (s === 100) note('goes', { east: ctx.body.get('east'), west: ctx.body.get('west') });
      if (s === 120) note('faces', at('model').rotation);
      if (s === 600) ctx.camera.activate('there');
      if (s === 1080) ctx.camera.deactivate('there');
    `);
    const r = await play('single', [ground, ...pair, model, view], 1740, { script, watch: ['east', 'west'] });
    expect(r.errors).toEqual([]);
    // The first time they pass through each other, each on their line.
    expect(apart(r, 0, 480)).toBeLessThan(0.15);
    for (const s of r.watched('east').slice(0, 480)) expect(s.position[2]).toBe(0.05);
    expect(r.notes.goes.east).toMatchObject({ weight: 75, asleep: false });
    expect(r.notes.goes.east.velocity[0]).toBeCloseTo(1.2, 4);
    expect(r.notes.goes.west.velocity[0]).toBeCloseTo(-1.2, 4);
    // Along +x: a quarter turn.
    expect(Math.abs(r.notes.faces[1])).toBeCloseTo(Math.SQRT1_2, 3);
    // The second time a camera looks on, and they go round each other; the third time nobody does, and they are where they would have been.
    expect(apart(r, 620, 1060)).toBeGreaterThan(0.6 - 0.01);
    expect(apart(r, 1200, 1740)).toBeLessThan(0.15);
    for (const s of r.watched('east').slice(1240)) expect(s.position[2]).toBe(0.05);
    await r.h.dispose();
  });

  it('are thrown by a blast or a push there, and go back to their places all the same', async () => {
    const people = [person('near', [110, STAND_Y, 1]), person('pushed', [104, STAND_Y, 0])];
    const r = await play('single', [ground, ...people], 900, {
      watch: ['near', 'pushed'],
      script: onStep(`
        if (s === 60) note('blown', ctx.body.blast([110, 0.5, 0], 4, 6));
        if (s === 60) ctx.body.push('pushed', [0, 0, 225]);
        if (s === 70) note('goes', ctx.body.get('pushed').velocity);
      `),
    });
    expect(r.errors).toEqual([]);
    expect(r.notes.blown).toEqual(['near']);
    expect(r.notes.goes[2]).toBeGreaterThan(1.5);
    for (const p of people) {
      const way = r.watched(p.id).map((s) => flat(s.position, p.components.transform.position));
      expect(Math.max(...way)).toBeGreaterThan(0.5);
      expect(way.at(-1)).toBe(0);
    }
    await r.h.dispose();
  });
});

describe('scripts and the people of a game', () => {
  it('push one, blow a crowd away, read how they move, and take one who lies there out of it', async () => {
    const people = [person('near', [1, STAND_Y, 5]), person('heavy', [-1, STAND_Y, 5], COW), person('far', [9, STAND_Y, 5]), person('pushed', [-5, STAND_Y, 5]), person('down', [2, STAND_Y, 0]), person('guard', [0, STAND_Y, 6.5], { givesWay: false })];
    const r = await play('single', people, 500, {
      start: [0, STAND_Y, 0],
      replay: walk(500),
      watch: people.map((p) => p.id),
      script: onStep(`
        if (s === 5) note('answers', [ctx.body.push('pushed', [0, 0, 150]), ctx.body.push('guard', [500, 0, 0]), ctx.body.setActive('down', false), ctx.body.setActive('nobody', false)]);
        if (s === 6) note('moves', [ctx.body.get('pushed'), ctx.body.get('far')]);
        if (s === 20) note('blown', ctx.body.blast([0, 0.5, 5], 4, 9));
      `),
    });
    expect(r.errors).toEqual([]);
    expect(r.notes.answers).toEqual([true, false, true, false]);
    // 150 kg·m/s on 75 kg.
    const [moving, still] = r.notes.moves;
    expect(moving).toMatchObject({ weight: 75, asleep: false });
    expect(moving.velocity[2]).toBeCloseTo(2, 1);
    expect(still).toEqual({ velocity: [0, 0, 0], spin: [0, 0, 0], weight: 75, asleep: true });
    expect(r.notes.blown).toEqual(['heavy', 'near']);
    const went = (id: string): number => most(r.watched(id), (s) => flat(s.position, r.watched(id)[0]!.position));
    const rose = (id: string): number => most(r.watched(id), (s) => s.position[1]! - STAND_Y);
    expect(went('near')).toBeGreaterThan(1.5);
    expect(rose('near')).toBeGreaterThan(0.2);
    expect(went('heavy')).toBeGreaterThan(0.05);
    expect(went('heavy')).toBeLessThan(went('near') / 3);
    expect(went('far')).toBe(0);
    expect(went('guard')).toBe(0);
    // The player walks over the one who lies there without a stop.
    expect(went('down')).toBe(0);
    expect(pace(r, 60, 240)).toBeCloseTo(2, 2);
    for (const p of people) expect(r.watched(p.id).at(-1)!.position[1]).toBeCloseTo(STAND_Y, 6);
    await r.h.dispose();
  });

  it('a save keeps who does not go back and who is out of it; everybody else is where they belong', async () => {
    const people = [person('stays', [1.5, STAND_Y, 0.05], { returns: false }), person('comes', [2.4, STAND_Y, 0.05]), person('down', [5, STAND_Y, 0])];
    // The player goes past the first two, waits, and goes on over the third after the load.
    const r = await play('single', people, 640, {
      saves: true,
      start: [0, STAND_Y, 0],
      replay: holdMove(700, 1, 0, (i) => (i > 230 && i < 420 ? { moveX: 0 } : {})),
      script: onStep(`
        if (s === 10) ctx.body.setActive('down', false);
        if (s === 235) { note('saved', ['stays', 'comes'].map(at)); ctx.saves.save(1); }
        if (s === 300) { ctx.body.push('stays', [0, 0, 300]); ctx.body.setActive('down', true); }
        if (s === 400) { state.pushed = at('stays'); ctx.saves.load(1); }
        for (const r of ctx.saves.results()) if (r.op === 'load') note('loaded', { ok: r.ok, at: ['stays', 'comes'].map(at), pushed: state.pushed });
        if (s === 630) note('end', { at: ['stays', 'comes', 'down'].map(at), player: at('player-0001') });
      `),
    });
    expect(r.errors).toEqual([]);
    const { saved, loaded, end } = r.notes;
    expect(loaded.ok).toBe(true);
    expect(flat(saved[0].position, [1.5, 0, 0.05])).toBeGreaterThan(0.3);
    expect(flat(saved[1].position, [2.4, 0, 0.05])).toBeGreaterThan(0.3);
    expect(flat(loaded.pushed.position, saved[0].position)).toBeGreaterThan(0.5);
    expect(loaded.at[0].position).toEqual(saved[0].position);
    expect(loaded.at[1].position).toEqual([2.4, STAND_Y, 0.05]);
    expect(end.at.map((t: Any) => t.position)).toEqual([...loaded.at.map((t: Any) => t.position), [5, STAND_Y, 0]]);
    expect(end.player.position[0]).toBeGreaterThan(5.7);
    await r.h.dispose();
  });
});

describe('people and the run', () => {
  /** A street: some who stand about, a patrol through them, a guard, a cow, one who looks out, one on a lift, one a script walks round. */
  const STREET = (): Any[] => {
    const slab = block('slab', [6, 0.05, 2.5], [1, 0.05, 1]);
    slab.components.mover = { waypoints: [[-3, 0, 0]], speed: 1, mode: 'pingpong' };
    return [
      person('sees', [1.5, STAND_Y, 0.1], { stepAside: 0.5 }),
      ...[0, 1, 2, 3, 4, 5].map((i) => person(`by-${i}`, [2.4 + i * 0.62, STAND_Y, (i % 3) * 0.55 - 0.5])),
      person('walker', [7, STAND_Y, 0.1], {}, patrol([[-7, 0, 0]], 1.4)),
      person('faller', [5.4, STAND_Y, -0.5], {}, { gravity: {} }),
      person('guard', [4.5, STAND_Y, -1.4], { givesWay: false }),
      person('cow', [6.5, STAND_Y, 0.3], COW),
      slab,
      { ...person('rider', [0, 0.05 + STAND_Y, 0]), parentId: 'slab' },
      { id: 'model', parentId: 'walker', components: { transform: T([0, 0, 0]), faceMovement: { mode: 'velocity', yawOffset: 0, turnSeconds: 0.2 } } },
    ];
  };
  const LIVELY = ['by-0', 'by-1', 'by-2', 'by-3', 'by-4', 'by-5', 'walker', 'faller', 'cow', 'sees'];

  it('come out the same in the page and in the worker, and again when the run starts over', async () => {
    // The first run ends in the middle of it; the two after it are the same one. (It also holds the player for a moment, which the later ones do not.)
    const ids = STREET().map((e) => e.id);
    const script = onStep(`
      const run = ctx.save.get('runs') ?? 0;
      state.n += 1;
      if (state.n === 40) ctx.body.push('by-5', [90, 200, 60]);
      if (state.n === 60) ctx.body.blast([5.2, 0.4, 0.3], 1.6, 6);
      if (state.n === 90 || state.n === 330) note('run' + run + 'at' + state.n, ${JSON.stringify(ids)}.map((id) => at(id)));
      if (state.n === (run === 0 ? 100 : 350) && run < 2) { note('runs', run + 1); ctx.lifecycle.restart(); }
    `);
    const steps = 800;
    const go = (mode: Mode): Promise<Run & { notes: Any }> => play(mode, STREET(), steps, { script, start: [0, STAND_Y, 0], controller: RUN, replay: run(900) });
    const page = await go('single');
    expect(page.errors).toEqual([]);
    expect(page.notes.run2at90).toEqual(page.notes.run1at90);
    expect(page.notes.run2at330).toEqual(page.notes.run1at330);
    // Things happen in it.
    const at = Object.fromEntries(STREET().map((e) => [e.id, e.components.transform.position]));
    const moved = ids.filter((id, i) => [page.notes.run2at90, page.notes.run2at330].some((all) => flat(all[i].position, at[id]) > 0.05));
    expect(moved).toEqual(expect.arrayContaining(LIVELY));
    const worker = await go('worker');
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests.slice(0, steps)).toEqual(page.digests.slice(0, steps));
    await page.h.dispose();
    await worker.h.dispose();
  });
});
