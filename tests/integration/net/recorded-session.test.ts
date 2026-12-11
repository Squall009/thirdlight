/**
 * Network events as recorded input, against a real WebSocket server in Node
 * through the production game host.
 *
 * A live session is recorded through the input source's recording
 * (`ActionSource.record`): every step's frame as applied, the network events
 * that rode on it and the messages the step sent. The recording goes to a
 * file on disk and back; replayed with the server gone (the recorded
 * transport: no socket), on the page's thread and in a real simulation
 * worker, it gives the same state at every step (object positions included)
 * and, where the replay is recorded too, the same sends (counts and a
 * digest of their bytes). A secret send is in the file by its length only.
 *
 * A burst of 2,000 messages sent at once is spread over steps within the
 * per-step budget (events and bytes), every message once and in order.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';

import { createRecordedActionSource, MAX_FRAME_NET_EVENTS, NET_STEP_EVENT_BYTES, parseRecordingText, recordingText, type ActionFrame } from '@thirdlight/runtime';

import { behaviorModule, startHarness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const SECRET = 'hunter2-very-secret-pass';
const FRAMES = 240;

/** The client: logs in with a secret send, moves by what the server says, answers each message with an ack. */
const CLIENT = `
export default {
  instantiate() { return { x: 0, opened: false }; },
  step(s, ctx) {
    if (ctx.phase === 'intent') {
      if (!s.opened) { s.opened = true; ctx.net.open('game'); }
      const c = ctx.net.connection('game');
      for (const e of ctx.net.events('game')) {
        if (e.kind === 'open') {
          c.send(new TextEncoder().encode(${JSON.stringify(SECRET)}), { secret: true });
          c.send(new Uint8Array([104, 105]));
        } else if (e.kind === 'message') {
          s.x += e.data[0] * 0.01;
          c.send(new Uint8Array([97, e.data[0], e.data.byteLength & 255]));
        }
      }
      return;
    }
    if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: s.x } });
  },
};
`;

/** The burst's client: opens and does nothing else (the recording shows what rode on each step). */
const LISTENER = `
export default {
  instantiate() { return { opened: false }; },
  step(s, ctx) {
    if (ctx.phase === 'intent' && !s.opened) { s.opened = true; ctx.net.open('game'); }
  },
};
`;

