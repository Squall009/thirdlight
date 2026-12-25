import { describe, expect, it } from 'vitest';

import { WorkInHand, isSteps, runSteps, type Steps } from './steps';

/** Work of `n` steps that ends in `name`; `done` counts the steps taken. */
function* work(name: string, n: number, done?: string[]): Steps<string> {
  for (let i = 0; i < n; i += 1) {
    done?.push(name);
    yield;
  }
  return name;
}
/** Time for `n` more steps. */
const time = (n: number): (() => boolean) => () => n-- > 0;

describe('work in steps', () => {
  it('ends in the same result at once or a step at a time', () => {
    expect(runSteps(work('a', 5))).toBe('a');
    expect(runSteps(work('b', 0))).toBe('b');
    expect(isSteps(work('a', 1))).toBe(true);
    expect(isSteps({ next: 1 } as unknown)).toBe(false);
    expect(isSteps(null)).toBe(false);
  });
});

describe('work in hand', () => {
  it('goes on from frame to frame while it is asked for, and hands its result out once', () => {
    const hand = new WorkInHand<string, string>();
    const done: string[] = [];
    // Beginning it takes a look at the time, each step another.
    expect(hand.take('k', () => work('a', 6, done), time(3))).toBeNull();
    expect(done).toHaveLength(2);
    expect(hand.take('k', () => work('other', 1), time(4))).toBeNull();
    expect(done).toHaveLength(6);
    expect(hand.take('k', () => work('other', 1), time(1))).toBe('a');
    // Taken: asked for again, it is made again.
    expect(hand.take('k', () => work('b', 1), time(9))).toBe('b');
    // No time at all: nothing is begun.
    expect(hand.take('k', () => work('c', 1), time(0))).toBeNull();
    expect(hand.take('k', () => work('d', 0), time(9))).toBe('d');
  });

  it('ends what it began though others are asked for before it, so none waits for ever', () => {
    const hand = new WorkInHand<string, string>();
    expect(hand.take('first', () => work('first', 5), time(3))).toBeNull();
    const got: string[] = [];
    // Each frame asks for another before it, and has time for two steps.
    for (let frame = 0; frame < 40 && !got.includes('first'); frame += 1) {
      const more = time(2);
      hand.goOn(more);
      for (const key of [`new ${frame}`, 'first']) {
        const made = hand.take(key, () => work(key, 5), more);
        if (made !== null) got.push(made);
      }
      hand.dropMade();
    }
    expect(got).toEqual(['first']);
  });

  it('takes a step in each frame that has no time for it at all, the first one too', () => {
    const hand = new WorkInHand<string, string>();
    const got: string[] = [];
    const done: string[] = [];
    let frames = 0;
    for (; got.length < 3 && frames < 40; frames += 1) {
      hand.goOn(time(0));
      for (const key of ['a', 'b', 'c'].filter((k) => !got.includes(k))) {
        const made = hand.take(key, () => work(key, 3, done), time(0));
        if (made !== null) got.push(made);
      }
      hand.dropMade();
      // One, however many are asked for.
      expect(done.length).toBeLessThanOrEqual(frames + 1);
    }
    expect(got).toEqual(['a', 'b', 'c']);
    // Three steps and the end of each.
    expect(frames).toBe(12);
  });

  it('makes room when nothing asks for what it made', () => {
    const hand = new WorkInHand<string, string>();
    hand.take('left', () => work('left', 3), time(2));
    hand.goOn(time(9));
    expect(hand.take('next', () => work('next', 1), time(9))).toBeNull();
    hand.dropMade();
    expect(hand.take('next', () => work('next', 1), time(9))).toBe('next');
    // What is under way stays.
    hand.take('slow', () => work('slow', 3), time(2));
    hand.dropMade();
    expect(hand.take('slow', () => work('never', 1), time(9))).toBe('slow');
  });
});
