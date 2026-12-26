/**
 * Ledges through the production composition (the game host, the character
 * controller and Rapier), driven by recorded input: a character jumps up a
 * wall to an edge over it and catches one it flies toward, hangs from it by
 * its hands, moves along it to its end and round corners and towers with the
 * input held, pulls itself up where it has room, drops, and leaps off, up and
 * to the side. The page, the simulation worker and a second run agree to the
 * step.
 *
 * The character is the default one: 1.8 m high, 0.3 m in radius, its origin in
 * its middle. Its hands reach 1.15 m over its origin, and it hangs 0.33 m off
 * the wall.
 */
import { describe, expect, it } from 'vitest';

import { block, firstOf, marked, movesOf, play, sceneOf, STAND_Y, T, type Any, type Pressed, type Step } from './kit';

const HANDS = 1.15;
const OFF = 0.33;
const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
/** A box from z −2 back, 2 m wide and 2.7 m high: its front edge is over a jump's reach and within a jump up the wall. */
const TOP = 2.7;
const box = marked(block('box-0001', [0, TOP / 2, -3], [1, TOP / 2, 1]));
/** Forward, a jump at the wall, then what `then` presses. */
const upTo = (then: (s: number) => Pressed = () => ({})) => (s: number): Pressed => (s < 60 ? { y: 1, jump: between(s, 30, 40) } : then(s));
const START = [0, STAND_Y, -1];

const hangsAt = (s: Step, x: number, y: number, z: number): void => {
  expect(s.move).toBe('hang');
  expect(Math.hypot(s.x - x, s.y - (y - HANDS), s.z - z)).toBeLessThan(0.01);
  expect(s.grounded).toBe(false);
};
const faces = (s: Step, degrees: number): void => expect(Math.abs(((s.facing - degrees + 540) % 360) - 180)).toBeLessThan(1);

describe('an edge over a jump', () => {
  it('is reached with a jump up the wall, held by the hands, and climbed onto with a new push forward', async () => {
    const p = await play('single', sceneOf({}, START, [box]), upTo((s) => ({ y: between(s, 100, 105) ? 1 : 0 })), 260);
    expect(p.errors).toEqual([]);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    // The push that brought it there does not carry it on: it hangs until it is pushed again.
    for (const s of p.steps.slice(firstOf(p.steps, 'hang'), 99)) hangsAt(s, 0, TOP, -2 + OFF);
    faces(p.steps[90]!, 180);
    const last = p.steps[259]!;
    expect(last).toMatchObject({ move: null, grounded: true });
    expect(last.y).toBeCloseTo(TOP + STAND_Y, 2);
    expect(last.z).toBeLessThan(-2.3);
  });

  it('is climbed onto with a jump press too', async () => {
    const p = await play('single', sceneOf({}, START, [box]), upTo((s) => ({ jump: between(s, 100, 105) })), 260);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    expect(p.steps[259]!.y).toBeCloseTo(TOP + STAND_Y, 2);
  });

  it('is out of reach over 3.5 m: a jump at the wall is a jump', async () => {
    const high = marked(block('box-0001', [0, 1.8, -3], [1, 1.8, 1]));
    const p = await play('single', sceneOf({}, START, [high]), upTo(), 160);
    expect(movesOf(p.steps)).toEqual([]);
    expect(Math.max(...p.steps.map((s) => s.y))).toBeGreaterThan(STAND_Y + 0.5);
    const farther = await play('single', sceneOf({ ledgeJump: 4 }, START, [high]), upTo(), 160);
    expect(movesOf(farther.steps)).toEqual(['jumpUp', 'hang']);
  });

  it('with no room on its top is held, not climbed onto, until it is where there is room', async () => {
    // A ceiling 1 m over the top, over its left two thirds.
    const low = block('ceiling-0001', [-0.9, TOP + 1.5, -3], [1.1, 0.5, 2.5]);
    const push = (s: number): boolean => between(s, 100, 120) || between(s, 220, 240);
    const p = await play('single', sceneOf({}, START, [box, low]), upTo((s) => ({ y: push(s) ? 1 : 0, x: between(s, 130, 200) ? 1 : 0 })), 340);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    expect(firstOf(p.steps, 'climbUp')).toBeGreaterThanOrEqual(220);
    expect(p.steps[339]!.y).toBeCloseTo(TOP + STAND_Y, 2);
  });
});

