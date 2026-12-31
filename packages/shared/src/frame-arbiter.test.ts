/** The page's systems that spread work over frames share what each frame has for them (frame-arbiter.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COVERED_SLICE_MS, FRAME_WORK_RESERVE_MS, FrameArbiter, FrameSpending, PAGE_WORK_SHARE, type FrameSliceId } from './frame-arbiter';

const FRAME_MS = 1000 / 60;

/** A system's work: `ms` in all, `step` at least at a time. */
interface Work {
  readonly id: FrameSliceId;
  readonly ms: number;
  readonly step: number;
}

/** What a zone brings when it comes, all at once: the land's draws and cover, its light, fog and textures, its objects, copies and plants, the draws made again under its lamps. */
const ZONE: readonly Work[] = [
  { id: 'voxelBatch', ms: 120, step: 0.3 },
  { id: 'voxelCover', ms: 10, step: 0.1 },
  { id: 'surfacePrepare', ms: 20, step: 0.2 },
  { id: 'fogWindow', ms: 10, step: 0.25 },
  { id: 'voxelMaterialUpload', ms: 20, step: 0.25 },
  { id: 'sceneRealize', ms: 100, step: 0.25 },
  { id: 'instanceAttach', ms: 30, step: 0.8 },
  { id: 'impostorBake', ms: 40, step: 1.5 },
  { id: 'scatterBuild', ms: 60, step: 1.5 },
  { id: 'drawTurn', ms: 30, step: 0.1 },
];

interface Page {
  readonly hz: number;
  /** What drawing takes of a frame (ms). */
  readonly drawMs: number;
  readonly work: readonly Work[];
  /** Display refreshes a frame (a game drawn below its display's rate). */
  readonly refreshes?: number;
  readonly shares?: boolean;
}

/** Frames of a game page until all of `work` is done: how long each frame's work took, and each system's time in it. */
function play(p: Page): { frames: number[]; took: Map<FrameSliceId, number>[]; late: number; doneMs: number } {
  const refresh = 1000 / p.hz;
  const interval = refresh * (p.refreshes ?? 1);
  let at = 0;
  let now = 0;
  const a = new FrameArbiter(() => at);
  a.setInterval(interval);
  const left = new Map(p.work.map((w) => [w.id, w.ms]));
  const draw = (): void => {
    a.beginFrame(now);
    now += p.drawMs;
    if (p.shares !== false) a.shown(now);
    a.endFrame();
  };
  // Calm frames first: what drawing takes is known by then.
  for (let i = 0; i < 40; i += 1) {
    at = now = i * interval;
    draw();
  }
  const start = (at += interval);
  const frames: number[] = [];
  const took: Map<FrameSliceId, number>[] = [];
  let late = 0;
  while ([...left.values()].some((ms) => ms > 1e-9)) {
    now = at;
    const mine = new Map<FrameSliceId, number>();
    for (const w of p.work) {
      let rest = left.get(w.id)!;
      if (rest <= 1e-9) continue;
      const slice = a.grant(w.id, interval);
      let ms = 0;
      while (ms < slice && rest > 1e-9) {
        ms += w.step;
        rest -= w.step;
      }
      left.set(w.id, rest);
      now += ms;
      mine.set(w.id, ms);
      a.took(w.id, ms);
    }
    draw();
    frames.push(now - at);
    took.push(mine);
    // The next frame begins with the first refresh after this one's work.
    const over = Math.max(0, Math.ceil((now - at - interval) / refresh - 1e-9));
    late += over > 0 ? 1 : 0;
    at += interval + over * refresh;
  }
  return { frames, took, late, doneMs: at - start };
}

/** A page at 60 Hz past its calm start, whose drawing takes `drawMs`; `draw`: the frame is drawn after `tookMs` of other work, and the next one begins. */
function calm(drawMs: number): { a: FrameArbiter; draw: (tookMs?: number) => void } {
  let at = 0;
  const a = new FrameArbiter(() => at);
  a.setInterval(FRAME_MS);
  const draw = (tookMs = 0): void => {
    a.beginFrame(at);
    a.shown(at + tookMs + drawMs);
    a.endFrame();
    at += FRAME_MS;
  };
  for (let i = 0; i < 40; i += 1) draw();
  return { a, draw };
}

