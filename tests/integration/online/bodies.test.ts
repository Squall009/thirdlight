/**
 * Loose bodies with several players: the server's physics moves them, while
 * each player walks into them, stands on them and is hit by them at their
 * own machine, where both are seen a moment late.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, DT, Party, STAND_Y, stick, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
/** How far from the middle of its character a crate of 1 m is that it walks against. */
const TOUCHING = 0.85;
const hero = (n: number, at: number[], more: Any = {}): Any => ({ id: `hero-${n}`, components: { transform: T(at), controller: n === 1 ? {} : { player: n }, ...more } });
const ball = (id: string, at: number[], radius: number, mass: number, more: Any = {}): Any => ({ id, components: { transform: T(at), collider: { shape: { type: 'sphere', radius } }, physicsBody: { mass }, ...more } });
/** A script that does this when its player presses interact (one on an object of the server's: when anybody does). */
const pressed = (what: string): Any => ({ owns: [], text: `export default { instantiate() { return {}; }, step(state, ctx) { if (ctx.phase === 'intent' && ctx.input.pressed('interact')) ${what} } };\n` });
const spawn = (id: string, at: number[]): Any => ({ id, components: { transform: T(at), playerSpawn: {} } });
const runs = (behaviorId: string): Any => ({ behavior: { behaviorId, values: {} } });

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const x = (m: Machine, id: string): number => m.at(id)![0]!;
const between = (m: Machine, a: string, b: string): number[] => m.at(b)!.map((v, i) => v - m.at(a)![i]!);

/** A server with ann (hero-1, where the game starts) and bob (hero-2, beside her). */
async function twoOn(entities: Any[], scripts: Any = {}): Promise<{ server: Machine; ann: Machine; bob: Machine; all: Machine[] }> {
  party = await Party.of({ entities: [FLOOR, ...entities], settings: SETTINGS, content: { players: { max: 4 } }, scripts });
  const server = await party.serve();
  const ann = await party.player('ann');
  const bob = await party.player('bob');
  await party.gather(ann);
  await party.gather(bob);
  await party.run(0.5);
  return { server, ann, bob, all: [server, ann, bob] };
}
async function press(m: Machine): Promise<void> {
  m.hold = { interact: { v: 1, p: 'pressed' } };
  await party!.run(DT);
  m.hold = {};
}
/** How fast an object goes along x on a machine in each tenth of a second to come (m/s). */
async function paceOf(m: Machine, id: string, tenths: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < tenths; i += 1) {
    const from = x(m, id);
    await party!.run(0.1);
    out.push((x(m, id) - from) * 10);
  }
  return out;
}
const stands = async (m: Machine, id: string): Promise<boolean> => Math.abs((await paceOf(m, id, 1))[0]!) < 0.05;
const nothingWrong = (...machines: Machine[]): void => {
  for (const m of machines) expect([m.errors(), m.problems]).toEqual([[], []]);
};

