/** A build's steps run in what drawn frames leave, on a clock of the test's own. */
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { BuildPacer } from './build-pacer';

const INTERVAL = 16;

/**
 * A page whose frames take `busy` ms, and builds of `steps` steps of `stepMs` each. What was asked for by the end of a
 * frame runs before the next one, however late that is; what is asked for after that, where the next one is not due yet.
 */
function page() {
  let now = 1000;
  const tasks: (() => void)[] = [];
  const pacer = new BuildPacer(() => now, (fn) => void tasks.push(fn));
  // What still waits looks for a frame on real timers for as long as this clock says one was just drawn: with the test
  // over, that would be for good, and in the files this worker runs next.
  onTestFinished(() => {
    now = Infinity;
  });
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
    next = start + INTERVAL;
    pacer.frameDrawn(start, INTERVAL);
    for (let asked = tasks.length; tasks.length > 0 && (asked > 0 || now < next); asked -= 1) {
      tasks.shift()!();
      await flush();
    }
  };
  /** `n` pieces of models that arrive, `ms` each; the times they were done at. */
  const arrive = (n: number, ms: number): number[] => {
    const at: number[] = [];
    for (let i = 0; i < n; i += 1) {
      pacer.between(() => {
        at.push(now);
        now += ms;
      });
    }
    return at;
  };
  return { pacer, build, arrive, frame, flush, steps, late: () => late };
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

  it('still builds on a page whose frames are on time and leave no room, a few ms every few frames', async () => {
    const p = page();
    await p.frame(14);
    let done = false;
    void p.build(12, 2).then(() => (done = true));
    let frames = 0;
    while (!done && frames < 60) {
      await p.frame(14);
      frames += 1;
    }
    expect(done).toBe(true);
    // Several steps at a time, and every time one frame late.
    expect(p.late()).toBeLessThanOrEqual(3);
    expect(frames).toBeGreaterThan(3 * p.late());
  });

  it('is given a few ms after every frame while something is missed, however long its steps are, and no longer than that', async () => {
    /** Frames until a build of `n` steps of `stepMs` is through, on a page with a few ms to spare now and then. */
    const framesFor = async (missed: boolean, n: number, stepMs: number): Promise<number> => {
      const p = page();
      await p.frame(13);
      let done = false;
      void p.build(n, stepMs).then(() => (done = true));
      let frames = 0;
      for (; !done && frames < 90; frames += 1) {
        // Two frames of three on time: no page that is late by itself.
        if (missed) p.pacer.hurry();
        await p.frame(frames % 3 === 0 ? 16 : 11);
      }
      expect(done).toBe(true);
      return frames;
    };
    expect(await framesFor(true, 12, 2)).toBe(3);
    // A step longer than all of that time is still one a frame (and the build is through with the turn after the last).
    expect(await framesFor(true, 6, 12)).toBe(7);
    expect(await framesFor(false, 6, 12)).toBeGreaterThan(20);
    // Asked for in one frame, given after that one.
    const p = page();
    await p.frame(16);
    void p.build(12, 2);
    p.pacer.hurry();
    for (let i = 0; i < 4; i += 1) await p.frame(16);
    expect(p.steps.length).toBeLessThan(6);
  });

  it('gives what is missed its share of a slow page\'s long frames: a slow machine lacks it for no more of them, and never for one whole long one', async () => {
    /** Frames until a missed program is through on a machine that takes `times` as long for everything. */
    const framesFor = async (times: number): Promise<number> => {
      const p = page();
      for (let i = 0; i < 3; i += 1) await p.frame(24 * times);
      let done = false;
      void p.build(12, 2 * times).then(() => (done = true));
      let frames = 0;
      for (; !done && frames < 90; frames += 1) {
        p.pacer.hurry();
        await p.frame(24 * times);
      }
      return frames;
    };
    expect(await framesFor(5)).toBeLessThanOrEqual(await framesFor(1));
    // A page that stood still for a second gives no quarter of that.
    const p = page();
    await p.frame(16);
    await p.frame(1000);
    void p.build(400, 2);
    p.pacer.hurry();
    await p.frame(16);
    expect(p.steps.length * 2).toBeLessThan(60);
    expect(p.steps.length * 2).toBeGreaterThan(20);
  });

  it('has a missed program no frame later for the models that arrive with it, and they arrive all the same', async () => {
    /** Frames until a build is through on a page that is late by itself, with pieces of models that asked before it, `ms` each. */
    const framesFor = async (missed: boolean, pieces: number, ms: number): Promise<{ frames: number; p: ReturnType<typeof page>; at: number[] }> => {
      const p = page();
      for (let i = 0; i < 8; i += 1) await p.frame(24);
      const at = p.arrive(pieces, ms);
      let done = false;
      void p.build(12, 2).then(() => (done = true));
      let frames = 0;
      for (; !done && frames < 90; frames += 1) {
        if (missed) p.pacer.hurry();
        await p.frame(24);
      }
      expect(done).toBe(true);
      return { frames, p, at };
    };
    const alone = (await framesFor(true, 0, 0)).frames;
    expect((await framesFor(true, 60, 10)).frames).toBe(alone);
    // Not missed yet, it has its turn after each of theirs.
    expect((await framesFor(false, 60, 10)).frames).toBeLessThanOrEqual(2 * alone + 1);
    // Short pieces: several a frame, in the time given.
    const { p, at } = await framesFor(true, 60, 1);
    let frames = 0;
    for (; at.length < 60 && frames < 60; frames += 1) await p.frame(24);
    expect(at).toHaveLength(60);
    expect(frames).toBeLessThan(15);
  });

  it('lets what arrives have a turn now and then while program after program is missed', async () => {
    const p = page();
    for (let i = 0; i < 8; i += 1) await p.frame(24);
    const at = p.arrive(3, 1);
    void p.build(400, 2);
    let frames = 0;
    for (; at.length < 3 && frames < 60; frames += 1) {
      p.pacer.hurry();
      await p.frame(24);
    }
    expect(at).toHaveLength(3);
    expect(p.steps.length).toBeGreaterThan(frames);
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
