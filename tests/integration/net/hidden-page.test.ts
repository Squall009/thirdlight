/**
 * A hidden page, on a driven clock: the production simulation worker core
 * (on this thread, its clock and timers driven by hand) keeps stepping at the
 * project's hidden rate while the page sends no frame, each hidden frame
 * catching up its own interval so game time keeps pace with real time, its
 * connection keeps sending the game's keep-alives at the real-time rate, the
 * scripts see the change as input at a step, and on return nothing is played
 * out in a burst.
 *
 * The real 30-minute run in Edge and Chrome (worker timers in a hidden tab)
 * is a hand run, not a test.
 */
import { describe, expect, it } from 'vitest';

import { hiddenCatchUpSeconds, MAX_CATCHUP_SECONDS, type FloorTimers } from '@thirdlight/runtime';
import { DEFAULT_HIDDEN_STEP_HZ } from '@thirdlight/project-model';
import type { NetTransport } from '@thirdlight/game-host';

import { behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** A keep-alive every second of game time. */
const KEEP_STEPS = HZ;

/** Sends a keep-alive [107, 97] every second of game time, and [104, 1 | 0] at the step the page is hidden or shown. */
const SCRIPT = `
export default {
  instantiate() { return { opened: false, hidden: false }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) { s.opened = true; ctx.net.open('game'); }
    const c = ctx.net.connection('game');
    if (c.state !== 'open') return;
    const h = ctx.input.pageHidden();
    if (h !== s.hidden) { s.hidden = h; c.send(new Uint8Array([104, h ? 1 : 0])); }
    if (ctx.stepIndex % ${KEEP_STEPS} === 0) c.send(new Uint8Array([107, 97]));
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'hidden@r1', projectId: 'hidden', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

/** A link that opens at once and keeps what is sent. */
function fakeTransport(): { transport: NetTransport; sent: number[][] } {
  const sent: number[][] = [];
  return {
    sent,
    transport: {
      connect(_url, events) {
        setTimeout(() => events.open(), 0);
        return { send: (d) => (sent.push([...d]), 'sent'), close: () => undefined };
      },
    },
  };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('a hidden page (driven clock)', () => {
  it('steps at the hidden rate with no page frame, keeps its keep-alives, sees the change as input, and plays no backlog on return', async () => {
    let workerNow = 1000;
    let timer: { ms: number; fn: () => void } | null = null;
    const timers: FloorTimers = {
      every(ms, fn) {
        timer = { ms, fn };
        return () => void (timer = null);
      },
    };
    const { transport, sent } = fakeTransport();
    const h = await startHarness('worker', {
      snapshot: snapshot(),
      settings: SETTINGS,
      physics: null,
      behaviors: [behaviorModule('client', SCRIPT)],
      net: { addresses: { game: 'wss://game.example/s' } },
      workerHere: { netTransport: transport, clock: () => workerNow, floorTimers: timers },
    });
    try {
      const diag = async (): Promise<Any> => ((await h.access.diagnostics()) as Any).diagnostics;
      const keepAlives = (): number => sent.filter((d) => d[0] === 107).length;
      // Visible: 4 s of page frames.
      let now = 0;
      for (let i = 0; i < 120; i++) {
        now += FRAME;
        await h.tick(now);
        await settle();
      }
      const before = await diag();
      const keepBefore = keepAlives();
      expect(keepBefore).toBeGreaterThan(2);

      // Hidden for 60 s: the page sends no frame; the worker's timer fires at the hidden rate.
      h.setHidden!(true, now);
      await settle();
      expect(timer).not.toBeNull();
      expect(timer!.ms).toBe(1000 / DEFAULT_HIDDEN_STEP_HZ);
      const fires = 60 * DEFAULT_HIDDEN_STEP_HZ;
      for (let i = 0; i < fires; i++) {
        workerNow += timer!.ms / 1000;
        timer!.fn();
      }
      await settle();
      const hiddenEnd = await diag();
      const hiddenSteps = hiddenEnd.stepIndex - before.stepIndex;
      // Each hidden frame catches up its own interval: game time keeps pace with the hidden minute, nothing dropped.
      expect(hiddenCatchUpSeconds(DEFAULT_HIDDEN_STEP_HZ)).toBe(1 / DEFAULT_HIDDEN_STEP_HZ);
      const realSteps = 60 * HZ;
      expect(hiddenSteps).toBeGreaterThanOrEqual(realSteps - 1);
      expect(hiddenSteps).toBeLessThanOrEqual(realSteps + 1);
      expect(hiddenEnd.droppedSteps - before.droppedSteps).toBe(0);
      // The keep-alives went on at the real-time rate: one per KEEP_STEPS steps run, one a second of the minute.
      const multiples = (a: number, b: number): number => Math.floor(b / KEEP_STEPS) - Math.floor(a / KEEP_STEPS);
      expect(keepAlives() - keepBefore).toBe(multiples(before.stepIndex, hiddenEnd.stepIndex));
      expect(keepAlives() - keepBefore).toBeGreaterThanOrEqual(59);
      expect(keepAlives() - keepBefore).toBeLessThanOrEqual(61);

      // Shown again 60 s later (a page frame 2 s late): the timer stops; the first page frame runs the usual bound, not a burst.
      const perFrame = Math.round(MAX_CATCHUP_SECONDS * HZ);
      now += 62;
      h.setHidden!(false, now);
      await settle();
      expect(timer).toBeNull();
      now += FRAME;
      await h.tick(now);
      await settle();
      const back = await diag();
      expect(back.stepIndex - hiddenEnd.stepIndex).toBeLessThanOrEqual(perFrame);
      for (let i = 0; i < 10; i++) {
        now += FRAME;
        await h.tick(now);
        await settle();
      }
      // The scripts saw hidden once and shown once, each at a step (an input event).
      expect(sent.filter((d) => d[0] === 104).map((d) => d[1])).toEqual([1, 0]);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
