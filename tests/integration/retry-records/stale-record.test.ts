/**
 * A retry record gone stale (its historical entity payload fails today's scene
 * rules, as records written before the model changed do) never keeps the
 * project shut: over HTTP against a real backend, a project on disk holding
 * one opens, the record is dropped, Problems names it with its file and
 * request id, the project's own objects are all there, and the next save of
 * that scene writes its retry block without the record.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { testTempBase } from '@thirdlight/backend/testing';
import { openWorkspaceService } from '@thirdlight/workspace';
import { api, mkSessionId, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { sendCommand, type CommandRoute } from '../../support/commands';

const PID = 'stale-0001';
const SCENE = join('scenes', 'scene-main.json');
type Json = Record<string, any>;

describe('a project whose scene holds a stale retry record (real backend)', () => {
  let tb: TestBackend;
  let made: string;
  let staleRid = '';
  let entityId = '';
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const route: CommandRoute = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Json };

  beforeAll(async () => {
    // The project is made on its own workspace root: one object made by a command, so its scene file holds that command's record.
    made = mkdtempSync(join(testTempBase(), 'stale-retry-'));
    const ws = openWorkspaceService({ root: made, backendId: `tb-${'ab'.repeat(16)}` });
    expect(ws.createProject(PID, 'Stale').ok).toBe(true);
    staleRid = `req-${'5'.repeat(32)}`;
    const r = ws.runCommand({ op: 'createEntity', projectId: PID, expectedRevision: 0, requestId: staleRid, args: { sceneId: 'scene-main', kind: 'box' } }) as Json;
    expect(r['ok'], JSON.stringify(r)).toBe(true);
    entityId = String(r['change']['id']);
    ws.close();
    // The record's entity gains a field today's scene rules do not know (the shape a later model dropped).
    const scenePath = join(made, 'projects', PID, SCENE);
    const scene = JSON.parse(readFileSync(scenePath, 'utf8')) as Json;
    const record = (scene['retry']['records'] as Json[]).find((x) => x['requestId'] === staleRid)!;
    record['result']['change']['entity']['retiredFlag'] = true;
    writeFileSync(scenePath, JSON.stringify(scene, null, 2));
    tb = await startBackend({ tokens: [] });
    cpSync(join(made, 'projects', PID), dir(), { recursive: true });
  });
  afterAll(async () => {
    await tb?.teardown();
    rmSync(made, { recursive: true, force: true });
  });

  it('opens, drops the record with a Problems line naming it, and keeps every object', async () => {
    const open = await api(`${tb.authUrl}/api/v1/sessions`, { body: { projectId: PID, sessionId: mkSessionId(), clientInfo: { kind: 'browser', label: 'stale-retry' } }, token: tb.adminToken });
    expect(open.status, JSON.stringify(open.json)).toBe(200);
    const problems = ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { code: string; message: string }[] }).problems;
    const line = problems.find((p) => p.code === 'retry_record_dropped');
    expect(line, JSON.stringify(problems)).toBeDefined();
    expect(line!.message).toContain(staleRid);
    expect(line!.message).toContain('/scenes/scene-main.json/retry/records/0');
    expect(line!.message).toContain('retiredFlag');
    // The object the record made is the project's own and stays.
    const q = (await route.command({ op: 'queryEntities', projectId: PID, args: { sceneId: 'scene-main' } })) as Json;
    expect(q['ok'], JSON.stringify(q).slice(0, 400)).toBe(true);
    expect(JSON.stringify(q)).toContain(entityId);
    // The next save of that scene writes its block without the dropped record.
    const next = await sendCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'box' }, { clientId: 'stale-retry' });
    expect(next['ok'], JSON.stringify(next).slice(0, 400)).toBe(true);
    await tb.backend._test.service.flushed();
    const saved = JSON.parse(readFileSync(join(dir(), SCENE), 'utf8')) as Json;
    const rids = (saved['retry']['records'] as Json[]).map((x) => x['requestId']);
    expect(rids).toContain(next['requestId']);
    expect(rids).not.toContain(staleRid);
  });
});
