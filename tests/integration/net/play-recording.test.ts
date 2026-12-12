/**
 * A tool's recording of a running play (`SimAccess.recording`, the
 * recorder on the relay input source), against a real WebSocket server in
 * Node through the production game host: on the page's thread and in a real
 * simulation worker.
 *
 * Started before the first step, the recording holds every step's frame as
 * applied (the inputs, a UI submit, the network events that arrived, the
 * sends); written to a file and read back it replays with the server gone
 * (the recorded transport) to the same step digests. A recording asked to
 * begin at a restart keeps only the steps after the restart's own. A second start
 * while one runs, and a stop with none, are refused by name.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import { testTempBase } from '@thirdlight/backend/testing';
import { createLocalSimAccess, RelayActionSource, type SimAccess } from '@thirdlight/game-host';
import { parseRecordingText, recordingText, type ActionFrame } from '@thirdlight/runtime';

import { MODES, behaviorModule, startHarness, type Harness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const FRAMES = 120;
const SUBMIT_AT = 40;

/** Moves by what the server says, counts its name submits, answers each message. */
const CLIENT = `
export default {
  instantiate() { return { opened: false, x: 0, names: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) { s.opened = true; ctx.net.open('game'); }
    const c = ctx.net.connection('game');
    for (const e of ctx.ui.events()) if (e.kind === 'submit' && e.name === 'name') s.names += 1;
    for (const e of ctx.net.events('game')) {
      if (e.kind !== 'message') continue;
      s.x += e.data[0] * 0.01 + s.names;
      c.send(new Uint8Array([97, e.data[0]]));
    }
    ctx.save.set('client', { x: s.x, names: s.names });
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'rec@r1', projectId: 'rec', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The page's thread: the relay over a neutral input (as the Play page builds it), its access over the host's runtime. */
function relayInput(): { relay: RelayActionSource; input: Any } {
  const relay = new RelayActionSource({ sample: (stepIndex: number) => ({ stepIndex }) });
  const input = {
    sample: (stepIndex: number) => relay.sample(stepIndex),
    record: (f: ActionFrame) => relay.record(f),
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
  };
  return { relay, input };
}

async function live(mode: Mode, url: string): Promise<{ h: Harness; access: SimAccess }> {
  if (mode === 'worker') {
    const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], storage: true, digestSteps: true, net: { addresses: { game: url } } });
    return { h, access: h.access };
  }
  const { relay, input } = relayInput();
  const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], storage: true, digestSteps: true, input, net: { addresses: { game: url } } });
  return { h, access: createLocalSimAccess({ runtime: h.rt, relay, stepHz: HZ }) };
}

async function play(h: Harness, frames: number, at: (i: number) => void): Promise<void> {
  let now = 0;
  for (let i = 0; i < frames; i++) {
    at(i);
    now += FRAME;
    await h.tick(now);
    await sleep(3);
  }
}

describe('a tool records a play: inputs and network events by step, replayed to the same digests', () => {
  let dir: string;
  let wss: WebSocketServer;
  let url: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(testTempBase(), 'play-rec-'));
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    wss.on('connection', (ws) => {
      let n = 0;
      const t = setInterval(() => ws.send(Buffer.from([(n++ % 50) + 1]), { binary: true }), 15);
      ws.on('close', () => clearInterval(t));
    });
    url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/game`;
  });
  afterEach(async () => {
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  });

  for (const mode of MODES) {
    it(`${mode}: start, play, stop; the file replays with no server to the same step digests`, async () => {
      const { h, access } = await live(mode, url);
      let recorded: readonly ActionFrame[] = [];
      let liveDigests: string[] = [];
      try {
        expect(await access.recording('stop')).toEqual({ ok: false, reason: 'not_recording' });
        expect(await access.recording('start')).toEqual({ ok: true });
        expect(await access.recording('start')).toEqual({ ok: false, reason: 'recording' });
        await play(h, FRAMES, (i) => {
          if (i === SUBMIT_AT) expect(h.rt.queueUiEvent({ kind: 'submit', doc: 'form', widget: 'name', name: 'name', value: 'ada' }).ok).toBe(true);
        });
        const stopped = await access.recording('stop');
        expect(stopped.ok).toBe(true);
        const r = (stopped as Any).recording;
        expect(r.truncated).toBe(false);
        recorded = r.frames;
        liveDigests = [...h.digests];
        expect(r.toStep - r.fromStep + 1).toBe(recorded.length);
        expect((await h.storage())['client']).toMatchObject({ names: 1 });
      } finally {
        await h.dispose();
      }
      // Every step that ran is in it, with its inputs and network events.
      expect(recorded.length).toBe(liveDigests.length);
      expect(recorded.flatMap((f) => f.ui ?? []).filter((e) => e.kind === 'submit')).toHaveLength(1);
      const arrived = recorded.flatMap((f) => (f.net ?? []).filter((e) => e.k === 'message')).length;
      expect(arrived).toBeGreaterThan(10);
      expect(recorded.flatMap((f) => f.netSent ?? [])).toHaveLength(arrived);

      // The file on disk and back, replayed with the server gone: the same digest at every step.
      const file = join(dir, 'run.json');
      writeFileSync(file, recordingText(recorded));
      const frames = parseRecordingText(readFileSync(file, 'utf8')) as ActionFrame[];
      wss.close();
      const again = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], storage: true, digestSteps: true, replay: frames, net: { addresses: { game: url } } });
      try {
        await play(again, FRAMES, () => undefined);
        expect(again.digests.slice(0, liveDigests.length)).toEqual(liveDigests);
      } finally {
        await again.dispose();
      }
    }, 120_000);
  }

  it('a recording begun at a restart keeps only the steps after it', async () => {
    const { h, access } = await live('single', url);
    try {
      expect(await access.recording('start', true)).toEqual({ ok: true });
      let restartAt = -1;
      await play(h, 60, (i) => {
        if (i === 20) {
          expect(h.host.control('replay').ok).toBe(true);
          restartAt = h.rt.getDiagnostics().ok ? (h.rt.getDiagnostics() as Any).diagnostics.stepIndex : -1;
        }
      });
      const stopped = (await access.recording('stop')) as Any;
      expect(stopped.ok).toBe(true);
      const frames: ActionFrame[] = stopped.recording.frames;
      expect(restartAt).toBeGreaterThan(0);
      expect(frames.length).toBeGreaterThan(0);
      // The restart's own frame is not kept: the first kept is the first step of the new run.
      expect(stopped.recording.fromStep).toBeGreaterThan(restartAt);
      expect(frames.some((f) => f.ui?.some((e) => e.kind === 'restart') === true)).toBe(false);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
