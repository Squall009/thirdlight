/**
 * A decoder's files over a line that drops: three keeps the first answer of a
 * loader for good, so a failed one is forgotten and asked for again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decoderFiles } from './decoder-files';

/** A loader as three's are: it asks once and keeps the promise, whatever came of it. */
function loader(answers: ReadonlyArray<Error | null>): { pending: Promise<void> | null; asked: number; init(): Promise<void> } {
  return {
    pending: null,
    asked: 0,
    init() {
      return (this.pending ??= (() => {
        const e = answers[Math.min(this.asked++, answers.length - 1)]!;
        return e === null ? Promise.resolve() : Promise.reject(e);
      })());
    },
  };
}

const ready = (l: ReturnType<typeof loader>): Promise<void> => decoderFiles(l, () => l.init(), () => (l.pending = null));
const http = (status: number): Error => Object.assign(new Error(`HTTP ${String(status)}`), { response: { status } });

describe('the files of a decoder', () => {
  afterEach(() => vi.useRealTimers());

  it('come after a drop, asked for once by everyone who waits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const l = loader([new TypeError('Failed to fetch'), http(503), null]);
    const waiting = Promise.all([ready(l), ready(l), ready(l)]);
    await vi.advanceTimersByTimeAsync(2000);
    await waiting;
    expect(l.asked).toBe(3);
    await ready(l);
    expect(l.asked).toBe(3);
  });

  it('that are not there are told at once, and looked for again by the next who needs them', async () => {
    const l = loader([http(404), null]);
    await expect(ready(l)).rejects.toThrow('HTTP 404');
    await ready(l);
    expect(l.asked).toBe(2);
  });
});
