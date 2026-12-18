import { describe, expect, it } from 'vitest';

import { PROFILE_CAPTURE_FILE_PATTERN, threadProfiler, wallClock } from '@thirdlight/shared';
import { FramePacer } from '@thirdlight/runtime';
import { CAPTURE_POLL_MS, captureWindowsFor, type CaptureWindowDeps } from './capture-window';
import { PageProfile } from './page-profile';
import { makeProfileCapture, parseProfileCapture, profileCaptureFileName, profileCaptureText, type ProfileCapture } from './profile-capture';

const CAP = 30;
const INTERVAL = 1000 / CAP;

/**
 * A page at 30 Hz whose frames are recorded into a real page profile, with a page clock the test moves (the timer is
 * the test's; everything the capture holds is the profile's own read). `long` maps a frame number to the extra ms
 * that frame's interval takes.
 */
function page(long: ReadonlyMap<number, number>): { profile: PageProfile; deps: (saved: ProfileCapture[]) => CaptureWindowDeps; tick: () => void; runFor: (ms: number) => void; now: () => number; stall: (ms: number) => void } {
  const profile = new PageProfile();
  profile.follow(CAP, 'low');
  const span = threadProfiler.span('render frame', 'render');
  const hitch = threadProfiler.span('shadow programs', 'render');
  let clock = wallClock();
  let frame = 0;
  let timer: (() => void) | null = null;
  let sincePoll = 0;
  const every = (fn: () => void): (() => void) => {
    timer = fn;
    return () => {
      timer = null;
    };
  };
  const tick = (): void => {
    const extra = long.get(frame) ?? 0;
    const at = clock;
    profile.frameStart(at);
    threadProfiler.add(span, at, 20);
    if (extra > 0) threadProfiler.add(hitch, at + 20, extra);
    profile.frameEnd(100, 5000, at + 20 + extra);
    frame += 1;
    clock += INTERVAL + extra;
    sincePoll += INTERVAL + extra;
    while (sincePoll >= CAPTURE_POLL_MS) {
      sincePoll -= CAPTURE_POLL_MS;
      timer?.();
    }
  };
  return {
    profile,
    deps: (saved) => ({ frames: (after) => profile.frames(after), capture: () => makeProfileCapture(profile.read(), { build: 'b-1', renderer: 'webgpu', source: 'export', date: new Date(Date.UTC(2026, 11, 17, 20, 0, 0) + (clock - t0)) }), save: (c) => saved.push(JSON.parse(profileCaptureText(c)) as ProfileCapture), now: () => clock, every } as CaptureWindowDeps & { every: typeof every }),
    tick,
    runFor: (ms) => {
      const end = clock + ms;
      while (clock < end) tick();
    },
    now: () => clock,
    // The page busy outside a frame: the next frame starts that much later.
    stall: (ms) => {
      clock += ms;
    },
  };
}
/** The page clock at the test's start: captures are dated from it. */
let t0 = wallClock();

