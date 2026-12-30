/**
 * Profile captures without a keyboard: a page started with `?capture=<seconds>` (the desktop shell's `--tl-capture`
 * flag puts it there) writes one capture file every window while it runs. Each file is the profile as the overlay's
 * Save capture writes it (`makeProfileCapture` of a whole read) plus the window it covers: every page frame interval
 * of the window in a few numbers, and each interval past the judged interval plus a margin listed with what every
 * thread did over it. The profile keeps only its last frames, so the window follows the frames as they arrive
 * (a cheap read of frames alone, twice a second) and keeps only the long ones.
 *
 * A capture is handed to the browser as a download (an object URL on a link; nothing leaves the page). In the
 * desktop shell started with the flag, that download is saved without a dialog into the game's captures folder;
 * on the web it is an ordinary download.
 */
import { pacedFrameRateCap, type FramePacingStats } from '@thirdlight/runtime';
import { PROFILE_CAPTURE_QUERY, profileCaptureSeconds, wallClock, type ProfileFrame } from '@thirdlight/shared';

import type { HostDom, HostDomNode } from './dom';
import type { ProfileCursor, ProfileReport } from './page-profile';
import { CAPTURE_LONG_FRAME_MARGIN_MS, profileCaptureFileName, profileCaptureText, type ProfileCapture, type ProfileCaptureLongFrame, type ProfileCapturePacing, type ProfileCaptureWindow } from './profile-capture';

/** How often the window takes in the frames that arrived (ms): well inside the profile's ring at any frame rate a display has. */
export const CAPTURE_POLL_MS = 500;

/** What a capture window reads and where its files go. */
export interface CaptureWindowDeps {
  /** The frames that arrived since a cursor (the page profile's `frames`). */
  frames(after?: ProfileCursor): { threads: { page: readonly ProfileFrame[]; sim: readonly ProfileFrame[]; jobs: readonly ProfileFrame[] }; intervalMs: number; seq: ProfileCursor };
  /** A capture of the whole profile now (the host's build and renderer in its header). */
  capture(): ProfileCapture;
  /** Hands a finished capture over (the page: a download). */
  save(capture: ProfileCapture): void;
  /** The page's wall clock (ms). */
  now?(): number;
  /** How the animation frames are paced (the display's refresh the intervals are counted in; null: not known). */
  pacing?(): FramePacingStats | null;
}

export interface CaptureWindow {
  /** Captures written so far. */
  readonly captures: number;
  /** Takes in the frames that arrived and, once the window has run its length, writes its capture (the timer calls it). */
  poll(): void;
  dispose(): void;
}

const overlaps = (f: ProfileFrame, from: number, to: number): boolean => f.start <= to && f.start + f.ms >= from;

/**
 * Starts writing a capture every `seconds` (the caller has checked the value: `profileCaptureSeconds`). The first
 * window starts now. `every` is the timer (the page's `setInterval`; a test's fake one).
 */
