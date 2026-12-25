/**
 * The project's missing asset files, as Problems shows them: listed when the
 * project is first read (the open) and again after each file check and each
 * change to the asset records, each with its path, its asset and what uses
 * it. The Problems log gets one line whenever the list changes (how many,
 * the first few), so a moved file is reported at once, not discovered by a
 * Play refusing it.
 *
 * The list itself is read in pages (`page`); a project with thousands of
 * missing files never answers with all of them at once.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { MissingAssetFile } from '@thirdlight/project-model';
import { CONTENT_ASSETS_LIMIT_DEFAULT, CONTENT_ASSETS_LIMIT_MAX, sessionError, type SessionError } from '@thirdlight/protocol';
import type { WorkspaceService } from '@thirdlight/workspace';

export interface MissingFilesDeps {
  readonly service: WorkspaceService;
  readonly recordProblem: (projectId: string, code: string, message: string) => void;
  readonly logStartup: (message: string) => void;
  readonly closed: () => boolean;
  /** A clock in milliseconds (tests set it; absent: the process's). */
  readonly nowMs?: () => number;
}

/** How long after a change the list is read again, at least. */
const READ_AFTER_MS = 25;
/** The reads take at most one part in this many of the time while changes keep coming: a read looks at every asset. */
const READ_SHARE = 10;

export interface MissingFilesPage {
  readonly total: number;
  readonly offset: number;
  readonly files: readonly MissingAssetFile[];
}

/** How a use reads in a Problems line. */
function userLabel(u: MissingAssetFile['usedBy'][number]): string {
  return u.kind === 'project' ? u.id : `${u.kind} ${u.id}`;
}

/** The Problems line for a new list (the count and the first files with their uses). */
export function missingFilesLine(files: readonly MissingAssetFile[]): string {
  const first = files.slice(0, 3).map((f) => `${f.path} (${f.assetId}${f.usedBy.length > 0 ? `, used by ${f.usedBy.slice(0, 2).map(userLabel).join(', ')}${f.usedBy.length > 2 ? ', …' : ''}` : ''})`);
  const cached = files.filter((f) => f.fromCache === true).length;
  // Play draws a converted asset from its import cache, so a missing original shows up only at export.
  const note = cached === 0 ? '' : ` ${cached === files.length ? (cached === 1 ? 'It is an original' : 'They are originals') : `${cached} of them are originals`} the import cache still holds a conversion of: Play draws ${cached === 1 ? 'it' : 'them'} from the cache, an export refuses ${cached === 1 ? 'it' : 'them'} until the file is back.`;
  return `${files.length} asset file${files.length === 1 ? ' is' : 's are'} missing from the game folder: ${first.join('; ')}${files.length > 3 ? '; …' : ''}.${note}`;
}

/** The Problems line for missing assets whose bytes are another asset's file now (two ids folded onto one file). */
export function foldedIdsLine(files: readonly MissingAssetFile[]): string {
  const first = files.slice(0, 3).map((f) => `"${f.assetId}" (${f.path}${f.usedBy.length > 0 ? `, used by ${f.usedBy.slice(0, 2).map(userLabel).join(', ')}${f.usedBy.length > 2 ? ', …' : ''}` : ''}) is "${f.sameBytesAs!.assetId}" (${f.sameBytesAs!.path})`);
  return `${files.length === 1 ? 'An asset whose file is missing has' : `${files.length} assets whose files are missing have`} the very bytes of another asset's file: two ids on one file. ${first.join('; ')}${files.length > 3 ? '; …' : ''}. Point what uses the missing id at the other one (both ids are kept until then; the missing one's record goes when the project is reopened).`;
}

