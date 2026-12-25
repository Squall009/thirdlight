/**
 * A command's result in the files: a small one is stored with the file it
 * changed and answers a retry after a restart; one that names hundreds of
 * items is kept in memory only, so the next edit does not write it again,
 * and its retry after a restart is refused without running twice.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openWorkspaceService, type WorkspaceService } from './index';

const PID = 'demo';
const OPTIONS = { backendId: `tb-${'7'.repeat(32)}` };

describe('results in the retry block of a file', () => {
  let root: string;
  let service: WorkspaceService;
  const request = (n: number, expectedRevision: number, op: string, args: Record<string, unknown>) => ({ op, projectId: PID, requestId: `req-${String(n).padStart(32, '0')}`, expectedRevision, origin: { kind: 'mcp', clientId: 'retry-results' }, args });
  const run = (r: unknown) => {
    const res = service.runCommand(r);
    if (!res.ok) throw new Error(JSON.stringify(res.error));
    return res;
  };
  const box = (name: string) => ({ kind: 'box', name });
  const entities = (): number => {
    const r = service.query({ op: 'queryEntities', projectId: PID, args: { limit: 1, offset: 0 } }) as unknown as { ok: true; total: number };
    return r.total;
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'tl-retry-results-'));
    service = openWorkspaceService({ root, ...OPTIONS });
    expect(service.createProject(PID, 'Demo').ok).toBe(true);
  });
  afterAll(() => {
    service.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it('hold what is small, and never what names hundreds of items', () => {
    const many = request(1, 0, 'createEntities', { sceneId: 'scene-main', entities: Array.from({ length: 800 }, (_, i) => box(`Box ${i}`)) });
    const one = request(2, 1, 'createEntity', { sceneId: 'scene-main', ...box('One more') });
    const first = run(many);
    const second = run(one);
    const total = entities();
    const file = readFileSync(join(root, 'projects', PID, 'scenes', 'scene-main.json'), 'utf8');
    expect((JSON.parse(file) as { retry: { records: { requestId: string }[] } }).retry.records.map((r) => r.requestId)).toEqual([one.requestId]);

    // While the project is open the large one answers its retry too.
    expect(run(many)).toEqual({ ...first, duplicated: true });

    service.dispose();
    service = openWorkspaceService({ root, ...OPTIONS });
    expect(run(one)).toEqual({ ...second, duplicated: true });
    const again = service.runCommand(many);
    expect(again.ok ? null : again.error.code).toBe('revision_conflict');
    expect(entities()).toBe(total);
  });
});