function snapshot(behaviorId: string): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 1, 0]), behavior: { behaviorId, values: {} } } },
  ];
  return { snapshotId: 'net@r1', projectId: 'net', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

/** A script that may move its own object. */
function selfMoving(behaviorId: string, source: string): Any {
  const m = behaviorModule(behaviorId, source);
  return { ...m, row: { ...m.row, ownedTransforms: ['@self'] } };
}

/** An input source that records the frames the steps ran on. */
function recordingInput(frames: ActionFrame[]): Any {
  return {
    sample: (stepIndex: number) => ({ stepIndex }),
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
    record: (f: ActionFrame) => frames.push(f),
  };
}

interface Server {
  readonly url: string;
  readonly received: Buffer[];
  close(): Promise<void>;
}

async function startServer(onConnection: (ws: ServerSocket, received: Buffer[]) => void): Promise<Server> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((res) => wss.once('listening', () => res()));
  const received: Buffer[] = [];
  wss.on('connection', (ws) => onConnection(ws, received));
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/game`,
    received,
    close: () =>
      new Promise((res) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => res());
      }),
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The sends of a recording: how many, their lengths, a digest of the plain ones' bytes, the secret ones' lengths. */
function sendsOf(frames: readonly ActionFrame[]): { count: number; bytes: number; digest: string; secrets: number[] } {
  const h = createHash('sha256');
  let count = 0;
  let bytes = 0;
  const secrets: number[] = [];
  for (const f of frames) {
    for (const s of f.netSent ?? []) {
      count += 1;
      bytes += s.n;
      if (s.s === true) secrets.push(s.n);
      else h.update(`${f.stepIndex}:${s.c}:`).update(s.d!);
    }
  }
  return { count, bytes, digest: h.digest('hex'), secrets };
}

/** Run a harness for a number of frames on a driven clock, giving the socket's I/O a turn between frames. */
async function play(h: Any, frames: number, ioMs: number): Promise<void> {
  let now = 0;
  for (let i = 0; i < frames; i++) {
    now += FRAME;
    await h.tick(now);
    await sleep(ioMs);
  }
}

describe('network events as recorded input', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tl-net-rec-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('a recorded session replays with no server: the same state every step and the same sends; no secret byte in the file', async () => {
    // The server says something every 15 ms and answers each message with its length.
    let tick: NodeJS.Timeout | null = null;
    const server = await startServer((ws, received) => {
      let n = 0;
      tick = setInterval(() => ws.send(Buffer.from([(n++ % 50) + 1, 7, 7]), { binary: true }), 15);
      ws.on('message', (d: Buffer) => {
        received.push(d);
        ws.send(Buffer.from([d.byteLength & 255]), { binary: true });
      });
    });
    const live: ActionFrame[] = [];
    let liveDigests: string[] = [];
    let liveX = 0;
    try {
      const h = await startHarness('single', { snapshot: snapshot('client'), settings: SETTINGS, physics: null, behaviors: [selfMoving('client', CLIENT)], input: recordingInput(live), digestSteps: true, net: { addresses: { game: server.url } } });
      try {
        await play(h, FRAMES, 3);
        liveDigests = [...h.digests];
        liveX = (h.rt.curr.get('client-0001') as Any).position[0];
      } finally {
        await h.dispose();
      }
    } finally {
      if (tick !== null) clearInterval(tick);
      await server.close();
    }
    // The session did talk: the server got the login, the hello and acks; messages moved the object.
    expect(server.received.length).toBeGreaterThan(20);
    expect(server.received[0]!.toString()).toBe(SECRET);
    expect(liveX).toBeGreaterThan(0);
    expect(liveDigests.length).toBeGreaterThan(900);
    const liveSends = sendsOf(live);
    expect(liveSends.secrets).toEqual([SECRET.length]);
    // Every message the server got is in the recording (counts and bytes).
    expect(liveSends.count).toBe(server.received.length);
    expect(liveSends.bytes).toBe(server.received.reduce((a, b) => a + b.byteLength, 0));
    const arrived = live.flatMap((f) => (f.net ?? []).filter((e) => e.k === 'message')).length;
    expect(arrived).toBeGreaterThan(20);

    // The recording on disk and back: no secret byte in it.
    const file = join(dir, 'session.json');
    writeFileSync(file, recordingText(live));
    const text = readFileSync(file, 'utf8');
    expect(text.includes(SECRET)).toBe(false);
    expect(text.includes(Buffer.from(SECRET).toString('hex'))).toBe(false);
    const frames = parseRecordingText(text) as ActionFrame[];
    expect(frames).toHaveLength(live.length);

    // Replayed on the page's thread (recorded again) and in a worker, the server gone.
    for (const mode of ['single', 'worker'] as Mode[]) {
      const again: ActionFrame[] = [];
      const h = await startHarness(mode, { snapshot: snapshot('client'), settings: SETTINGS, physics: null, behaviors: [selfMoving('client', CLIENT)], input: recordingInput(again), replay: frames, digestSteps: true, net: { addresses: { game: server.url } } });
      try {
        await play(h, FRAMES, 0);
        expect(h.digests.slice(0, liveDigests.length), mode).toEqual(liveDigests);
        if (mode === 'single') {
          expect((h.rt.curr.get('client-0001') as Any).position[0]).toBe(liveX);
          expect(sendsOf(again)).toEqual(liveSends);
        }
      } finally {
        await h.dispose();
      }
    }
  }, 120_000);

  it('a burst of 2,000 messages is spread over steps within the budget: each once, in order', async () => {
    const COUNT = 2000;
    const SIZE = 2048;
    const server = await startServer((ws) => {
      for (let i = 0; i < COUNT; i++) {
        const b = Buffer.alloc(SIZE, 1);
        b.writeUInt16BE(i, 0);
        ws.send(b, { binary: true });
      }
    });
    const frames: ActionFrame[] = [];
    try {
      const h = await startHarness('single', { snapshot: snapshot('listener'), settings: SETTINGS, physics: null, behaviors: [behaviorModule('listener', LISTENER)], input: recordingInput(frames), net: { addresses: { game: server.url } } });
      try {
        let now = 0;
        const got = (): number => frames.reduce((a, f) => a + (f.net ?? []).filter((e) => e.k === 'message').length, 0);
        // Wait for the whole burst to be on the client (wall time for the socket's I/O, bounded by a frame count).
        for (let i = 0; i < 2000 && got() === 0; i++) {
          now += FRAME;
          await h.tick(now);
          await sleep(2);
        }
        await sleep(200);
        for (let i = 0; i < 400 && got() < COUNT; i++) {
          now += FRAME;
          await h.tick(now);
          await sleep(1);
        }
      } finally {
        await h.dispose();
      }
    } finally {
      await server.close();
    }
    const perStep = frames.map((f) => (f.net ?? []).filter((e) => e.k === 'message')).filter((m) => m.length > 0);
    const order = perStep.flat().map((e) => (e.d![0]! << 8) | e.d![1]!);
    expect(order).toEqual(Array.from({ length: COUNT }, (_, i) => i));
    for (const m of perStep) {
      expect(m.length).toBeLessThanOrEqual(MAX_FRAME_NET_EVENTS);
      expect(m.reduce((a, e) => a + e.d!.byteLength, 0)).toBeLessThanOrEqual(NET_STEP_EVENT_BYTES);
    }
    // At 2 KiB a message the byte budget holds 128 a step: at least 16 steps carried the burst.
    expect(perStep.length).toBeGreaterThanOrEqual(Math.ceil((COUNT * SIZE) / NET_STEP_EVENT_BYTES));
    expect(Math.max(...perStep.map((m) => m.length))).toBe(NET_STEP_EVENT_BYTES / SIZE);
  }, 120_000);

  it('a recording that would hold a secret\'s bytes is refused', () => {
    expect(() => createRecordedActionSource([{ stepIndex: 1, netSent: [{ c: 1, n: 2, s: true, d: new Uint8Array(2) }] } as Any])).toThrow(/a sent message/);
    expect(() => createRecordedActionSource([{ stepIndex: 1, netSent: [{ c: 1, n: 3, d: new Uint8Array(2) }] } as Any])).toThrow(/a sent message/);
    expect(createRecordedActionSource([{ stepIndex: 1, netSent: [{ c: 1, n: 2, s: true }] } as Any]).sample(1).netSent).toEqual([{ c: 1, n: 2, s: true }]);
  });
});