export function createMissingFiles(deps: MissingFilesDeps) {
  const lists = new Map<string, readonly MissingAssetFile[]>();
  const keys = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** How long a project's last read took. */
  const took = new Map<string, number>();
  const nowMs = deps.nowMs ?? (() => performance.now());

  /** Read the list again; a changed list goes to the Problems log. Null: the project cannot be read. */
  const refresh = (projectId: string): readonly MissingAssetFile[] | null => {
    if (deps.closed()) return null;
    const t = timers.get(projectId);
    if (t !== undefined) {
      clearTimeout(t);
      timers.delete(projectId);
    }
    const start = nowMs();
    const r = deps.service.missingAssetFiles(projectId);
    took.set(projectId, nowMs() - start);
    if (!r.ok) return null;
    const key = r.files.map((f) => `${f.assetId}\u0000${f.path}\u0000${f.sameBytesAs?.assetId ?? ''}`).join('\n');
    const before = keys.get(projectId);
    lists.set(projectId, r.files);
    keys.set(projectId, key);
    if (key !== (before ?? '')) {
      if (r.files.length > 0) deps.recordProblem(projectId, 'asset_files_missing', missingFilesLine(r.files));
      else deps.recordProblem(projectId, 'asset_files_found', 'No asset files are missing from the game folder any more.');
      const folded = r.files.filter((f) => f.sameBytesAs !== undefined);
      if (folded.length > 0) deps.recordProblem(projectId, 'asset_ids_share_file', foldedIdsLine(folded));
    }
    return r.files;
  };

  /** Read again soon, once for the changes until then (only a project whose list was read once). */
  const schedule = (projectId: string): void => {
    if (deps.closed() || timers.has(projectId) || !lists.has(projectId)) return;
    const t = setTimeout(() => {
      timers.delete(projectId);
      try {
        refresh(projectId);
      } catch (e) {
        deps.logStartup(`missing-file check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }, Math.max(READ_AFTER_MS, READ_SHARE * (took.get(projectId) ?? 0)));
    (t as { unref?: () => void }).unref?.();
    timers.set(projectId, t);
  };

  return {
    refresh,
    /** One page of the list (the last read; read now when it never was). */
    page: (projectId: string, offset: number, limit: number): MissingFilesPage | null => {
      const files = lists.get(projectId) ?? refresh(projectId);
      if (files === null) return null;
      return { total: files.length, offset, files: files.slice(offset, offset + limit) };
    },
    /** The first page (the problems query's). */
    firstPage: (projectId: string): MissingFilesPage | null => {
      const files = lists.get(projectId) ?? refresh(projectId);
      return files === null ? null : { total: files.length, offset: 0, files: files.slice(0, CONTENT_ASSETS_LIMIT_DEFAULT) };
    },
    /** After a change to the asset records (a move followed, an asset removed): read again soon, coalesced. */
    schedule,
    /** Forgets what it logged for the project (its log was cleared): the next read logs the list if any file is missing. */
    forget: (projectId: string): void => void keys.delete(projectId),
    /**
     * After a change that can only change what uses a file (a material, a graph): read again only while
     * files are listed, so their "used by" stays current; an empty list stays empty without a walk.
     */
    scheduleUses: (projectId: string): void => {
      if ((lists.get(projectId)?.length ?? 0) > 0) schedule(projectId);
    },
  };
}

export type MissingFiles = ReturnType<typeof createMissingFiles>;

/**
 * `GET /api/v1/projects/:projectId/problems/missing-files?offset=&limit=` —
 * one page of the missing asset files (the asset list's page bounds).
 */
export function makeMissingFilesRoute(o: {
  readonly missingFiles: MissingFiles;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
}) {
  return (req: IncomingMessage, res: ServerResponse, projectId: string, query: ReadonlyMap<string, string>): void => {
    if ((req.method ?? 'GET') !== 'GET') return o.sendError(res, sessionError('invalid_request', 'validation', 'method not allowed', { expected: 'GET' }), 405);
    const auth = o.requireAuth(req, projectId, false);
    if (auth !== null) return o.sendError(res, auth);
    const num = (key: string, fallback: number, max: number): number | null => {
      const raw = query.get(key);
      if (raw === undefined) return fallback;
      const n = Number(raw);
      return /^\d+$/.test(raw) && n <= max ? n : null;
    };
    const offset = num('offset', 0, Number.MAX_SAFE_INTEGER);
    const limit = num('limit', CONTENT_ASSETS_LIMIT_DEFAULT, CONTENT_ASSETS_LIMIT_MAX);
    if (offset === null || limit === null || limit < 1) return o.sendError(res, sessionError('invalid_request', 'validation', `offset must be an integer >= 0 and limit 1-${CONTENT_ASSETS_LIMIT_MAX}`, { path: '/query' }));
    const page = o.missingFiles.page(projectId, offset, limit);
    if (page === null) return o.sendError(res, sessionError('project_not_found', 'not_found', 'the project cannot be read', { projectId }), 404);
    o.sendJson(res, 200, { ok: true, projectId, ...page });
  };
}
