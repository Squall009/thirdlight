/** A build's steps run in what drawn frames leave, on a clock of the test's own. */
import { describe, expect, it, vi } from 'vitest';

import { BuildPacer } from './build-pacer';

const INTERVAL = 16;

/** A page whose frames take `busy` ms, and builds of `steps` steps of `stepMs` each. */
function page() {
  let now = 1000;
  const tasks: (() => void)[] = [];
  const pacer = new BuildPacer(() => now, (fn) => void tasks.push(fn));
  let late = 0;
  let next = now;
  const steps: number[] = [];
  const build = async (n: number, stepMs: number): Promise<void> => {
    await pacer.turn();
    for (let i = 0; i < n; i += 1) {
      steps.push(now);
      now += stepMs;
      if (pacer.stepDone()) await pacer.turn();
    }
  };
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  const frame = async (busy: number): Promise<void> => {
    if (now > next) late += 1;
    now = Math.max(now, next);
    const start = now;
    now += busy;
    pacer.frameDrawn(start, INTERVAL);
    for (const t of tasks.splice(0)) t();
    await flush();
    next = start + INTERVAL;
  };
  return { pacer, build, frame, flush, steps, late: () => late };
}

describe('programs built ahead between frames', () => {
  it('fits a build\'s steps into what each frame leaves: every step is done, no frame is late', async () => {
    const p = page();
    await p.frame(10);
    let done = false;
    void p.build(12, 2).then(() => (done = true));
    await p.flush();
    // Asked for inside a frame: nothing of it runs there.
    expect(p.steps).toHaveLength(0);
    let frames = 0;
    while (!done && frames < 60) {
      await p.frame(10);
      frames += 1;
    }
    expect(done).toBe(true);
    expect(p.steps).toHaveLength(12);
    expect(frames).toBeGreaterThan(3);
    await p.frame(10);
    expect(p.late()).toBe(0);
  });

  it('still builds on a page with no room, a step every few frames', async () => {
    const p = page();
    await p.frame(16);
    let done = false;
    void p.build(4, 2).then(() => (done = true));
    let frames = 0;
    while (!done && frames < 60) {
      await p.frame(16);
      frames += 1;
    }
    expect(done).toBe(true);
    expect(p.late()).toBeLessThanOrEqual(4);
  });

  it('does a step after every frame while it is hurried, and not once it no longer is', async () => {
    const framesFor = async (hurried: boolean): Promise<number> => {
      const p = page();
      await p.frame(15);
      let done = false;
      void p.build(6, 2).then(() => (done = true));
      let frames = 0;
      for (; !done && frames < 60; frames += 1) {
        // Two frames of three on time: no page that is late by itself.
        if (hurried) p.pacer.hurry();
        await p.frame(frames % 3 === 0 ? 16 : 13);
      }
      expect(done).toBe(true);
      return frames;
    };
    const [slow, fast] = [await framesFor(false), await framesFor(true)];
    expect(fast).toBeLessThanOrEqual(8);
    expect(slow).toBeGreaterThan(fast);
  });

  it('does not hold builds back on a page whose own frames are all late, nor go on once they are not', async () => {
    const p = page();
    for (let i = 0; i < 8; i += 1) await p.frame(24);
    let done = false;
    void p.build(24, 2).then(() => (done = true));
    let frames = 0;
    while (!done && frames < 60) {
      await p.frame(24);
      frames += 1;
    }
    // Several steps a frame, not one every few.
    expect(frames).toBeLessThan(12);
    done = false;
    for (let i = 0; i < 8; i += 1) await p.frame(8);
    const before = p.late();
    void p.build(12, 2).then(() => (done = true));
    for (let i = 0; i < 40 && !done; i += 1) await p.frame(8);
    expect(done).toBe(true);
    expect(p.late()).toBe(before);
  });

  it('runs through while no frame is drawn, and goes on at once when frames stop', async () => {
    const p = page();
    await p.build(5, 4);
    expect(p.steps).toHaveLength(5);
    await p.frame(10);
    void p.build(5, 4);
    await p.flush();
    expect(p.steps).toHaveLength(5);
    p.pacer.quiet();
    await p.flush();
    expect(p.steps).toHaveLength(10);
  });

  it('does not wait for a frame that never comes', async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const pacer = new BuildPacer(() => now);
      pacer.frameDrawn(0, INTERVAL);
      let went = false;
      void pacer.turn().then(() => (went = true));
      now = 500;
      await vi.advanceTimersByTimeAsync(500);
      expect(went).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the page back between the pieces built while no frame is drawn: in the order asked, a few ms of them a task', async () => {
    let now = 0;
    const tasks: (() => void)[] = [];
    const pacer = new BuildPacer(() => now, (fn) => void tasks.push(fn));
    const done: string[] = [];
    const piece = (name: string) => pacer.unseen(() => {
      done.push(name);
      now += 3;
    });
    const all = ['a', 'b', 'c', 'd'].map(piece);
    expect(done, 'nothing in the frame that asks').toEqual([]);
    tasks.shift()!();
    expect(done).toEqual(['a', 'b', 'c']);
    const refused = pacer.unseen(() => {
      throw new Error('cannot be written');
    });
    all.push(piece('e'));
    expect(tasks, 'one task at a time').toHaveLength(1);
    tasks.shift()!();
    await Promise.all(all);
    await expect(refused).rejects.toThrow('cannot be written');
    expect([done, tasks.length]).toEqual([['a', 'b', 'c', 'd', 'e'], 0]);
    void piece('f');
    tasks.shift()!();
    expect(done).toHaveLength(6);
  });
});
