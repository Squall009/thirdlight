/**
 * Snapshot interpolation of a networked transform, in a real runtime: the
 * client's script feeds `ctx.net.objects.snapshots` from typed arrays as the
 * snapshots "arrive" (the harness's link: the server's clock a fixed offset
 * ahead), and the engine moves the object in the transform phase.
 *
 * - A known track (a curve at 20 snapshots a second) under seeded arrival
 *   jitter: every step the object stands within 1 cm of the track at the draw
 *   time (the server's time less the delay), its yaw within 0.01 rad.
 * - The server falls silent: the object carries on at its last velocity for
 *   at most the extrapolation bound, then stands exactly at the bound.
 * - A jump past the snap distance is never slid across; one under it is.
 * - The page hidden and shown again: the late backlog is not played out, the
 *   object stands at the newest snapshot known until one reaches the draw
 *   time, and never moves back.
 */
import { describe, expect, it } from 'vitest';

import { mulberry32 } from '@thirdlight/shared';

import { startNet, T } from './net-objects-harness';

type Any = any;
const OFFSET = 4_321_987.25;
const ship = (tune: Record<string, unknown> = {}): Any => ({ id: 'ship', components: { transform: T([0, 0, 0]), netObject: { space: 'game', netId: 9 }, netTransform: tune } });

interface Snap {
  readonly t: number;
  readonly p: readonly [number, number, number];
  readonly yaw: number;
  /** Local time (ms) it arrives at. */
  readonly at: number;
}

/** Feeds the snapshots that have arrived by the step's local time, as one typed batch. */
function feeder(snaps: Snap[]): (ctx: Any, now: number) => void {
  let next = 0;
  return (ctx, now) => {
    const ready: Snap[] = [];
    while (next < snaps.length && snaps[next]!.at <= now) ready.push(snaps[next++]!);
    if (ready.length === 0) return;
    const n = ready.length;
    const ids = new Uint32Array(n).fill(9);
    const times = new Float64Array(n);
    const positions = new Float32Array(3 * n);
    const yaws = new Float32Array(n);
    ready.forEach((s, i) => {
      times[i] = s.t;
      positions.set(s.p, 3 * i);
      yaws[i] = s.yaw;
    });
    expect(ctx.net.objects.snapshots('game', { ids, times, positions, yaws })).toBe(n);
  };
}

const yawOf = (q: number[]): number => 2 * Math.atan2(q[1]!, q[3]!);

