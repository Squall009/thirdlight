/**
 * The server clock estimate on a simulated link with 150 ms of jitter, on a
 * driven clock, through the production game host.
 *
 * The link delays each leg by 20 ms plus a seeded random share of 150 ms. The
 * game's script pings four times a second with `ctx.net.time.now()`, feeds
 * each pong to `ctx.net.time.sample`, and reports `ctx.net.serverTime` with
 * the local time it read it at; the simulated server, whose clock runs a
 * fixed offset ahead, checks each report against its own clock. Counted: the
 * share of reports within 20 ms (no wall time is measured). The run is then
 * replayed from its recording with no link: every step's state (the
 * estimate included) and every report sent are the live run's.
 */
import { describe, expect, it } from 'vitest';

import { NET_CLOCK_SAMPLES, type ActionFrame } from '@thirdlight/runtime';
import { mulberry32 } from '@thirdlight/shared';
import type { NetLinkEvents, NetTransport } from '@thirdlight/game-host';

import { behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME_MS = 1000 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** How far the server's clock runs ahead of the client's (ms). */
const OFFSET = 4_321_987.25;
const BASE_MS = 20;
const JITTER_MS = 150;
const TOLERANCE_MS = 20;
const SECONDS = 90;

/** Pings every 30 steps; answers each pong with a sample; reports [3, local now, server estimate, rtt]. */
const CLIENT = `
const f64 = (n, values) => { const b = new Uint8Array(1 + 8 * values.length); const v = new DataView(b.buffer); b[0] = n; values.forEach((x, i) => v.setFloat64(1 + 8 * i, x)); return b; };
export default {
  instantiate() { return { opened: false }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) { s.opened = true; ctx.net.open('game'); }
    const c = ctx.net.connection('game');
    if (c.state !== 'open') return;
    for (const e of ctx.net.events('game')) {
      if (e.kind !== 'message' || e.data[0] !== 2) continue;
      const v = new DataView(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      ctx.net.time.sample('game', v.getFloat64(1), v.getFloat64(9));
    }
    if (ctx.stepIndex % 30 !== 0) return;
    const now = ctx.net.time.now();
    c.send(f64(1, [now]));
    const est = ctx.net.serverTime('game');
    if (est !== null) c.send(f64(3, [now, est, ctx.net.rtt('game')]));
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'clock@r1', projectId: 'clock', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

function recordingInput(frames: ActionFrame[]): Any {
  return {
    sample: (stepIndex: number) => ({ stepIndex }),
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
    record: (f: ActionFrame) => frames.push(f),
  };
}

/** A simulated link and server on a driven clock (ms). */
function simulatedLink() {
  const clock = { now: 1_000_000 };
  const queue: { at: number; seq: number; fn: () => void }[] = [];
  let seq = 0;
  const later = (at: number, fn: () => void): void => void queue.push({ at, seq: seq++, fn });
  const rand = mulberry32(546);
  const leg = (): number => BASE_MS + rand() * JITTER_MS;
  const reports: { local: number; est: number; rtt: number }[] = [];
  let pings = 0;
  const reply = (d: Uint8Array, at: number, ev: NetLinkEvents): void => {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d[0] === 1) {
      pings += 1;
      const b = new Uint8Array(17);
      const w = new DataView(b.buffer);
      b[0] = 2;
      w.setFloat64(1, v.getFloat64(1));
      w.setFloat64(9, at + OFFSET);
      later(at + leg(), () => ev.message(b));
    } else if (d[0] === 3) reports.push({ local: v.getFloat64(1), est: v.getFloat64(9), rtt: v.getFloat64(17) });
  };
  const transport: NetTransport = {
    connect(_url, ev) {
      later(clock.now + BASE_MS, () => ev.open());
      return {
        send(d) {
          const copy = d.slice();
          const at = clock.now + leg();
          later(at, () => reply(copy, at, ev));
          return 'sent';
        },
        close: () => undefined,
      };
    },
  };
  /** Advance the clock to `to`, delivering what is due at its own time. */
  const advance = (to: number): void => {
    for (;;) {
      queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = queue[0];
      if (next === undefined || next.at > to) break;
      queue.shift();
      clock.now = next.at;
      next.fn();
    }
    clock.now = to;
  };
  return { clock, transport, advance, reports, pings: () => pings };
}

describe('the server clock estimate (simulated link, 150 ms jitter)', () => {
  it('stays within 20 ms of the server clock for nearly every report, and replays to the same estimates', async () => {
    const link = simulatedLink();
    const live: ActionFrame[] = [];
    const h = await startHarness('single', {
      snapshot: snapshot(),
      settings: SETTINGS,
      physics: null,
      behaviors: [behaviorModule('client', CLIENT)],
      input: recordingInput(live),
      digestSteps: true,
      net: { addresses: { game: 'wss://game.example/s' }, transport: link.transport, clock: () => link.clock.now },
    });
    let liveDigests: string[] = [];
    try {
      const frames = Math.round((SECONDS * 1000) / FRAME_MS);
      for (let i = 1; i <= frames; i++) {
        const to = 1_000_000 + i * FRAME_MS;
        link.advance(to);
        await h.tick(to / 1000);
      }
      liveDigests = [...h.digests];
    } finally {
      await h.dispose();
    }
    // Four pings a second, nearly all answered; a report after each once the clock had a sample.
    expect(link.pings()).toBeGreaterThan(SECONDS * 4 - 4);
    expect(link.reports.length).toBeGreaterThan(SECONDS * 4 - 8);
    // Judged once the window is full.
    const judged = link.reports.slice(NET_CLOCK_SAMPLES);
    const within = judged.filter((r) => Math.abs(r.est - (r.local + OFFSET)) <= TOLERANCE_MS).length;
    const share = within / judged.length;
    expect(share).toBeGreaterThanOrEqual(0.95);
    // The round trip: two legs of 20 ms plus up to 150 ms each, and a frame of waiting for the step.
    for (const r of judged) {
      expect(r.rtt).toBeGreaterThanOrEqual(2 * BASE_MS);
      expect(r.rtt).toBeLessThanOrEqual(2 * (BASE_MS + JITTER_MS) + FRAME_MS);
    }
    // Every sampled step carries its local time once the connection was opened.
    expect(live.filter((f) => f.netTime !== undefined).length).toBeGreaterThan(live.length - 10);

    // Replayed with no link (the recorded transport): the same state at every step and the same reports sent.
    const again: ActionFrame[] = [];
    const r = await startHarness('single', { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], input: recordingInput(again), replay: live, digestSteps: true, net: { addresses: { game: 'wss://game.example/s' } } });
    try {
      const frames = Math.round((SECONDS * 1000) / FRAME_MS);
      for (let i = 1; i <= frames; i++) await r.tick((1_000_000 + i * FRAME_MS) / 1000);
      expect(r.digests.slice(0, liveDigests.length)).toEqual(liveDigests);
      const reportsOf = (fs: readonly ActionFrame[]): string[] => fs.flatMap((f) => (f.netSent ?? []).filter((s) => s.d?.[0] === 3).map((s) => Buffer.from(s.d!).toString('hex')));
      expect(reportsOf(again)).toEqual(reportsOf(live));
      // Every report sent reached the server but the ones still on the link when the run ended.
      expect(reportsOf(live).length - link.reports.length).toBeGreaterThanOrEqual(0);
      expect(reportsOf(live).length - link.reports.length).toBeLessThanOrEqual(2);
    } finally {
      await r.dispose();
    }
    console.log(`clock: ${within} of ${judged.length} reports within ${TOLERANCE_MS} ms (${(share * 100).toFixed(1)} %)`);
  }, 120_000);
});
