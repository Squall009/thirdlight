/**
 * A connection's counters against a real WebSocket server in Node, over the
 * link conditioner (delay, jitter, a bandwidth limit; seeded), on the page's
 * thread and in a real worker: what the game observation's `net` section
 * and the script's `ctx.stats.net` count equals what the server counted
 * (messages and bytes each way), the state is open and nothing waits once
 * the traffic stopped. The rates are over the last second of game time.
 */
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import type { NetLinkStats } from '@thirdlight/runtime';

import { MODES, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const LINK = { delayMs: 15, jitterMs: 10, bandwidthBytesPerSecond: 512 * 1024, seed: 3 };
/** The client's sends: one every 4 steps for 200, sizes 1 + (i % 97) * 13 bytes. */
const SENDS = 200;
/** The server's messages: one for each of the client's (sizes 2 + (i % 53) * 7). */

/** Sends its messages, then once a second reports what ctx.stats.net counts: [9, messagesIn, messagesOut, bytesIn, bytesOut] (u32). */
const CLIENT = `
export default {
  instantiate() { return { opened: false, i: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) { s.opened = true; ctx.net.open('game'); }
    const c = ctx.net.connection('game');
    if (c.state !== 'open') return;
    if (s.i < ${SENDS} && ctx.stepIndex % 4 === 0) {
      const b = new Uint8Array(1 + (s.i % 97) * 13);
      b[0] = 1;
      c.send(b);
      s.i += 1;
    }
    if (ctx.stepIndex % ${HZ} === 0) {
      const n = ctx.stats.net.find((x) => x.endpoint === 'game');
      if (n === undefined) return;
      const b = new Uint8Array(17);
      const v = new DataView(b.buffer);
      b[0] = 9;
      v.setUint32(1, n.messagesIn); v.setUint32(5, n.messagesOut); v.setUint32(9, n.bytesIn); v.setUint32(13, n.bytesOut);
      c.send(b);
    }
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'counters@r1', projectId: 'counters', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('a connection\'s counters (real server, conditioned link)', () => {
  for (const mode of MODES) {
    it(`equal the server's counts each way (${mode})`, async () => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise<void>((r) => wss.once('listening', () => r()));
      const server = { received: 0, receivedBytes: 0, sent: 0, sentBytes: 0, reports: [] as { at: [number, number, number, number]; report: number[] }[] };
      wss.on('connection', (ws) => {
        ws.on('message', (d: Buffer) => {
          if (d[0] === 9) {
            // A report counts what the client saw before it: compare with what the server had then.
            server.reports.push({ at: [server.sent, server.received, server.sentBytes, server.receivedBytes], report: [d.readUInt32BE(1), d.readUInt32BE(5), d.readUInt32BE(9), d.readUInt32BE(13)] });
          }
          server.received += 1;
          server.receivedBytes += d.byteLength;
          if (d[0] !== 1) return;
          const out = Buffer.alloc(2 + (server.sent % 53) * 7, 5);
          server.sent += 1;
          server.sentBytes += out.byteLength;
          ws.send(out, { binary: true });
        });
      });
      const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/game`;
      const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], net: { addresses: { game: url }, link: LINK } });
      let net: NetLinkStats | undefined;
      try {
        let now = 0;
        // 200 sends at one per 4 steps is ~7 s of game time; then quiet seconds for the last answers and reports.
        for (let i = 0; i < 12 * 30; i++) {
          now += FRAME;
          await h.tick(now);
          await sleep(2);
        }
        // The last report's trip (no more steps: nothing new is sent).
        await sleep(300);
        net = ((await h.access.diagnostics()) as Any).diagnostics.net?.[0];
      } finally {
        await h.dispose();
        for (const c of wss.clients) c.terminate();
        await new Promise<void>((r) => wss.close(() => r()));
      }
      expect(server.sent).toBe(SENDS);
      // The observation's counters equal the server's.
      expect(net).toBeDefined();
      expect(net!.endpoint).toBe('game');
      expect(net!.state).toBe('open');
      expect(net!.messagesIn).toBe(server.sent);
      expect(net!.bytesIn).toBe(server.sentBytes);
      expect(net!.messagesOut).toBe(server.received);
      expect(net!.bytesOut).toBe(server.receivedBytes);
      expect(net!.queued).toBe(0);
      // Quiet for the last second: only the report each second goes out.
      expect(net!.messagesInPerSecond).toBe(0);
      expect(net!.messagesOutPerSecond).toBe(1);
      expect(net!.bytesOutPerSecond).toBe(17);
      // ctx.stats.net, as the script read it: the last report (in the quiet) equals the server's counts then.
      const last = server.reports.at(-1)!;
      expect(last.report).toEqual(last.at);
      expect(server.reports.length).toBeGreaterThanOrEqual(10);
      // While traffic ran, a report never counted more than the server had sent or received.
      for (const r of server.reports) {
        expect(r.report[0]!).toBeLessThanOrEqual(r.at[0]);
        expect(r.report[1]!).toBe(r.at[1]);
      }
    }, 120_000);
  }
});
