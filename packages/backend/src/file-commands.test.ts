/**
 * Commands that take files in, over HTTP: the backend works on their files
 * before they run, and pictures to encode take a while.
 *
 * - an edit made meanwhile is applied before the import, and does not refuse
 *   it;
 * - the same request sent twice is worked on once and answered twice;
 * - a request the project would refuse anyway is refused before the work;
 * - editors are told how far the work is.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { pngBytes } from '@thirdlight/shared';
import type { MutationResult, WorkspaceService } from '@thirdlight/workspace';

import { createFileCommands } from './file-commands';
import { createFileProgress } from './file-progress';
import type { FolderImport, FolderImportReport } from './folder-import';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'demo-0001';

/** A 64 px picture of one colour. */
function png(n: number): Uint8Array {
  const rows = new Uint8Array((1 + 64 * 3) * 64).map((_, i) => (i % 193 === 0 ? 0 : (n * 37 + (i % 3) * 20) & 255));
  return pngBytes({ width: 64, height: 64, bitDepth: 8, colorType: 2, idat: new Uint8Array(deflateSync(rows)) });
}

interface Answer {
  ok: boolean;
  revision: number;
  duplicated: boolean;
  change: { type: string; added?: { assetId: string }[] };
  folderImport?: { prepared: number };
  error?: { code: string };
}

describe('commands that take files in', () => {
  let tb: TestBackend;
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const envelope = (op: string, args: Record<string, unknown>, expectedRevision = revision()): Record<string, unknown> => ({ op, projectId: PID, expectedRevision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'file-commands-test' }, args });
  const send = async (body: Record<string, unknown>): Promise<{ status: number; json: Answer }> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as Answer };
  };
  /** A folder of pictures nothing has read yet. */
  const pictures = (name: string, from: number, count: number): string => {
    const dir = join(tb.root, 'data', 'projects', PID, 'assets', name);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < count; i++) writeFileSync(join(dir, `${name}-${i}.png`), png(from + i));
    return `assets/${name}`;
  };

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(() => tb.teardown());

  it('an edit made while the files are worked on is applied before the import, and does not refuse it', async () => {
    const folder = pictures('walls', 0, 6);
    const at = revision();
    // The edit comes in right after the import was let in, before a file of it is read.
    const service = tb.backend._test.service;
    const letIn = service.answerNow.bind(service);
    const edits: unknown[] = [];
    vi.spyOn(service, 'answerNow').mockImplementationOnce((request) => {
      const known = letIn(request);
      edits.push(service.runCommand(envelope('createEntity', { sceneId: 'scene-main', kind: 'folder', name: 'Meanwhile' }, at)));
      return known;
    });
    const imported = await send(envelope('importAssets', { folder, ktx2: 'color' }, at));
    expect(edits).toEqual([expect.objectContaining({ ok: true, revision: at + 1 })]);
    expect(imported.json.error).toBeUndefined();
    expect(imported.json.revision).toBe(at + 2);
    expect(imported.json.change.added).toHaveLength(6);
  });

  it('the same request sent again while it is worked on waits for the work and gets the recorded answer', async () => {
    const at = revision();
    const request = envelope('importAssets', { folder: pictures('floors', 20, 4), ktx2: 'color' }, at);
    const [first, second] = await Promise.all([send(request), send(request)]);
    expect([first.json.ok, second.json.ok]).toEqual([true, true]);
    expect([first.json.duplicated, second.json.duplicated].sort()).toEqual([false, true]);
    expect([first.json.revision, second.json.revision, revision()]).toEqual([at + 1, at + 1, at + 1]);
    expect(second.json.change).toEqual(first.json.change);
  });

  it('a stale view and bad arguments are refused before any file is looked at', async () => {
    const folder = pictures('roofs', 40, 2);
    const stale = await send(envelope('importAssets', { folder }, revision() - 1));
    expect([stale.status, stale.json.error?.code, stale.json.folderImport]).toEqual([409, 'revision_conflict', undefined]);
    const bad = await send(envelope('importAssets', { folder, ktx2: 'best' }));
    expect([bad.status, bad.json.error?.code, bad.json.folderImport]).toEqual([400, 'field_value', undefined]);
    expect((await send(envelope('importAssets', { folder }))).json.folderImport?.prepared).toBe(2);
  });
});

