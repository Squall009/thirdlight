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
 *
 * The materials new models' own files ask for (`GlbImportSettings`) are
 * commands of their own: the shared foliage ones ahead of the import that
 * names them, the graph ones after it, because they name its textures (one
 * undo takes those back with it).
 */
import type { CommandError, MutationResult, WorkspaceService } from '@thirdlight/workspace';

import type { AssetFileCheck } from './asset-files';
import { recordedFile } from './asset-update';
import { describeRejectedFiles, type FolderImport, type FolderImportReport } from './folder-import';
import { bindGraphMaterials } from './glb-graph-materials';
import { commandsAfter, commandsBeside, makeFoliageMaterials } from './glb-import-settings';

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

/** Told of each command that ran, in the order they ran. */
type Applied = (result: Extract<MutationResult, { ok: true }>) => void;

/** Folder-import report fields surfaced alongside the command result; rejected files are also promoted to the top level. */
function folderReport(report: FolderImportReport): Record<string, unknown> {
  if (report.rejected.length === 0) return { folderImport: report };
  return {
    folderImport: report,
    rejected: report.rejected,
    rejectedSummary: describeRejectedFiles(report.rejected),
  };
}

/** On a `no_change` refusal with rejected files, keep `code: 'no_change'` but plainly say what was rejected and why. */
function withRejectedMessage(result: MutationResult, report: FolderImportReport): MutationResult {
  if (result.ok || result.error.code !== 'no_change' || report.rejected.length === 0) return result;
  const reimported = report.reimported?.length ?? 0;
  const lead = reimported > 0 ? `no new files were imported (${reimported} changed file${reimported === 1 ? '' : 's'} reimported)` : 'no files were imported';
  return { ok: false, error: { ...result.error, message: `${lead}; ${describeRejectedFiles(report.rejected)}` } };
}

export function createFileCommands({ service, folderImport, assetFiles }: FileCommandDeps) {
  /** The requests worked on now, by project and request id. */
  const working = new Map<string, Promise<unknown>>();

  /** Run the request itself, once its files are ready. */
  const runNow = (env: Record<string, unknown>, applied: Applied): MutationResult => {
    const result = service.runPreparedCommand(env);
    if (result.ok) applied(result);
    return result;
  };

  async function importFolder(projectId: string, env: Record<string, unknown>, applied: Applied): Promise<FileCommandAnswer> {
    const prep = await folderImport.prepare(projectId, env['args']);
    const refuse = (r: { code: string; message: string; path?: string }): MutationResult => ({ ok: false, error: { code: r.code, cls: 'validation', message: r.message, ...(r.path !== undefined ? { path: r.path } : {}) } as CommandError });
    if (!prep.ok) return { result: refuse(prep), report: {} };
    const { report, asks = [] } = prep;
    const refused = makeFoliageMaterials(service, projectId, asks.map((a) => a.settings), commandsBeside(service, env, applied));
    if (refused !== null) return { result: refuse(refused), report: folderReport(report) };
    const result = runNow(env, applied);
    if (result.ok && result.duplicated === false) {
      const bind = commandsAfter(service, projectId, commandsBeside(service, env, applied));
      for (const { path, graphs } of asks) {
        const failed = graphs.length === 0 ? [] : bindGraphMaterials(service, projectId, (r) => recordedFile(r) === path, graphs, bind.run);
        if (failed.length > 0) (report.settingsIgnored ??= []).push({ path, settings: failed });
      }
      bind.done();
    }
    // The folder's files already imported that changed come in again after it (also when nothing in it was new).
    if (result.ok ? result.duplicated === false : result.error.code === 'no_change') await folderImport.reimportKnown(projectId, report, env['args']);
    return { result: withRejectedMessage(result, report), report: folderReport(report) };
  }

  async function updateAssets(projectId: string, env: Record<string, unknown>, applied: Applied): Promise<FileCommandAnswer> {
    const { result, report } = await assetFiles.update(projectId, env['args'], () => runNow(env, applied));
    return { result, report: report === null ? {} : { assetUpdate: report } };
  }

  /** Run a request, or null when its op takes no files in. */
  return async (projectId: string, env: Record<string, unknown>, applied: Applied): Promise<FileCommandAnswer | null> => {
    const run = env['op'] === 'importAssets' ? importFolder : env['op'] === 'updateAssets' ? updateAssets : null;
    if (run === null) return null;
    const key = `${projectId} ${String(env['requestId'])}`;
    while (working.has(key)) await working.get(key)!.catch(() => undefined);
    const known = service.answerNow(env);
    if (known !== null) return { result: known, report: {} };
    const work = run(projectId, env, applied);
    working.set(key, work);
    try {
      return await work;
    } finally {
      working.delete(key);
    }
  };
}

export type FileCommands = ReturnType<typeof createFileCommands>;
