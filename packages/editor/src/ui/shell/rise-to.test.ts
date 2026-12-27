/** What is dropped into the Scene view rests where it was dropped, whichever of its models is read first. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { riseTo, type RiseView } from './rise-to';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A guard placed with its middle on the ground: its rifle (from 0.3 m below) is here after `rifle` ms, its figure (from 0.9 m below) after `figure`. */
function guard(rifle: number, figure: number): RiseView {
  const started = performance.now();
  const since = (): number => performance.now() - started;
  return {
    worldBoxOf: () => (since() >= figure ? { min: [-0.5, -0.9, -0.5] } : since() >= rifle ? { min: [0, -0.3, 0] } : null),
    framing: { awaitsModels: () => since() < Math.max(rifle, figure) },
  };
}

async function rise(view: RiseView | null, y: number, ms: number): Promise<number | null | 'waits'> {
  let answer: number | null | 'waits' = 'waits';
  void riseTo(() => view, 'guard-1', y).then((r) => { answer = r; });
  await vi.advanceTimersByTimeAsync(ms);
  return answer;
}

describe('an object dropped into the Scene view', () => {
  it('waits for the last of its models, however long the first has been here', async () => {
    expect(await rise(guard(100, 900), 0, 800)).toBe('waits');
    expect(await rise(guard(100, 900), 0, 1000)).toBeCloseTo(0.9, 9);
    // A slow line: the first of them after longer than a frame's drawing takes anywhere.
    expect(await rise(guard(3000, 7000), 2, 7100)).toBeCloseTo(2.9, 9);
  });

  it('stays where it was dropped when it draws nothing, and does with what is here when a model never comes', async () => {
    expect(await rise({ worldBoxOf: () => null, framing: { awaitsModels: () => false } }, 0, 2100)).toBeNull();
    expect(await rise(null, 0, 2100)).toBeNull();
    expect(await rise(guard(100, Infinity), 0, 21_000)).toBeCloseTo(0.3, 9);
  });
});
