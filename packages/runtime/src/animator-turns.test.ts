/** When animators run: near a player in every step, far away a few times a second, each for all the time since. */
import { describe, expect, it } from 'vitest';

import { AnimatorTurns, type Turning } from './animator-turns';
import { NearPlayers } from './near-players';

const HZ = 120;

interface One extends Turning {
  x: number;
  busy: boolean;
}

/** `n` of them, `gap` metres apart along x, and a player at the first. */
function row(n: number, gap: number) {
  const player = { x: 0 };
  const players = new NearPlayers(60, HZ, (add) => add(player.x, 0));
  const turns = new AnimatorTurns<One, string>(players, {
    see: (one, at) => {
      at.x = one.x;
      at.z = 0;
      return true;
    },
    reach: () => 0,
    busy: (one) => one.busy,
  });
  const made = (i: number): One => ({ id: `n${String(i).padStart(5, '0')}`, near: false, ran: 0, x: i * gap, busy: false });
  const ones = Array.from({ length: n }, (_, i) => made(i));
  for (const one of ones) turns.add(one);
  /** A step: how many steps each that ran in it went on by. */
  const step = (): Map<One, number> => {
    const ran = new Map<One, number>();
    players.step();
    turns.step((one, steps) => {
      expect(ran.has(one), 'once in a step').toBe(false);
      ran.set(one, steps);
    });
    return ran;
  };
  return { player, players, turns, ones, made, step };
}

describe('whose turn it is', () => {
  it('those near a player run in every step, the others a few times a second, a thirtieth of them in each', () => {
    const { ones, step } = row(3000, 10);
    expect(step().size, 'all of them in the first step').toBe(3000);
    const went = new Map(ones.map((one) => [one, [] as number[]]));
    for (let i = 0; i < HZ; i += 1) {
      const ran = step();
      expect(ran.size).toBeLessThanOrEqual(3000 / 30 + 8);
      for (const [one, steps] of ran) went.get(one)!.push(steps);
    }
    for (const [one, steps] of went) {
      if (one.x <= 60) expect(steps).toEqual(Array.from({ length: HZ }, () => 1));
      else {
        expect(steps.length).toBe(4);
        expect(Math.max(...steps)).toBe(30);
      }
    }
  });

  it('nobody misses a step of the time, whatever a player does', () => {
    const { player, turns, ones, step } = row(400, 5);
    const went = new Map(ones.map((one) => [one, 0]));
    for (let i = 0; i < 600; i += 1) {
      player.x = i < 200 ? i * 0.25 : i < 400 ? 1500 - i : 700 + 300 * Math.sin(i);
      for (const [one, steps] of step()) went.set(one, went.get(one)! + steps);
    }
    for (const one of ones) expect(went.get(one)! + turns.ago(one)).toBe(600);
  });

  it('one that comes later runs in the next step, and one with whom something begins to go on in that very one', () => {
    const { turns, ones, made, step } = row(300, 10);
    for (let i = 0; i < 50; i += 1) step();
    const late = made(5000);
    turns.add(late);
    expect(step().get(late)).toBe(1);
    const far = ones.find((one) => one.x > 500 && turns.ago(one) === 12)!;
    far.busy = true;
    turns.joins(far);
    expect(step().get(far)).toBe(13);
    for (let i = 0; i < 90; i += 1) expect(step().get(far)).toBe(1);
    far.busy = false;
    const ran = Array.from({ length: 90 }, () => step().get(far) ?? 0);
    expect(ran.filter((steps) => steps > 0).length).toBeLessThan(35);
    turns.remove(far);
    for (let i = 0; i < 40; i += 1) expect(step().has(far)).toBe(false);
  });
});

describe('what is told later', () => {
  it('is told in the step it was meant for, in the order it was said, and once', () => {
    const { turns, step } = row(1, 1);
    step();
    turns.tell('left', 3);
    turns.tell('right', 1);
    turns.tell('too', 3);
    const told: string[][] = [];
    for (let i = 0; i < 4; i += 1) {
      step();
      told.push([...turns.told()], [...turns.told()]);
    }
    expect(told).toEqual([['right'], [], [], [], ['left', 'too'], [], [], []]);
    turns.tell('never', 1);
    turns.forget();
    step();
    expect(turns.told()).toEqual([]);
  });
});
