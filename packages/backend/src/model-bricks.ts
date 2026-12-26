/**
 * What a model's import also makes, for Play, the export and the stamped
 * objects' writer to find ready: after a change that adds or re-imports
 * model files, each new file's distance-field bricks and prop stamp are made
 * on the import's threads and kept in the project's import cache, off the
 * command's path (the projects take turns: one's folder of models never
 * keeps another's one waiting for them all). A failure is only a log line:
 * whatever reads them makes them itself, or says why in Problems.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { parseAssetByteParams, sessionError, type SessionError } from '@thirdlight/protocol';
import { FairLine } from '@thirdlight/shared';
import type { BlobFile, CommandError, WorkspaceService } from '@thirdlight/workspace';
import { modelBricksKey } from '@thirdlight/workspace/import-files';

import { importedRecords } from './asset-changes';
import type { Refused } from './asset-jobs';
import type { AssetWorkers } from './asset-workers';

/** The model files a change added or re-imported (asset, version, file digest). */
export function importedModelFiles(change: unknown): { assetId: string; version: number; sourceDigest: string }[] {
  const out: { assetId: string; version: number; sourceDigest: string }[] = [];
  for (const r of importedRecords(change)) {
    if (r.kind !== 'model' || typeof r.assetId !== 'string') continue;
    const v = r.versions?.find((x) => x.version === r.currentVersion);
    if (typeof v?.version === 'number' && typeof v.sourceDigest === 'string') out.push({ assetId: r.assetId, version: v.version, sourceDigest: v.sourceDigest });
  }
  return out;
}

export interface ModelBrickImports {
  changed(projectId: string, change: unknown): void;
  /** Make a located model file's bricks (nothing to do when the cache holds them); `made` false: it has no triangles to make them of. */
  bricks(projectId: string, file: BlobFile): Promise<{ ok: true; made: boolean } | Refused>;
  /** Resolves when every file asked for so far is done (tests). */
  idle(): Promise<void>;
  dispose(): void;
}

export function createModelBrickImports(deps: { service: WorkspaceService; workers: AssetWorkers; log?: (line: string) => void }): ModelBrickImports {
  const { service, workers } = deps;
  /** How many models are worked on at once: a thread stays free for the files of the next import. */
  const atOnce = Math.max(1, workers.parallelism - 1);
  const queue = new FairLine<{ projectId: string; assetId: string; version: number }>();
  let running = 0;
  let waiters: (() => void)[] = [];
  let disposed = false;

  const run = async (job: 'modelBricks' | 'modelStamp', projectId: string, file: BlobFile): Promise<{ ok: true; made: boolean; notes: string[] } | Refused> => {
    const place = service.importPlace(projectId);
    if (place === null) return { ok: false, code: 'project_not_found', message: 'the project is not open' };
    const r = await workers.run(projectId, job, { place, real: file.real, digest: file.digest }, { holds: file.byteLength });
    if (r.ok && r.files.length > 0) service.rememberHashedFiles(projectId, r.files);
    return r;
  };

  const make = async (job: { projectId: string; assetId: string; version: number }): Promise<void> => {
    const located = service.locateBlobs(job.projectId, [{ assetId: job.assetId, version: job.version }]);
    const hit = located.ok ? located.results[0] : undefined;
    // Deleted or imported again since: its own change asks for the file it has now.
    if (hit === undefined || !hit.ok) return;
    for (const [what, name] of [['modelBricks', 'model bricks'], ['modelStamp', 'prop stamp']] as const) {
      const r = await run(what, job.projectId, hit.file);
      for (const line of r.ok ? r.notes : [r.message]) deps.log?.(`${name}: ${job.assetId}: ${line}`);
    }
  };
  const next = (): void => {
    const job = disposed ? undefined : queue.take();
    if (job === undefined) {
      running -= 1;
      if (running === 0) for (const w of waiters.splice(0)) w();
      return;
    }
    void make(job)
      .catch((e: unknown) => deps.log?.(`model bricks: ${job.assetId}: ${e instanceof Error ? e.message : String(e)}`))
      // One file per turn of the event loop: a folder of models never holds up the commands behind it.
      .finally(() => {
        queue.ended(job.projectId);
        setTimeout(next, 0);
      });
  };
  return {
    bricks: (projectId, file) => run('modelBricks', projectId, file),
    changed(projectId, change) {
      if (disposed) return;
      for (const f of importedModelFiles(change)) queue.add(projectId, { projectId, assetId: f.assetId, version: f.version });
      for (let n = Math.min(atOnce - running, queue.size); n > 0; n -= 1) {
        running += 1;
        setTimeout(next, 0);
      }
    },
    idle() {
      return running === 0 ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve));
    },
    dispose() {
      disposed = true;
      queue.clear();
      for (const w of waiters.splice(0)) w();
      waiters = [];
    },
  };
}

