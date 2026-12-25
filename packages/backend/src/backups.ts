/**
 * The server's own backups: every so often, each project that changed since
 * its last one, one after another (`project-backup.mjs` makes them, on a
 * thread); and the routes the project picker lists them, makes one and puts
 * one back with.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { NAME_MAX } from '@thirdlight/project-model/limits';
import { parseStrictJsonBytes, sessionError, type SessionError } from '@thirdlight/protocol';
import type { WorkspaceService } from '@thirdlight/workspace';

import type { BackupAnswer, BackupJob, BackupThread } from './backup-jobs';
import type { BackendConfig } from './config';
import { readBody, sendError, sendJson } from './http';
import { backedUpProject, backedUpProjects, BackupError, placeForCopy, projectBackups } from './project-backup.mjs';

/** How long after the server's start the first round begins: opening the editor goes first. */
const FIRST_ROUND_MS = 120_000;
const BACKUP_PROBLEM = 'backup_failed';

export interface BackupsDeps {
  readonly config: Pick<BackendConfig, 'dataRoot' | 'backups'>;
  readonly service: Pick<WorkspaceService, 'flushed' | 'scan' | 'registerProject'>;
  readonly thread: BackupThread;
  readonly recordProblem: (projectId: string, source: 'workspace', code: string, message: string) => void;
  readonly withdrawProblem: (projectId: string, code: string, message: string) => void;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly nowMs: () => number;
}

/** What the project list says of a project's backups. */
export interface BackupsSummary {
  readonly last: string | null;
  /** Why the last try made none. */
  readonly problem?: string;
}

