import { describe, expect, it } from 'vitest';

import { nextTask } from './next-task';

describe('nextTask', () => {
  it('runs what it is given in tasks of their own, in order, after this one and its promises', async () => {
    const told: string[] = [];
    await new Promise<void>((done) => {
      nextTask(() => {
        told.push('first');
        void Promise.resolve().then(() => told.push('its promise'));
        nextTask(() => {
          told.push('from the first');
          done();
        });
      });
      nextTask(() => told.push('second'));
      void Promise.resolve().then(() => told.push('a promise'));
      told.push('this task');
    });
    expect(told).toEqual(['this task', 'a promise', 'first', 'its promise', 'second', 'from the first']);
  });

  it('lets messages that have come be heard first', async () => {
    const told: string[] = [];
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => void told.push('message');
    // The port is open before the turns counted.
    await new Promise<void>((done) => nextTask(done));
    await new Promise<void>((done) => {
      port2.postMessage(null);
      let turns = 0;
      const turn = (): void => {
        told.push(`turn ${++turns}`);
        if (turns < 3) nextTask(turn);
        else done();
      };
      nextTask(turn);
    });
    // Behind a turn at most (a port's message takes one to arrive), however many follow each other.
    expect(told.indexOf('message')).toBeGreaterThanOrEqual(0);
    expect(told.indexOf('message')).toBeLessThanOrEqual(1);
    port1.close();
  });
});
