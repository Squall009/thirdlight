/**
 * A playtest against a recorded run and against a mock server script, with
 * no game server anywhere: the backend's test servers (`NetSourceHost`, what
 * Play's `net` start option starts) serve a recording file and a mock module
 * from a game folder on disk; the play-test runner (`runPlaytest`) drives a
 * real runtime whose sockets (Node's WebSocket client, the same transport as
 * Play's) connect to them. The input script waits for the server's welcome
 * by the name the game's decoder gives it, then plays on.
 *
 * The runner talks to a stand-in for the backend's play routes that does what
 * they do for a play (start the sources, give the play their addresses, step
 * the game and observe it); a real Play in a browser is not run here.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { testTempBase } from '@thirdlight/backend/testing';
import { recordingText, type ActionFrame } from '@thirdlight/runtime';

import { NetSourceHost } from '../../../packages/backend/src/net-sources';
import { runPlaytest, type PlaytestBackend, type PlaytestFrame } from '../../../packages/mcp-adapter/src/playtest';
import { behaviorModule, startHarness, type Harness } from '../m22-worker/harness';

type Any = any;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: 120 };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

/** The game's protocol: 1 hello (client), 2 welcome, 3 tick (server). It logs "welcomed" and each tick. */
const CLIENT = `
const NAMES = { 1: 'hello', 2: 'welcome', 3: 'tick' };
export default {
  instantiate() { return { opened: false, hello: false }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) {
      s.opened = true;
      ctx.net.open('game');
      ctx.net.decoder('game', (data) => NAMES[data[0]] ?? null);
    }
    const c = ctx.net.connection('game');
    if (c.state === 'open' && !s.hello) {
      s.hello = true;
      c.send(Uint8Array.of(1, 7));
    }
    for (const e of ctx.net.events('game')) {
      if (e.kind !== 'message') continue;
      if (e.data[0] === 2) ctx.log('info', 'welcomed');
      if (e.data[0] === 3) ctx.log('info', 'tick ' + e.data[1]);
    }
  },
};
`;

/** The mock: a welcome to every hello, then three ticks 30 ms apart. */
const MOCK = `
export default {
  message(link, data) {
    if (data[0] !== 1) return;
    link.send(Uint8Array.of(2, data[1]));
    for (let i = 1; i <= 3; i++) setTimeout(() => link.send(Uint8Array.of(3, i)), 30 * i);
  },
};
`;

/** A recorded run's frames: the connection opened, then the welcome 150 ms later and three ticks. */
function recording(): string {
  const at = (stepIndex: number, net: Any[]): ActionFrame => ({ stepIndex, net } as ActionFrame);
  return recordingText([
    at(3, [{ c: 1, k: 'open', t: 5000 }]),
    at(21, [{ c: 1, k: 'message', t: 5150, d: Uint8Array.of(2, 7) }]),
    at(25, [{ c: 1, k: 'message', t: 5180, d: Uint8Array.of(3, 1) }]),
    at(29, [{ c: 1, k: 'message', t: 5210, d: Uint8Array.of(3, 2) }]),
    at(33, [{ c: 1, k: 'message', t: 5240, d: Uint8Array.of(3, 3) }]),
  ]);
}

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'srcs@r1', projectId: 'srcs', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The backend's play routes as the runner uses them, over a real runtime whose endpoint is the source the start names. */
function playBackend(dir: string, host: NetSourceHost, starts: Any[]): { backend: PlaytestBackend; stop(): Promise<void> } {
  let h: Harness | null = null;
  let now = 0;
  let runStep = 0;
  let toStep = 0;
  const stepIndex = async (): Promise<number> => ((await h!.access.diagnostics()) as Any).diagnostics.stepIndex;
  const backend: PlaytestBackend = {
    startPlay: async (body) => {
      starts.push(body['options']);
      const net = (body['options'] as Any).net;
      const sourced = await host.start('play-1', dir, net, ['game']);
      if (!sourced.ok) return { status: 400, body: { ok: false, error: sourced.error } };
      h = await startHarness('single', { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], net: { addresses: { game: 'ws://127.0.0.1:1/none', ...sourced.addresses } } });
      return { status: 200, body: { ok: true, playSessionId: 'play-1' } };
    },
    stopPlay: async () => {
      host.stop('play-1');
      return { status: 200, body: { ok: true } };
    },
    inputRelay: async (_id, body) => {
      const frames = body['frames'] as PlaytestFrame[];
      const span = frames.reduce((n, f) => Math.max(n, f.stepOffset + (f.steps ?? 1)), 0);
      const from = await stepIndex();
      // Real time passes as the game steps (the sources answer in real time).
      while ((await stepIndex()) < from + span) {
        now += 1 / 120;
        await h!.tick(now);
        await sleep(2);
      }
      const to = await stepIndex();
      runStep += to - from;
      toStep = to;
      return { status: 200, body: { ok: true, appliedFromStep: from + 1, appliedToStep: to } };
    },
    gameObserve: async (_id, body) => {
      if ((body['sections'] as string[] | undefined)?.includes('netMessages') === true) return { status: 200, body: { ok: true, netMessages: await h!.access.netMessages() } };
      const digest = `s${runStep}`;
      return { status: 200, body: { ok: true, state: 'running', simulation: { mode: 'single' }, run: { runStep, digest, lastInput: { toStep, runStep, digest, held: true } } } };
    },
    diagnostics: async () => ({ status: 200, body: { ok: true, diagnostics: { runtime: ((await h!.access.diagnostics()) as Any).diagnostics } } }),
  };
  return { backend, stop: async () => void (await h?.dispose()) };
}

