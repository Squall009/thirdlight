/**
 * How a character's climbing and parkour is controlled, through the
 * production composition: in a side view, with the arcade profile, for a
 * second player with its own actions and body, with a camera that turns with
 * the character; what the controller and the marks allow and forbid; letting
 * go by an input action and by a script, which also reads what the character
 * holds. A character that takes nothing plays to the step as one without
 * these moves.
 */
import { describe, expect, it } from 'vitest';

import { behaviorModule, block, firstOf, HZ, marked, movesOf, play, sceneOf, STAND_Y, T, type Any, type Pressed } from './kit';

const HANDS = 1.15;
const OFF = 0.33;
const TOP = 2.7;
const START = [0, STAND_Y, -1];
const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
const plain = block('box-0001', [0, TOP / 2, -3], [1, TOP / 2, 1]);
const box = marked(plain);
const upTo = (then: (s: number) => Pressed = () => ({})) => (s: number): Pressed => (s < 60 ? { y: 1, jump: between(s, 30, 40) } : then(s));

describe('a side view', () => {
  const P = { plane: { axis: 'z', origin: 0 } };
  const side = (climbable: Any, h = TOP / 2): Any => marked(block('box-0001', [3, h, 0], [1, h, 1]), climbable);

  it('catches an edge it jumps at, climbs onto it with up, and stays on its plane', async () => {
    const p = await play('single', sceneOf(P, [0, STAND_Y, 0], [side({})]), (s) => ({ x: s < 120 ? 1 : 0, y: between(s, 200, 210) ? 1 : 0, jump: between(s, 40, 60) }), 330);
    expect(movesOf(p.steps)).toEqual(['grab', 'hang', 'climbUp']);
    expect(p.steps[190]!.x).toBeCloseTo(2 - OFF, 2);
    expect(p.steps[190]!.y).toBeCloseTo(TOP - HANDS, 2);
    expect(p.steps[329]!.y).toBeCloseTo(TOP + STAND_Y, 2);
    expect(Math.max(...p.steps.map((s) => Math.abs(s.z)))).toBeLessThan(1e-6);
  });

  it('climbs a wall with up and down, or by pushing on into it, and goes over a fence', async () => {
    const p = await play('single', sceneOf(P, [0, STAND_Y, 0], [side({ walls: true }, 3)]), (s) => ({ x: s < 170 ? 1 : 0, y: between(s, 180, 300) ? 1 : between(s, 320, 600) ? -1 : 0 }), 620);
    expect(movesOf(p.steps)).toEqual(['wall']);
    expect(p.steps[290]!.up).toBe(2);
    expect(p.steps[340]!.up).toBe(-2);
    expect(p.steps[619]).toMatchObject({ move: null, grounded: true });
    const on = await play('single', sceneOf(P, [0, STAND_Y, 0], [side({ walls: true }, 3)]), (s) => ({ x: s < 500 ? 1 : 0 }), 500);
    expect(movesOf(on.steps)).toEqual(['wall', 'climbUp']);
    const fence = await play('single', sceneOf(P, [0, STAND_Y, 0], [marked(block('fence-0001', [3, 0.45, 0], [0.1, 0.45, 2]))]), (s) => ({ x: s < 240 ? 1 : 0, jump: between(s, 130, 138) }), 260);
    expect(movesOf(fence.steps)).toEqual(['vault']);
    expect(fence.steps[259]!.x).toBeGreaterThan(3.4);
  });
});

