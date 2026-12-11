/**
 * The network diagnostics a tool reads, against a real WebSocket server in
 * Node, on the page's thread and in a real worker (what a game observation's
 * `net` and `netMessages` sections are made of):
 *
 * - 300 networked objects in the scene are reported as 300 (`netObjects`),
 *   with the spawn queue and corrections a second;
 * - the last 200 messages are fetched in order, each with its direction,
 *   length and first bytes, and named by the decoder the game registered
 *   (`ctx.net.decoder`); a secret send is there by its length only, never
 *   shown to the decoder and with no bytes.
 */
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import type { NetMessageEntry } from '@thirdlight/runtime';

import { MODES, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: 120 };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const OBJECTS = 300;
/** The server's messages: opcode 2 (a move) and 3 (a chat) in turn. */
const SERVER_MESSAGES = 250;
const SECRET = 'hunter2-hunter2';

/** Names the game's opcodes; a secret login once open, then an acknowledgement for every 10 messages in. */
const CLIENT = `
const NAMES = { 1: 'hello', 2: 'move', 3: 'chat', 4: 'ack', 7: 'login' };
export default {
  instantiate() { return { opened: false, sentLogin: false, got: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) {
      s.opened = true;
      ctx.net.open('game');
      ctx.net.decoder('game', (data, direction) => {
        return (NAMES[data[0]] ?? null) === null ? null : direction + ':' + NAMES[data[0]];
      });
    }
    const c = ctx.net.connection('game');
    if (c.state !== 'open') return;
    if (!s.sentLogin) {
      s.sentLogin = true;
      c.send(Uint8Array.of(1, 0, 0));
      const login = new Uint8Array(${SECRET.length});
      login[0] = 7;
      c.send(login, { secret: true });
    }
    for (const e of ctx.net.events('game')) {
      if (e.kind !== 'message') continue;
      s.got += 1;
      if (s.got % 10 === 0) c.send(Uint8Array.of(4, s.got & 255));
    }
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  for (let i = 0; i < OBJECTS; i++) entities.push({ id: `npc-${String(i).padStart(4, '0')}`, components: { transform: T([i, 0, 0]), netObject: { space: 'game', netId: i + 1 }, netTransform: { ground: false } } });
  return { snapshotId: 'netdiag@r1', projectId: 'netdiag', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('network diagnostics (real server)', () => {
  for (const mode of MODES) {
    it(`reports 300 networked objects and the last 200 messages with the game's names (${mode})`, async () => {
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise<void>((r) => wss.once('listening', () => r()));
      const got: Buffer[] = [];
      wss.on('connection', (ws) => {
        ws.on('message', (d: Buffer) => got.push(d));
        let i = 0;
        const timer = setInterval(() => {
          if (i >= SERVER_MESSAGES) return clearInterval(timer);
          ws.send(Buffer.from([i % 2 === 0 ? 2 : 3, i & 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), { binary: true });
          i += 1;
        }, 4);
        ws.on('close', () => clearInterval(timer));
      });
      const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/game`;
      const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], net: { addresses: { game: url } } });
      let diag: Any;
      let view: { total: number; messages: readonly NetMessageEntry[] } | null = null;
      let early: { total: number; messages: readonly NetMessageEntry[] } | null = null;
      try {
        let now = 0;
        for (let i = 0; i < 150 && got.filter((d) => d[0] === 4).length < SERVER_MESSAGES / 10; i++) {
          now += 1 / 30;
          await h.tick(now);
          await sleep(10);
          // The ring once the login went (it leaves the newest 200 later).
          if (early === null && got.length >= 2) {
            now += 1 / 30;
            await h.tick(now);
            early = await h.access.netMessages();
          }
        }
        // One more frame, so the diagnostics the page holds are this step's.
        now += 1 / 30;
        await h.tick(now);
        diag = ((await h.access.diagnostics()) as Any).diagnostics;
        view = await h.access.netMessages(200);
      } finally {
        await h.dispose();
        for (const c of wss.clients) c.terminate();
        await new Promise<void>((r) => wss.close(() => r()));
      }
      // The objects: all 300 in the table, nothing queued, no prediction to correct.
      expect(diag.netObjects).toEqual({ count: OBJECTS, moving: OBJECTS, correctionsPerSecond: 0, spawnQueued: 0, pooled: 0 });
      // Every message both ways: hello, the secret login, 250 in, 25 acknowledgements out.
      const total = 2 + SERVER_MESSAGES + SERVER_MESSAGES / 10;
      expect(got.length).toBe(2 + SERVER_MESSAGES / 10);
      expect(view).not.toBeNull();
      expect(view!.total).toBe(total);
      const last = view!.messages;
      expect(last).toHaveLength(200);
      expect(last.map((m) => m.seq)).toEqual(Array.from({ length: 200 }, (_, i) => total - 199 + i));
      // Each named by its opcode and direction, its first bytes as hex.
      for (const m of last) {
        const op = Number.parseInt(m.head.slice(0, 2), 16);
        expect(m.endpoint).toBe('game');
        expect(m.name).toBe(`${m.direction}:${({ 2: 'move', 3: 'chat', 4: 'ack' } as Record<number, string>)[op]}`);
        expect(m.length).toBe(m.direction === 'in' ? 20 : 2);
        expect(m.head.length).toBe(m.direction === 'in' ? 32 : 4);
        expect(typeof m.time).toBe('number');
      }
      expect(last.filter((m) => m.direction === 'in')).toHaveLength(200 - last.filter((m) => m.direction === 'out').length);
      // The secret login, early on: its length only, no bytes, never shown to the decoder (it would be named).
      const outs = early!.messages.filter((m) => m.direction === 'out');
      expect(outs[0]).toMatchObject({ length: 3, head: '010000', name: 'out:hello' });
      expect(outs[1]).toEqual({ seq: outs[1]!.seq, time: outs[1]!.time, endpoint: 'game', direction: 'out', length: SECRET.length, head: '', secret: true });
    }, 120_000);
  }
});