describe('snapshot interpolation (netTransform)', () => {
  it('follows a known track under jitter within its error bound', () => {
    // The track: a slow curve and a walk; snapshots every 50 ms of server time, each arriving 40 ms + up to 60 ms of jitter later.
    const track = (t: number): [number, number, number] => [Math.sin(t / 1000) * 10, 0.5, (t / 1000) * 3];
    const yawAt = (t: number): number => 0.3 + t / 20_000;
    const r = mulberry32(7);
    const t0 = 1000 * 1000 + OFFSET;
    const snaps: Snap[] = [];
    for (let t = t0 - 1000; t < t0 + 30_000; t += 50) {
      const p = track(t - t0);
      snaps.push({ t, p: [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])], yaw: Math.fround(yawAt(t - t0)), at: t - OFFSET + 40 + r() * 60 });
    }
    // Snapshots out of order on the way in are put in order: arrival order, not send order.
    snaps.sort((a, b) => a.at - b.at);
    // A delay over one interval plus the worst latency: there is always a snapshot each side of the draw time.
    const h = startNet([ship({ delay: 0.2 })], OFFSET, feeder(snaps));
    let worst = 0;
    let worstYaw = 0;
    let checked = 0;
    for (let i = 0; i < 120 * 25; i++) {
      // A frame the clock's rounding gave no step (or two) leaves the object a step from its frame's time: not compared.
      if (h.tick() !== 1) continue;
      const draw = h.server() - 200;
      if (draw < t0) continue;
      const want = track(draw - t0);
      const at = h.transform('ship');
      worst = Math.max(worst, Math.hypot(at.position[0]! - want[0], at.position[1]! - want[1], at.position[2]! - want[2]));
      worstYaw = Math.max(worstYaw, Math.abs(yawOf(at.rotation) - yawAt(draw - t0)));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(2500);
    // The curve's bend over 50 ms is under 4 mm; float32 positions add well under 1 mm.
    expect(worst).toBeLessThan(0.01);
    expect(worstYaw).toBeLessThan(0.01);
    expect(h.rt.net.objects.counts()).toMatchObject({ rows: 1, moving: 1 });
    h.dispose();
  });

  it('extrapolates at its last velocity at most its bound, then stands', () => {
    // 2 m/s along x until the server falls silent at `end`.
    const t0 = 1000 * 1000 + OFFSET;
    const end = t0 + 2000;
    const snaps: Snap[] = [];
    for (let t = t0 - 1000; t <= end; t += 50) snaps.push({ t, p: [((t - t0) / 1000) * 2, 0, 0], yaw: 0, at: t - OFFSET + 20 });
    const h = startNet([ship({ delay: 0.1, extrapolate: 0.25 })], OFFSET, feeder(snaps));
    const xAtEnd = ((end - t0) / 1000) * 2;
    let past = 0;
    let atBound = 0;
    for (let i = 0; i < 120 * 4; i++) {
      h.tick();
      const draw = h.server() - 100;
      const x = h.transform('ship').position[0]!;
      if (draw <= end) continue;
      const ahead = draw - end;
      if (ahead < 250) {
        expect(x).toBeCloseTo(xAtEnd + (ahead / 1000) * 2, 5);
        past += 1;
      } else {
        // Stopped at the bound: half a metre past the last snapshot at 2 m/s.
        expect(x).toBeCloseTo(xAtEnd + 0.5, 5);
        atBound += 1;
      }
    }
    expect(past).toBeGreaterThan(20);
    expect(atBound).toBeGreaterThan(100);
    h.dispose();
  });

  it('a jump past the snap distance is not slid across; one under it is', () => {
    const t0 = 1000 * 1000 + OFFSET;
    const snaps: Snap[] = [];
    // Standing at 0 until t0 + 1000, then 50 m away (a teleport) at t0 + 1050, then 3 m on (a step under the 5 m snap) at t0 + 2050.
    for (let t = t0 - 500; t <= t0 + 1000; t += 50) snaps.push({ t, p: [0, 0, 0], yaw: 0, at: t - OFFSET });
    for (let t = t0 + 1050; t <= t0 + 2000; t += 50) snaps.push({ t, p: [50, 0, 0], yaw: 0, at: t - OFFSET });
    for (let t = t0 + 2050; t <= t0 + 3000; t += 50) snaps.push({ t, p: [53, 0, 0], yaw: 0, at: t - OFFSET });
    const h = startNet([ship({ snap: 5 })], OFFSET, feeder(snaps));
    const xs: number[] = [];
    for (let i = 0; i < 120 * 3.5; i++) {
      h.tick();
      xs.push(h.transform('ship').position[0]!);
    }
    // Never between 0 and 50: it stood, then jumped.
    expect(xs.filter((x) => x > 1e-9 && x < 50 - 1e-9)).toEqual([]);
    expect(xs).toContain(0);
    // Between 50 and 53 it slid (several steps in between).
    expect(xs.filter((x) => x > 50 + 1e-6 && x < 53 - 1e-6).length).toBeGreaterThan(3);
    expect(xs[xs.length - 1]).toBe(53);
    h.dispose();
  });

  it('back from a hidden page it stands at its newest snapshot: the late backlog is not played out', () => {
    // 2 m/s along x; snapshots every 50 ms. While the page is hidden none arrive; on return the backlog comes in
    // 5 a step (a step's budget), oldest first.
    const t0 = 1000 * 1000 + OFFSET;
    const all: Snap[] = [];
    for (let t = t0 - 1000; t <= t0 + 20_000; t += 50) all.push({ t, p: [((t - t0) / 1000) * 2, 0, 0], yaw: 0, at: t - OFFSET + 20 });
    let hidden = false;
    let backlog = false;
    let next = 0;
    const fed: number[] = [];
    const feed = (ctx: Any, now: number): void => {
      if (hidden) return;
      const ready: Snap[] = [];
      while (next < all.length && all[next]!.at <= now && (!backlog || ready.length < 5)) ready.push(all[next++]!);
      if (backlog && (next >= all.length || all[next]!.at > now)) backlog = false;
      if (ready.length === 0) return;
      const ids = new Uint32Array(ready.length).fill(9);
      const times = Float64Array.from(ready.map((s) => s.t));
      const positions = Float64Array.from(ready.flatMap((s) => [...s.p]));
      ctx.net.objects.snapshots('game', { ids, times, positions });
      fed.push(...ready.map((s) => s.t));
    };
    const h = startNet([ship()], OFFSET, feed);
    const tick = (hide?: boolean): number => {
      h.tick(hide);
      return h.transform('ship').position[0]!;
    };
    for (let i = 0; i < 240; i++) tick();
    const before = tick(true);
    hidden = true;
    // Two seconds hidden: the snapshots the server sent meanwhile wait.
    for (let i = 0; i < 240; i++) tick();
    hidden = false;
    backlog = true;
    tick(false);
    const xs: number[] = [];
    const newest: number[] = [];
    let caughtUp = -1;
    for (let i = 0; i < 120; i++) {
      xs.push(tick());
      const t = fed[fed.length - 1]!;
      newest.push(((t - t0) / 1000) * 2);
      if (caughtUp < 0 && t >= h.server() - 100) caughtUp = i;
    }
    // While the backlog came in it stood at the newest snapshot known (no interpolation through the old ones).
    expect(caughtUp).toBeGreaterThan(3);
    for (let i = 0; i < caughtUp; i++) expect(xs[i]).toBeCloseTo(newest[i]!, 6);
    // It never went back, and it moved past where it stood before the page was hidden.
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]! - 1e-9);
    expect(xs[0]!).toBeGreaterThanOrEqual(before);
    // Caught up, it is drawn its delay behind the server again.
    const draw = h.server() - 100;
    expect(xs[xs.length - 1]!).toBeCloseTo(((draw - t0) / 1000) * 2, 6);
    h.dispose();
  });
});
