import { describe, expect, it } from 'vitest';

import { ARGS_PASS, ARGS_STRIDE } from './occlusion-dispatches';
import { ASKED_COPIES, ASKED_COVER, ASKED_FIRST, ASKED_LATE, ASKED_OWNER, ASKED_TERRAIN, ASKED_WHOLE, RowAnswers } from './row-answers';

/** The arguments of a table whose rows drew `drawn` copies in the first pass and in the second, by place. */
function argsOf(drawn: ReadonlyMap<number, readonly [number, number]>): Uint32Array {
  const args = new Uint32Array(ARGS_STRIDE * 16);
  for (const [place, [first, second]] of drawn) {
    args[place * ARGS_STRIDE + 1] = first;
    args[place * ARGS_STRIDE + ARGS_PASS + 1] = second;
  }
  return args;
}

describe('what is read back of the culler\'s table', () => {
  it('counts each row where it stood when it was asked for', () => {
    const answers = new RowAnswers();
    const heard: [string, number, number][] = [];
    const whole = (name: string) => ({ answer: (seen: number, asked: number) => void heard.push([name, seen, asked]) });
    answers.begin();
    // Two instanced draws (the second terrain, drawn in the second pass alone), a set's list and another mesh of it, a
    // cover's, and two draws tested whole: one in its second pass, which no view saw.
    answers.ask(7, ASKED_FIRST | ASKED_LATE, 10, null);
    answers.ask(2, ASKED_TERRAIN, 5, null);
    answers.ask(4, ASKED_COPIES | ASKED_FIRST | ASKED_OWNER | ASKED_LATE, 0, null);
    answers.ask(5, ASKED_COPIES | ASKED_FIRST, 0, null);
    answers.ask(9, ASKED_COPIES | ASKED_OWNER | ASKED_COVER, 0, null);
    answers.ask(0, ASKED_WHOLE | ASKED_FIRST, 0, whole('near'));
    answers.ask(12, ASKED_WHOLE, 0, whole('hidden'));
    expect(answers.length).toBe(7);
    const args = argsOf(new Map([[7, [6, 1]], [2, [99, 2]], [4, [20, 3]], [5, [20, 3]], [9, [99, 40]], [0, [3, 0]], [12, [2, 0]]]));
    expect(answers.tally(args, 3, 1)).toEqual({
      tested: 15,
      drawn1: 6,
      drawn2: 3,
      pass1Left: 4,
      whole: { tested: 2, second: 1, culled: 1 },
      terrain: { tested: 5, culled: 3 },
      copies: { drawn: 23, coverDrawn: 40 },
    });
    expect(answers.late).toBe(4);
    expect(heard).toEqual([['near', 3, 3], ['hidden', 2, 3]]);
    // Nothing is held on to once it is counted.
    expect([answers.length, answers.tally(args, 3, 1).tested, answers.late]).toEqual([0, 0, 0]);
  });
});
