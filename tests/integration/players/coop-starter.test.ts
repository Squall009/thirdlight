/**
 * The co-op starter's course, made as a user makes the project and gone
 * through from its start to its end by players who go by what they see and
 * press what a person would.
 */
import type { ActionFrame } from '@thirdlight/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startHarness, type Harness } from '../m22-worker/harness';
import { madeGame, type Any, type Game } from '../shooter/kit';
import { party, type Doing, type Party } from './party';

let game: Game;
beforeAll(async () => {
  game = await madeGame('starter-coop');
}, 120_000);
afterAll(() => game?.dispose());

const [ONE, TWO] = [1, 2];
/** Behind the wall the gate is in. */
const isThrough = (p: Party, slot: number): boolean => p.at(slot)[2] < 7;
/** What a color's plates move is out of the way, or in its place. */
const isOpen = (p: Party, name: string, y: number) => (): boolean => Math.abs(p.where(name)[1] - y) < 0.05;
const GATE_DOWN = -0.85;
const GATE_SHUT = 0.75;
const BRIDGE_UP = -0.2;
const BRIDGE_DOWN = -6.2;
const LIFT_DOWN = -0.2;

/** From an island over the stone that goes to and fro beside it to the middle one (`side`: -1 for the left way). */
function* overTheStone(p: Party, slot: number, side: -1 | 1, name: string): Doing {
  const stone = (): readonly [number, number, number] => p.where(`Stone: ${name}`);
  yield* p.walk(slot, 8.5 * side, -8);
  yield* p.until('the stone', () => Math.abs(stone()[2] + 8) < 0.5);
  yield* p.leap(slot, () => 6 * side, () => stone()[2]);
  yield* p.until('the stone again', () => Math.abs(stone()[2] + 8) < 1);
  yield* p.leap(slot, () => 3 * side, () => -8);
}

/** From the middle with the lift onto the gold; `x` keeps two apart. */
function* up(p: Party, slot: number, x: number): Doing {
  yield* p.walk(slot, x, -10.5);
  yield* p.walk(slot, x, -14);
  yield* p.until('the lift to be up', () => p.at(slot)[1] > 4.85);
  yield* p.walk(slot, x, -20.5);
}

/** The first of two: holds the gate, takes the left way. */
function* first(p: Party): Doing {
  yield* p.wait(0.3);
  p.comes(TWO, second);
  yield* p.walk(ONE, -2.4, 10.4);
  yield* p.until('the second on the other plate', () => Math.hypot(p.at(TWO)[0] - 2.4, p.at(TWO)[2] - 3.2) < 0.5);
  yield* p.walk(ONE, 0, 9.6);
  yield* p.until('the gate', isOpen(p, 'Gate', GATE_DOWN));
  yield* p.walk(ONE, 0, 5);
  yield* p.walk(ONE, -3, 4);
  yield* p.walk(ONE, -12, 3);
  yield* p.until('the left bridge', isOpen(p, 'Bridge: left', BRIDGE_UP));
  yield* p.walk(ONE, -12, -8);
  yield* p.until('the second over the right bridge', () => p.at(TWO)[2] < -5);
  yield* overTheStone(p, ONE, -1, 'left');
  yield* up(p, ONE, -1);
}

/** The second: goes through the gate and holds it from behind, takes the right way. */
function* second(p: Party): Doing {
  yield* p.until('the gate', isOpen(p, 'Gate', GATE_DOWN));
  yield* p.walk(TWO, 0, 9.6);
  yield* p.walk(TWO, 0, 6);
  yield* p.walk(TWO, 2.4, 3.2);
  yield* p.until('the first to be through', () => isThrough(p, ONE));
  yield* p.walk(TWO, 3, 4);
  yield* p.walk(TWO, 12, 4);
  yield* p.until('the first over the left bridge', () => p.at(ONE)[2] < -5);
  yield* p.until('the right bridge', isOpen(p, 'Bridge: right', BRIDGE_UP));
  yield* p.walk(TWO, 12, 1);
  yield* p.walk(TWO, 12, -6);
  yield* overTheStone(p, TWO, 1, 'right');
  yield* up(p, TWO, 1);
}

/** One alone: each plate on the way first, then what it moved. */
function* alone(p: Party): Doing {
  yield* p.walk(ONE, -2.4, 10.4);
  yield* p.walk(ONE, 0, 9.6);
  yield* p.until('the gate', isOpen(p, 'Gate', GATE_DOWN));
  yield* p.walk(ONE, 0, 5);
  yield* p.walk(ONE, 3, 4);
  yield* p.walk(ONE, 12, 4);
  yield* p.walk(ONE, 3, 4);
  yield* p.walk(ONE, -12, 3.5);
  yield* p.until('the left bridge', isOpen(p, 'Bridge: left', BRIDGE_UP));
  yield* p.walk(ONE, -12, -8);
  yield* overTheStone(p, ONE, -1, 'left');
  yield* up(p, ONE, 0);
}

/** The first stays near the start; the second runs off the edge, and later leaves. */
function* stays(p: Party): Doing {
  p.comes(TWO, function* falls(): Doing {
    yield* p.wait(0.2);
    while (p.at(TWO)[1] > -1) yield { x: 1 };
    yield* p.until('the ground', () => p.at(TWO)[1] > 0);
    yield* p.wait(0.5);
    yield* p.tap('leave');
  });
  yield* p.wait(4);
  yield* p.tap('leave');
  yield* p.wait(60);
}

/** The run of the same buttons in the worker, step by step. */
async function inTheWorker(frames: readonly ActionFrame[]): Promise<string[]> {
  const h = await startHarness('worker', { ...game.config, digestSteps: true, replay: frames });
  try {
    // Some steps in each frame: the worker does not wait for the page to look.
    for (let i = 4; i <= frames.length + 4 && h.digests.length < frames.length - 1; i += 4) await h.tick(10 + i / 120);
    return h.digests.slice(0, frames.length - 1);
  } finally {
    await h.dispose();
  }
}