export function startCaptureWindows(deps: CaptureWindowDeps, seconds: number, every: (fn: () => void, ms: number) => () => void = pageInterval): CaptureWindow {
  const now = deps.now ?? wallClock;
  const lengthMs = seconds * 1000;
  // Start following from the frames already kept: only what arrives from now is the window's.
  let cursor = deps.frames().seq;
  let from = now();
  let lastStart: number | null = null;
  let captures = 0;
  let previous: { at: number; ms: number } | null = null;
  let disposed = false;
  // The window's running numbers.
  let frames = 0;
  let missed = 0;
  let intervalSum = 0;
  let intervals = 0;
  let worst = 0;
  let over = 0;
  let long = 0;
  let ownSum = 0;
  let judged = 0;
  let longFrames: ProfileCaptureLongFrame[] = [];
  /** Intervals that took one, two, three and four or more of the display's refreshes. */
  let byRefreshes: [number, number, number, number] = [0, 0, 0, 0];
  let pacedAtStart = deps.pacing?.() ?? null;
  /** Sim and job frames kept a short while, so a long page frame lists those over its interval (they arrive in their own order). */
  let recentSim: ProfileFrame[] = [];
  let recentJobs: ProfileFrame[] = [];
  /** Long page frames waiting a read for their sim and job frames to arrive. */
  let pending: Array<{ intervalMs: number; page: ProfileFrame; from: number; capture: boolean }> = [];

  const settle = (all: boolean, newest: number): void => {
    const keep: typeof pending = [];
    for (const p of pending) {
      const to = p.page.start + p.page.ms;
      if (!all && to > newest - CAPTURE_POLL_MS) {
        keep.push(p);
        continue;
      }
      longFrames.push({ intervalMs: p.intervalMs, page: p.page, sim: recentSim.filter((f) => overlaps(f, p.from, to)), jobs: recentJobs.filter((f) => overlaps(f, p.from, to)), ...(p.capture ? { capture: true as const } : {}) });
    }
    pending = keep;
    const oldest = Math.min(newest - 4 * CAPTURE_POLL_MS, ...pending.map((p) => p.from));
    recentSim = recentSim.filter((f) => f.start + f.ms >= oldest);
    recentJobs = recentJobs.filter((f) => f.start + f.ms >= oldest);
  };

  const take = (): void => {
    const r = deps.frames(cursor);
    missed += Math.max(0, r.seq.page - cursor.page - r.threads.page.length);
    cursor = r.seq;
    judged = r.intervalMs;
    const mark = r.intervalMs + CAPTURE_LONG_FRAME_MARGIN_MS;
    const displayMs = deps.pacing?.()?.displayMs ?? 0;
    // An interval is over the cap's when it took a refresh more than the cap's interval (33.4 ms at a 30 cap is on time).
    const overMark = r.intervalMs + (displayMs > 0 ? displayMs / 2 : r.intervalMs / 4);
    recentSim.push(...r.threads.sim);
    recentJobs.push(...r.threads.jobs);
    let newest = -Infinity;
    for (const f of r.threads.page) {
      frames += 1;
      ownSum += f.ms;
      newest = Math.max(newest, f.start + f.ms);
      if (lastStart !== null) {
        const interval = f.start - lastStart;
        intervalSum += interval;
        intervals += 1;
        worst = Math.max(worst, interval);
        if (interval > overMark) over += 1;
        if (displayMs > 0) byRefreshes[Math.min(3, Math.max(1, Math.round(interval / displayMs)) - 1)]! += 1;
        if (interval > mark) {
          long += 1;
          // The previous capture was written between these two frames: its time is in this interval.
          const capture = previous !== null && previous.at >= lastStart && previous.at <= f.start;
          pending.push({ intervalMs: interval, page: f, from: lastStart, capture });
        }
      }
      lastStart = f.start;
    }
    settle(false, Number.isFinite(newest) ? newest : now());
  };

  const write = (to: number): void => {
    settle(true, to);
    const paced = deps.pacing?.() ?? null;
    const window: ProfileCaptureWindow = {
      index: captures + 1,
      seconds,
      from,
      to,
      intervalMs: judged,
      longFrameMs: judged + CAPTURE_LONG_FRAME_MARGIN_MS,
      frames,
      missedFrames: missed,
      meanIntervalMs: intervals > 0 ? intervalSum / intervals : 0,
      worstIntervalMs: worst,
      intervalsOver: over,
      intervalsLong: long,
      ...(paced !== null ? { intervalsByRefreshes: byRefreshes, pacing: pacingOfWindow(pacedAtStart, paced) } : {}),
      pageOwnMeanMs: frames > 0 ? ownSum / frames : 0,
      longFrames,
      previousCapture: previous,
    };
    const at = now();
    deps.save({ ...deps.capture(), window });
    captures += 1;
    previous = { at, ms: now() - at };
    from = to;
    frames = missed = intervalSum = intervals = worst = over = long = ownSum = 0;
    longFrames = [];
    byRefreshes = [0, 0, 0, 0];
    pacedAtStart = paced;
  };

  const poll = (): void => {
    if (disposed) return;
    take();
    const t = now();
    if (t - from >= lengthMs) write(t);
  };
  const stop = every(poll, CAPTURE_POLL_MS);

  return {
    get captures() {
      return captures;
    },
    poll,
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
    },
  };
}

/** The pacing over a window: the pacer's state at its end, with the frames drawn and skipped in it. */
function pacingOfWindow(start: FramePacingStats | null, end: FramePacingStats): ProfileCapturePacing {
  return {
    displayMs: end.displayMs,
    ...(end.variableRefresh === true ? { variableRefresh: true as const } : {}),
    ...(end.callbackMs !== undefined ? { callbackMs: end.callbackMs } : {}),
    ...(end.steadyEvery !== undefined ? { steadyEvery: end.steadyEvery } : {}),
    ...(end.steadyMissed === true ? { steadyMissed: true as const } : {}),
    ...(end.free !== undefined ? { free: end.free } : {}),
    drawn: end.drawnFrames - (start?.drawnFrames ?? 0),
    skipped: end.skippedFrames - (start?.skippedFrames ?? 0),
    pacedBy: pacedFrameRateCap(end),
  };
}

/**
 * The capture windows a page's query string asks for (`?capture=<seconds>`): started, or null with no query, or null
 * with the problem when the value is refused (not whole seconds, or under the shortest window).
 */
export function captureWindowsFor(search: string, deps: CaptureWindowDeps, every?: (fn: () => void, ms: number) => () => void): { window: CaptureWindow | null; problem: string | null } {
  const value = new URLSearchParams(search).get(PROFILE_CAPTURE_QUERY);
  if (value === null) return { window: null, problem: null };
  const seconds = profileCaptureSeconds(value);
  if (!seconds.ok) return { window: null, problem: `?${PROFILE_CAPTURE_QUERY}=: ${seconds.problem}` };
  return { window: startCaptureWindows(deps, seconds.seconds, every), problem: null };
}

function pageInterval(fn: () => void, ms: number): () => void {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
}

/** Saves a capture as a file the browser downloads (an object URL on a link; nothing leaves the page). */
export function downloadProfileCapture(dom: HostDom, container: HostDomNode, capture: ProfileCapture): void {
  const urls = (globalThis as { URL?: { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void } }).URL;
  if (typeof urls?.createObjectURL !== 'function' || typeof Blob !== 'function') return;
  const href = urls.createObjectURL(new Blob([profileCaptureText(capture)], { type: 'application/json' }));
  const a = dom.createElement('a');
  a.setAttribute?.('href', href);
  a.setAttribute?.('download', profileCaptureFileName(capture));
  container.appendChild(a);
  (a as unknown as { click?: () => void }).click?.();
  a.remove();
  setTimeout(() => urls.revokeObjectURL?.(href), 1000);
}
