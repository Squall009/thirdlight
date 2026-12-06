/**
 * The frame watchdog on a real span recorder with a fake clock: a slow frame named by its span of most own time,
 * frames that stop coming named by the open spans or as between frames, each phase a Problem once.
 */
import { describe, expect, it } from 'vitest';
import { SpanRecorder } from '@thirdlight/shared';

import { FRAME_STALL_MS, FrameWatchdog } from './frame-watchdog';

describe('the frame watchdog', () => {
  it('names a slow frame by its span of most own time, frames that stopped by where the page is, each phase once', () => {
    let now = 1000;
    const clock = (): number => now;
    // The recorder's own clock is the wall clock: its frames are timed by the `at` given to begin and end.
    const r = new SpanRecorder('page', 8, 32);
    const effects = r.span('effects', 'effects');
    const draw = r.span('draw submit', 'render');
    const problems: string[] = [];
    const w = new FrameWatchdog(r, (code, message) => problems.push(`${code}|${message}`), clock);
    // A quick frame: nothing.
    r.beginFrame(now);
    r.add(effects, now, 2);
    now += 33;
    r.endFrame(now);
    w.frameEnded();
    expect(w.diagnostics()).toMatchObject({ stalls: 0, last: null });
    // A frame of 4.5 s, 4.2 s of it in the effects' own time.
    r.beginFrame(now);
    r.add(effects, now, 4200);
    r.add(draw, now + 4200, 250);
    now += 4500;
    r.endFrame(now);
    w.frameEnded();
    expect(w.diagnostics().last).toEqual({ kind: 'slow', ms: 4500, phase: 'effects (4200 ms)', frame: 2 });
    expect(problems).toEqual(['frame_stalled|a frame took 4.5 s after frame 2, in effects (4200 ms)']);
    // The same phase again: counted, not told again.
    r.beginFrame(now);
    r.add(effects, now, 3000);
    now += 3100;
    r.endFrame(now);
    w.frameEnded();
    expect(w.diagnostics().stalls).toBe(2);
    expect(problems).toHaveLength(1);
    // Frames stop: the timer names it once a stop, between frames, with the last frame's slowest span.
    now += FRAME_STALL_MS - 1;
    w.tick();
    expect(w.diagnostics().stalls).toBe(2);
    now += 1;
    w.tick();
    now += 5000;
    w.tick();
    expect(w.diagnostics()).toMatchObject({ stalls: 3, last: { kind: 'stopped', ms: FRAME_STALL_MS, phase: "between frames (the next frame was not called); the last frame's slowest: effects (3000 ms)", frame: 3 }, sinceFrameMs: FRAME_STALL_MS + 5000 });
    expect(problems[1]).toBe("frame_stalled|no frame for 2.0 s after frame 3, in between frames (the next frame was not called); the last frame's slowest: effects (3000 ms)");
    // A frame comes, then stops inside an awaited stage: the open spans name it.
    r.beginFrame(now);
    r.endFrame(now + 10);
    now += 10;
    w.frameEnded();
    r.beginFrame(now);
    r.begin(draw);
    now += FRAME_STALL_MS + 500;
    w.tick();
    expect(w.diagnostics().last).toMatchObject({ kind: 'stopped', phase: 'draw submit' });
    expect(problems).toHaveLength(3);
  });
});