describe('the page\'s systems share what a frame has for them', () => {
  it.each([
    { hz: 60, drawMs: 7, late: 14 },
    { hz: 60, drawMs: 12, late: 28 },
    { hz: 120, drawMs: 3.5, late: 20 },
    { hz: 144, drawMs: 3, late: 20 },
    { hz: 60, drawMs: 14, refreshes: 2, late: 13 },
  ])('a zone that arrives makes no frame late ($hz Hz, $drawMs ms of drawing)', ({ late, ...p }) => {
    const each = play({ ...p, work: ZONE, shares: false });
    expect(each.late).toBe(late);
    const shared = play({ ...p, work: ZONE });
    expect(shared.late).toBe(0);
    // All of it comes, in at most twice the time.
    expect(shared.doneMs).toBeLessThan(2 * each.doneMs);
    // The land first: it has the largest slice.
    expect(shared.took.filter((m) => (m.get('voxelBatch') ?? 0) > 0).length).toBeLessThan(shared.frames.length * 0.6);
  });

  it('leaves a system alone its slice while the frame has room, and a share of the frame whatever drawing takes', () => {
    const alone = calm(7);
    expect(alone.a.sharedMs).toBeCloseTo(FRAME_MS - 7 - FRAME_WORK_RESERVE_MS, 5);
    expect(alone.a.grant('voxelBatch')).toBeCloseTo(FRAME_MS / 4, 5);
    const full = calm(16);
    expect(full.a.grant('staticMerge')).toBeCloseTo(PAGE_WORK_SHARE * FRAME_MS, 5);
  });

  it('shares in proportion to the slices, and passes on what a system leaves', () => {
    const { a, draw } = calm(FRAME_MS - FRAME_WORK_RESERVE_MS - 4);
    // Both used up what they had in the last frame: 4 ms, for slices of 4 and 1.
    a.took('staticMerge', a.grant('staticMerge'));
    expect(a.grant('surfacePrepare')).toBe(0);
    draw(4);
    const large = a.grant('staticMerge');
    expect(large).toBeCloseTo((4 * 4) / 5, 5);
    a.took('staticMerge', large - 1);
    expect(a.grant('surfacePrepare')).toBe(1);
  });

  it('lets a system that went beyond its part make up for it, and keeps a frame for a step longer than its room', () => {
    // Steps of 6 ms in a slice of 4, alone.
    const alone = play({ hz: 60, drawMs: 7, work: [{ id: 'staticMerge', ms: 60, step: 6 }] });
    expect(alone.late).toBe(0);
    expect(alone.frames.length).toBeGreaterThanOrEqual(60 / 4 - 1);
    // Beside systems with much to do and a frame that is nearly full: the step has its frame nearly to itself.
    const step = 4;
    const beside = play({ hz: 60, drawMs: 12, work: [{ id: 'voxelBatch', ms: 200, step: 0.3 }, { id: 'sceneRealize', ms: 200, step: 0.25 }, { id: 'staticMerge', ms: 12, step }] });
    const whole = beside.took.filter((m) => (m.get('staticMerge') ?? 0) > 0);
    expect(whole.map((m) => m.get('staticMerge'))).toEqual([step, step, step]);
    // (Once it is known to be so long.)
    for (const m of whole.slice(1)) expect([...m.values()].reduce((x, y) => x + y, 0)).toBeLessThan(step + 1);
  });

  it('knows how long a system\'s steps are however often it asked in vain', () => {
    const { a, draw } = calm(12);
    // A step of 6 ms in a frame with room for 2.5: it waits until that is made up for, and asks again and again meanwhile.
    a.took('staticMerge', 6 + 0 * a.grant('staticMerge'));
    draw(6);
    let waited = 0;
    for (; waited < 20; waited += 1) {
      const others = a.grant('surfacePrepare');
      a.took('surfacePrepare', others);
      if (a.grant('staticMerge') > 0) {
        // Its frame: nobody goes before it, a step of it leaves no room for them.
        expect(others).toBe(0);
        break;
      }
      for (let i = 0; i < 40; i += 1) a.took('staticMerge', 0 * a.grant('staticMerge'));
      draw(others);
    }
    expect(waited).toBeGreaterThan(0);
    expect(waited).toBeLessThan(10);
  });

  it('keeps nobody waiting for ever', () => {
    const r = play({ hz: 144, drawMs: 6, work: ZONE });
    for (const w of ZONE) {
      const at = r.took.flatMap((m, i) => ((m.get(w.id) ?? 0) > 0 ? [i] : []));
      expect(at.length).toBeGreaterThan(0);
      for (let i = 1; i < at.length; i += 1) expect(at[i]! - at[i - 1]!).toBeLessThan(40);
    }
  });

  it('counts what must not wait against the frame, and nothing against the system', () => {
    const { a, draw } = calm(7);
    const room = a.grant('voxelBatch');
    a.took('voxelBatch', 0);
    // An edit's draws, without asking.
    a.took('voxelBatch', 5);
    expect(a.grant('staticMerge')).toBeLessThan(1);
    draw(5);
    expect(a.grant('voxelBatch')).toBeCloseTo(room, 5);
  });

  it('is one frame until the next one drawn, however often the display refreshes in between', () => {
    let at = 0;
    const a = new FrameArbiter(() => at);
    const interval = 1000 / 30;
    a.setInterval(interval);
    for (let i = 0; i < 40; i += 1) {
      at = i * interval;
      a.beginFrame(at);
      a.shown(at + 10);
    }
    const room = a.sharedMs!;
    const work = (): void => a.took('staticMerge', a.grant('staticMerge'));
    work();
    at += interval / 2;
    // A refresh without a frame of the game's: the same frame's room.
    expect(a.sharedMs).toBe(room);
    let more = 0;
    for (let ms = a.grant('voxelBatch'); ms > 0; ms = a.grant('voxelBatch')) {
      a.took('voxelBatch', ms);
      more += ms;
    }
    expect(more + 4).toBeLessThanOrEqual(room + 1e-9);
    at += interval / 2;
    expect(a.grant('voxelBatch')).toBeGreaterThan(0);
  });

  it('gives each the time it needs while its frames are covered, on the page alone', () => {
    const { a, draw } = calm(12);
    const shared = a.sharedMs;
    expect(shared).toBeLessThan(FRAME_MS);
    expect(a.unseen).toBe(false);
    a.cover(true);
    expect(a.unseen).toBe(true);
    const all = (['voxelBatch', 'staticMerge', 'surfacePrepare'] as const).map((id) => {
      const ms = a.grant(id);
      a.took(id, ms);
      return ms;
    });
    expect(all).toEqual([COVERED_SLICE_MS, COVERED_SLICE_MS, COVERED_SLICE_MS]);
    expect(a.sharedMs).toBeNull();
    // The simulation's own thread has its steps to keep.
    expect(a.sliceMs('scenePrep')).toBe(4);
    a.cover(false);
    draw();
    expect(a.grant('surfacePrepare')).toBeLessThanOrEqual(1);
  });

  it('says when its frames begin to be covered and when they no longer are, once each', () => {
    const a = new FrameArbiter(() => 0);
    const heard: boolean[] = [];
    const end = a.onCover((covered) => heard.push(covered && a.unseen));
    for (const on of [false, true, true, false, false, true]) a.cover(on);
    expect(heard).toEqual([true, false, true]);
    end();
    a.cover(false);
    expect(heard).toHaveLength(3);
  });

  it('holds nothing back while no frame is shown, or off a page', () => {
    let at: number | null = 0;
    const a = new FrameArbiter(() => at);
    a.setInterval(FRAME_MS);
    const all = (): number[] => (['voxelBatch', 'staticMerge', 'scatterBuild', 'decalClip', 'farRecolour'] as const).map((id) => {
      const ms = a.grant(id);
      a.took(id, ms);
      return ms;
    });
    const own = [FRAME_MS / 4, 4, 4, 4, 4];
    // The start.
    expect(all()).toEqual(own);
    expect(a.sharedMs).toBeNull();
    a.beginFrame(0);
    a.shown(12);
    at = FRAME_MS;
    expect(all().reduce((x, y) => x + y, 0)).toBeLessThan(own.reduce((x, y) => x + y, 0) / 2);
    // The picture is held for its programs.
    a.held();
    expect(all()).toEqual(own);
    a.shown(FRAME_MS + 12);
    at = null;
    expect(all()).toEqual(own);
  });
});