const errorsOf = (h: Harness): unknown[] => {
  const d = h.rt.getDiagnostics() as Any;
  return d.ok === true ? d.diagnostics.errors : [d];
};

describe('the co-op starter\'s course', () => {
  it('is gone through by two, who part and meet again', async () => {
    const { p, h } = await party(game, first);
    /** What was on the screen, in the order it came: how far the picture was split, and what the lift said. */
    const pictures: string[] = [];
    const lift: string[] = [];
    const into = (list: string[], now: string): void => void (now !== list.at(-1) && list.push(now));
    try {
      await p.play(h, () => {
        const [a, b] = [p.at(ONE), p.at(TWO)];
        const where = b[1] < -100 ? 'alone' : a[2] > 5 || b[2] > 5 ? 'before the gate' : Math.abs(a[0]) > 11 && Math.abs(b[0]) > 11 ? 'on the two ways' : Math.abs(a[0]) < 2 && Math.abs(b[0]) < 2 && a[2] < -9 && b[2] < -9 ? 'at the lift' : '';
        if (where !== '' && (p.split === 0 || p.split === 1)) into(pictures, `${where}: ${p.split === 0 ? 'one' : 'one each'}`);
        into(lift, p.screen(ONE, 'team.lift') as string);
        return p.shown.includes('done');
      }, 60);
      expect(errorsOf(h)).toEqual([]);
      expect(pictures).toEqual(['alone: one', 'before the gate: one', 'on the two ways: one each', 'at the lift: one']);
      // It waits until both are on it.
      expect(lift).toEqual(['The lift waits for everybody', '1 of 2 aboard', '']);
      expect([ONE, TWO].map((s) => p.screen(s, 'me.name'))).toEqual(['[color=#ff7a66]Player 1[/color]', '[color=#6cb0ff]Player 2[/color]']);
      const coins = [ONE, TWO].map((s) => p.screen(s, 'me.coins') as number);
      expect(Math.min(...coins)).toBeGreaterThan(0);
      expect(p.screen(ONE, 'team.coins')).toBe(coins[0]! + coins[1]!);
      expect(p.screen(ONE, 'team.time')).toMatch(/^0:[1-4]\d$/);

      // Once more: whoever presses it, everybody is back at the start, and so is everything else.
      p.rest();
      p.clicks(TWO, 'done', 'again');
      await p.play(h, isOpen(p, 'Lift', LIFT_DOWN), 5);
      expect(p.shown).toEqual([]);
      for (const s of [ONE, TWO]) expect(p.at(s)[2]).toBeCloseTo(14, 0);
      expect(['team.time', 'team.coins', 'me.coins'].map((path) => p.screen(TWO, path))).toEqual(['0:00', 0, 0]);
      expect([p.where('Gate')[1], p.where('Bridge: left')[1], p.where('Bridge: right')[1]].map((y) => y.toFixed(2))).toEqual([GATE_SHUT, BRIDGE_DOWN, BRIDGE_DOWN].map((y) => y.toFixed(2)));
      expect(errorsOf(h)).toEqual([]);
      expect(await inTheWorker(p.frames)).toEqual(h.digests.slice(0, p.frames.length - 1));
    } finally {
      await h.dispose();
    }
  }, 120_000);

  it('is gone through by one alone: a plate stays down once they have stepped on it', async () => {
    const { p, h } = await party(game, alone);
    try {
      await p.play(h, () => p.shown.includes('done'), 60);
      expect(errorsOf(h)).toEqual([]);
      expect(p.split).toBe(0);
      expect(p.screen(ONE, 'team.coins')).toBe(p.screen(ONE, 'me.coins'));
    } finally {
      await h.dispose();
    }
  }, 120_000);

  it('puts back who falls, lets a friend go and come back, and each reads the sign they are at', async () => {
    const { p, h } = await party(game, stays);
    const signs = (): string[] => [ONE, TWO].map((s) => (p.screen(s, 'me.sign') as { text: string } | null)?.text.split(' ').slice(0, 2).join(' ') ?? '');
    try {
      await p.play(h, () => p.at(TWO)[0] > 3, 5);
      expect(signs()).toEqual(['[b]Start[/b] on', '']);
      // The second runs off the island's edge and is back on it a moment later, not at its very edge.
      await p.play(h, () => p.at(TWO)[1] < -2, 5);
      await p.play(h, () => p.at(TWO)[1] > 0, 1);
      await p.play(h, () => p.grounded(TWO), 1);
      const [x, y, z] = p.at(TWO);
      expect([x > 1 && x < 4, y.toFixed(1), z.toFixed(1)]).toEqual([true, '0.9', '14.0']);

      // Select: the second is gone, and the first has the screen to themselves. Start: they are there again, near the first.
      await p.play(h, () => p.characterOf(TWO) === null, 5);
      expect(p.split).toBe(0);
      p.comes(TWO, function* idle() { yield* p.wait(60); });
      await p.play(h, () => p.characterOf(TWO) !== null, 5);
      await p.play(h, () => p.screen(TWO, 'me.name') !== undefined, 1);
      expect(Math.hypot(p.at(TWO)[0] - p.at(ONE)[0], p.at(TWO)[2] - p.at(ONE)[2])).toBeLessThan(4);
      // The first player at a machine stays, whatever they press.
      expect(p.characterOf(ONE)).not.toBeNull();
      expect(errorsOf(h)).toEqual([]);
    } finally {
      await h.dispose();
    }
  }, 120_000);
});
