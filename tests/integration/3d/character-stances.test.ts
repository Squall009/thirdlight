/**
 * A player that crouches and lies down, through the production game host on
 * the Rapier 3D backend: how low it goes and how fast it moves there, what it
 * gets under, that it stands up only where it has room, the held and the
 * switched stances, a jump that gets it up, a script that puts it down, what
 * the triggers see of it, and a restart and a placement.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { ActionFrame } from '@thirdlight/runtime';

import { behaviorModule } from '../m22-worker/harness';
import { block, HZ, holdMove, runScene, sceneOf, STAND_Y, T, type Any, type Run } from './character-kit';

const STANCES = { crouch: true, prone: true };
/** Steps the change from one stance to another takes (0.25 s). */
const CHANGE = 30;
const runs: Run[] = [];

async function play(controller: Any, extra: Any[], frames: readonly ActionFrame[], steps: number, start: number[] = [0, STAND_Y, 0]): Promise<Run> {
  const run = await runScene('single', sceneOf(controller, start, extra), frames, steps);
  runs.push(run);
  expect(run.errors).toEqual([]);
  return run;
}

afterEach(async () => {
  for (const run of runs.splice(0)) await run.h.dispose();
});

type Input = (step: number) => Partial<ActionFrame>;
const pressed = (action: string, ...steps: number[]): Input => (i) => (steps.includes(i) ? { actions: { [action]: { v: 1, p: 'pressed' } } } : {});
/** `action` held from step `from` until (not at) step `to`. */
const held = (action: string, from: number, to: number): Input => (i) => (i < from || i >= to ? {} : { actions: { [action]: { v: 1, p: i === from ? 'pressed' : 'held' } } });
const jumps = (...steps: number[]): Input => (i) => (steps.includes(i) ? { jump: 'pressed' } : {});
const all = (...parts: Input[]): Input => (i) => {
  const frames = parts.map((part) => part(i));
  const actions = Object.assign({}, ...frames.map((f) => f.actions ?? {}));
  return { ...Object.assign({}, ...frames), ...(Object.keys(actions).length > 0 ? { actions } : {}) };
};
/** A beam across the way at x 2 to 4, its lower side at `under`. */
const beam = (under: number) => block('beam-0001', [3, under + 0.5, 0], [1, 0.5, 5]);
/** m/s along x between two steps (a step now and then is short: its sweep ends at the floor). */
const speedOver = (run: Run, from: number, to: number) => ((run.at(to).x - run.at(from).x) / (to - from)) * HZ;
const stances = (run: Run, ...steps: number[]) => steps.map((s) => run.at(s).stance);
const highest = (run: Run) => Math.max(...run.path.map((p) => p[1]!));
const alwaysGrounded = (run: Run) => run.path.every((p) => p[3] === 1);