export interface ModelBricksRouteDeps {
  readonly service: WorkspaceService;
  readonly modelBricks: Pick<ModelBrickImports, 'bricks'>;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly toSession: (e: CommandError) => SessionError;
}

/**
 * `GET …/content/assets/:assetId/versions/:version/bricks`: a model
 * version's distance-field file (bricks and surfels), from the import cache,
 * made there first when missing (an import before bricks existed). The
 * editor's Scene view reads it for its static placements, so its live light
 * and its bakes hold the model as Play's and the export's do. 204: the
 * model has nothing to make a field of (no render triangles).
 */
export async function modelBricksRoute(d: ModelBricksRouteDeps, req: IncomingMessage, res: ServerResponse, projectIdRaw: string, rawAssetId: string, rawVersion: string): Promise<void> {
  const auth = d.requireAuth(req, projectIdRaw, false);
  if (auth !== null) return d.sendError(res, auth);
  const parsed = parseAssetByteParams(projectIdRaw, rawAssetId, rawVersion);
  if (!parsed.ok) return d.sendError(res, parsed.error);
  const { projectId, assetId, version } = parsed.params;
  const located = d.service.locateBlobs(projectId, [{ assetId, version }]);
  if (!located.ok) return d.sendError(res, d.toSession(located.error));
  const hit = located.results[0];
  if (hit === undefined || !hit.ok) return d.sendError(res, hit === undefined ? sessionError('asset_not_found', 'not_found', `no asset "${assetId}" version ${version}`) : d.toSession(hit.error));
  const key = modelBricksKey(hit.file.digest);
  let file = d.service.locateImportedArtifact(projectId, key);
  if (file === null) {
    const made = await d.modelBricks.bricks(projectId, hit.file);
    file = d.service.locateImportedArtifact(projectId, key);
    if (!made.ok || (made.made && file === null)) return d.sendError(res, sessionError('conversion_failed', 'validation', `the distance-field bricks of ${assetId}: ${made.ok ? 'the import cache lost them' : made.message}`.slice(0, 256)));
  }
  if (file === null) {
    res.statusCode = 204;
    res.end();
    return;
  }
  const opened = d.service.openBlobFile(projectId, file);
  if (!opened.ok) return d.sendError(res, sessionError('asset_source_changed', 'conflict', 'the bricks file changed while it was read; ask again'));
  const parts: Uint8Array[] = [];
  try {
    for await (const c of opened.blob.chunks()) parts.push(c);
  } catch {
    return d.sendError(res, sessionError('asset_source_changed', 'conflict', 'the bricks file changed while it was read; ask again'));
  }
  res.setHeader('content-type', 'application/octet-stream');
  res.setHeader('content-length', String(file.byteLength));
  res.setHeader('x-thirdlight-digest', file.digest);
  // A version's file never changes, but the bricks made of it change with the engine's bricks format: asked again each load.
  res.setHeader('cache-control', 'private, no-cache');
  res.statusCode = 200;
  res.end(Buffer.concat(parts));
}
