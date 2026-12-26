/**
 * A tool plays a game of two: an exercise that restarts the game says who
 * joins and what each does, its recording says who was in the game at its
 * first step, and the file replays to the same digests. A second exercise
 * restarts from the players the play started with, whoever came meanwhile,
 * so a play-test's runs begin alike.
 */
import { describe, expect, it } from 'vitest';
import { recordingText, parseRecording, type ActionFrame, type RosterEntry } from '@thirdlight/runtime';
import type { RelayTestFrame } from '@thirdlight/game-host';

import type { Harness } from '../m22-worker/harness';
import { DT, join, level, start, stepOf, stick, T, type Any, type Level } from './kit';

/** Notes who plays and where everybody is, every tenth step. */
const LOG = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase === 'intent' && ctx.stepIndex % 10 === 0) note(ctx, 'at', ctx.players.list.map((p) => [p.slot, p.name, spot(ctx, p.entityId)[0]]));
  },
};
`;
const logger = { id: 'logger', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'log', values: {} } } };
const GAME: Level = { entities: level([logger]), players: { max: 4, character: 'friend' }, scripts: { log: LOG } };
/** The second player joins ten steps in and walks away to the right while the first stands. */
const SCRIPT: RelayTestFrame[] = [
  { stepOffset: 0 },
  { stepOffset: 10, roster: [join(2, 'Bo')] },
  { stepOffset: 20, steps: 60, players: { '2': { actions: { move: stick(1) } } } },
  { stepOffset: 99 },
];

let now = 10;
/** Tick until an exercise is over; the first step it covered, how many of the run's steps it took and the run's digest after them. */
async function exercise(h: Harness, frames: readonly RelayTestFrame[]): Promise<{ from: number; runStep: number; digest: string }> {
  let span: readonly [number, number] | null = null;
  expect(h.access.beginInputTest(frames, (...steps) => (span = steps), { restart: true, hold: true })).toBe(true);
  for (let i = 0; i < 600; i += 1) {
    await h.tick((now += DT));
    const last = (await h.access.runDigests())?.input;
    const [from, to] = span ?? [-1, -1];
    if (span !== null && last?.toStep === to) return { from, runStep: last.runStep, digest: last.digest };
  }
  throw new Error('the exercise did not end');
}

const seats = (h: Harness): [number, string][] => (h.rt as Any).players.view().map((p: Any) => [p.slot, p.name]);

describe('a tool plays a game of two', () => {
  it('and the recording of it replays to the same digests, on the page\'s thread too', async () => {
    const h = await start('worker', GAME);
    let text = '';
    let first: { runStep: number; digest: string };
    try {
      while (stepOf(h) < 30) await h.tick((now += DT));
      expect((await h.access.recording('start', true)).ok).toBe(true);
      const played = (first = await exercise(h, SCRIPT));
      const stopped = await h.access.recording('stop');
      if (!stopped.ok || stopped.recording === undefined) throw new Error('no recording');
      const { frames } = stopped.recording;
      expect(frames[0]!.stepIndex).toBe((played as { from?: number }).from);
      expect(stopped.recording.players).toEqual([join(1)]);
      expect(frames.flatMap((f) => f.roster ?? [])).toEqual([join(2, 'Bo')]);
      text = recordingText(frames, { system: { browser: 'other', os: 'other' }, players: stopped.recording.players! });
      expect(seats(h)).toEqual([[1, ''], [2, 'Bo']]);
      // The next exercise begins with the players of the start again, so the runs are alike.
      const again = await exercise(h, SCRIPT);
      expect([again.runStep, again.digest]).toEqual([first.runStep, first.digest]);
    } finally {
      await h.dispose();
    }
    // As a play-test plays the file: the game starts with its players, restarts once, and the frames are the new run's.
    const { start: began, frames: read } = parseRecording(text);
    const frames: ActionFrame[] = [
      ...Array.from({ length: 30 }, () => ({}) as ActionFrame),
      { ui: [{ kind: 'restart', doc: '', widget: '', name: '' }] } as unknown as ActionFrame,
      ...(read as ActionFrame[]),
    ].map((f, i) => ({ ...f, stepIndex: i }));
    const replay = await start('single', { ...GAME, harness: { host: { start: { roster: began!.players as readonly RosterEntry[] } } } }, frames);
    try {
      let digest = '';
      while (stepOf(replay) < frames.length) {
        await replay.tick((now += DT));
        const d = (await replay.access.runDigests())!.now;
        if (stepOf(replay) > 40 && d.runStep === first.runStep) digest = d.digest;
      }
      expect(digest).toBe(first.digest);
      // Bo came to stand beside the first player and walked off to the right while they stood.
      const both = (((await replay.storage()) as Any)['at'] as Any[]).filter((row) => row.length === 2);
      expect(both.at(-1)[1][2]).toBeGreaterThan(both[0][1][2] + 0.6);
      expect(both.at(-1)[0][2]).toBeCloseTo(0, 3);
    } finally {
      await replay.dispose();
    }
  }, 60_000);

  it('a play can start with any players at the machine', async () => {
    const h = await start('single', { ...GAME, harness: { host: { start: { roster: [join(1), join(3, 'Cy')] } } } });
    try {
      while (stepOf(h) < 5) await h.tick((now += DT));
      expect(seats(h)).toEqual([[1, ''], [3, 'Cy']]);
      expect(h.host.startOutcome).toEqual({ ok: true, applied: ['2 players'] });
      const seen = h.host.observe();
      expect(seen.ok && seen.observation.playing).toEqual([
        { slot: 1, id: 'local-1', name: '', local: true, entityId: 'hero-1', x: expect.closeTo(0, 2), y: expect.any(Number), z: expect.closeTo(0, 2) },
        { slot: 3, id: 'local-3', name: 'Cy', local: true, entityId: expect.any(String), x: expect.closeTo(-0.95, 2), y: expect.any(Number), z: expect.closeTo(0, 2) },
      ]);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
