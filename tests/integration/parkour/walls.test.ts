/**
 * Walls a character climbs, through the production composition: it takes hold
 * of one it pushes into for a moment or jumps onto, climbs it at its climb
 * speed the way the input points, round its corners, down to the ground and
 * over its top; it goes from an edge onto the wall under it, leaps off with a
 * jump, and leaves alone what it may not climb. Page and worker agree to the
 * step.
 */
import { describe, expect, it } from 'vitest';

import { block, firstOf, marked, movesOf, play, sceneOf, STAND_Y, T, type Pressed } from './kit';

const OFF = 0.33;
const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
/** A wall 6 m high whose face is at z −2. */
const wall = marked(block('wall-0001', [0, 3, -3], [1, 3, 1]), { walls: true });
const START = [0, STAND_Y, -1];

describe('a wall that may be climbed', () => {
  it('is taken hold of by pushing into it for a moment, climbed at the climb speed, and climbed over', async () => {
    const p = await play('single', sceneOf({}, START, [wall]), (s) => ({ y: s < 420 ? 1 : 0 }), 460);
    expect(p.errors).toEqual([]);
    expect(movesOf(p.steps)).toEqual(['grab', 'wall', 'climbUp']);
    const at = firstOf(p.steps, 'wall');
    const [a, b] = [p.steps[at + 20]!, p.steps[at + 80]!];
    expect(b.y - a.y).toBeCloseTo(1, 2);
    expect(b).toMatchObject({ grounded: false, up: 2, along: 0 });
    expect(b.z).toBeCloseTo(-2 + OFF, 2);
    const last = p.steps[459]!;
    expect(last).toMatchObject({ move: null, grounded: true });
    expect(last.y).toBeCloseTo(6 + STAND_Y, 2);
  });

  it('is not taken hold of in passing: along it, or pushing into it for less than a moment', async () => {
    const along = await play('single', sceneOf({}, [-0.9, STAND_Y, -1.68], [wall]), (s) => ({ x: s < 120 ? 0.9 : 0, y: s < 120 ? 0.4 : 0 }), 140);
    expect(movesOf(along.steps)).toEqual([]);
    const touch = await play('single', sceneOf({}, [0, STAND_Y, -1.68], [wall]), (s) => ({ y: s < 12 ? 1 : 0 }), 60);
    expect(movesOf(touch.steps)).toEqual([]);
  });

  it('holds who stops, takes them slantwise at the same speed, and sets them down on the ground', async () => {
    // Up, a stop, up to the right, a stop, and down.
    const p = await play('single', sceneOf({}, START, [marked(block('wall-0001', [0, 3, -3], [4, 3, 1]), { walls: true })]), (s) => ({ y: s < 150 || between(s, 200, 260) ? 1 : between(s, 300, 500) ? -1 : 0, x: between(s, 200, 260) ? 1 : 0 }), 520);
    expect(movesOf(p.steps)).toEqual(['grab', 'wall']);
    expect(Math.hypot(p.steps[195]!.x - p.steps[155]!.x, p.steps[195]!.y - p.steps[155]!.y)).toBeLessThan(1e-3);
    const [a, b] = [p.steps[210]!, p.steps[250]!];
    expect(Math.hypot(b.x - a.x, b.y - a.y) * 3).toBeCloseTo(2, 2);
    expect(b.x - a.x).toBeCloseTo(b.y - a.y, 3);
    expect(p.steps[519]).toMatchObject({ move: null, grounded: true });
    expect(p.steps[519]!.y).toBeCloseTo(STAND_Y, 2);
  });

  it('goes on round its corners with one held input, and round a tower', async () => {
    const round = (s: number): Pressed => ({ y: s < 130 ? 1 : 0, x: s >= 150 ? 1 : 0 });
    const p = await play('single', sceneOf({}, START, [wall]), round, 900);
    expect(movesOf(p.steps).filter((m) => m === 'corner').length).toBeGreaterThanOrEqual(4);
    for (const s of p.steps.slice(150)) {
      expect(s.y).toBeCloseTo(p.steps[150]!.y, 2);
      expect(Math.abs(Math.hypot(Math.max(0, Math.abs(s.x) - 1), Math.max(0, Math.abs(s.z + 3) - 1)) - OFF)).toBeLessThan(0.015);
    }
    const tower = { id: 'tower-0001', components: { transform: T([0, 3, -3.2]), collider: { shape: { type: 'cylinder', radius: 1.2, height: 6 } }, climbable: { walls: true } } };
    const t = await play('single', sceneOf({}, START, [tower]), round, 700);
    expect(movesOf(t.steps)).toEqual(['grab', 'wall']);
    expect(new Set(t.steps.slice(150).map((s) => Math.round(s.facing / 90) & 3)).size).toBe(4);
  });

  it('is leapt off with a jump, and jumped onto from the ground', async () => {
    const p = await play('single', sceneOf({}, START, [wall]), (s) => ({ y: s < 60 ? 1 : 0, jump: between(s, 30, 40) || between(s, 120, 130) }), 240);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'wall']);
    expect(p.steps[119]!.move).toBe('wall');
    expect(p.steps[122]!.move).toBeNull();
    expect(Math.max(...p.steps.slice(120).map((s) => s.y))).toBeGreaterThan(p.steps[119]!.y + 0.5);
    expect(p.steps[239]!.z).toBeGreaterThan(-1);
  });

  it('under an edge is taken from the edge with a push down, and the edge again from it', async () => {
    const high = marked(block('wall-0001', [0, 1.35, -3], [1, 1.35, 1]), { walls: true });
    // Up to the edge, down onto the wall and to the ground.
    const p = await play('single', sceneOf({}, START, [high]), (s) => ({ y: s < 60 ? 1 : between(s, 100, 200) ? -1 : 0, jump: between(s, 30, 40) }), 240);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'wall']);
    expect(p.steps[239]).toMatchObject({ move: null, grounded: true });
  });

  it('is climbed as far as it goes where its top is closed', async () => {
    const lid = block('lid-0001', [0, 6.5, -2.2], [2, 0.5, 2]);
    const p = await play('single', sceneOf({}, START, [wall, lid]), (s) => ({ y: s < 500 ? 1 : 0 }), 520);
    expect(movesOf(p.steps)).toEqual(['grab', 'wall']);
    // Its head is under the lid.
    expect(p.steps[519]!.y).toBeGreaterThan(6 - 0.9 - 0.3);
    expect(p.steps[519]!.y).toBeLessThan(6 - 0.9);
  });
});