describe('a page whose frames come late whatever its systems take', () => {
  /** A page's frames, each begun `everyMs` after the one before and drawn in `drawMs` of the page; its systems work in `between`, once it is drawn. */
  function page(drawMs: number): { a: FrameArbiter; frame: (everyMs: number, between?: () => void) => void } {
    let at = 0;
    const a = new FrameArbiter(() => at);
    a.setInterval(FRAME_MS);
    return {
      a,
      frame: (everyMs, between) => {
        a.beginFrame(at);
        a.shown(at + drawMs);
        a.endFrame();
        between?.();
        at += everyMs;
      },
    };
  }

  /** A software renderer's frame (ms): a dozen intervals. */
  const SLOW_MS = 12 * FRAME_MS;
  /** Such frames by when it is known that the page draws so, and frames in time by when it is known that it does no more. */
  const KNOWN = 10;

  it('gives each its slice as often as it asks for it', () => {
    const { a, frame } = page(12);
    // The land's changes come with the simulation's messages, some in every frame; a step of them is longer than a frame has room for.
    const got: number[][] = [];
    const messages = (): void => {
      const parts: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const ms = a.grant('voxelBatch');
        parts.push(ms);
        a.took('voxelBatch', ms > 0 ? 7 : 0);
      }
      got.push(parts);
    };
    for (let i = 0; i < 3 * KNOWN; i += 1) frame(SLOW_MS, messages);
    // Held back at first, most ask in vain...
    const first = got.slice(0, 3).flat();
    expect(first.filter((ms) => ms > 0).length).toBeLessThan(first.length / 2);
    // ...and no more once that is known, each time as if it were alone.
    expect(got.slice(KNOWN).flat()).toEqual(new Array<number>(5 * 2 * KNOWN).fill(FRAME_MS / 4));
    expect(a.sharedMs).toBeNull();
    expect(a.grant('staticMerge')).toBe(4);
  });

  it('stays one with short frames among the long ones', () => {
    // A browser shows two frames at once where the GPU got through two.
    const { a, frame } = page(12);
    for (let i = 0; i < 2 * KNOWN; i += 1) frame(i % 2 === 0 ? SLOW_MS : 1);
    for (let i = 0; i < 4 * KNOWN; i += 1) {
      frame(i % 2 === 0 ? SLOW_MS : 1);
      expect(a.sharedMs).toBeNull();
    }
  });

  it('shares again once its frames come in time, with nothing to make up for', () => {
    const { a, frame } = page(12);
    for (let i = 0; i < 2 * KNOWN; i += 1) frame(SLOW_MS, () => a.took('voxelBatch', 7 + 0 * a.grant('voxelBatch')));
    expect(a.sharedMs).toBeNull();
    for (let i = 0; i < KNOWN; i += 1) frame(FRAME_MS);
    const room = a.sharedMs!;
    expect(room).toBeCloseTo(PAGE_WORK_SHARE * FRAME_MS, 5);
    expect(a.grant('voxelBatch')).toBeCloseTo(room, 5);
    a.took('voxelBatch', room);
    expect(a.grant('staticMerge')).toBe(0);
  });

  it('is not one with a hitch or two, however long', () => {
    const { a, frame } = page(12);
    for (let i = 0; i < 60; i += 1) {
      frame(i % 20 < 2 ? 100 * SLOW_MS : FRAME_MS);
      expect(a.sharedMs).not.toBeNull();
    }
  });

  it('is not one that its systems make late', () => {
    // Whatever they take of each frame, and with drawing that leaves nothing of it: the next begins with the first refresh after both.
    for (let ms = 0; ms < 8 * FRAME_MS; ms += 0.7) {
      const { a, frame } = page(FRAME_MS);
      for (let i = 0; i < 4 * KNOWN; i += 1) frame(Math.ceil(1 + ms / FRAME_MS - 1e-9) * FRAME_MS, () => a.took('voxelBatch', ms));
      expect(a.sharedMs, `${ms.toFixed(1)} ms`).not.toBeNull();
    }
  });
});