describe('an edge in the air', () => {
  // A deck 3 m up whose rim is at z 0, and a second one beyond a gap, its rim at z −1.8; a run and a jump just before the gap.
  const deck = block('deck-0001', [0, 2.5, 2], [2, 0.5, 2]);
  const beyond = (top: number): Any => marked(block('beyond-0001', [0, top - 0.5, -3.8], [2, 0.5, 2]));
  const over = (s: number): Pressed => ({ y: s < 180 ? 1 : 0, jump: between(s, 110, 150), actions: { run: true } });

  it('before a jumping character is caught by its hands', async () => {
    const p = await play('single', sceneOf({}, [0, 3 + STAND_Y, 3.6], [deck, beyond(5.9)]), over, 240);
    expect(movesOf(p.steps)).toEqual(['grab', 'hang']);
    hangsAt(p.steps[239]!, 0, 5.9, -1.8 + OFF);
  });

  it('at its chest is climbed straight onto', async () => {
    const p = await play('single', sceneOf({}, [0, 3 + STAND_Y, 3.6], [deck, beyond(4.7)]), over, 240);
    expect(movesOf(p.steps)).toEqual(['climbUp']);
    expect(p.steps[239]).toMatchObject({ grounded: true });
    expect(p.steps[239]!.y).toBeCloseTo(4.7 + STAND_Y, 1);
  });

  it('under its jump is flown over', async () => {
    const p = await play('single', sceneOf({}, [0, 3 + STAND_Y, 3.6], [deck, beyond(3.7)]), over, 240);
    expect(movesOf(p.steps)).toEqual([]);
    expect(p.steps[239]).toMatchObject({ grounded: true });
    expect(p.steps[239]!.y).toBeCloseTo(3.7 + STAND_Y, 1);
  });

  it('behind it is left alone: it takes hold of what it moves toward', async () => {
    const p = await play('single', sceneOf({}, [0, 4.7 - HANDS, -2 + OFF], [marked(block('box-0001', [0, 2.35, -3], [1, 2.35, 1]))]), (s) => ({ y: s < 60 ? -1 : 0 }), 120);
    expect(movesOf(p.steps)).toEqual([]);
  });
});

describe('along an edge', () => {
  it('it goes at the ledge speed and stops a hand before the end of a placed ledge', async () => {
    const wall = block('wall-0001', [0, 3, -3], [4, 3, 1]);
    const ledge = { id: 'ledge-0001', components: { transform: T([0, TOP, -2]), ledge: { length: 2 } } };
    const p = await play('single', sceneOf({}, START, [wall, ledge]), upTo((s) => ({ x: between(s, 100, 240) ? 1 : 0 })), 240);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[130]!.along).toBeCloseTo(1.2, 5);
    expect((p.steps[150]!.x - p.steps[110]!.x) * 3).toBeCloseTo(1.2, 2);
    hangsAt(p.steps[239]!, 0.75, TOP, -2 + OFF);
    expect(p.steps[239]!.along).toBe(0);
  });

  it('it goes round every corner of a box and back to where it was, with one held input', async () => {
    const p = await play('single', sceneOf({}, START, [box]), upTo((s) => ({ x: s >= 100 ? 1 : 0 })), 1240);
    expect(p.errors).toEqual([]);
    const corners = movesOf(p.steps).filter((m) => m === 'corner').length;
    expect(corners).toBeGreaterThanOrEqual(4);
    expect(movesOf(p.steps).filter((m) => !['jumpUp', 'hang', 'corner'].includes(m))).toEqual([]);
    // It keeps its height and its distance from the sides all the way.
    for (const s of p.steps.slice(100)) {
      expect(s.y).toBeCloseTo(TOP - HANDS, 2);
      const out = Math.hypot(Math.max(0, Math.abs(s.x) - 1), Math.max(0, Math.abs(s.z + 3) - 1));
      expect(Math.abs(out - OFF)).toBeLessThan(0.015);
    }
    const sides = new Set(p.steps.filter((s) => s.move === 'hang' && s.along > 1).map((s) => Math.round(s.facing / 90) & 3));
    expect(sides.size).toBe(4);
  });

  it('it turns into an inner corner and goes on along the next wall', async () => {
    const side = marked(block('side-0001', [2, TOP / 2, -1.5], [1, TOP / 2, 2.5]));
    const p = await play('single', sceneOf({}, START, [box, side]), upTo((s) => ({ x: s >= 100 ? 1 : 0 })), 300);
    expect(movesOf(p.steps).slice(0, 4)).toEqual(['jumpUp', 'hang', 'corner', 'hang']);
    const last = p.steps[299]!;
    // Facing +X, off the side's face at x 1, and on toward +Z.
    faces(last, 90);
    expect(last.x).toBeCloseTo(1 - OFF, 2);
    expect(last.z).toBeGreaterThan(-1.4);
  });

  it('it goes round a tower with one held input', async () => {
    const tower = { id: 'tower-0001', components: { transform: T([0, TOP / 2, -3.2]), collider: { shape: { type: 'cylinder', radius: 1.2, height: TOP } }, climbable: {} } };
    const p = await play('single', sceneOf({}, START, [tower]), upTo((s) => ({ x: s >= 100 ? 1 : 0 })), 1000);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    let turned = 0;
    for (let i = 101; i < 1000; i += 1) {
      const [a, b] = [p.steps[i - 1]!, p.steps[i]!];
      expect(Math.abs(Math.hypot(b.x, b.z + 3.2) - 1.2 - OFF)).toBeLessThan(0.02);
      const d = Math.atan2(b.x, b.z + 3.2) - Math.atan2(a.x, a.z + 3.2);
      turned += Math.atan2(Math.sin(d), Math.cos(d));
    }
    expect(turned).toBeGreaterThan(1.8 * Math.PI);
  });

  it('it goes up along a sloping edge, and it is not taken farther than its hands have hold', async () => {
    const deg = 15;
    const tilt = [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];
    const beam = marked(block('beam-0001', [0, 2.3, -2.5], [1.6, 0.2, 0.5], tilt));
    const p = await play('single', sceneOf({}, START, [beam]), upTo((s) => ({ x: between(s, 100, 200) ? 1 : 0 })), 220);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    const [a, b] = [p.steps[110]!, p.steps[190]!];
    expect(b.x - a.x).toBeGreaterThan(0.7);
    expect((b.y - a.y) / (b.x - a.x)).toBeCloseTo(Math.tan((deg * Math.PI) / 180), 1);
  });
});

