/**
 * The commands that take files in: `importAssets` (a folder's new files) and
 * `updateAssets` (assets' files imported again). The backend reads, converts
 * and encodes the files first, for minutes when there are thousands of
 * pictures, and the command takes in what was prepared. So:
 *
 * - what would refuse the request anyway (a stale view, bad arguments), and
 *   the recorded answer of one that ran already, come before the work, not
 *   after it;
 * - the same request sent again while the work goes on (a proxy or a client
 *   that gave up waiting) waits for it and gets its recorded answer;
 * - the command runs at the revision the project has once the work is done:
 *   whoever edits meanwhile neither waits for the import nor undoes its work.
 */
import type { CommandError, MutationResult, WorkspaceService } from '@thirdlight/workspace';

import type { AssetFileCheck } from './asset-files';
import type { FolderImport } from './folder-import';

export interface FileCommandDeps {
  readonly service: WorkspaceService;
  readonly folderImport: FolderImport;
  readonly assetFiles: Pick<AssetFileCheck, 'update'>;
}

/** A command's result, and what the backend says of its files beside it. */
export interface FileCommandAnswer {
  result: MutationResult;
  report: Record<string, unknown>;
}

export function createFileCommands({ service, folderImport, assetFiles }: FileCommandDeps) {
  /** The requests worked on now, by project and request id. */
  const working = new Map<string, Promise<unknown>>();

  async function importFolder(projectId: string, env: Record<string, unknown>): Promise<FileCommandAnswer> {
    const prep = await folderImport.prepare(projectId, env['args']);
    if (!prep.ok) {
      const error = { code: prep.code, cls: 'validation', message: prep.message, ...(prep.path !== undefined ? { path: prep.path } : {}) } as CommandError;
      return { result: { ok: false, error }, report: {} };
    }
    const result = service.runPreparedCommand(env);
    // The folder's files already imported that changed come in again after it (also when nothing in it was new).
    if (result.ok ? result.duplicated === false : result.error.code === 'no_change') await folderImport.reimportKnown(projectId, prep.report, env['args']);
    return { result, report: { folderImport: prep.report } };
  }

  async function updateAssets(projectId: string, env: Record<string, unknown>): Promise<FileCommandAnswer> {
    const { result, report } = await assetFiles.update(projectId, env['args'], () => service.runPreparedCommand(env));
    return { result, report: report === null ? {} : { assetUpdate: report } };
  }

  /** Run a request, or null when its op takes no files in. */
  return async (projectId: string, env: Record<string, unknown>): Promise<FileCommandAnswer | null> => {
    const run = env['op'] === 'importAssets' ? importFolder : env['op'] === 'updateAssets' ? updateAssets : null;
    if (run === null) return null;
    const key = `${projectId} ${String(env['requestId'])}`;
    while (working.has(key)) await working.get(key)!.catch(() => undefined);
    const known = service.answerNow(env);
    if (known !== null) return { result: known, report: {} };
    const work = run(projectId, env);
    working.set(key, work);
    try {
      return await work;
    } finally {
      working.delete(key);
    }
  };
}

export type FileCommands = ReturnType<typeof createFileCommands>;
