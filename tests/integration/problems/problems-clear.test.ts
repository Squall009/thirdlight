/**
 * Clearing the Problems log over HTTP against a real backend in Node (`POST …/problems/clear {upToSeq?}`), as the
 * editor's Clear and MCP `tl_diagnostics {clearProblems}` send it:
 *
 * - the entries up to `upToSeq` (all when absent) go, in one `problems.withdrawn` frame to the project's editor
 *   (none when nothing went); the sequence numbers go on, never reset;
 * - a bad `upToSeq` is refused `validation_failed`;
 * - a check that remembers what it logged (the retired systems') forgets it on a clear: its next ordinary run (the
 *   next Problems read) logs again what still holds, once.
 */
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testTempBase } from '@thirdlight/backend/testing';
import { api, establish, mkSessionId, startBackend, upgrade, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { handleToolCall } from '../../../packages/mcp-adapter/src/tools';
import { sendCommand, type CommandRoute } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const DEMO = 'demo-0001';
const RETIRED = 'retired-0001';
type Problem = { seq: number; source: string; code: string; message: string };

describe('clearing the Problems log (real backend)', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const frames: Array<{ type: string; seqs?: number[]; problem?: Problem }> = [];
  let ws: Awaited<ReturnType<typeof upgrade>>;

  const list = async (projectId: string): Promise<Problem[]> => ((await api(`${tb.authUrl}/api/v1/projects/${projectId}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: Problem[] }).problems;
  const clear = async (projectId: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${projectId}/problems/clear`, { body, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as Record<string, unknown> };
  };
  /** A refused command: the backend logs it as a problem (source command) and sends `problems.added`. */
  const logRefusedCommand = async (): Promise<void> => {
    const before = frames.filter((f) => f.type === 'problems.added').length;
    const r = await sendCommand(route, 'updateEntity', { entityId: 'cam-main', parentId: 'no-such-entity' }, { clientId: 'problems-clear' });
    expect(r['ok']).toBe(false);
    await expect.poll(() => frames.filter((f) => f.type === 'problems.added').length).toBe(before + 1);
  };
  const route: CommandRoute = { projectId: DEMO, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${DEMO}/commands`, { body, token: tb.authToken, origin: null })).json as Record<string, unknown> };
  const withdrawn = (): number[][] => frames.filter((f) => f.type === 'problems.withdrawn').map((f) => f.seqs ?? []);

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-problems-clear-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO, tokens: [{ token: 'auth-retired-clear', scope: `authoring:${RETIRED}` }] });
    cpSync(join(REPO, 'tests', 'fixtures', 'retired-systems'), join(tb.root, 'data', 'projects', RETIRED), { recursive: true });
    const est = await establish(tb, mkSessionId());
    ws = await upgrade(tb, est.sessionId, est.wsToken);
    ws.ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as { type?: string };
      if (m.type === 'problems.added' || m.type === 'problems.withdrawn') frames.push(m as (typeof frames)[number]);
    });
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
  }, 60_000);
  afterAll(async () => {
    ws?.close();
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('withdraws the entries up to upToSeq (all when absent) in one frame, none when nothing went; seqs go on; a bad upToSeq is validation_failed', async () => {
    for (let i = 0; i < 3; i++) await logRefusedCommand();
    const seqs = (await list(DEMO)).filter((p) => p.source === 'command').map((p) => p.seq);
    expect(seqs).toHaveLength(3);
    const all = (await list(DEMO)).map((p) => p.seq);

    for (const bad of [{ upToSeq: -1 }, { upToSeq: 1.5 }, { upToSeq: '3' }, { upToSeq: null }, { upTo: 3 }, [3]]) {
      const r = await clear(DEMO, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect((r.json['error'] as { code: string }).code).toBe('validation_failed');
    }
    expect(withdrawn()).toEqual([]);

    // Up to the second command problem: it and everything older go, in one frame.
    const upTo = seqs[1]!;
    const gone = all.filter((s) => s <= upTo);
    expect(await clear(DEMO, { upToSeq: upTo })).toEqual({ status: 200, json: { ok: true, cleared: gone.length } });
    await expect.poll(() => withdrawn()).toEqual([gone]);
    expect((await list(DEMO)).filter((p) => p.source === 'command').map((p) => p.seq)).toEqual([seqs[2]]);

    // Absent: all the log holds now.
    const left = (await list(DEMO)).map((p) => p.seq);
    expect(await clear(DEMO, {})).toEqual({ status: 200, json: { ok: true, cleared: left.length } });
    await expect.poll(() => withdrawn().length).toBe(2);
    expect(withdrawn()[1]).toEqual(left);
    expect(await list(DEMO)).toEqual([]);

    // Nothing to clear: ok, 0, and no frame (the next frame the editor gets is the next problem).
    expect(await clear(DEMO, { upToSeq: 0 })).toEqual({ status: 200, json: { ok: true, cleared: 0 } });
    await logRefusedCommand();
    expect(withdrawn().length).toBe(2);
    expect(frames.at(-1)!.type).toBe('problems.added');
    // The numbers go on from where they were.
    expect(frames.at(-1)!.problem!.seq).toBeGreaterThan(seqs[2]!);
  });

  it('a check that remembers what it logged (retired systems) logs it again at its next run after a clear, once', async () => {
    const r = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: RETIRED, sessionId: mkSessionId(), clientInfo: { kind: 'browser', label: 'problems-clear' } }, token: tb.adminToken });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const retired = async (): Promise<string[]> => (await list(RETIRED)).filter((p) => p.source === 'retired-systems').map((p) => p.message);
    const recorded = await retired();
    expect(recorded.length).toBeGreaterThan(0);
    expect(new Set(recorded).size).toBe(recorded.length);
    // A second read does not log them again (the check remembers them).
    expect(await retired()).toEqual(recorded);

    const cleared = await clear(RETIRED, {});
    expect(cleared.status).toBe(200);
    expect(cleared.json['cleared']).toBeGreaterThanOrEqual(recorded.length);

    // The next read is the check's next run: every line that still holds is logged again, each once.
    const again = await retired();
    expect([...again].sort()).toEqual([...recorded].sort());
    expect(await retired()).toEqual(again);
  });

  it('MCP tl_diagnostics {clearProblems} clears without playSessionId only and answers cleared and the list after', async () => {
    const client = new BackendClient({ authoringOrigin: tb.authUrl, token: tb.adminToken });
    const ctx = { client, projectId: DEMO, clientId: 'problems-clear' };
    await logRefusedCommand();
    await logRefusedCommand();
    const before = await list(DEMO);
    expect(before.length).toBeGreaterThanOrEqual(2);
    const text = (res: Awaited<ReturnType<typeof handleToolCall>>): Record<string, unknown> => JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>;

    // A seq: the entries up to it.
    const first = await handleToolCall(ctx, 'tl_diagnostics', { clearProblems: before[0]!.seq });
    expect(first.isError ?? false, JSON.stringify(first.content).slice(0, 300)).toBe(false);
    expect(text(first)).toMatchObject({ ok: true, cleared: 1 });
    expect((text(first)['problems'] as Problem[]).map((p) => p.seq)).toEqual(before.slice(1).map((p) => p.seq));
    // true: the whole log.
    const all = await handleToolCall(ctx, 'tl_diagnostics', { clearProblems: true });
    expect(text(all)).toMatchObject({ ok: true, cleared: before.length - 1, total: 0, problems: [] });
    // Refused: with a play, or a value that is neither true nor a seq.
    expect((await handleToolCall(ctx, 'tl_diagnostics', { clearProblems: true, playSessionId: 'play-x' })).isError).toBe(true);
    for (const bad of [false, -1, 2.5, 'all']) expect((await handleToolCall(ctx, 'tl_diagnostics', { clearProblems: bad })).isError, String(bad)).toBe(true);
  });
});