describe('captures written every window from the page\'s profile', () => {
  it('a 60 s window writes one capture a minute, its long frames listed with their spans, the previous capture\'s interval marked', () => {
    // Frames 400 and 1,000 hitch by 90 ms; frame 2,300 by 45 ms (in the second window).
    const p = page(new Map([[400, 90], [1000, 90], [2300, 45]]));
    t0 = p.now();
    const saved: ProfileCapture[] = [];
    const d = p.deps(saved) as CaptureWindowDeps & { every: (fn: () => void, ms: number) => () => void };
    const { window, problem } = captureWindowsFor('?sysmem=16&capture=60', d, d.every);
    expect(problem).toBeNull();
    p.runFor(59_000);
    expect(saved).toHaveLength(0);
    p.runFor(1_600);
    expect(saved).toHaveLength(1);
    p.runFor(60_000);
    expect(saved).toHaveLength(2);
    expect(window!.captures).toBe(2);
    window!.dispose();
    p.runFor(61_000);
    expect(saved).toHaveLength(2);

    const [a, b] = saved as [ProfileCapture, ProfileCapture];
    // Each file is the whole profile as a capture (the overlay's file) plus its window; the shell's name rule takes it.
    for (const c of saved) {
      expect(parseProfileCapture(profileCaptureText(c)).ok).toBe(true);
      expect(PROFILE_CAPTURE_FILE_PATTERN.test(profileCaptureFileName(c))).toBe(true);
      expect(c.report.threads.page.length).toBeGreaterThan(0);
      expect(c.report.budget.tier).toBe('low');
    }
    expect(profileCaptureFileName(a)).not.toBe(profileCaptureFileName(b));
    const wa = a.window!;
    expect(wa.index).toBe(1);
    expect(wa.seconds).toBe(60);
    expect(wa.intervalMs).toBeCloseTo(INTERVAL, 6);
    expect(wa.longFrameMs).toBeCloseTo(INTERVAL + 10, 6);
    expect(wa.to - wa.from).toBeGreaterThanOrEqual(60_000);
    expect(wa.frames).toBeGreaterThan(1790);
    expect(wa.missedFrames).toBe(0);
    expect(wa.intervalsLong).toBe(2);
    expect(wa.worstIntervalMs).toBeCloseTo(INTERVAL + 90, 3);
    expect(wa.previousCapture).toBeNull();
    // A long frame is the frame after the hitch (its interval holds the hitch), with the hitch's span in the frame before.
    expect(wa.longFrames.map((f) => Math.round(f.intervalMs))).toEqual([123, 123]);
    expect(wa.longFrames.every((f) => f.page.spans.some((s) => s.name === 'render frame'))).toBe(true);
    expect(wa.longFrames.some((f) => f.capture === true)).toBe(false);
    const wb = b.window!;
    expect(wb.index).toBe(2);
    expect(wb.from).toBe(wa.to);
    expect(wb.intervalsLong).toBe(1);
    expect(Math.round(wb.longFrames[0]!.intervalMs)).toBe(78);
    expect(wb.previousCapture).not.toBeNull();
    expect(wb.previousCapture!.at).toBeGreaterThanOrEqual(wa.to);
  });

  it('counts intervals in the display\'s refreshes: at a 30 cap on 60 Hz, 33.4 ms is on time and only 50 ms is over', () => {
    // Every eighth interval 50 ms (a refresh late), every eighth (offset) 16.7 ms (a refresh early), the rest 33.4 ms.
    const shape = new Map<number, number>();
    for (let i = 0; i < 400; i += 1) shape.set(i, i % 8 === 3 ? 1000 / 60 : i % 8 === 6 ? -1000 / 60 : 0.07);
    const p = page(shape);
    t0 = p.now();
    // A real pacer on a 60 Hz display at the cap: its refresh is what the window counts in.
    const pacer = new FramePacer(CAP);
    for (let i = 0; i < 120; i += 1) pacer.frame(1000 + i * (1000 / 60));
    const saved: ProfileCapture[] = [];
    const base = p.deps(saved) as CaptureWindowDeps & { every: (fn: () => void, ms: number) => () => void };
    const { window } = captureWindowsFor('?capture=10', { ...base, pacing: () => pacer.stats() }, base.every);
    p.runFor(10_600);
    window!.dispose();
    const w = saved[0]!.window!;
    const [one, two, three, more] = w.intervalsByRefreshes!;
    expect(one + two + three + more).toBe(w.frames - 1);
    expect(more).toBe(0);
    expect(three).toBe(w.intervalsOver);
    expect(three).toBeGreaterThan(30);
    expect(one).toBeGreaterThan(30);
    expect(two).toBeGreaterThan(5 * three);
    expect(w.pacing).toMatchObject({ displayMs: expect.closeTo(1000 / 60, 2), pacedBy: CAP, estimate: 'cluster', drawn: 0, skipped: 0 });
  });

  it('marks the long frame the previous capture was written in', () => {
    const p = page(new Map());
    t0 = p.now();
    const saved: ProfileCapture[] = [];
    const base = p.deps(saved) as CaptureWindowDeps & { every: (fn: () => void, ms: number) => () => void };
    // Writing a capture takes 60 ms of the page: the frame after it starts that much later.
    const deps: CaptureWindowDeps = { ...base, save: (c) => { base.save(c); p.stall(60); } };
    const { window } = captureWindowsFor('?capture=10', deps, base.every);
    p.runFor(10_600);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.window!.longFrames).toHaveLength(0);
    p.runFor(10_600);
    expect(saved).toHaveLength(2);
    window!.dispose();
    const marked = saved[1]!.window!.longFrames.filter((f) => f.capture === true);
    expect(marked).toHaveLength(1);
    expect(marked[0]!.intervalMs).toBeCloseTo(INTERVAL + 60, 3);
    expect(saved[1]!.window!.previousCapture!.ms).toBe(60);
  });

  it('writes nothing without the query, and a bad or short value is a problem and no capture', () => {
    const p = page(new Map());
    const saved: ProfileCapture[] = [];
    const d = p.deps(saved) as CaptureWindowDeps & { every: (fn: () => void, ms: number) => () => void };
    let timers = 0;
    const every = (fn: () => void, ms: number): (() => void) => {
      timers += 1;
      return d.every(fn, ms);
    };
    expect(captureWindowsFor('', d, every)).toEqual({ window: null, problem: null });
    expect(captureWindowsFor('?sysmem=16', d, every)).toEqual({ window: null, problem: null });
    for (const bad of ['?capture=5', '?capture=1m', '?capture=', '?capture=-1']) {
      const r = captureWindowsFor(bad, d, every);
      expect(r.window, bad).toBeNull();
      expect(r.problem, bad).toMatch(/^\?capture=: /);
    }
    p.runFor(30_000);
    expect(timers).toBe(0);
    expect(saved).toHaveLength(0);
  });
});
