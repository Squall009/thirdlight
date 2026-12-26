/**
 * Holds that move, through the production composition: a character that hangs
 * from a wagon, a lift or something that comes at it keeps its place on it,
 * moves along it at its own speed, climbs onto it and stands on it; a ledge
 * placed on a mover's child and the collider of a mover's child move with the
 * mover; the rest of what moves alike does not push who holds it. Page and
 * worker agree to the step.
 */
import { describe, expect, it } from 'vitest';

import { block, firstOf, marked, movesOf, play, sceneOf, STAND_Y, T, type Any, type Played, type Pressed } from './kit';

const HANDS = 1.15;
const OFF = 0.33;
const TOP = 2.7;
const START = [0, STAND_Y, -1];
const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
const box = marked(block('box-0001', [0, TOP / 2, -3], [1, TOP / 2, 1]));
/** An object that goes to and fro between where it is and `by` metres from there, at `speed` m/s. */
const moving = (e: Any, by: number[], speed = 1): Any => ({ ...e, components: { ...e.components, mover: { waypoints: [by], speed, mode: 'pingpong' } } });
const upTo = (then: (s: number) => Pressed = () => ({})) => (s: number): Pressed => (s < 60 ? { y: 1, jump: between(s, 30, 40) } : then(s));
const hung = async (things: Any[], script: (s: number) => Pressed, steps: number): Promise<Played> => play('single', sceneOf({}, START, things), script, steps);
/** Where the mover is after a step, for a way it has not turned back on yet. */
const gone = (step: number, speed = 1): number => ((step + 1) / 120) * speed;

describe('an edge that moves', () => {
  it('to the side, up or toward it carries who hangs from it, at its place', async () => {
    for (const by of [[6, 0, 0], [-6, 0, 0], [0, 6, 0], [0, 0, 3]]) {
      const p = await hung([moving(box, by)], upTo(), 300);
      expect(p.errors).toEqual([]);
      expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
      const from = firstOf(p.steps, 'hang') + 5;
      const unit = by.map((v) => Math.sign(v));
      for (let i = from + 1; i < 300; i += 1) {
        const [a, b] = [p.steps[i - 1]!, p.steps[i]!];
        expect(Math.hypot(b.x - a.x - unit[0]! / 120, b.y - a.y - unit[1]! / 120, b.z - a.z - unit[2]! / 120)).toBeLessThan(5e-4);
      }
      // Its hands on the edge, its body off the side.
      expect(p.steps[299]!.y).toBeCloseTo(TOP + unit[1]! * gone(299) - HANDS, 1);
      expect(p.steps[299]!.z).toBeCloseTo(-2 + unit[2]! * gone(299) + OFF, 1);
    }
  });

  it('is moved along at its own speed, climbed onto, and stood on', async () => {
    const p = await hung([moving(box, [6, 0, 0])], upTo((s) => ({ x: between(s, 100, 140) ? -1 : 0, y: between(s, 200, 205) ? 1 : 0 })), 420);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    // 1.2 m/s to the left on a wagon that goes 1 m/s to the right.
    expect((p.steps[135]!.x - p.steps[105]!.x) * 4).toBeCloseTo(-0.2, 2);
    const [a, b] = [p.steps[340]!, p.steps[419]!];
    expect(a).toMatchObject({ move: null, grounded: true });
    expect(b).toMatchObject({ move: null, grounded: true });
    expect(b.y).toBeCloseTo(TOP + STAND_Y, 2);
    expect((b.x - a.x) / 79 * 120).toBeCloseTo(1, 2);
  });

  it('sets it down on the floor when it goes down', async () => {
    const p = await hung([moving(box, [0, -2, 0])], upTo(), 220);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    const end = p.steps.findIndex((s, i) => i > firstOf(p.steps, 'hang') && s.move === null);
    expect(p.steps[end]!.y).toBeCloseTo(STAND_Y, 1);
    expect(p.steps[219]).toMatchObject({ move: null, grounded: true });
  });
});

describe('what a moving thing carries', () => {
  it('a ledge placed on it moves with it, and so does who holds it', async () => {
    // A wagon whose wall is blank; its ledge is an object under it.
    const wagon = moving(block('wagon-0001', [0, 4, -3], [3, 4, 1]), [6, 0, 0]);
    const ledge = { id: 'ledge-0001', parentId: 'wagon-0001', components: { transform: T([0, -1.4, 1]), ledge: { length: 2 } } };
    const p = await hung([wagon, ledge], upTo((s) => ({ x: between(s, 120, 280) ? -1 : 0 })), 300);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    expect(p.steps[299]).toMatchObject({ object: 'ledge-0001', move: 'hang' });
    // At the ledge's left end, a hand before it, wherever the wagon has taken that.
    expect(p.steps[299]!.x).toBeCloseTo(gone(299) - 0.75, 1);
    expect(p.steps[299]!.y).toBeCloseTo(2.6 - HANDS, 2);
  });

  it('the rest of it does not push who hangs beside it', async () => {
    // A cabin with a side wall that stands out beside the character, 5 cm from its body.
    const cabin = moving(box, [6, 0, 0]);
    const fin = { id: 'fin-0001', parentId: 'box-0001', components: { transform: T([-0.45, 0, 1.4]), collider: { shape: { type: 'box', hx: 0.1, hy: 1.35, hz: 0.4 } } } };
    const p = await hung([cabin, fin], upTo(), 260);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    const [a, b] = [p.steps[120]!, p.steps[259]!];
    expect((b.x - a.x) / 139 * 120).toBeCloseTo(1, 2);
    expect(b.move).toBe('hang');
  });
});

describe('the page and the worker', () => {
  it('agree to the step on a way along, round and onto a lift', async () => {
    const scene = sceneOf({}, START, [moving(box, [2, 3, 0], 0.8)]);
    const script = upTo((s) => ({ x: between(s, 100, 330) ? 1 : 0, y: 0, ...(between(s, 360, 365) ? { x: -1 } : {}) }));
    const [page, worker] = await Promise.all([play('single', scene, script, 520), play('worker', scene, script, 520)]);
    expect(movesOf(page.steps)).toEqual(['jumpUp', 'hang', 'corner', 'hang', 'climbUp']);
    expect(worker.digests).toEqual(page.digests);
    expect(worker.errors).toEqual([]);
  });
});
