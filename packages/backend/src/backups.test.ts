/**
 * The server's own backups: its rounds over the projects, what it says when
 * one fails, and the routes the project picker lists them, makes one and puts
 * one back with.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ScanEntry } from '@thirdlight/workspace';

import type { BackupAnswer, BackupJob } from './backup-jobs';
import { createBackups, type BackupsDeps } from './backups';
import { stampOf } from './project-backup.mjs';
import { api, startBackend, type BackendTestOptions, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 7, 12);

const undo: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) await f();
});
const scratch = (): string => {
  const dir = mkdtempSync(join(testTempBase(), 'tl-backups-'));
  undo.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

describe('the rounds', () => {
  const project = (projectId: string, loadable = true): ScanEntry => ({ projectId, kind: 'project', loadable });

  /** The backups of projects a and b, with a thread that answers `answers` (default: made). */
  function rounds(answers: Record<string, BackupAnswer> = {}) {
    vi.useFakeTimers({ now: T0 });
    undo.push(() => void vi.useRealTimers());
    const dir = scratch();
    const jobs: string[] = [];
    const problems: string[] = [];
    let flushes = 0;
    const deps: BackupsDeps = {
      config: { dataRoot: join(dir, 'data'), backups: { dir: join(dir, 'backups'), everyMinutes: 60 } },
      service: {
        flushed: () => ((flushes += 1), Promise.resolve()),
        scan: () => ({ entries: [project('a'), project('damaged', false), project('b')], truncated: false, total: 3 }),
        registerProject: () => ({ ok: true, projectId: 'a', name: 'A', created: false }),
      },
      thread: {
        run: (job: BackupJob) => {
          const id = 'projectId' in job ? job.projectId : '';
          jobs.push(`${(Date.now() - T0) / 60_000} min: ${job.kind} ${id}`);
          return Promise.resolve(answers[id] ?? { ok: true, made: 'x' });
        },
        close: () => void jobs.push('closed'),
      },
      recordProblem: (projectId, _source, code, message) => void problems.push(`${projectId}: ${code}: ${message}`),
      withdrawProblem: (projectId, code, message) => void problems.splice(problems.indexOf(`${projectId}: ${code}: ${message}`), 1),
      requireAuth: () => null,
      nowMs: () => Date.now(),
    };
    return { backups: createBackups(deps), jobs, problems, answers, made: (id: string, at: number) => mkdirSync(join(dir, 'backups', 'auto', id, stampOf(at)), { recursive: true }), flushes: () => flushes };
  }

  it('begin two minutes after the start and come every hour, over one project after another, each on what is on the disk', async () => {
    const r = rounds();
    await vi.advanceTimersByTimeAsync(119_000);
    expect(r.jobs).toEqual([]);
    await vi.advanceTimersByTimeAsync(HOUR + 2_000);
    expect(r.jobs).toEqual(['2 min: auto a', '2 min: auto b', '62 min: auto a', '62 min: auto b']);
    expect(r.flushes()).toBe(4);
    r.backups.dispose();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(r.jobs.slice(4)).toEqual(['closed']);
  });

  it('leave out a project whose last automatic backup is not half an hour old: a server started again and again makes no more of them', async () => {
    const r = rounds();
    r.made('a', T0 - 20 * 60_000);
    r.made('b', T0 - 40 * 60_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(r.jobs).toEqual(['2 min: auto b']);
    expect(r.backups.summary('a')).toEqual({ last: new Date(T0 - 20 * 60_000).toISOString() });
    // One the server has a backup of and does not list can be brought back.
    expect(r.backups.gone(new Set(['b']))).toEqual([{ projectId: 'a', name: 'a', last: new Date(T0 - 20 * 60_000).toISOString() }]);
    r.backups.dispose();
  });

  it('say once in Problems and beside the project why none was made, and take it back when one is', async () => {
    const answers: Record<string, BackupAnswer> = { a: { ok: false, code: 'backup_no_room', message: 'the disk is full' } };
    const r = rounds(answers);
    await vi.advanceTimersByTimeAsync(120_000 + HOUR);
    expect(r.jobs).toHaveLength(4);
    expect(r.problems).toEqual(['a: backup_failed: the disk is full']);
    expect(r.backups.summary('a')).toEqual({ last: null, problem: 'the disk is full' });
    expect(r.backups.summary('b')).toEqual({ last: null });
    delete answers['a'];
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(r.problems).toEqual([]);
    expect(r.backups.summary('a')).toEqual({ last: null });
    r.backups.dispose();
  });
});

type Listed = { projectId: string; name: string; loadable: boolean; folder?: string; backups?: { last: string | null } };