describe('a loose body of the server\'s', () => {
  it('goes where a player walks it, at one pace, in front of them on every screen', async () => {
    const { server, ann, all } = await twoOn([hero(1, [0, STAND_Y, 0]), hero(2, [0, STAND_Y, 5]), box('crate', [2, 0.5, 0], [0.5, 0.5, 0.5], { physicsBody: { mass: 20 } })]);
    ann.hold = { move: stick(1) };
    await party!.run(1);
    const pace: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      pace.push(...(await paceOf(server, 'crate', 1)));
      for (const m of all) expect(Math.abs(between(m, 'hero-1', 'crate')[0]! - TOUCHING)).toBeLessThan(0.05);
    }
    const walks = ann.rt.controllers.host.status3D('hero-1').steering.wish[0];
    expect(walks).toBeGreaterThan(1.5);
    for (const v of pace) expect(Math.abs(v / walks - 1)).toBeLessThan(0.05);
    ann.hold = {};
    await party!.run(1);
    expect(x(server, 'crate')).toBeGreaterThan(4);
    for (const m of all) for (const v of between(server, 'crate', 'floor').map((d, i) => d - between(m, 'crate', 'floor')[i]!)) expect(Math.abs(v)).toBeLessThan(0.002);
    nothingWrong(...all);
  });

  it('that is too heavy for one moves when two push it', async () => {
    const { server, ann, bob, all } = await twoOn([hero(1, [0, STAND_Y, -1]), hero(2, [0, STAND_Y, 1]), box('block', [3, 0.5, 0], [0.5, 0.5, 3], { physicsBody: { mass: 150, turn: 'fixed' } })]);
    ann.hold = { move: stick(1) };
    await party!.run(2);
    expect(await stands(server, 'block')).toBe(true);
    expect(x(server, 'block')).toBeLessThan(3.5);
    bob.hold = { move: stick(1) };
    await party!.run(2);
    const together = await paceOf(server, 'block', 5);
    expect(Math.min(...together)).toBeGreaterThan(0.5);
    // One lets go: it stands again.
    ann.hold = {};
    await party!.run(1);
    expect(await stands(server, 'block')).toBe(true);
    nothingWrong(...all);
  });

  it('carries who stands on it, who weighs it down', async () => {
    const { server, ann, bob, all } = await twoOn(
      [hero(1, [0, STAND_Y, 0]), hero(2, [0, STAND_Y, 5], runs('up')), box('raft', [3, 0.5, 0], [1, 0.5, 1], { physicsBody: { mass: 10, turn: 'fixed' } }), spawn('start', [0, STAND_Y, 0]), spawn('top', [3.3, 1 + STAND_Y, 0.2])],
      { up: pressed(`ctx.lifecycle.respawn('top', ctx.entityId);`) },
    );
    await press(bob);
    await party!.run(0.5);
    const stood = between(bob, 'raft', 'hero-2');
    expect(stood[1]).toBeCloseTo(0.5 + STAND_Y, 1);
    ann.hold = { move: stick(1) };
    await party!.run(1.5);
    const loaded: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      loaded.push(...(await paceOf(server, 'raft', 1)));
      for (const m of all) between(m, 'raft', 'hero-2').forEach((v, k) => expect(Math.abs(v - stood[k]!)).toBeLessThan(0.08));
    }
    expect(Math.min(...loaded)).toBeGreaterThan(0.5);
    // He walks off it.
    bob.hold = { move: stick(0, 1) };
    await party!.run(1.5);
    bob.hold = {};
    for (const m of all) expect(m.at('hero-2')![1]).toBeCloseTo(STAND_Y, 2);
    expect(Math.min(...(await paceOf(server, 'raft', 5)))).toBeGreaterThan(1.2 * Math.max(...loaded));
    nothingWrong(...all);
  });

  it('is kicked on when it is small, by who runs at it as if it were not there', async () => {
    const { server, ann, all } = await twoOn([hero(1, [0, STAND_Y, 0]), hero(2, [0, STAND_Y, 5]), ball('ball', [2, 0.15, 0], 0.15, 0.5)]);
    ann.hold = { move: stick(1) };
    const pace: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      pace.push(...(await paceOf(ann, 'hero-1', 1)));
      expect(ann.at('hero-1')![1]).toBeLessThan(STAND_Y + 0.02);
    }
    expect(Math.min(...pace.slice(3))).toBeGreaterThan(1.7);
    expect(x(server, 'ball')).toBeGreaterThan(4);
    for (const m of all) expect(between(m, 'hero-1', 'ball')[0]).toBeGreaterThan(0);
    nothingWrong(...all);
  });

  it('moves a player on their own machine when it runs into them', async () => {
    const { bob, all } = await twoOn([hero(1, [0, STAND_Y, 5]), hero(2, [0, STAND_Y, 0], runs('up')), ball('boulder', [3, 0.6, 0], 0.6, 200, runs('rolls')), spawn('start', [0, STAND_Y, 5]), spawn('top', [0, STAND_Y, 0])],
      { up: pressed(`ctx.lifecycle.respawn('top', ctx.entityId);`), rolls: pressed(`ctx.body.setVelocity(ctx.entityId, [-5, 0, 0]);`) });
    await press(bob);
    await party!.run(0.2);
    expect(x(bob, 'hero-2')).toBeCloseTo(0, 2);
    await party!.run(1.8);
    for (const m of all) {
      expect(x(m, 'hero-2')).toBeLessThan(-0.1);
      expect(x(m, 'hero-2')).toBeCloseTo(x(bob, 'hero-2'), 2);
    }
    nothingWrong(...all);
  });
});