describe('a wall that may not be climbed', () => {
  it('is walked into: unmarked, marked for its edge only, or with the controller\'s climbing off', async () => {
    const push = (s: number): Pressed => ({ y: s < 160 ? 1 : 0, jump: between(s, 100, 110) });
    const plain = block('wall-0001', [0, 3, -3], [1, 3, 1]);
    for (const [controller, thing] of [[{}, plain], [{}, marked(plain)], [{ wallClimb: 'off' }, wall]] as const) {
      const p = await play('single', sceneOf(controller, START, [thing]), push, 200);
      expect(movesOf(p.steps)).toEqual([]);
    }
    const any = await play('single', sceneOf({ wallClimb: 'any' }, START, [plain]), push, 100);
    expect(movesOf(any.steps)).toEqual(['grab', 'wall']);
  });
});

describe('the page and the worker', () => {
  it('agree to the step on a climb round a corner, off and up again', async () => {
    const scene = sceneOf({}, START, [wall]);
    const script = (s: number): Pressed => ({ y: s < 130 || between(s, 500, 900) ? 1 : 0, x: between(s, 150, 330) ? 1 : 0, jump: between(s, 400, 410) });
    const [page, worker] = await Promise.all([play('single', scene, script, 900), play('worker', scene, script, 900)]);
    expect(movesOf(page.steps).slice(0, 4)).toEqual(['grab', 'wall', 'corner', 'wall']);
    expect(worker.digests).toEqual(page.digests);
    expect(worker.errors).toEqual([]);
  });
});