describe('the arcade profile', () => {
  it('has the same moves: up a wall to an edge, off it, over a fence, up a wall', async () => {
    const A = { profile: 'arcade' };
    const up = await play('single', sceneOf(A, START, [box]), upTo((s) => ({ y: between(s, 100, 105) ? 1 : 0 })), 260);
    expect(movesOf(up.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    expect(up.steps[259]!.y).toBeCloseTo(TOP + STAND_Y, 2);
    const off = await play('single', sceneOf(A, START, [box]), upTo((s) => ({ y: between(s, 98, 200) ? -1 : 0, jump: between(s, 98, 108) })), 200);
    expect(movesOf(off.steps)).toEqual(['jumpUp', 'hang']);
    expect(off.steps[199]!.z).toBeGreaterThan(0);
    const over = await play('single', sceneOf(A, [0, STAND_Y, 0], [marked(block('fence-0001', [0, 0.45, -3], [2, 0.45, 0.1]))]), (s) => ({ y: s < 220 ? 1 : 0, jump: between(s, 60, 70) }), 260);
    expect(movesOf(over.steps)).toEqual(['vault']);
    expect(over.steps[259]!.z).toBeLessThan(-3.4);
    const wall = await play('single', sceneOf(A, START, [marked(block('wall-0001', [0, 3, -3], [1, 3, 1]), { walls: true })]), (s) => ({ y: s < 420 ? 1 : 0 }), 460);
    expect(movesOf(wall.steps)).toEqual(['wall', 'climbUp']);
  });
});

describe('a second player', () => {
  it('with its own actions and a smaller body holds on where its own hands are; no player is a ledge for another', async () => {
    const second = { id: 'player-0002', components: { transform: T([0, 0.61, -1]), controller: { moveAction: 'move2', jumpAction: 'jump2', capsule: { radius: 0.25, height: 1.2, offset: [0, 0] } } } };
    const p = await play('single', sceneOf({}, [5, STAND_Y, 5], [box, second]), (s) => ({ actions: { move2: [0, s < 60 ? 1 : 0], jump2: between(s, 30, 40) } }), 160, {}, 'player-0002');
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[159]!.y).toBeCloseTo(TOP - 0.6 - 0.25, 2);
    expect(p.steps[159]!.z).toBeCloseTo(-2 + 0.28, 2);
    const other = { id: 'player-0002', components: { transform: T([0, STAND_Y, -2]), controller: { moveAction: 'move2', jumpAction: 'jump2' } } };
    const q = await play('single', sceneOf({ ledgeGrab: 'any', vault: 'any', wallClimb: 'any' }, START, [other]), (s) => ({ y: s < 90 ? 1 : 0, jump: between(s, 30, 40) }), 160);
    expect(movesOf(q.steps)).toEqual([]);
  });
});

describe('a camera that turns with the character', () => {
  it('leaves a held input its meaning: to the right round a tower, all the way', async () => {
    const tower = { id: 'tower-0001', components: { transform: T([0, TOP / 2, -3.2]), collider: { shape: { type: 'cylinder', radius: 1.2, height: TOP } }, climbable: {} } };
    // While it hangs the camera looks the way the character faces (yaw 0 looks along −Z, where it faces 180°).
    const p = await play('single', sceneOf({}, START, [tower]), upTo((s) => ({ x: s >= 100 ? 1 : 0 })), 1000, {}, 'player-0001', (s) => (s.move === 'hang' ? ((s.facing - 180) * Math.PI) / 180 : 0));
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[999]!.along).toBeCloseTo(1.2, 3);
    expect(new Set(p.steps.slice(100).map((s) => Math.round(s.facing / 90) & 3)).size).toBe(4);
  });
});

describe('what it takes', () => {
  it('is what the marks and the controller say together', async () => {
    const grabs = async (controller: Any, thing: Any): Promise<boolean> => firstOf((await play('single', sceneOf(controller, START, [thing]), upTo(), 100)).steps, 'hang') >= 0;
    expect(await grabs({}, plain)).toBe(false);
    expect(await grabs({}, box)).toBe(true);
    expect(await grabs({}, marked(plain, { ledges: false }))).toBe(false);
    expect(await grabs({ ledgeGrab: 'any' }, plain)).toBe(true);
    expect(await grabs({ ledgeGrab: 'any' }, marked(plain, { ledges: false }))).toBe(false);
    expect(await grabs({ ledgeGrab: 'off' }, box)).toBe(false);
    // An object without a mark of its own goes by its parent's.
    const room = { id: 'room-0001', components: { transform: T([0, 0, 0]), climbable: {} } };
    const child = play('single', sceneOf({}, START, [room, { ...plain, parentId: 'room-0001' }]), upTo(), 100);
    expect(firstOf((await child).steps, 'hang')).toBeGreaterThan(0);
  });

  it('where nothing is marked, a character with these moves plays to the step as one with them off', async () => {
    const things = [plain, block('fence-0001', [3, 0.45, -3], [1, 0.45, 0.1])];
    const script = (s: number): Pressed => ({ y: s < 200 ? 1 : 0, x: between(s, 200, 300) ? 1 : 0, jump: between(s, 30, 40) || between(s, 150, 160) || between(s, 320, 340) });
    const [on, off] = await Promise.all([play('single', sceneOf({}, START, things), script, 400), play('single', sceneOf({ ledgeGrab: 'off', wallClimb: 'off', vault: 'off' }, START, things), script, 400)]);
    expect(on.digests).toEqual(off.digests);
  });
});

