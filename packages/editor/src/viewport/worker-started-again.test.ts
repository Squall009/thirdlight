/** A page's worker whose script the network loses: started again, told again, and only then. No thread: a worker that records. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { workerStartedAgain } from './worker-started-again';

class FakeWorker {
  readonly told: unknown[] = [];
  ended = false;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  postMessage(m: unknown): void {
    this.told.push(m);
  }
  terminate(): void {
    this.ended = true;
  }
  /** What the browser says of a script it could not load. */
  lost(): void {
    this.onerror?.({ type: 'error' } as Event);
  }
  threw(): void {
    this.onerror?.({ type: 'error', message: 'Uncaught Error' } as unknown as Event);
  }
  answers(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

describe('a worker whose script the network can lose', () => {
  const made: FakeWorker[] = [];
  const got: unknown[] = [];
  const open = () =>
    workerStartedAgain<unknown>(() => {
      const w = new FakeWorker();
      made.push(w);
      return w as unknown as Worker;
    }, (m) => got.push(m));
  /** Longer than any single wait. */
  const wait = () => vi.advanceTimersByTime(60_000);

  beforeEach(() => {
    made.length = got.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is started again until its script arrives, and told all it was told before', () => {
    const w = open();
    w.postMessage('open');
    made[0]!.lost();
    expect(made[0]!.ended).toBe(true);
    // Told while none runs: the next one hears it too.
    w.postMessage('focus');
    expect(made).toHaveLength(1);
    wait();
    made[1]!.lost();
    wait();
    expect(made).toHaveLength(3);
    expect(made[2]!.told).toEqual(['open', 'focus']);
    w.postMessage('grids');
    made[2]!.answers('state');
    expect(made[2]!.told).toEqual(['open', 'focus', 'grids']);
    expect(got).toEqual(['state']);
    wait();
    expect(made).toHaveLength(3);
  });

  it('is left alone once it runs: after an answer, or after an exception of its own', () => {
    const answered = open();
    made[0]!.answers('state');
    made[0]!.lost();
    const threw = open();
    threw.postMessage('open');
    made[1]!.threw();
    made[1]!.lost();
    wait();
    expect(made).toHaveLength(2);
    expect(made.map((w) => w.ended)).toEqual([false, false]);
    answered.terminate();
    threw.terminate();
    expect(made.map((w) => w.ended)).toEqual([true, true]);
  });

  it('is not started again once it was ended', () => {
    const w = open();
    made[0]!.lost();
    w.terminate();
    wait();
    expect(made).toHaveLength(1);
  });
});
