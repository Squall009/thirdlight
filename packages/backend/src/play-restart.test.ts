/**
 * A play lost to a backend restart, over HTTP against real backends on one
 * data folder: the first holds a presented play (a `ws` client acting as the
 * editor) and ends; the next answers that play's id with `play_ended`
 * {reason: backend_restart, presented, at} on every play route, instead of
 * `play_not_found`. The live list is on disk while the play runs (what a
 * kill leaves behind) and is kept by a stop; an id the last run never held,
 * or the same id under another project, stays a plain `play_not_found`, and
 * a run after one that held no play answers nothing as lost.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LIVE_PLAYS_FILE } from './play-restart';
import { FakeEditor } from './test-editor';
import { api, establish, mkSessionId, startBackend, upgrade, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

type Answer = { status: number; json: { error: { code: string; message: string; ended?: { reason: string; presented: boolean; at: string } } } };
const post = (tb: TestBackend, psid: string, action: string, project = 'demo-0001'): Promise<Answer> =>
  api(`${tb.authUrl}/api/v1/projects/${project}/play/${psid}/${action}`, { body: action === 'control' ? { command: 'mute' } : {}, token: tb.authToken }) as Promise<Answer>;

const root = mkdtempSync(join(testTempBase(), 'tl-play-restart-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('a play lost to a backend restart', () => {
  it('answers play_ended (backend_restart) on every play route of the next run; other ids stay play_not_found', async () => {
    const dataRoot = join(root, 'data');
    mkdirSync(dataRoot, { recursive: true });
    const authToken = 'auth-restart-0001';
    const first = await startBackend({ dataRoot, authToken, timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
    let psid = '';
    try {
      const sid = mkSessionId();
      const est = await establish(first, sid);
      const ws = await upgrade(first, sid, est.wsToken);
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const editor = new FakeEditor(ws);
      const started = await api(`${first.authUrl}/api/v1/projects/demo-0001/play`, { body: {}, token: authToken });
      expect(started.status).toBe(200);
      psid = (started.json as { playSessionId: string }).playSessionId;
      await editor.waitUntil(() => first.backend._test.plays.get(psid)?.state === 'presented');
      // On disk while it runs: what a killed backend leaves for the next run.
      expect(JSON.parse(readFileSync(join(dataRoot, LIVE_PLAYS_FILE), 'utf8'))).toEqual({ plays: [{ playSessionId: psid, projectId: 'demo-0001', presented: true }] });
    } finally {
      // The backend goes with its editor still connected (closing the editor first would end the play itself).
      await first.teardown();
    }
    // A stop of the backend keeps the list (its plays end with the run).
    expect(JSON.parse(readFileSync(join(dataRoot, LIVE_PLAYS_FILE), 'utf8')).plays).toHaveLength(1);

    const next = await startBackend({ dataRoot, authToken });
    try {
      for (const action of ['observe', 'diagnostics', 'control', 'screenshot', 'stop']) {
        const res = await post(next, psid, action);
        expect(res.status, action).toBe(404);
        expect(res.json.error.code, action).toBe('play_ended');
        expect(res.json.error.ended).toEqual({ reason: 'backend_restart', presented: true, at: expect.any(String) });
        expect(res.json.error.message).toContain('when the backend\'s last run ended');
      }
      // An id the last run never held says nothing of a restart.
      const unknown = await post(next, `play-${'0'.repeat(32)}`, 'observe');
      expect(unknown.json.error.code).toBe('play_not_found');
      expect(unknown.json.error.ended).toBeUndefined();
      // The new run's list is empty until it starts a play of its own.
      expect(JSON.parse(readFileSync(join(dataRoot, LIVE_PLAYS_FILE), 'utf8'))).toEqual({ plays: [] });
    } finally {
      await next.teardown();
    }
    const third = await startBackend({ dataRoot, authToken });
    try {
      // The run after one that held no play: the old id is no longer answered as lost.
      expect((await post(third, psid, 'observe')).json.error.code).toBe('play_not_found');
    } finally {
      await third.teardown();
    }
  }, 60_000);

  it('answers a lost id only for the project that played it', async () => {
    const dataRoot = join(root, 'data-2');
    mkdirSync(dataRoot, { recursive: true });
    const first = await startBackend({ dataRoot, authToken: 'auth-restart-0002', timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
    let psid = '';
    try {
      const sid = mkSessionId();
      const est = await establish(first, sid);
      const ws = await upgrade(first, sid, est.wsToken);
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const editor = new FakeEditor(ws);
      editor.presentOnStart = false;
      const started = await api(`${first.authUrl}/api/v1/projects/demo-0001/play`, { body: {}, token: 'auth-restart-0002' });
      psid = (started.json as { playSessionId: string }).playSessionId;
      await editor.waitForEvent('play.started');
    } finally {
      await first.teardown();
    }
    const next = await startBackend({ dataRoot, authToken: 'auth-restart-0002', tokens: [{ token: 'auth-restart-other', scope: 'authoring:other-0001' }] });
    try {
      const own = await post(next, psid, 'observe');
      expect(own.json.error).toMatchObject({ code: 'play_ended', ended: { reason: 'backend_restart', presented: false } });
      expect(own.json.error.message).toContain('before it was presented');
      const r = await api(`${next.authUrl}/api/v1/projects/other-0001/play/${psid}/observe`, { body: {}, token: 'auth-restart-other' });
      expect((r.json as Answer['json']).error.code).not.toBe('play_ended');
    } finally {
      await next.teardown();
    }
  }, 60_000);
});
