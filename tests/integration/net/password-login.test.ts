/**
 * A login through a password input, against a real WebSocket server in Node,
 * through the production game host (the page's thread and a real worker).
 *
 * The page's UI queues the password's submit with its text (`secret: true`,
 * as the UI layer does on Enter); the script reads it once, in that step,
 * and sends it as a secret message; the server answers OK. The text is then
 * searched for, as text and as hex, in the recording (written to a file and
 * read back), the game observation, the runtime diagnostics and a save: it
 * is in none. The recording replays with the server gone (the recorded
 * transport) to the same state at every step and the same sends, the secret
 * one by its length.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import { parseRecordingText, recordingText, type ActionFrame } from '@thirdlight/runtime';

import { MODES, behaviorModule, startHarness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const SETTINGS = { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: HZ };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const SECRET = 'correct-horse-battery-staple';
const FRAMES = 150;
const SUBMIT_AT = 40;

/**
 * Sends the password once it is submitted (secret), keeps only its length and whether the server said OK, counts
 * the steps it saw a secret submit in, and saves its state (the save must not hold the password either).
 */
const CLIENT = `
export default {
  instantiate() { return { opened: false, ok: false, len: 0, submits: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (!s.opened) { s.opened = true; ctx.net.open('game'); }
    const c = ctx.net.connection('game');
    for (const e of ctx.ui.events()) {
      if (e.kind !== 'submit' || e.name !== 'login' || e.secret !== true || typeof e.value !== 'string') continue;
      s.submits += 1;
      s.len = e.value.length;
      if (c.state === 'open') c.send(new TextEncoder().encode(e.value), { secret: true });
    }
    for (const e of ctx.net.events('game')) if (e.kind === 'message' && e.data[0] === 79) s.ok = true;
    if (c.state === 'open' && ctx.stepIndex % 60 === 0) c.send(new Uint8Array([1, s.len, s.ok ? 1 : 0]));
    ctx.save.set('login', { ok: s.ok, len: s.len, submits: s.submits });
  },
};
`;

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'client-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
  ];
  return { snapshotId: 'login@r1', projectId: 'login', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } };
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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const HEX = Buffer.from(SECRET).toString('hex');
/** Whether `text` holds the password, as text or hex. */
const leaks = (text: string): boolean => text.includes(SECRET) || text.toLowerCase().includes(HEX);

/** Plays FRAMES frames, queueing the password's submit at frame SUBMIT_AT (live runs only). */
async function play(h: Any, submit: boolean, ioMs: number): Promise<void> {
  let now = 0;
  for (let i = 0; i < FRAMES; i++) {
    if (submit && i === SUBMIT_AT) {
      const r = h.rt.queueUiEvent({ kind: 'submit', doc: 'login', widget: 'pass', name: 'login', value: SECRET, secret: true });
      expect(r.ok).toBe(true);
    }
    now += FRAME;
    await h.tick(now);
    await sleep(ioMs);
  }
}

describe('a password input: a login that leaves no trace', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tl-login-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('logs in live (page and worker), the password in no recording, observation, diagnostics or save; the replay passes', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const got: string[] = [];
    wss.on('connection', (ws) => {
      ws.on('message', (d: Buffer) => {
        got.push(d.toString());
        if (d.toString() === SECRET) ws.send(Buffer.from('OK'), { binary: true });
      });
    });
    const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/game`;
    const live: ActionFrame[] = [];
    let liveDigests: string[] = [];
    try {
      for (const mode of MODES) {
        const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], storage: true, digestSteps: true, ...(mode === 'single' ? { input: recordingInput(live) } : {}), net: { addresses: { game: url } } });
        try {
          await play(h, true, 3);
          if (mode === 'single') liveDigests = [...h.digests];
          const observed = h.host.observe();
          expect(observed.ok, mode).toBe(true);
          const diagnostics = await h.access.diagnostics();
          const save = await h.storage();
          // The game logged in (the server got the password once, as sent) and saved its state.
          expect(save['login'], mode).toEqual({ ok: true, len: SECRET.length, submits: 1 });
          for (const [what, value] of [['observation', observed], ['diagnostics', diagnostics], ['save', save]] as const) expect(leaks(JSON.stringify(value)), `${mode} ${what}`).toBe(false);
        } finally {
          await h.dispose();
        }
      }
    } finally {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    }
    expect(got.filter((m) => m === SECRET)).toHaveLength(2);

    // The recording on disk: the submit's frame holds the length only, the secret send its length only.
    const file = join(dir, 'login.json');
    writeFileSync(file, recordingText(live));
    const text = readFileSync(file, 'utf8');
    expect(leaks(text)).toBe(false);
    const frames = parseRecordingText(text) as ActionFrame[];
    const submits = frames.flatMap((f) => (f.ui ?? []).filter((e) => e.kind === 'submit'));
    expect(submits).toEqual([{ kind: 'submit', doc: 'login', widget: 'pass', name: 'login', secret: SECRET.length }]);
    const secretSends = frames.flatMap((f) => (f.netSent ?? []).filter((s) => s.s === true));
    expect(secretSends.map((s) => s.n)).toEqual([SECRET.length]);

    // Replayed with the server gone, on the page's thread and in a worker: the same state every step.
    for (const mode of ['single', 'worker'] as Mode[]) {
      const again: ActionFrame[] = [];
      const h = await startHarness(mode, { snapshot: snapshot(), settings: SETTINGS, physics: null, behaviors: [behaviorModule('client', CLIENT)], storage: true, digestSteps: true, input: recordingInput(again), replay: frames, net: { addresses: { game: url } } });
      try {
        await play(h, false, 0);
        expect(h.digests.slice(0, liveDigests.length), mode).toEqual(liveDigests);
        if (mode === 'single') {
          // The same sends: the plain ones byte for byte, the secret one by its length.
          const sends = (fs: readonly ActionFrame[]): string[] => fs.flatMap((f) => (f.netSent ?? []).map((s) => (s.s === true ? `secret:${s.n}` : Buffer.from(s.d!).toString('hex'))));
          expect(sends(again)).toEqual(sends(live));
        }
      } finally {
        await h.dispose();
      }
    }
  }, 120_000);
});
