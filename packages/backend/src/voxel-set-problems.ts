/**
 * Voxel materials whose surface sets name a texture that is not a
 * single-image KTX2 with its whole mip chain (bound before voxel textures
 * were KTX2 only, or a texture imported again as an image): one Problems
 * line a material and texture, saying it draws flat and to import the
 * texture again as KTX2. A KTX2 not square, or whose side is not a power of
 * two, gets a line of its own (it draws its mean colour): the binding
 * stands. The project's data is kept as it is; nothing is converted.
 *
 * Checked when the project loads (once a backend run), then after a change
 * that can bind a set (a material's) or change a bound texture (an asset's,
 * and only while some voxel material names a set); a line whose cause is
 * gone (the texture imported again as KTX2, the set changed) is withdrawn.
 */
import { voxelSetFileProblemLine, voxelSetFileProblems, voxelSetShapeProblemLine, voxelSetShapeProblems, voxelSetTextures } from '@thirdlight/project-model/voxel-set-files';
import type { WorkspaceService } from '@thirdlight/workspace';

import { IMPORT_CHANGES } from './asset-changes';
import { VOXEL_MAP_NOT_KTX2 as VOXEL_SET_NOT_KTX2, VOXEL_MAP_SHAPE } from './voxel-map-files';

export interface VoxelSetProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  /** `change`: the applied change (its `type`, the kind of change). */
  changed(projectId: string, change: unknown): void;
  /** Checks run since start (the tests count them). */
  readonly stats: { checks: number };
}

/** Changes that can bind or unbind a voxel set (a material's), and those that can change a bound texture (an asset's). */
const MATERIAL_CHANGES = new Set(['setMaterial', 'setMaterials', 'deleteMaterial', 'deleteResources']);
const ASSET_CHANGES = new Set([...IMPORT_CHANGES, 'removeAsset', 'importResources', 'setAssetOptions']);

export function createVoxelSetProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): VoxelSetProblemChecker {
  /** Per project: the lines last logged, with their codes. */
  const last = new Map<string, Map<string, string>>();
  /** Per project: whether a voxel material named a set at the last check. */
  const withSets = new Map<string, boolean>();
  const stats = { checks: 0 };
  const check = (projectId: string): void => {
    try {
      stats.checks++;
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const materials = (captured.read.content as { materials?: readonly { voxel?: Parameters<typeof voxelSetTextures>[0] }[] } | null)?.materials ?? [];
      withSets.set(projectId, materials.some((m) => voxelSetTextures(m.voxel).length > 0));
      const before = last.get(projectId);
      const content = captured.read.content as never;
      const now = new Map<string, string>([...voxelSetFileProblems(content).map((p) => [voxelSetFileProblemLine(p), VOXEL_SET_NOT_KTX2] as const), ...voxelSetShapeProblems(content).map((p) => [voxelSetShapeProblemLine(p), VOXEL_MAP_SHAPE] as const)]);
      for (const [line, code] of before ?? []) if (now.get(line) !== code) deps.withdrawProblem(projectId, code, line);
      for (const [line, code] of now) if (before?.get(line) !== code) deps.recordProblem(projectId, code, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`voxel set check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    stats,
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    // A material change can bind a set; an asset change can re-import a bound texture as an image (or import one bound
    // before it was), which matters only while a set is bound. A look is a read of the captured content and a pass over
    // the materials' sets: no file is opened.
    changed(projectId, change) {
      if (deps.closed() || !last.has(projectId)) return;
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type !== 'string') return;
      if (MATERIAL_CHANGES.has(type) || (ASSET_CHANGES.has(type) && withSets.get(projectId) === true)) check(projectId);
    },
  };
}