describe('a character that crouches', () => {
  it('holds nothing before it stands: a jump gets it up, held low it only jumps', async () => {
    // Crouched with a press, it gets up with the first jump and goes up the wall with the second.
    const switched = await play('single', sceneOf({ crouch: true, crouchToggle: true }, START, [box]), (s) => ({ jump: between(s, 60, 65) || between(s, 110, 120), y: between(s, 100, 200) ? 1 : 0, actions: { crouch: between(s, 10, 14) } }), 200);
    expect(movesOf(switched.steps)).toEqual(['jumpUp', 'hang']);
    expect(firstOf(switched.steps, 'jumpUp')).toBeGreaterThan(105);
    const held = await play('single', sceneOf({ crouch: true }, START, [box]), (s) => ({ jump: between(s, 60, 70), y: between(s, 50, 150) ? 1 : 0, actions: { crouch: s >= 10 } }), 200);
    expect(movesOf(held.steps)).toEqual([]);
    expect(Math.max(...held.steps.slice(60, 120).map((s) => s.y))).toBeGreaterThan(STAND_Y + 0.5);
  });

  it('lets go with its crouch key and lands standing; let go of, a held crouch takes it low', async () => {
    const drop = (controller: Any): ReturnType<typeof play> => play('single', sceneOf({ crouch: true, letGoAction: 'crouch', ...controller }, START, [box]), upTo((s) => ({ actions: { crouch: s >= 120 && s < 280 } })), 300, {}, 'player-0001');
    const pressed = await drop({ crouchToggle: true });
    expect(movesOf(pressed.steps)).toEqual(['jumpUp', 'hang']);
    expect(pressed.steps[122]!.move).toBeNull();
    expect(pressed.steps.slice(100).every((s) => s.height === 1.8)).toBe(true);
    const held = await drop({});
    expect(held.steps[119]).toMatchObject({ move: 'hang', height: 1.8 });
    expect(held.steps[270]).toMatchObject({ move: null, grounded: true, height: 1.2 });
    expect(held.steps[270]!.y).toBeCloseTo(STAND_Y, 2);
  });
});

describe('letting go', () => {
  it('with the controller\'s own action', async () => {
    const p = await play('single', sceneOf({ letGoAction: 'crouch' }, START, [box]), upTo((s) => ({ actions: { crouch: between(s, 120, 125) } })), 200);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[118]!.move).toBe('hang');
    expect(p.steps[121]!.move).toBeNull();
    expect(p.steps[199]).toMatchObject({ grounded: true });
  });

  it('and takes hold again with a jump as soon as it has landed', async () => {
    const p = await play('single', sceneOf({ letGoAction: 'crouch' }, START, [box]), upTo((s) => ({ jump: between(s, 154, 160), actions: { crouch: between(s, 120, 125) } })), 240);
    expect(p.steps[153]).toMatchObject({ move: null, grounded: true });
    // Within the time it lets things be in the air.
    expect(153 - p.steps.findIndex((s, i) => i > 118 && s.move === null)).toBeLessThan(0.3 * HZ);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'jumpUp', 'hang']);
  });

  it('from a script, which reads what the character does with its hands', async () => {
    const script = behaviorModule('hands', `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    const c = ctx.physics.characterState();
    const p = c?.parkour ?? null;
    const seen = ctx.save.get('seen') ?? [];
    const now = p === null ? 'none' : p.move + ' ' + p.object + ' ' + c.climbing + ' ' + c.grounded;
    if (seen[seen.length - 1] !== now) ctx.save.set('seen', [...seen, now]);
    if (ctx.stepIndex === 120) ctx.save.set('letGo', ctx.character.letGo());
    if (ctx.stepIndex === 10) ctx.save.set('nothing', ctx.character.letGo());
  },
};`);
    const holder = { id: 'script-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'hands', values: {} } } };
    const scene = sceneOf({}, START, [box, holder]);
    const extra = { storage: true, behaviors: [script] };
    const [page, worker] = await Promise.all([play('single', scene, upTo(), 200, extra), play('worker', scene, upTo(), 200, extra)]);
    expect(page.errors).toEqual([]);
    expect(page.saved).toMatchObject({ letGo: true, nothing: true, seen: ['none', 'jumpUp box-0001 true false', 'hang box-0001 true false', 'none'] });
    expect(page.steps[118]!.move).toBe('hang');
    expect(page.steps[122]!.move).toBeNull();
    expect(worker.saved).toEqual(page.saved);
    expect(worker.digests).toEqual(page.digests);
  });

  it('when a script\'s timer says so: how long hands hold is the game\'s rule', async () => {
    const script = behaviorModule('grip', `
export default {
  instantiate() { return {}; },
  step(_state, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.physics.characterState()?.parkour) ctx.timers.after('tired', 1);
    else ctx.timers.cancel('tired');
    if (ctx.timers.fired('tired')) ctx.character.letGo();
  },
};`);
    const holder = { id: 'script-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'grip', values: {} } } };
    const p = await play('single', sceneOf({}, START, [box, holder]), upTo(), 300, { behaviors: [script] });
    expect(p.errors).toEqual([]);
    const [on, off] = [firstOf(p.steps, 'jumpUp'), p.steps.findLastIndex((s) => s.move === 'hang')];
    expect((off - on) / HZ).toBeCloseTo(1, 1);
    expect(p.steps[299]).toMatchObject({ move: null, grounded: true });
  });
});