describe('a player that crouches and lies down', () => {
  it('crouches while the key is held, its feet in place, walks at the crouch speed and stands up when it is let go', async () => {
    const run = await play(STANCES, [], holdMove(420, 1, 0, held('crouch', 60, 240)), 420);
    expect(run.at(59)).toMatchObject({ stance: 'stand', height: 1.8 });
    // Down over the stance time, never at once.
    expect(run.at(60).stance).toBe('crouch');
    expect(run.at(60).height).toBeCloseTo(1.8 - 0.6 / CHANGE, 9);
    expect(run.at(60 + CHANGE - 1).height).toBeCloseTo(1.2, 9);
    expect(run.at(239)).toMatchObject({ stance: 'crouch', height: 1.2 });
    expect(run.at(240).stance).toBe('stand');
    expect(run.at(240 + CHANGE).height).toBeCloseTo(1.8, 9);
    // Its origin (where its object is) keeps its height over the ground, and it never leaves it.
    expect(alwaysGrounded(run)).toBe(true);
    expect(Math.max(...run.path.map((p) => Math.abs(p[1]! - STAND_Y)))).toBeLessThan(5e-3);
    expect(speedOver(run, 30, 59)).toBeCloseTo(2, 1);
    expect(speedOver(run, 120, 230)).toBeCloseTo(1, 1);
    expect(speedOver(run, 320, 410)).toBeCloseTo(2, 1);
  });

  it('goes under a beam only crouched, does not stand up under it, and is up again once it is out', async () => {
    const standing = await play(STANCES, [beam(1.3)], holdMove(400, 1, 0), 400);
    // Its side stops short of the beam's (its radius and the skin).
    expect(standing.player.position[0]).toBeLessThan(1.72);
    const crouched = await play(STANCES, [beam(1.3)], holdMove(900, 1, 0, held('crouch', 30, 330)), 900);
    // The key is let go under the beam.
    expect(crouched.at(330).x).toBeGreaterThan(2.3);
    expect(crouched.at(330).x).toBeLessThan(3.7);
    const up = Array.from({ length: 560 }, (_, i) => 331 + i).find((s) => crouched.at(s).stance === 'stand')!;
    // Not before its whole capsule is out from under it (x 4, and its radius).
    expect(crouched.at(up).x).toBeGreaterThan(4.29);
    expect(crouched.at(up).x).toBeLessThan(4.36);
    // At the crouch speed until then.
    expect(speedOver(crouched, 330, up - 1)).toBeCloseTo(1, 1);
    expect(crouched.at(up + CHANGE).height).toBeCloseTo(1.8, 9);
    expect(crouched.player.position[0]).toBeGreaterThan(5);
  });

  it('crawls through a gap a crouched one does not fit in; under a higher roof it gets up to a crouch and no further', async () => {
    const crouched = await play(STANCES, [beam(0.7)], holdMove(400, 1, 0, held('crouch', 20, 400)), 400);
    expect(crouched.player.position[0]).toBeLessThan(1.72);
    // A low part from x 2 to 4, then a roof at 1.4 m from x 4 to 12.
    const roof = block('roof-0001', [8, 1.9, 0], [4, 0.5, 5]);
    const prone = await play(STANCES, [beam(0.7), roof], holdMove(1500, 1, 0, all(pressed('prone', 20), held('crouch', 1200, 1201))), 1500);
    expect(prone.at(20 + CHANGE)).toMatchObject({ stance: 'prone', height: 0.6 });
    expect(speedOver(prone, 200, 600)).toBeCloseTo(0.5, 1);
    expect(prone.at(1199).x).toBeGreaterThan(4.4);
    // The crouch key overrides the stance that was switched on; let go, it wants to stand, and has room for a crouch.
    expect(prone.at(1200).stance).toBe('crouch');
    expect(prone.at(1499)).toMatchObject({ stance: 'crouch', height: 1.2 });
    expect(speedOver(prone, 1300, 1490)).toBeCloseTo(1, 1);
  });

  it('a jump gets it up from a stance that was switched on instead of jumping, and does nothing while a held key keeps it down flat', async () => {
    const toggled = await play({ ...STANCES, crouchToggle: true }, [], holdMove(320, 0, 0, all(pressed('crouch', 20), jumps(100, 200))), 320);
    expect(toggled.at(99)).toMatchObject({ stance: 'crouch', height: 1.2 });
    // Up, and still on the ground: the press was for getting up.
    expect(toggled.at(101).stance).toBe('stand');
    expect(toggled.at(199)).toMatchObject({ height: 1.8, grounded: true });
    expect(toggled.at(130).y).toBeCloseTo(STAND_Y, 2);
    // Standing, the next press jumps.
    expect(highest(toggled)).toBeGreaterThan(STAND_Y + 1);
    const lying = await play({ ...STANCES, proneToggle: false }, [], holdMove(200, 0, 0, all(held('prone', 20, 200), jumps(100))), 200);
    expect(alwaysGrounded(lying)).toBe(true);
    // Crouched by a held key it may jump.
    const hop = await play(STANCES, [], holdMove(200, 0, 0, all(held('crouch', 20, 200), jumps(100))), 200);
    expect(highest(hop)).toBeGreaterThan(STAND_Y + 1);
  });

  it('a pressed stance key switches from one stance to the other, and off again', async () => {
    const run = await play({ ...STANCES, crouchToggle: true }, [], holdMove(400, 0, 0, all(pressed('crouch', 20, 300, 350), pressed('prone', 100, 200))), 400);
    expect(stances(run, 99, 199, 299, 349, 399)).toEqual(['crouch', 'prone', 'stand', 'crouch', 'stand']);
  });

  it('a controller without the stances never takes one, whatever is pressed', async () => {
    const run = await play({}, [], holdMove(140, 1, 0, all(held('crouch', 20, 140), pressed('prone', 30))), 140);
    expect(run.at(139)).toMatchObject({ stance: 'stand', height: 1.8 });
    expect(speedOver(run, 60, 135)).toBeCloseTo(2, 1);
  });

  it('the arcade profile crouches the same way and gets under the same beam', async () => {
    const run = await play({ ...STANCES, profile: 'arcade' }, [beam(1.3)], holdMove(700, 1, 0, held('crouch', 14, 500)), 700);
    expect(run.at(200)).toMatchObject({ stance: 'crouch', height: 1.2 });
    expect(speedOver(run, 60, 190)).toBeCloseTo(1, 1);
    expect(run.player.position[0]).toBeGreaterThan(4.3);
    expect(run.at(699)).toMatchObject({ stance: 'stand', height: 1.8 });
  });

  it('a trigger over a crouched head does not see it, and sees it when it stands up', async () => {
    const head = { id: 'trig-head', components: { transform: T([0, 1.65, 0]), trigger: { shape: 'box', size: [2, 0.2, 2], signal: 'seen', once: true } } };
    // It rises 2 m once "seen".
    const flag = { id: 'flag-0001', components: { transform: T([5, 0.5, 5]), collider: { shape: { type: 'box', hx: 0.2, hy: 0.2, hz: 0.2 } }, mover: { waypoints: [[0, 2, 0]], speed: 8, mode: 'once', startOn: 'seen' } } };
    const flagAt = (run: Run): number => run.h.rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === 'flag-0001').position[1];
    // It walks into the trigger's area crouched, from outside it.
    const crouched = await play(STANCES, [head, flag], holdMove(400, 1, 0, held('crouch', 14, 400)), 380, [-3, STAND_Y, 0]);
    expect(crouched.player.position[0]).toBeGreaterThan(-0.5);
    expect(flagAt(crouched)).toBeCloseTo(0.5, 6);
    const stood = await play(STANCES, [head, flag], holdMove(400, 1, 0, held('crouch', 14, 380)), 520, [-3, STAND_Y, 0]);
    expect(flagAt(stood)).toBeCloseTo(2.5, 6);
  });
});