export function createBackups(deps: BackupsDeps) {
  const { service, thread, nowMs } = deps;
  const { dataRoot, backups: config } = deps.config;
  const failures = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  /** One job at a time: two at once would only slow each other and the server down. */
  const run = (job: BackupJob): Promise<BackupAnswer> => {
    const answer = queue.then(async (): Promise<BackupAnswer> => {
      // From source the job runs on this thread, which could not finish a change meanwhile.
      await service.flushed();
      return closed ? { ok: false, code: 'backup_failed', message: 'the server is stopping' } : thread.run(job);
    });
    queue = answer;
    return answer;
  };

  /** Keeps the project's Problems saying what is wrong with its backups now, and nothing once one was made. */
  const noted = (projectId: string, answer: BackupAnswer): BackupAnswer => {
    const was = failures.get(projectId);
    const now = answer.ok ? undefined : answer.message;
    if (closed || was === now) return answer;
    if (was !== undefined) deps.withdrawProblem(projectId, BACKUP_PROBLEM, was);
    if (now === undefined) failures.delete(projectId);
    else {
      failures.set(projectId, now);
      deps.recordProblem(projectId, 'workspace', BACKUP_PROBLEM, now);
    }
    return answer;
  };

  /** One round over the projects. A backup made not long ago (before the server was started again) counts. */
  const round = async (dir: string, everyMs: number): Promise<void> => {
    for (const { projectId, kind, loadable } of service.scan().entries) {
      // One with a damaged file keeps the backups it has.
      if (kind !== 'project' || loadable !== true) continue;
      const last = projectBackups(dir, projectId).find((b) => b.automatic);
      if (last !== undefined && nowMs() - last.at < everyMs / 2) continue;
      noted(projectId, await run({ kind: 'auto', dataRoot, projectId, root: dir }));
      if (closed) return;
    }
  };

  if (config !== undefined) {
    const everyMs = config.everyMinutes * 60_000;
    const next = (afterMs: number): void => {
      timer = setTimeout(() => {
        void round(config.dir, everyMs)
          .catch((e: unknown) => process.stderr.write(`thirdlight-backend: backups: ${e instanceof Error ? e.message : String(e)}\n`))
          .finally(() => {
            if (!closed) next(everyMs);
          });
      }, afterMs);
      timer.unref();
    };
    next(Math.min(FIRST_ROUND_MS, everyMs));
  }

  const iso = (ms: number): string => new Date(ms).toISOString();

  const summary = (projectId: string): BackupsSummary | undefined => {
    if (config === undefined) return undefined;
    const last = projectBackups(config.dir, projectId)[0];
    const problem = failures.get(projectId);
    return { last: last === undefined ? null : iso(last.at), ...(problem !== undefined ? { problem } : {}) };
  };

  /** The projects that are only in the backups any more. */
  const gone = (listed: ReadonlySet<string>): Array<{ projectId: string; name: string; last: string }> => {
    if (config === undefined) return [];
    return backedUpProjects(config.dir).flatMap((projectId) => {
      if (listed.has(projectId)) return [];
      const last = projectBackups(config.dir, projectId)[0]!;
      const { name, inPlace } = backedUpProject(join(config.dir, last.id));
      return inPlace ? [] : [{ projectId, name: name ?? projectId, last: iso(last.at) }];
    });
  };

  /** The backup folder of a call the owner may make: null when it was answered. */
  const owned = (req: IncomingMessage, res: ServerResponse, projectId: string): string | null => {
    const refused = deps.requireAuth(req, projectId, true);
    if (refused !== null) sendError(res, refused);
    else if (config === undefined) sendError(res, sessionError('invalid_request', 'unavailable', 'this server makes no backups (it was started without a backup folder)'), 503);
    else return config.dir;
    return null;
  };

  const notMade = (res: ServerResponse, a: { readonly code: string; readonly message: string }): void => {
    // The codes the person can act on keep their meaning; the message says the rest.
    const cls = a.code === 'project_not_found' ? 'not_found' : a.code === 'backup_failed' ? 'internal' : 'conflict';
    sendError(res, sessionError('invalid_request', cls, a.message));
  };

  /** GET /api/v1/admin/projects/:projectId/backups — its backups, the newest first. */
  const listRoute = (req: IncomingMessage, res: ServerResponse, projectId: string): void => {
    const dir = owned(req, res, projectId);
    if (dir === null) return;
    const backups = projectBackups(dir, projectId).map((b) => ({ id: b.id, at: iso(b.at), automatic: b.automatic }));
    sendJson(res, 200, { ok: true, projectId, folder: dir, everyMinutes: config!.everyMinutes, backups, ...summary(projectId) });
  };

  /** POST /api/v1/admin/projects/:projectId/backups — one now, kept until it is removed by hand. */
  const makeRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> => {
    const dir = owned(req, res, projectId);
    if (dir === null) return;
    const a = noted(projectId, await run({ kind: 'keep', dataRoot, projectId, root: dir }));
    if (a.ok) listRoute(req, res, projectId);
    else notMade(res, a);
  };

  /**
   * POST /api/v1/admin/projects/:projectId/backups/restore {backup, name?} — the project as it was then: in its own
   * place when it is not there any more, else as a copy beside it. Nothing is ever written over.
   */
  const restoreRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> => {
    const dir = owned(req, res, projectId);
    if (dir === null) return;
    const body = await readBody(req);
    const parsed = body.ok ? parseStrictJsonBytes(body.bytes) : body;
    if (!parsed.ok) {
      sendError(res, parsed.error);
      return;
    }
    const { backup, name, ...extra } = (parsed.value ?? {}) as { backup?: unknown; name?: unknown };
    if (typeof backup !== 'string' || !(name === undefined || (typeof name === 'string' && name.length >= 1 && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name))) || Object.keys(extra).length > 0) {
      sendError(res, sessionError('invalid_request', 'validation', `body must be { backup: "<id from the list>", name?: 1–${NAME_MAX} characters }`));
      return;
    }
    if (!projectBackups(dir, projectId).some((b) => b.id === backup)) {
      sendError(res, sessionError('invalid_request', 'not_found', `"${projectId}" has no backup "${backup}"`));
      return;
    }
    let to: ReturnType<typeof placeForCopy>;
    try {
      to = placeForCopy({ dataRoot, projectId, root: dir, id: backup });
    } catch (e) {
      notMade(res, { code: e instanceof BackupError ? e.code : 'backup_failed', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const a = await run({ kind: 'restore', backupDir: join(dir, backup), dataRoot, as: to.projectId, folder: to.folder, ...(to.projectId !== projectId && name !== undefined ? { name } : {}) });
    if (!a.ok) {
      notMade(res, a);
      return;
    }
    const listed = to.folder === null ? null : service.registerProject(to.folder);
    if (listed?.ok === false) notMade(res, { code: 'backup_failed', message: `the copy is in ${to.folder}, and could not be put on the project list: ${listed.error.message ?? listed.error.code}` });
    else sendJson(res, 201, { ok: true, projectId: to.projectId, ...(to.folder !== null ? { folder: to.folder } : {}) });
  };

  return {
    summary,
    gone,
    listRoute,
    makeRoute,
    restoreRoute,
    dispose: (): void => {
      closed = true;
      clearTimeout(timer);
      thread.close();
    },
  };
}

export type Backups = ReturnType<typeof createBackups>;