describe('a page that makes its frames late itself', () => {
  const AIM = 1000 / 120;
  /** Such a page's frames, `everyMs` apart: what voxel draws and first textures may take of each, and of an edit's. */
  function sharesAt(everyMs: number): { shared: number | null; edit: number; draws: number } {
    let at = 0;
    const a = new FrameArbiter(() => at);
    a.setInterval(everyMs, AIM);
    let got = { shared: 0 as number | null, edit: 0, draws: 0 };
    for (let i = 0; i < 40; i += 1) {
      a.beginFrame(at);
      a.shown(at + everyMs * 0.9);
      a.endFrame();
      got = { shared: a.sharedMs, edit: a.sliceMs('voxelBatch'), draws: a.grant('voxelBatch') };
      at += everyMs;
    }
    return got;
  }

  it('gives its systems no more of a longer frame', () => {
    const usual = sharesAt(AIM * 1.5);
    expect(usual.edit).toBeCloseTo(AIM / 4, 5);
    expect(usual.shared).toBeCloseTo(PAGE_WORK_SHARE * AIM, 5);
    for (const every of [2, 3, 5]) expect(sharesAt(AIM * every)).toEqual(usual);
  });

  it('does not take a run of long frames among shorter ones for a slow page', () => {
    let at = 0;
    const a = new FrameArbiter(() => at);
    a.setInterval(AIM * 1.5, AIM);
    for (let i = 0; i < 40; i += 1) {
      const long = i > 10;
      a.beginFrame(at);
      a.shown(at + AIM);
      a.endFrame();
      // (Before the first one was drawn nobody knows how long the page draws.)
      if (i > 0) expect(a.sharedMs).toBeCloseTo(PAGE_WORK_SHARE * AIM, 5);
      expect(a.sliceMs('voxelBatch')).toBeCloseTo(AIM / 4, 5);
      at += long ? 8 * AIM : 1.5 * AIM;
    }
  });

  it('is a slow page past six times what its frames are to take, and what arrives has its whole slices', () => {
    const slow = sharesAt(AIM * 8);
    expect(slow.shared).toBeNull();
    expect(slow.edit).toBeCloseTo((AIM * 8) / 4, 5);
    expect(slow.draws).toBeCloseTo((AIM * 8) / 4, 5);
  });
});

