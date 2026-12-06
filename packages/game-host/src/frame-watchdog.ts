/**
 * The page's frame watchdog: a frame that took seconds, or frames that stopped coming, named with the phase the
 * page was in, so a page that hangs says where (the frame profiler's spans are the phases: the host's stages, the
 * adapter's, the builds of programs and pipelines). A slow frame is named by its span of the most time of its own;
 * frames that stopped are named, from a timer, by the spans open then (inside a frame that awaits) or as "between
 * frames" (the next frame was not called: the GPU or the browser holds it), with the last frame's slowest span.
 * Each a diagnostics entry, and a `frame_stalled` Problem once a phase. A page whose own thread never returns from
 * a task runs no timer and can report nothing; its last report stands.
 */
import { wallClock, type ProfileFrame, type SpanRecorder } from '@thirdlight/shared';

/** A frame this long, or this long without a frame, is a stall (ms). */
export const FRAME_STALL_MS = 2000;
/** How often the timer looks (ms). */
export const FRAME_WATCHDOG_TICK_MS = 1000;

export interface FrameStall {
  /** `slow`: one frame took `ms`; `stopped`: no frame ended for `ms`. */
  readonly kind: 'slow' | 'stopped';
  readonly ms: number;
  /** Where the page was: the span of most own time (slow), the open spans or "between frames" (stopped). */
  readonly phase: string;
  /** The page frame it came after (the profiler's count of closed frames). */
  readonly frame: number;
}

export interface FrameWatchdogDiagnostics {
  readonly stalls: number;
  readonly last: FrameStall | null;
  /** Since the last frame ended (ms), when read. */
  readonly sinceFrameMs: number;
}

/** The span of a frame with the most time of its own, as "name (ms ms)" (null: no spans). */
export function slowestSpan(frame: ProfileFrame | undefined): string | null {
  let best: { name: string; selfMs: number } | null = null;
  for (const s of frame?.spans ?? []) if (s.lane === undefined && (best === null || s.selfMs > best.selfMs)) best = s;
  return best === null ? null : `${best.name} (${Math.round(best.selfMs)} ms)`;
}

export class FrameWatchdog {
  private lastEnd: number;
  private stalls = 0;
  private last: FrameStall | null = null;
  /** The stopped stall already told (one report a stop, however long it lasts). */
  private stoppedTold = false;
  private readonly told = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly recorder: Pick<SpanRecorder, 'openNames' | 'read' | 'frameCount' | 'closedStart' | 'closedEnd'>,
    private readonly problem?: (code: string, message: string) => void,
    private readonly clock: () => number = wallClock,
  ) {
    this.lastEnd = clock();
  }

  /** A page frame ended (after the recorder closed it). */
  frameEnded(): void {
    const end = this.recorder.closedEnd();
    const ms = end - this.recorder.closedStart();
    this.lastEnd = Number.isFinite(end) ? end : this.clock();
    this.stoppedTold = false;
    if (!(ms >= FRAME_STALL_MS)) return;
    const phase = slowestSpan(this.recorder.read(1).own.at(-1)) ?? 'no span recorded';
    this.note({ kind: 'slow', ms, phase, frame: this.recorder.frameCount });
  }

  /** The timer starts (every {@link FRAME_WATCHDOG_TICK_MS}); counted from now. */
  start(): void {
    this.lastEnd = this.clock();
    this.timer ??= setInterval(() => this.tick(), FRAME_WATCHDOG_TICK_MS);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** The timer: frames that stopped coming named once a stop. */
  tick(): void {
    const ms = this.clock() - this.lastEnd;
    if (ms < FRAME_STALL_MS || this.stoppedTold) return;
    this.stoppedTold = true;
    const open = this.recorder.openNames();
    const before = slowestSpan(this.recorder.read(1).own.at(-1));
    const phase = open.length > 0 ? open.join(' > ') : `between frames (the next frame was not called)${before !== null ? `; the last frame's slowest: ${before}` : ''}`;
    this.note({ kind: 'stopped', ms, phase, frame: this.recorder.frameCount });
  }

  private note(s: FrameStall): void {
    this.stalls += 1;
    this.last = s;
    const key = `${s.kind}\u0000${s.phase.replace(/\(\d+ ms\)/g, '')}`;
    if (this.problem === undefined || this.told.has(key)) return;
    this.told.add(key);
    const what = s.kind === 'slow' ? `a frame took ${(s.ms / 1000).toFixed(1)} s` : `no frame for ${(s.ms / 1000).toFixed(1)} s`;
    this.problem('frame_stalled', `${what} after frame ${s.frame}, in ${s.phase}`);
  }

  diagnostics(): FrameWatchdogDiagnostics {
    return { stalls: this.stalls, last: this.last, sinceFrameMs: Math.round(this.clock() - this.lastEnd) };
  }
}
