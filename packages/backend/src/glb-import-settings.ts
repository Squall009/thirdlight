/**
 * The foliage materials that model files ask for (`GlbImportSettings`), made ahead of the import that names them, and
 * how the commands an import needs besides its own are sent.
 */
import { createHash } from 'node:crypto';

import { foliageMaterialOf, type GlbImportSettings, type MutationResult, type WorkspaceService } from '@thirdlight/workspace';

type Refusal = { ok: false; code: string; message: string };
/** One command an import needs besides its own. */
export type RunOp = (op: string, args: Record<string, unknown>) => { ok: true; revision: number } | Refusal;

/** The request id of a command beside an import's request: the same for the same request, so a retry makes nothing twice. */
export function besideRequestId(requestId: string, op: string, args: Record<string, unknown>): string {
  return `req-${createHash('sha256').update(`${requestId}:${op}:${JSON.stringify(args)}`).digest('hex').slice(0, 32)}`;
}

/** The commands beside the import request `env`, each at the revision the project has then (`applied`: told of each). */
export function commandsBeside(service: WorkspaceService, env: Record<string, unknown>, applied: (r: Extract<MutationResult, { ok: true }>) => void): RunOp {
  return (op, args) => {
    const r = service.runPreparedCommand({ ...env, op, args, requestId: besideRequestId(String(env['requestId']), op, args) });
    if (!r.ok) return { ok: false, code: r.error.code, message: r.error.message ?? r.error.code };
    applied(r);
    return { ok: true, revision: r.revision };
  };
}

/**
 * The foliage materials `settings` name that the project does not have yet, each made with its own command ahead of the
 * import's. A material of that id that is there already is used as it is: the owner may have changed it. Answers the
 * refusal of the first that could not be made.
 */
export function makeFoliageMaterials(service: WorkspaceService, projectId: string, settings: readonly GlbImportSettings[], run: RunOp): Refusal | null {
  const wanted = new Map(settings.flatMap((s) => Object.values(s.foliage)).map((far) => [foliageMaterialOf(far).materialId, foliageMaterialOf(far)]));
  if (wanted.size === 0) return null;
  const captured = service.readCapturedV3(projectId);
  if (!captured.ok) return { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
  const have = (captured.read as unknown as { content?: { materials?: { materialId: string }[] } }).content?.materials ?? [];
  for (const material of wanted.values()) {
    if (have.some((m) => m.materialId === material.materialId)) continue;
    const r = run('setMaterial', { material });
    if (!r.ok) return r;
  }
  return null;
}
