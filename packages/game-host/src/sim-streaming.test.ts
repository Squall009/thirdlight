/** The worlds' streaming between a simulation's ticks: after the answer, then on in turns until the next tick. */
import { nextTask } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { SimStreaming } from './sim-streaming';

/** Turns enough for all that could follow. */
const turns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((done) => nextTask(done));
};

/** Worlds with `left` rounds that find no room after an answer. */
function worlds(left: number): { streaming: SimStreaming; ran: number[]; state: { left: number; runs: boolean } } {
  const ran: number[] = [];
  const state = { left, runs: true };
  const streaming = new SimStreaming(() => state.runs);
  streaming.take((ms) => {
    ran.push(ms);
    if (ms === 0) state.left--;
    return state.left > 0;
  });
  return { streaming, ran, state };
}

describe('SimStreaming', () => {
  it('runs what fits after an answer, and the rest a round a task while nothing else is to do', async () => {
    const { streaming, ran } = worlds(5);
    streaming.answered();
    expect(ran.length).toBe(1);
    expect(ran[0]).toBeGreaterThan(0);
    await turns(20);
    expect(ran.slice(1)).toEqual([0, 0, 0, 0, 0]);
  });

  it('goes on in one chain of turns however many ticks come while rounds are left', async () => {
    const { streaming, ran, state } = worlds(1000);
    for (let i = 0; i < 10; i++) streaming.answered();
    await turns(20);
    // A chain for each tick would have run ten rounds a turn.
    expect(ran.filter((ms) => ms === 0).length).toBeLessThanOrEqual(21);
    state.left = 0;
    await turns(3);
    const done = ran.length;
    await turns(5);
    expect(ran.length).toBe(done);
  });

  it('streams nothing on once the game has ended, nor for a step nobody waits for', async () => {
    const ended = worlds(5);
    ended.streaming.answered();
    ended.state.runs = false;
    await turns(10);
    expect(ended.ran.length).toBe(1);
    const hidden = worlds(5);
    hidden.streaming.hidden();
    await turns(10);
    expect(hidden.ran.length).toBe(1);
  });
});