const SCRIPT: PlaytestFrame[] = [{ stepOffset: 0, steps: 6 }, { stepOffset: 6, waitNet: { name: 'welcome', endpoint: 'game', maxSteps: 1200 } }, { stepOffset: 6, steps: 60 }];

describe('a playtest against a recording and a mock server (no game server)', () => {
  for (const kind of ['recording', 'mock'] as const) {
    it(`passes against a ${kind}: the wait sees the welcome by its decoded name, the game logs it and the ticks`, async () => {
      const dir = mkdtempSync(join(testTempBase(), 'net-sources-'));
      const host = new NetSourceHost(() => {});
      const starts: Any[] = [];
      const play = playBackend(dir, host, starts);
      try {
        mkdirSync(join(dir, 'net'));
        writeFileSync(join(dir, 'net', 'login.json'), recording());
        writeFileSync(join(dir, 'net', 'mock-server.mjs'), MOCK);
        const source = kind === 'recording' ? { source: 'recording', file: 'net/login.json' } : { source: 'mock', script: 'net/mock-server.mjs' };
        const r = await runPlaytest(play.backend, 'p', { threads: 'single', runs: 1, net: { game: source }, netLog: true, frames: SCRIPT, timeoutMs: 60_000 });
        expect(r.ok, JSON.stringify(r).slice(0, 2000)).toBe(true);
        if (!r.ok) return;
        // The runner handed the source to the play's start.
        expect(starts).toEqual([{ demo: false, threads: 'single', net: { game: source } }]);
        const run = r.runs[0]!;
        expect(run.waits).toHaveLength(1);
        expect(run.waits![0]!.name).toBe('welcome');
        expect(run.waits![0]!.steps).toBeGreaterThan(0);
        // The script's 66 steps ran besides the wait's (the stand-in's first frame also runs the start's settle steps).
        expect(run.runStep).toBeGreaterThanOrEqual(66 + run.waits![0]!.steps);
        const logs = (run.errors as Any[]).filter((e) => e.code === 'behavior_log').map((e) => String(e.message));
        expect(logs.some((m) => m.includes('welcomed'))).toBe(true);
        expect(logs.filter((m) => /tick [123]/.test(m))).toHaveLength(3);
        // The run's messages: the hello out, the welcome and three ticks in, each by the game's name.
        const names = ((run.netMessages as Any).messages as Any[]).map((m) => `${m.direction}:${m.name}`);
        expect(names).toEqual(['out:hello', 'in:welcome', 'in:tick', 'in:tick', 'in:tick']);
      } finally {
        await play.stop();
        host.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 90_000);
  }

  it('refuses an undeclared endpoint, a missing file and a script that does not load, leaving nothing running', async () => {
    const dir = mkdtempSync(join(testTempBase(), 'net-sources-'));
    const host = new NetSourceHost(() => {});
    try {
      writeFileSync(join(dir, 'broken.mjs'), 'export default {');
      const a = await host.start('p', dir, { chat: { source: 'live' } }, ['game']);
      const b = await host.start('p', dir, { game: { source: 'recording', file: 'none.json' } }, ['game']);
      const c = await host.start('p', dir, { game: { source: 'mock', script: 'broken.mjs' } }, ['game']);
      for (const x of [a, b, c]) expect(x.ok === false && x.error.code).toBe('field_value');
      expect([a, b, c].map((x) => (x.ok ? '' : x.error.message))).toEqual([
        expect.stringContaining('does not declare'),
        expect.stringContaining('no file none.json'),
        expect.stringContaining('did not load'),
      ]);
      // Live needs no server: no address given.
      expect(await host.start('p', dir, { game: { source: 'live' } }, ['game'])).toEqual({ ok: true, addresses: {} });
    } finally {
      host.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