describe('the routes', () => {
  async function open(options: BackendTestOptions = {}): Promise<TestBackend & { owner: (path: string, method?: string, body?: unknown) => Promise<{ status: number; json: any }>; list: () => Promise<{ projects: Listed[]; gone?: Array<{ projectId: string }> }> }> {
    const tb = await startBackend(options);
    undo.push(() => tb.teardown());
    const owner = (path: string, method = 'GET', body?: unknown): Promise<{ status: number; json: any }> => api(`${tb.authUrl}/api/v1/${path}`, { method, body, token: tb.adminToken });
    return { ...tb, owner, list: async () => (await owner('projects')).json };
  }

  it('one now, a copy of it beside the project, and the project back in its place once it is gone', async () => {
    const tb = await open({ backups: { dir: scratch(), everyMinutes: 60 } });
    const path = 'admin/projects/demo-0001/backups';
    expect(await tb.owner(path)).toMatchObject({ status: 200, json: { everyMinutes: 60, backups: [], last: null } });
    const made = await tb.owner(path, 'POST');
    expect(made, JSON.stringify(made)).toMatchObject({ status: 200, json: { backups: [{ automatic: false }] } });
    const [backup] = made.json.backups as Array<{ id: string; at: string }>;
    expect((await tb.list()).projects).toMatchObject([{ projectId: 'demo-0001', backups: { last: backup!.at } }]);

    const copy = await tb.owner(`${path}/restore`, 'POST', { backup: backup!.id, name: 'Demo (yesterday)' });
    expect(copy, JSON.stringify(copy)).toMatchObject({ status: 201 });
    const copyId = copy.json.projectId as string;
    expect(copyId).toMatch(/^demo-0001-\d{8}-\d{4}$/);
    expect((await tb.list()).projects.find((p) => p.projectId === copyId)).toMatchObject({ name: 'Demo (yesterday)', loadable: true, backups: { last: null } });

    expect(tb.backend._test.service.releaseWorkspace('demo-0001').ok).toBe(true);
    rmSync(join(tb.root, 'data', 'projects', 'demo-0001'), { recursive: true });
    const without = await tb.list();
    expect(without.projects.map((p) => p.projectId)).toEqual([copyId]);
    expect(without.gone).toEqual([{ projectId: 'demo-0001', name: 'Demo', last: backup!.at }]);
    expect(await tb.owner(`${path}/restore`, 'POST', { backup: backup!.id, name: 'a name it does not take' })).toMatchObject({ status: 201, json: { projectId: 'demo-0001' } });
    const back = await tb.list();
    expect(back.projects.find((p) => p.projectId === 'demo-0001')).toMatchObject({ name: 'Demo', loadable: true });
    expect(back.gone).toBeUndefined();
  });

  it('a game folder comes back as a game folder of its own, on the project list', async () => {
    const tb = await open({ backups: { dir: scratch(), everyMinutes: 60 } });
    const folder = join(tb.root, 'my-game');
    expect((await tb.owner('admin/projects', 'POST', { projectId: 'mine', name: 'Mine', folder })).status).toBe(201);
    const made = await tb.owner('admin/projects/mine/backups', 'POST');
    const copy = await tb.owner('admin/projects/mine/backups/restore', 'POST', { backup: made.json.backups[0].id });
    expect(copy, JSON.stringify(copy)).toMatchObject({ status: 201 });
    expect(existsSync(join(copy.json.folder, 'thirdlight.json'))).toBe(true);
    expect(copy.json.folder.startsWith(`${folder}-`)).toBe(true);
    expect((await tb.list()).projects.find((p) => p.projectId === copy.json.projectId)).toMatchObject({ name: 'Mine', loadable: true, folder: copy.json.folder });
    // Taken off the list its files stay where they are; it is gone once they are.
    expect((await tb.owner('admin/projects/mine/unregister', 'POST', {})).status).toBe(200);
    expect((await tb.list()).gone).toBeUndefined();
    rmSync(folder, { recursive: true });
    expect((await tb.list()).gone).toMatchObject([{ projectId: 'mine', name: 'Mine' }]);
  });

  it('are the owner\'s alone, and refuse what is no backup of the project', async () => {
    const tb = await open({ backups: { dir: scratch(), everyMinutes: 60 } });
    const path = 'admin/projects/demo-0001/backups';
    for (const [p, method] of [[path, 'GET'], [path, 'POST'], [`${path}/restore`, 'POST']] as const) {
      expect((await api(`${tb.authUrl}/api/v1/${p}`, { method, token: tb.authToken, ...(method === 'POST' ? { body: {} } : {}) })).status, `${method} ${p}`).toBe(401);
    }
    expect((await tb.owner(`${path}/restore`, 'POST', { backup: '../../elsewhere' })).status).toBe(404);
    for (const body of [{}, { backup: 5 }, { backup: 'x', name: '' }, { backup: 'x', more: 1 }]) expect((await tb.owner(`${path}/restore`, 'POST', body)).status, JSON.stringify(body)).toBe(400);
    expect((await tb.owner('admin/projects/nothing/backups', 'POST')).status).toBe(404);
  });

  it('a server without a backup folder says so, and lists its projects without them', async () => {
    const tb = await open();
    expect((await tb.owner('admin/projects/demo-0001/backups', 'POST')).status).toBe(503);
    expect((await tb.list()).projects[0]).not.toHaveProperty('backups');
  });
});
