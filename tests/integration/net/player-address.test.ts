/**
 * A player-chosen endpoint (`address: 'player'`) against a real WebSocket
 * server in Node, through the production game host, on the page's thread
 * and in a real simulation worker: the address comes from game data at run
 * time (a script variable standing in for what the player typed), never
 * from the script's code.
 *
 * - `ctx.net.open('typed', { url })` connects to that address (Play's rules:
 *   `ws://` to 127.0.0.1); the same url again is the same connection, another
 *   while it is connecting is refused (close it first);
 * - a url on a fixed endpoint, and a url that is not a string, are refused
 *   in the runtime (null and a problem), and no socket opens;
 * - a typed LAN `ws://` address is refused by the host as an error and a
 *   close naming the rule (`scheme`);
 * - a recording of that run replays with the server gone, on both threads,
 *   to the same state at every step: the refusal's error and close ride on
 *   the recorded frames once (the host adds none).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import type { ActionFrame } from '@thirdlight/runtime';

import { MODES, behaviorModule, startHarness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const LAN = 'ws://192.168.1.20:9001/';

/** Logs every call's answer and event (ctx.save), and moves its object by the refused link's events: x = errors + 10 × closes. */
const SCRIPT = `
const log = (ctx, what) => { const l = ctx.save.get('net') ?? []; l.push(what); ctx.save.set('net', l); };
export default {
  instantiate() { return { opened: false, x: 0 }; },
  step(s, ctx) {
    if (ctx.phase === 'transform') { ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: s.x } }); return; }
    if (ctx.phase !== 'intent') return;
    if (!s.opened) {
      s.opened = true;
      const server = ctx.save.get('server');
      log(ctx, 'fixed:' + (ctx.net.open('game', { url: server }) === null));
      log(ctx, 'bad:' + (ctx.net.open('typed', { url: 7 }) === null));
      const c = ctx.net.open('typed', { url: server });
      log(ctx, 'same:' + (ctx.net.open('typed', { url: server }) === c));
      log(ctx, 'other:' + (ctx.net.open('typed', { url: server + 'x' }) === null));
      log(ctx, 'lan:' + ctx.net.open('lan', { url: ctx.save.get('lan') }).state);
    }
    for (const e of ctx.net.events()) {
      log(ctx, e.endpoint + ':' + e.kind + (e.kind === 'close' ? ':' + e.code : '') + (e.kind === 'error' ? ':' + e.reason : ''));
      if (e.endpoint === 'lan') s.x += e.kind === 'error' ? 1 : e.kind === 'close' ? 10 : 100;
    }
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 1, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'net@r1', projectId: 'net', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

function client(): Any {
  const m = behaviorModule('client', SCRIPT);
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
  readonly paths: string[];
  close(): Promise<void>;
}

async function startServer(): Promise<Server> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((res) => wss.once('listening', () => res()));
  const paths: string[] = [];
  wss.on('connection', (_ws, req) => paths.push(req.url ?? ''));
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/lobby`,
    paths,
    close: () =>
      new Promise((res) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => res());
      }),
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const NET = { addresses: { game: 'wss://fixed.example.com/socket' }, player: ['lan', 'typed'], inPlay: true };

describe('a player-chosen endpoint over a real socket', () => {
  let server: Server;
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server.close();
  });

  it.each(MODES as readonly Mode[])('connects to the address the game gives, refuses the rest by rule (%s)', async (mode) => {
    const problems: string[] = [];
    const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [client()], storage: true, variables: { server: server.url, lan: LAN }, net: NET, host: { onProblem: (code: string) => problems.push(code) } });
    try {
      let now = 0;
      let log: string[] = [];
      for (let i = 0; i < 600 && !log.includes('typed:open'); i++) {
        now += FRAME;
        await h.tick(now);
        await sleep(2);
        if (i % 20 === 19) log = ((await h.storage())['net'] as string[] | undefined) ?? [];
      }
      log = ((await h.storage())['net'] as string[] | undefined) ?? [];
      expect(log.slice(0, 5)).toEqual(['fixed:true', 'bad:true', 'same:true', 'other:true', 'lan:connecting']);
      expect(log.filter((l) => l.startsWith('lan:error:address refused (scheme): '))).toHaveLength(1);
      expect(log.filter((l) => l === 'lan:close:1006')).toHaveLength(1);
      expect(log).toContain('typed:open');
      expect(log.filter((l) => l.startsWith('game:'))).toEqual([]);
      // One socket, to the typed address.
      expect(server.paths).toEqual(['/lobby']);
      // Each refusal named a problem (the host reports a code once however often it comes).
      expect([...new Set(problems.filter((p) => p.startsWith('net_')))].sort()).toEqual(['net_endpoint_fixed', 'net_open_invalid']);
    } finally {
      await h.dispose();
    }
  }, 120_000);

  it('a recording replays the refusal once, with no server, on both threads', async () => {
    const live: ActionFrame[] = [];
    let liveDigests: string[] = [];
    let liveX = 0;
    const FRAMES = 120;
    const h = await startHarness('single', { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [client()], input: recordingInput(live), digestSteps: true, variables: { server: server.url, lan: LAN }, net: NET });
    try {
      let now = 0;
      for (let i = 0; i < FRAMES; i++) {
        now += FRAME;
        await h.tick(now);
        await sleep(2);
      }
      liveDigests = [...h.digests];
      liveX = (h.rt.curr.get('client-0001') as Any).position[0];
    } finally {
      await h.dispose();
    }
    // The refused link: one error and one close; the typed one opened.
    expect(liveX).toBe(11);
    const events = live.flatMap((f) => f.net ?? []);
    expect(events.filter((e) => e.k === 'error')).toHaveLength(1);
    expect(events.filter((e) => e.k === 'open')).toHaveLength(1);
    await server.close();
    for (const mode of ['single', 'worker'] as Mode[]) {
      const again = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [client()], input: recordingInput([]), replay: live, digestSteps: true, variables: { server: server.url, lan: LAN }, net: NET });
      try {
        let now = 0;
        for (let i = 0; i < FRAMES; i++) {
          now += FRAME;
          await again.tick(now);
        }
        expect(again.digests.slice(0, liveDigests.length), mode).toEqual(liveDigests);
        if (mode === 'single') expect((again.rt.curr.get('client-0001') as Any).position[0]).toBe(11);
      } finally {
        await again.dispose();
      }
    }
  }, 120_000);
});