describe('the progress of file work', () => {
  it('counts every job of a project together, says nothing of short ones, and says when it is over', () => {
    const sent: Record<string, unknown>[] = [];
    let now = 0;
    const start = createFileProgress({ sendToProject: (projectId, frame) => sent.push({ projectId, ...frame }), nowMs: () => now });
    const short = start('a', 2);
    short.done();
    short.end();
    expect(sent).toEqual([]);

    const long = start('a', 10);
    const other = start('a', 5);
    now = 600;
    long.done();
    // Not again within a quarter of a second.
    long.done();
    now = 900;
    other.done();
    expect(sent).toEqual([
      { projectId: 'a', type: 'files.progress', done: 1, total: 15 },
      { projectId: 'a', type: 'files.progress', done: 3, total: 15 },
    ]);
    long.end();
    other.end();
    expect(sent.slice(2)).toEqual([
      { projectId: 'a', type: 'files.progress', done: 1, total: 5 },
      { projectId: 'a', type: 'files.progress', done: 0, total: 0 },
    ]);
  });
});

describe('importAssets rejected file reporting', () => {
  const makeReport = (overrides: Partial<FolderImportReport> = {}): FolderImportReport => ({
    folder: 'assets/mixed',
    prepared: 0,
    skipped: [],
    unsupported: [],
    rejected: [],
    ...overrides,
  });

  const runImport = async (report: FolderImportReport, cmdResult: MutationResult, onReimport?: (r: FolderImportReport) => void) => {
    const service = {
      answerNow: () => null,
      runPreparedCommand: () => cmdResult,
    } as unknown as WorkspaceService;
    const folderImport: FolderImport = {
      prepare: async () => ({ ok: true as const, report }),
      reimportKnown: async (_projectId, r) => {
        onReimport?.(r);
      },
      importFiles: async () => [],
    };
    const fileCommands = createFileCommands({
      service,
      folderImport,
      assetFiles: { update: async () => ({ result: cmdResult, report: null }) },
    });
    return (await fileCommands(PID, { op: 'importAssets', projectId: PID, requestId: mkRequestId(), args: { folder: report.folder } }, () => undefined))!;
  };

  it('leaves clean imports unchanged without top-level rejected fields', async () => {
    const ok: MutationResult = { ok: true, op: 'importAssets', projectId: PID, requestId: 'r1', revision: 2, duplicated: false, change: { type: 'importAssets', folder: 'assets/mixed', added: [], removed: [] } as never, history: { undoDepth: 1, redoDepth: 0 } };
    const answer = await runImport(makeReport({ prepared: 1 }), ok);
    expect(answer.result).toEqual(ok);
    expect(answer.report).not.toHaveProperty('rejected');
    expect(answer.report).not.toHaveProperty('rejectedSummary');
  });

  it('surfaces rejected files and summary on a successful partial import without altering change', async () => {
    const rejected = [{ path: 'assets/mixed/bad.png', code: 'import_rejected', message: 'bad header' }];
    const change = { type: 'importAssets', folder: 'assets/mixed', added: [{ assetId: 'good' }], removed: [] };
    const ok: MutationResult = { ok: true, op: 'importAssets', projectId: PID, requestId: 'r2', revision: 3, duplicated: false, change: change as never, history: { undoDepth: 1, redoDepth: 0 } };
    const answer = await runImport(makeReport({ prepared: 1, rejected }), ok);
    expect(answer.result).toEqual(ok);
    expect(answer.report).toMatchObject({
      rejected,
      rejectedSummary: '1 file rejected: assets/mixed/bad.png (import_rejected: bad header)',
      folderImport: { rejected },
    });
  });

  it('keeps no_change code while explaining rejected files in error.message (including after reimportKnown)', async () => {
    const noChange: MutationResult = { ok: false, error: { code: 'no_change', cls: 'validation', message: 'no change' } as never };
    const allRejected = await runImport(
      makeReport({ rejected: [{ path: 'assets/mixed/big.png', code: 'import_rejected', message: 'the texture file is too large' }] }),
      noChange,
    );
    expect(allRejected.result).toMatchObject({
      ok: false,
      error: {
        code: 'no_change',
        message: 'no files were imported; 1 file rejected: assets/mixed/big.png (import_rejected: the texture file is too large)',
      },
    });
    expect(allRejected.report).toMatchObject({
      rejected: [{ path: 'assets/mixed/big.png', code: 'import_rejected', message: 'the texture file is too large' }],
      rejectedSummary: '1 file rejected: assets/mixed/big.png (import_rejected: the texture file is too large)',
    });

    const withReimport = await runImport(makeReport(), noChange, (r) => {
      r.reimported = [{ path: 'assets/mixed/a.wav', assetId: 'a', version: 2 }];
      r.rejected.push({ path: 'assets/mixed/b.glb', code: 'part_for_differs', message: 'different rig' });
    });
    expect(withReimport.result).toMatchObject({
      ok: false,
      error: {
        code: 'no_change',
        message: 'no new files were imported (1 changed file reimported); 1 file rejected: assets/mixed/b.glb (part_for_differs: different rig)',
      },
    });
  });
});
