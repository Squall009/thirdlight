/**
 * A play outlives a broken connection of the page that runs it: over HTTP and
 * real WebSockets against a real backend, with a `ws` client standing in for
 * the editor page. A connection that ends without a close frame (or with
 * nothing heard from it) leaves the play and its files waiting; the page that
 * signs in again and names the play goes on with it; one that names none (it
 * was loaded anew, or is another browser) ends it. A play a person's editor
 * shows does not run into the inactivity limit, one the backend's own
 * headless editor runs does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { PlayRecord } from './play';
import { FakeEditor } from './test-editor';
import { api, mkSessionId, startBackend, upgrade, type TestBackend, type TestWs } from './test-helpers';

const PID = 'demo-0001';

/** Waits for the backend's state to say what a step waits on (the test's timeout is the only bound). */
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((r) => setTimeout(r, 5));
}

/** Sign in as an editor page (naming the play it runs, when it runs one) and connect. */
async function signIn(tb: TestBackend, sid: string, running?: string, label = 'editor', autoPong = true): Promise<{ ws: TestWs; playEnded?: string }> {
  const r = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId: sid, clientInfo: { kind: 'browser', label }, ...(running !== undefined ? { playSessionId: running } : {}) }, token: tb.authToken });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const j = r.json as { wsToken: string; playEnded?: string };
  const ws = await upgrade(tb, sid, j.wsToken, undefined, autoPong);
  await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
  return { ws, ...(j.playEnded !== undefined ? { playEnded: j.playEnded } : {}) };
}

/** Start a play in the connected page and wait until it is presented: its record and the address of one of its files. */
async function play(tb: TestBackend): Promise<{ rec: PlayRecord; scene: string }> {
  const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/play`, { body: {}, token: tb.authToken });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const j = r.json as { playSessionId: string; playContent: { path: string } };
  const rec = tb.backend._test.plays.get(j.playSessionId)!;
  await until(() => rec.presented);
  return { rec, scene: `${tb.prevUrl}${j.playContent.path}scenes/scene-main.json` };
}

const post = (tb: TestBackend, psid: string, action: string) =>
  api(`${tb.authUrl}/api/v1/projects/${PID}/play/${psid}/${action}`, { body: {}, token: tb.authToken }) as Promise<{ status: number; json: { error?: { code: string; message: string } } }>;

describe('a play whose page lost its connection', () => {
  let tb: TestBackend;
  beforeEach(async () => {
    // As good as no grace: a play that ended has no files from that moment on.
    tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300, playContentGraceSeconds: 0.001 } });
  });
  afterEach(() => tb.teardown());

  it('waits with its files, and goes on when the page signs in again and names it', async () => {
    const sid = mkSessionId();
    const first = await signIn(tb, sid);
    new FakeEditor(first.ws);
    const { rec, scene } = await play(tb);
    // The line drops: no close frame.
    first.ws.ws.terminate();
    await until(() => rec.away);
    expect(rec.state).toBe('presented');
    expect((await fetch(scene)).status).toBe(200);
    // Nothing reaches the page meanwhile.
    expect((await post(tb, rec.playSessionId, 'diagnostics')).json.error?.code).toBe('session_unavailable');

    const again = await signIn(tb, sid, rec.playSessionId);
    expect(again.playEnded).toBeUndefined();
    expect(rec).toMatchObject({ away: false, state: 'presented' });
    const editor = new FakeEditor(again.ws);
    expect((await post(tb, rec.playSessionId, 'diagnostics')).status).toBe(200);
    expect((await fetch(scene)).status).toBe(200);
    editor.close();
  });

  it('ends when the page is loaded anew or another browser opens the project', async () => {
    const sid = mkSessionId();
    for (const next of [sid, mkSessionId()]) {
      const { ws } = await signIn(tb, sid);
      new FakeEditor(ws);
      const { rec, scene } = await play(tb);
      ws.ws.terminate();
      await until(() => rec.away);
      const { ws: anew } = await signIn(tb, next);
      expect(rec, next === sid ? 'loaded anew' : 'another browser').toMatchObject({ state: 'stopped', reason: 'session_lost' });
      while ((await fetch(scene)).status !== 503) await new Promise((r) => setTimeout(r, 5));
      anew.close();
      await anew.closed;
    }
  });

  it('can be stopped meanwhile; a page that comes back with a play the backend no longer has is told why', async () => {
    const sid = mkSessionId();
    const { ws } = await signIn(tb, sid);
    new FakeEditor(ws);
    const { rec } = await play(tb);
    ws.ws.terminate();
    await until(() => rec.away);
    expect((await post(tb, rec.playSessionId, 'stop')).status).toBe(200);
    expect(rec).toMatchObject({ state: 'stopped', reason: 'request' });
    const again = await signIn(tb, sid, rec.playSessionId);
    expect(again.playEnded).toMatch(/^the play ended at .*: it was stopped/);
    // A play of a run before this one's.
    const { playEnded } = await signIn(tb, sid, `play-${'0'.repeat(32)}`);
    expect(playEnded).toBe('the backend was started again');
  });
});

describe('a play nobody asks about', () => {
  it("outlasts the inactivity limit in a person's editor, whose browser answers for it; not in the backend's own", async () => {
    const run = async (label: string): Promise<PlayRecord> => {
      const tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 1, silentDropSeconds: 1 } });
      try {
        const { ws } = await signIn(tb, mkSessionId(), undefined, label);
        const editor = new FakeEditor(ws);
        const { rec } = await play(tb);
        const end = rec.createdAt + 3000;
        await until(() => rec.state !== 'presented' || Date.now() >= end);
        editor.close();
        return { ...rec };
      } finally {
        await tb.teardown();
      }
    };
    const [person, headless] = await Promise.all([run('editor'), run('headless')]);
    expect(person.state).toBe('presented');
    expect(headless.reason).toBe('expired');
  });

  it('waits also when nothing is heard from its page any more; without it coming back, the limit ends it and says so', async () => {
    const tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 2, silentDropSeconds: 1 } });
    try {
      // The machine sleeps: not even the backend's pings are answered.
      const { ws } = await signIn(tb, mkSessionId(), undefined, 'editor', false);
      new FakeEditor(ws);
      const { rec } = await play(tb);
      expect(await ws.closed).toEqual({ code: 1000, reason: 'heartbeat_timeout' });
      await until(() => rec.away);
      expect(rec.state).toBe('presented');
      await until(() => rec.state === 'stopped');
      expect(tb.backend._test.plays.describeEnd(rec)?.message).toContain('lost its connection and was not back within');
    } finally {
      await tb.teardown();
    }
  });
});