describe('a system\'s work of several parts', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** A clock the work itself moves on; steps of `ms` until the time is out, `least` of them whether it is or not. */
  function clock(): { work: (ms: number, steps: number, least?: number) => (more: () => boolean) => number } {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    return {
      work: (ms, steps, least = 0) => (more) => {
        let n = 0;
        while (n < steps && (n < least || more())) {
          now += ms;
          n += 1;
        }
        return n;
      },
    };
  }

  /** An arbiter that writes down what is asked of it and told to it. */
  function heard(): { arbiter: FrameArbiter; asked: string[] } {
    const arbiter = new FrameArbiter(() => null);
    const asked: string[] = [];
    const { grant, took } = arbiter;
    arbiter.grant = (id, interval) => {
      const ms = grant.call(arbiter, id, interval);
      asked.push(`grant ${ms}`);
      return ms;
    };
    arbiter.took = (id, ms) => {
      asked.push(`took ${ms}`);
      took.call(arbiter, id, ms);
    };
    return { arbiter, asked };
  }

  it('spends one grant on all of them, one after the other, and reports it once', () => {
    const { work } = clock();
    const { arbiter, asked } = heard();
    // A millisecond a frame.
    const time = new FrameSpending('surfacePrepare', arbiter);
    time.open();
    expect(time.spend(work(0.25, 2))).toBe(2);
    // Half of it is left: two steps of four, and no more for the third part but what it must do.
    expect(time.spend(work(0.25, 4))).toBe(2);
    expect(time.spend(work(0.25, 4))).toBe(0);
    expect(time.spend(work(0.25, 4, 3))).toBe(3);
    expect(time.ms).toBe(1.75);
    expect(asked).toEqual(['grant 1']);
    time.close();
    time.close();
    expect(asked).toEqual(['grant 1', 'took 1.75']);
    // The last frame's, until the next one begins.
    expect(time.ms).toBe(1.75);

    // What the frame before took beyond its grant is the arbiter's to count: the next one asks again.
    time.open();
    expect(time.ms).toBe(0);
    expect(time.spend(work(0.25, 9))).toBe(4);
    // One that never said it was done is done when the next begins.
    time.open();
    expect(asked.slice(2)).toEqual(['grant 1', 'took 1']);
  });

  it('asks for nothing in a frame that has nothing to do', () => {
    clock();
    const { arbiter, asked } = heard();
    const time = new FrameSpending('surfacePrepare', arbiter);
    for (let i = 0; i < 3; i += 1) {
      time.open();
      time.close();
    }
    expect(asked).toEqual([]);
  });

  it('goes on to the end where no frame waits for it', () => {
    const { work } = clock();
    const { arbiter, asked } = heard();
    const time = new FrameSpending('surfacePrepare', arbiter);
    time.open(true);
    expect(time.spend(work(5, 40))).toBe(40);
    expect(time.spend(work(5, 40))).toBe(40);
    time.close();
    expect(asked).toEqual(['took 400']);
  });

  it('takes a share of the interval the page draws at, and of a usual one before that is known', () => {
    const { work } = clock();
    const arbiter = new FrameArbiter(() => null);
    const time = new FrameSpending('surfaceTexels', arbiter);
    const steps = (): number => {
      time.open();
      return time.spend(work(0.01, 100_000));
    };
    const usual = steps();
    arbiter.setInterval(1000 / 30);
    const slow = steps();
    expect(usual).toBeGreaterThan(50);
    expect(slow / usual).toBeCloseTo(2, 1);
  });
});
