import { describe, expect, it } from 'vitest';

import { StreamRounds } from './voxel-stream-rounds';

/** Rounds of `cost` ms each on a clock of their own; how many ran. */
function rig(cost: number) {
  let now = 0;
  let ran = 0;
  const rounds = new StreamRounds(() => now);
  const steps = (n: number): void => {
    for (let i = 0; i < n; i += 1) {
      rounds.step();
      rounds.add(() => {
        ran += 1;
        now += cost;
      });
    }
  };
  return { rounds, steps, ran: () => ran };
}

describe('the streaming rounds a host runs between steps', () => {
  it('nothing runs in the steps; one round a step runs once the host asks', () => {
    const r = rig(1);
    r.steps(2);
    expect(r.ran()).toBe(0);
    r.rounds.run(6);
    expect(r.ran()).toBe(2);
    r.rounds.run(6);
    expect(r.ran()).toBe(2);
  });

  it('steps that catch up bring no more than the time allows, and what is left over is not owed', () => {
    const r = rig(2.5);
    r.steps(6);
    r.rounds.run(6);
    expect(r.ran()).toBe(2);
    r.steps(1);
    r.rounds.run(6);
    expect(r.ran()).toBe(3);
  });

  it('a round longer than the time still runs once: streaming never stops', () => {
    const r = rig(20);
    r.steps(3);
    r.rounds.run(6);
    expect(r.ran()).toBe(1);
  });
});
