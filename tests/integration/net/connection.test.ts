/**
 * `ctx.net` against a real WebSocket server in Node, through the production
 * game host, on the page's thread and in a real simulation worker
 * (worker_threads): the socket lives where the simulation runs.
 *
 * One script opens the declared endpoint (an undeclared id is refused with a
 * diagnostic), sends a 16 KiB message the server echoes back, sends a
 * 2-byte keep-alive every 10 s of game time, tries to queue 17 × 64 KiB in
 * one step (the bounded 1 MiB buffer takes 16 and refuses the 17th), and sees
 * the server's close as an event. Every check is a count or a byte sum.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';

import { MODES, behaviorModule, startHarness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** A keep-alive every 10 s of game time. */
const KEEP_STEPS = 10 * HZ;
const BIG = 16 * 1024;
const CHUNK = 64 * 1024;

const SCRIPT = `
const log = (ctx, what) => { const l = ctx.save.get('net') ?? []; l.push(what); ctx.save.set('net', l); };
export default {
  instantiate() { return { opened: false, flooded: false }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) {
      s.opened = true;
      log(ctx, 'nope:' + (ctx.net.open('nope') === null ? 'refused' : 'opened'));
      const c = ctx.net.open('game');
      log(ctx, 'open:' + c.state + ':' + (ctx.net.open('game') === c));
    }
    const c = ctx.net.connection('game');
    for (const e of ctx.net.events('game')) {
      if (e.kind === 'open') {
        const big = new Uint8Array(${BIG});
        for (let i = 0; i < big.length; i++) big[i] = i % 251;
        log(ctx, 'opened:' + c.state + ':' + c.send(big));
      } else if (e.kind === 'message') {
        let sum = 0;
        for (let i = 0; i < e.data.length; i++) sum = (sum + e.data[i]) % 1000003;
        log(ctx, 'msg:' + e.data.byteLength + ':' + sum);
      } else log(ctx, e.kind + ':' + e.code + ':' + e.reason + ':' + c.state);
    }
    if (c.state !== 'open') return;
    if (ctx.stepIndex % ${KEEP_STEPS} === 0) c.send(new Uint8Array([107, 97]));
    if (!s.flooded && ctx.stepIndex >= 600) {
      s.flooded = true;
      let sent = 0;
      for (let i = 0; i < 17; i++) if (c.send(new Uint8Array(${CHUNK}))) sent++; else break;
      log(ctx, 'flood:' + sent);
    }
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'net@r1', projectId: 'net', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

/** The byte sum the script computes for the echoed message. */
function bigSum(): number {
  let sum = 0;
  for (let i = 0; i < BIG; i++) sum = (sum + (i % 251)) % 1000003;
  return sum;
}

interface Server {
  readonly url: string;
  readonly sizes: number[];
  readonly sockets: ServerSocket[];
  close(): Promise<void>;
}

/** A server that echoes the first big message and counts what it receives, by size. */
async function startServer(): Promise<Server> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 2 * 1024 * 1024 });
  await new Promise<void>((res) => wss.once('listening', () => res()));
  const sizes: number[] = [];
  const sockets: ServerSocket[] = [];
  wss.on('connection', (ws) => {
    sockets.push(ws);
    let echoed = false;
    ws.on('message', (data: Buffer) => {
      sizes.push(data.byteLength);
      if (!echoed && data.byteLength === BIG) {
        echoed = true;
        ws.send(data, { binary: true });
      }
    });
  });
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/game`,
    sizes,
    sockets,
    close: () => new Promise((res) => wss.close(() => res())),
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe.each(MODES as readonly Mode[])('ctx.net over a real socket (%s)', (mode) => {
  let server: Server;
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server.close();
  });

  it('opens by id, 16 KiB both ways, a keep-alive every 10 s counted by the server, the bounded buffer refuses the overflow, a clean close is an event', async () => {
    const problems: string[] = [];
    const h = await startHarness(mode, {
      snapshot: snapshot(),
      settings: { ...SETTINGS, fixed_step_hz: HZ },
      physics: null,
      behaviors: [behaviorModule('client', SCRIPT)],
      storage: true,
      net: { addresses: { game: server.url } },
      host: { onProblem: (code: string) => problems.push(code) },
    });
    try {
      let now = 0;
      /** Frames until `done` holds, letting the socket's I/O run between them (bounded by a frame count, not a time). */
      const run = async (frames: number, done: () => boolean = () => false): Promise<void> => {
        for (let i = 0; i < frames && !done(); i++) {
          now += FRAME;
          await h.tick(now);
          await sleep(0);
        }
      };
      // Open, then the echo (the script logs it when it arrives).
      await run(2000, () => server.sizes.includes(BIG));
      // 61 s of game time: keep-alives at 10, 20, …, 60 s, and the flood at step 600.
      while (now < 61) await run(1);
      const keepAlives = (): number => server.sizes.filter((n) => n === 2).length;
      const floods = (): number => server.sizes.filter((n) => n === CHUNK).length;
      for (let i = 0; i < 500 && (keepAlives() < 6 || floods() < 16); i++) await sleep(2);
      expect(keepAlives()).toBe(6);
      expect(floods()).toBe(16);
      // The server closes cleanly; the script sees it as an event.
      server.sockets[0]!.close(4000, 'bye');
      let log: string[] = [];
      for (let i = 0; i < 400; i++) {
        await run(1);
        log = ((await h.storage())['net'] as string[] | undefined) ?? [];
        if (log.some((l) => l.startsWith('close:'))) break;
      }
      expect(log[0]).toBe('nope:refused');
      expect(log[1]).toBe('open:connecting:true');
      expect(log[2]).toBe('opened:open:true');
      expect(log).toContain(`msg:${BIG}:${bigSum()}`);
      expect(log).toContain('flood:16');
      expect(log[log.length - 1]).toBe('close:4000:bye:closed');
      expect(log.filter((l) => l.startsWith('error:'))).toEqual([]);
      expect(server.sockets).toHaveLength(1);
      expect(problems).toContain('net_endpoint_unknown');
    } finally {
      await h.dispose();
    }
  }, 120_000);
});
