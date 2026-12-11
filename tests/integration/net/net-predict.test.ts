/**
 * Prediction and correction of the object the local player drives
 * (`netTransform.predict`), on a simulated 200 ms link: each way takes
 * 100 ms, the clock's samples say so (a ping answered halfway), and a server
 * written here applies the client's moves when they reach it and answers with
 * snapshots (20 a second) and paths that reach the client 100 ms later.
 *
 * - Keys: a 4 m/s move held for a second moves the object in the step the
 *   script gives it; the server's snapshots, compared with where the
 *   prediction was at their time, correct it by less than a centimetre; when
 *   the keys are let go it ends within 25 cm of where the server ends it.
 * - A click: the server answers the walk with its path; a door shuts on it
 *   partway (the server stops it, and says so with a path standing there).
 *   The object, which had walked on, is pulled back within the correction
 *   time: one correction event, smooth (not snapped), the object drawn where
 *   the server stopped it when the time is up and never past it after.
 * - A teleport past the correction distance is a snap: put there at once.
 */
import { describe, expect, it } from 'vitest';

import { startNet, T } from './net-objects-harness';

type Any = any;
const OFFSET = 7_000_000.5;
const ONE_WAY = 100;
const RTT = 2 * ONE_WAY;
const SPEED = 4;
const STEP_MS = 1000 / 120;
const CORRECT_S = 0.2;

/** The server's view of the object: a velocity from a time on, or a path, as it applied the client's moves. */
class Server {
  /** Applied moves: (server time, x at it, velocity). */
  private moves: { t: number; x: number; v: number }[] = [{ t: -Infinity, x: 0, v: 0 }];
  /** Messages on their way to the client: (arrival, local ms) → what the script feeds. */
  readonly inbox: { at: number; feed: (ctx: Any) => void }[] = [];

  xAt(t: number): number {
    let m = this.moves[0]!;
    for (const k of this.moves) if (k.t <= t) m = k;
    return m.v === 0 ? m.x : m.x + m.v * ((t - m.t) / 1000);
  }

  /** The client's keys reach the server one way later (server time `t`). */
  velocity(t: number, v: number): void {
    this.moves.push({ t, x: this.xAt(t), v });
  }

  /** A walk to `to` from server time `t`, stopped at `stop` when the door shuts at `shut`: the server's path, and its stop. */
  walk(t: number, to: number, stop: number, shut: number): void {
    const from = this.xAt(t);
    this.moves.push({ t, x: from, v: SPEED });
    this.moves.push({ t: shut, x: stop, v: 0 });
    this.send(t, (ctx) => ctx.net.objects.paths('game', { ids: [7], starts: [t], speeds: [SPEED], counts: [2], points: [from, 0, 0, to, 0, 0] }));
    this.send(shut, (ctx) => ctx.net.objects.paths('game', { ids: [7], starts: [shut], speeds: [0], counts: [1], points: [stop, 0, 0] }));
  }

  /** A snapshot of server time `t` (at `x`, or where the server has it). */
  snapshot(t: number, x = this.xAt(t)): void {
    this.send(t, (ctx) => ctx.net.objects.snapshots('game', { ids: [7], times: [t], positions: [x, 0, 0] }));
  }

  /** Sent at server time `t`: reaches the client one way later (its local ms). */
  private send(t: number, feed: (ctx: Any) => void): void {
    this.inbox.push({ at: t - OFFSET + ONE_WAY, feed });
  }
}

