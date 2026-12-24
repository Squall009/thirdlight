/**
 * The foliage materials that model files ask for (`GlbImportSettings`), made ahead of the import that names them.
 */
import { createHash } from 'node:crypto';

import { foliageMaterialOf, type GlbImportSettings, type WorkspaceService } from '@thirdlight/workspace';

type Run = (request: Record<string, unknown>) => { ok: true; revision: number } | { ok: false; code: string; message: string };

/**
 * The foliage materials `settings` name that the project does not have yet, each made with its own command ahead of the
 * import's. A material of that id that is there already is used as it is: the owner may have changed it. Answers the
 * revision the import runs at.
 */
export function makeFoliageMaterials(
  service: WorkspaceService,
  projectId: string,
  envelope: Record<string, unknown>,
  settings: readonly GlbImportSettings[],
  expectedRevision: number,
  run: Run,
): { ok: true; expectedRevision: number } | { ok: false; code: string; message: string } {
  const wanted = new Map(settings.flatMap((s) => Object.values(s.foliage)).map((far) => [foliageMaterialOf(far).materialId, foliageMaterialOf(far)]));
  if (wanted.size === 0) return { ok: true, expectedRevision };
  const captured = service.readCapturedV3(projectId);
  if (!captured.ok) return { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
  const have = (captured.read as unknown as { content?: { materials?: { materialId: string }[] } }).content?.materials ?? [];
  let expected = expectedRevision;
  for (const material of wanted.values()) {
    if (have.some((m) => m.materialId === material.materialId)) continue;
    const id = createHash('sha256').update(`${String(envelope['requestId'])}:${material.materialId}`).digest('hex').slice(0, 32);
    const r = run({ ...envelope, op: 'setMaterial', args: { material }, requestId: `req-${id}`, expectedRevision: expected });
    if (!r.ok) return r;
    expected = r.revision;
  }
  return { ok: true, expectedRevision: expected };
}

/** The same for an `importAssets`: its request then runs, as sent, at the revision after them. */
export function prepareFolderMaterials(service: WorkspaceService, projectId: string, envelope: Record<string, unknown>, settings: readonly GlbImportSettings[], run: Run): { ok: true } | { ok: false; code: string; message: string } {
  const { requestId, expectedRevision } = envelope;
  if (typeof requestId !== 'string' || typeof expectedRevision !== 'number') return { ok: true };
  const made = makeFoliageMaterials(service, projectId, envelope, settings, expectedRevision, run);
  if (made.ok && made.expectedRevision !== expectedRevision) service.preparePublish(projectId, requestId, { args: envelope['args'] as Record<string, unknown>, expectedRevision: made.expectedRevision });
  return made.ok ? { ok: true } : made;
}