/** Puts the player down and up, and logs what it reads of it. */
const DIRECTOR = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const out = {};
    if (s === 20) out.crouch = ctx.character.setStance('crouch');
    if (s === 100) out.prone = ctx.character.setStance('prone', 'player-0001');
    if (s === 200) out.stand = ctx.character.setStance('stand');
    if (s === 300) Object.assign(out, { bad: ctx.character.setStance('sit'), other: ctx.character.setStance('crouch', 'floor-0001') });
    if ([20, 99, 100, 199, 200, 290, 300].includes(s)) {
      const c = ctx.physics.characterState();
      ctx.log('info', JSON.stringify({ s, stance: c.stance, height: Math.round(c.height * 1e6) / 1e6, ...out }));
    }
  },
};
`;

describe('a script and a player that crouches', () => {
  const directed = (controller: Any) => sceneOf(controller, [0, STAND_Y, 0], [{ id: 'director', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'director', values: {} } } }]);
  const logs = (errors: Any[]) => errors.filter((e) => e.code === 'behavior_log').map((e) => JSON.parse(e.message));

  it('puts it in a stance, over a held key until that was let go; false for a stance it has not got; page and worker alike', async () => {
    // The crouch key is held from step 60 to 260: overruled by the calls at 100 and 200, it counts again only once it was let go.
    const frames = holdMove(420, 1, 0, all(held('crouch', 60, 260), held('crouch', 330, 400)));
    const behaviors = [behaviorModule('director', DIRECTOR)];
    const page = await runScene('single', directed(STANCES), frames, 420, { behaviors });
    const worker = await runScene('worker', directed(STANCES), frames, 420, { behaviors });
    const without = await runScene('single', directed({ crouch: true }), frames, 120, { behaviors });
    runs.push(page, worker, without);
    expect(logs(page.errors)).toEqual([
      { s: 20, stance: 'stand', height: 1.8, crouch: true },
      { s: 99, stance: 'crouch', height: 1.2 },
      { s: 100, stance: 'crouch', height: 1.2, prone: true },
      { s: 199, stance: 'prone', height: 0.6 },
      { s: 200, stance: 'prone', height: 0.6, stand: true },
      { s: 290, stance: 'stand', height: 1.8 },
      { s: 300, stance: 'stand', height: 1.8, bad: false, other: false },
    ]);
    expect(stances(page, 329, 390, 419)).toEqual(['stand', 'crouch', 'stand']);
    expect(logs(without.errors).find((l) => l.s === 100)).toMatchObject({ prone: false, stance: 'crouch' });
    const n = Math.min(page.digests.length, worker.digests.length);
    expect(page.digests.slice(0, n)).toEqual(worker.digests.slice(0, n));
  }, 60_000);

  it('placed in a low place it takes the tallest stance that fits, in the open it stands; a restart stands it up', async () => {
    // Under a 1.3 m roof at x 10, under a 0.7 m one at x 20, in the open at x −5; then crouched by a script, and the run starts over.
    const PLACER = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    if (s === 50) ctx.emit({ kind: 'character_place', position: [10, 0.91, 0] });
    if (s === 100) ctx.emit({ kind: 'character_place', position: [20, 0.91, 0] });
    if (s === 150) ctx.emit({ kind: 'character_place', position: [-5, 0.91, 0] });
    if (s === 200) ctx.character.setStance('prone');
    if (s === 250) ctx.lifecycle.restart();
  },
};
`;
    const rooms = [block('roof-0001', [10, 1.8, 0], [2, 0.5, 2]), block('roof-0002', [20, 1.2, 0], [2, 0.5, 2])];
    const run = await runScene('single', sceneOf(STANCES, [0, STAND_Y, 0], [...rooms, { id: 'placer', components: { transform: T([0, 0, 5]), behavior: { behaviorId: 'placer', values: {} } } }]), [], 300, { behaviors: [behaviorModule('placer', PLACER)] });
    runs.push(run);
    expect(run.errors).toEqual([]);
    expect(run.at(49)).toMatchObject({ stance: 'stand', height: 1.8 });
    expect(run.at(60)).toMatchObject({ stance: 'crouch', height: 1.2 });
    expect(run.at(110)).toMatchObject({ stance: 'prone', height: 0.6 });
    expect(run.at(110).x).toBeCloseTo(20, 6);
    // Nothing holds it down: it tries to stand at every step, and stays flat until it is placed in the open.
    expect(run.at(149).stance).toBe('prone');
    expect(run.at(160)).toMatchObject({ stance: 'stand', height: 1.8 });
    expect(run.at(249)).toMatchObject({ stance: 'prone', height: 0.6 });
    expect(run.at(299)).toMatchObject({ stance: 'stand', height: 1.8, x: 0 });
  });
});