describe('off an edge', () => {
  it('a new push away drops from it: straight down, without taking hold again', async () => {
    const p = await play('single', sceneOf({}, START, [box]), upTo((s) => ({ y: between(s, 100, 110) ? -1 : 0 })), 200);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[101]!.move).toBeNull();
    expect(p.steps[199]).toMatchObject({ grounded: true });
    expect(p.steps[199]!.y).toBeCloseTo(STAND_Y, 2);
    expect(Math.abs(p.steps[199]!.z - (-2 + OFF))).toBeLessThan(0.3);
  });

  it('a jump with a push away leaps off, up and back', async () => {
    const p = await play('single', sceneOf({}, START, [box]), upTo((s) => ({ y: between(s, 98, 200) ? -1 : 0, jump: between(s, 98, 105) })), 200);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(Math.max(...p.steps.slice(100).map((s) => s.y))).toBeGreaterThan(TOP - HANDS + 0.5);
    expect(p.steps[199]!.z).toBeGreaterThan(-0.4);
  });

  it('a jump forward leaps to the edge above where there is no room to pull up, and a jump to the side to the one beyond a gap', async () => {
    // Two shelves in a wall, 1.4 m apart: the lower one too narrow to stand on under the wall over it.
    const wall = block('wall-0001', [0, 3, -3], [3, 3, 1]);
    const shelf = (id: string, x: number, y: number): Any => marked(block(id, [x, y - 0.1, -1.95], [0.6, 0.1, 0.05]));
    const up = await play('single', sceneOf({}, [0, STAND_Y, -1], [wall, shelf('low-0001', 0, 2.5), shelf('high-0001', 0, 3.9)]), upTo((s) => ({ y: between(s, 100, 104) ? 1 : 0, jump: between(s, 100, 104) })), 200);
    expect(movesOf(up.steps)).toEqual(['jumpUp', 'hang', 'leap', 'hang']);
    hangsAt(up.steps[199]!, 0, 3.9, -1.9 + OFF);
    expect(up.steps[199]!.object).toBe('high-0001');
    const across = await play('single', sceneOf({}, [0, STAND_Y, -1], [wall, shelf('low-0001', 0, 2.5), shelf('side-0001', 2, 2.7)]), upTo((s) => ({ x: between(s, 100, 200) ? 1 : 0, jump: between(s, 160, 164) })), 260);
    expect(movesOf(across.steps)).toEqual(['jumpUp', 'hang', 'leap', 'hang']);
    expect(across.steps[259]!.object).toBe('side-0001');
    expect(across.steps[259]!.y).toBeCloseTo(2.7 - HANDS, 2);
  });
});

describe('the page, the worker and a second run', () => {
  it('agree to the step on a way along, round, up and off', async () => {
    const scene = sceneOf({}, START, [box]);
    const script = upTo((s) => ({ x: between(s, 100, 420) ? 1 : 0, y: between(s, 440, 445) ? 1 : 0, jump: between(s, 600, 610) }));
    const [page, again, worker] = await Promise.all([play('single', scene, script, 640), play('single', scene, script, 640), play('worker', scene, script, 640)]);
    expect(movesOf(page.steps)).toEqual(['jumpUp', 'hang', 'corner', 'hang', 'climbUp']);
    expect(again.digests).toEqual(page.digests);
    expect(worker.digests).toEqual(page.digests);
    expect(worker.errors).toEqual([]);
  });
});