describe('prediction and correction (netTransform.predict)', () => {
  it('moves at once, corrects a block smoothly within its time, snaps a teleport, and ends within 25 cm of the server', { timeout: 60_000 }, () => {
    const server = new Server();
    const events: Any[] = [];
    /** What the script does this step (set by the test before a tick). */
    let order: ((ctx: Any, now: number) => void) | null = null;
    let nextSnapshot = 0;
    const h = startNet([
      { id: 'hero', components: { transform: T([0, 0, 0]), netObject: { space: 'game', netId: 7 }, netTransform: { predict: true, ground: false, correctTime: CORRECT_S, correctDistance: 2 } } },
    ], OFFSET, (ctx, now) => {
      expect(ctx.net.rtt('game')).toBe(RTT);
      for (const e of ctx.net.objects.events('game')) events.push({ ...e, at: now });
      // The server's snapshots every 50 ms of its time while it streams them.
      const serverNow = now + OFFSET;
      if (nextSnapshot > 0) for (; nextSnapshot <= serverNow; nextSnapshot += 50) server.snapshot(nextSnapshot);
      const due = server.inbox.filter((m) => m.at <= now);
      for (const m of due) m.feed(ctx);
      server.inbox.splice(0, server.inbox.length, ...server.inbox.filter((m) => m.at > now));
      order?.(ctx, now);
      order = null;
    }, undefined, { rttMs: RTT });
    try {
      const x = (): number => h.transform('hero').position[0]!;
      for (let i = 0; i < 30; i++) h.tick();
      nextSnapshot = Math.ceil(h.server() / 50) * 50;

      // Keys: 4 m/s along +x for a second; the server applies it one way later.
      const before = x();
      order = (ctx, now) => {
        expect(ctx.net.objects.predict('game', 7, { velocity: [SPEED, 0, 0] })).toBe(true);
        server.velocity(now + OFFSET + ONE_WAY, SPEED);
      };
      h.tick();
      // It moved in the step of the command, a step's worth.
      expect(x() - before).toBeCloseTo(SPEED * STEP_MS / 1000, 9);
      for (let i = 0; i < 119; i++) h.tick();
      order = (ctx, now) => {
        ctx.net.objects.predict('game', 7, { velocity: [0, 0, 0] });
        server.velocity(now + OFFSET + ONE_WAY, 0);
      };
      h.tick();
      for (let i = 0; i < 120; i++) h.tick();
      const keyEnd = server.xAt(h.server());
      expect(keyEnd).toBeCloseTo(SPEED, 6);
      expect(Math.abs(x() - keyEnd)).toBeLessThan(0.25);
      // The snapshots agreed with the prediction to within a centimetre: no correction worth an event.
      expect(events.filter((e) => e.kind === 'corrected')).toEqual([]);

      // A click: walk to x 12; the server answers with its path, and a door shuts on it 1 s into the walk.
      nextSnapshot = 0;
      let shutAt = 0;
      let stopX = 0;
      order = (ctx, now) => {
        expect(ctx.net.objects.predict('game', 7, { points: [12, 0, 0], speed: SPEED })).toBe(true);
        const t = now + OFFSET + ONE_WAY;
        shutAt = t + 1000;
        stopX = server.xAt(t) + SPEED;
        server.walk(t, 12, stopX, shutAt);
      };
      const walkFrom = x();
      h.tick();
      expect(x()).toBeGreaterThan(walkFrom);
      // The stop reaches the client one way after the door shut; till then it walked on past where it stopped.
      const stopArrives = shutAt - OFFSET + ONE_WAY;
      while (h.local() + STEP_MS < stopArrives) h.tick();
      expect(x()).toBeGreaterThan(stopX + 0.7);
      const pulled: number[] = [];
      const steps = Math.ceil((CORRECT_S * 1000) / STEP_MS) + 2;
      for (let i = 0; i < steps; i++) {
        h.tick();
        pulled.push(x());
      }
      // Pulled back smoothly (no step jumps a correction's whole length), standing where the server stopped it once the time is up.
      const corrections = events.filter((e) => e.kind === 'corrected');
      expect(corrections).toHaveLength(1);
      expect(corrections[0].snapped).toBe(false);
      expect(corrections[0].error).toBeGreaterThan(0.7);
      expect(corrections[0].error).toBeLessThan(0.9);
      for (let i = 1; i < pulled.length; i++) expect(Math.abs(pulled[i]! - pulled[i - 1]!)).toBeLessThan(0.1);
      expect(x()).toBeCloseTo(stopX, 6);
      for (let i = 0; i < 60; i++) {
        h.tick();
        expect(x()).toBeCloseTo(stopX, 6);
      }

      // A teleport: a snapshot 30 m on, past the correction distance, puts it there at once.
      order = (_ctx, now) => server.snapshot(now + OFFSET, stopX + 30);
      h.tick();
      while (server.inbox.length > 0) h.tick();
      h.tick();
      expect(x()).toBeCloseTo(stopX + 30, 6);
      const last = events.filter((e) => e.kind === 'corrected').at(-1);
      expect(last.snapped).toBe(true);
      expect(last.error).toBeCloseTo(30, 6);
      // The script's own checks held (a throw there would only have switched it off).
      expect((h.rt.getDiagnostics().diagnostics.errors as Any[]).filter((e) => e.code === 'module_error')).toEqual([]);
    } finally {
      h.dispose();
    }
  });
});
