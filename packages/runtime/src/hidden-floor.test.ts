/**
 * The page's own frame loop (single-thread mode) with a hidden page: the
 * animation frames stop and a timer drives frames at the hidden rate, the
 * change is reported once each way, and on return the animation frames take
 * over. The document, the animation frames and the timer are driven by hand.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { FrameLoop } from './frame-loop';
import { MAX_CATCHUP_SECONDS } from './frame-clock';
import { hiddenCatchUpSeconds, type FloorTimers } from './hidden-floor';

type Fn = () => void;

describe('FrameLoop with a hidden page', () => {
  const g = globalThis as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
  const saved = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
  afterEach(() => {
    g.requestAnimationFrame = saved.raf;
    g.cancelAnimationFrame = saved.caf;
  });

  it('drives frames from the hidden rate\'s timer while hidden and from animation frames otherwise', () => {
    const rafs = new Map<number, (ts?: number) => void>();
    let nextRaf = 0;
    g.requestAnimationFrame = (fn: (ts?: number) => void) => (rafs.set(++nextRaf, fn), nextRaf);
    g.cancelAnimationFrame = (id: number) => void rafs.delete(id);
    let timer: { ms: number; fn: Fn } | null = null;
    const timers: FloorTimers = { every: (ms, fn) => ((timer = { ms, fn }), () => void (timer = null)) };
    const listeners: Fn[] = [];
    const page = { hidden: false, addEventListener: (_t: string, fn: Fn) => void listeners.push(fn), removeEventListener: (_t: string, fn: Fn) => void listeners.splice(listeners.indexOf(fn), 1) };
    const frames: number[] = [];
    const bounds: (number | undefined)[] = [];
    const changes: boolean[] = [];
    let clock = 0;
    const loop = new FrameLoop(null, { running: () => true, clock: () => clock, runFrame: (t, c) => void (frames.push(t), bounds.push(c)), visibility: (h) => void changes.push(h) }, 2, timers);
    const animationFrame = (): void => {
      const [id, fn] = [...rafs][0]!;
      rafs.delete(id);
      fn(clock * 1000);
    };

    loop.start(page);
    clock = 1;
    animationFrame();
    expect(frames).toEqual([1]);

    page.hidden = true;
    for (const l of [...listeners]) l();
    expect(changes).toEqual([true]);
    expect(loop.hidden).toBe(true);
    expect(rafs.size).toBe(0);
    expect(timer!.ms).toBe(500);
    for (let i = 0; i < 4; i++) {
      clock += 0.5;
      timer!.fn();
    }
    expect(frames).toEqual([1, 1.5, 2, 2.5, 3]);
    // The drawn frame takes the usual catch-up bound; each hidden frame its own interval.
    expect(bounds).toEqual([undefined, 0.5, 0.5, 0.5, 0.5]);

    page.hidden = false;
    for (const l of [...listeners]) l();
    for (const l of [...listeners]) l(); // a repeated event changes nothing
    expect(changes).toEqual([true, false]);
    expect(timer).toBeNull();
    expect(rafs.size).toBe(1);
    clock = 3.1;
    animationFrame();
    expect(frames.at(-1)).toBe(3.1);
    expect(bounds.at(-1)).toBeUndefined();

    loop.cancel();
    expect(listeners).toHaveLength(0);
    expect(rafs.size).toBe(0);
  });

  it('goes on after a frame whose presentation throws, and ends with a cancel in such a frame', () => {
    const rafs = new Map<number, (ts?: number) => void>();
    let nextRaf = 0;
    g.requestAnimationFrame = (fn: (ts?: number) => void) => (rafs.set(++nextRaf, fn), nextRaf);
    g.cancelAnimationFrame = (id: number) => void rafs.delete(id);
    let clock = 0;
    let running = true;
    let frame = (): void => undefined;
    const loop = new FrameLoop(null, { running: () => running, clock: () => clock, runFrame: () => frame(), visibility: () => undefined }, 2, { every: () => () => undefined });
    const animationFrame = (): void => {
      const [id, fn] = [...rafs][0]!;
      rafs.delete(id);
      fn((clock += 1 / 60) * 1000);
    };
    loop.start(null);
    frame = () => {
      throw new Error('the overlay has no node');
    };
    expect(animationFrame).toThrow('the overlay has no node');
    expect(rafs.size).toBe(1);
    let ran = 0;
    frame = () => void ran++;
    animationFrame();
    expect(ran).toBe(1);
    frame = () => {
      running = false;
      loop.cancel();
      throw new Error('stopped');
    };
    expect(animationFrame).toThrow('stopped');
    expect(rafs.size).toBe(0);
  });
});

describe('hiddenCatchUpSeconds', () => {
  it('is the hidden frame interval, never below a drawn frame\'s bound nor above the slowest rate\'s', () => {
    expect(hiddenCatchUpSeconds(2)).toBe(0.5);
    expect(hiddenCatchUpSeconds(1)).toBe(1);
    expect(hiddenCatchUpSeconds(30)).toBe(MAX_CATCHUP_SECONDS);
    expect(hiddenCatchUpSeconds(0.1)).toBe(1);
    expect(hiddenCatchUpSeconds(Number.NaN)).toBe(MAX_CATCHUP_SECONDS);
  });
});
