/**
 * Voxel materials whose surface sets name a texture that is not a
 * single-image KTX2 with its whole mip chain (bound before voxel textures
 * were KTX2 only, or a texture imported again as an image): one Problems
 * line a material and texture, saying it draws flat and to import the
 * texture again as KTX2. The project's data is kept as it is; nothing is
 * converted.
 *
 * Checked when the project loads (once a backend run) and after each change
 * while the project has voxel materials with sets; a line whose cause is
 * gone (the texture imported again as KTX2, the set changed) is withdrawn.
 */
import { voxelSetFileProblemLine, voxelSetFileProblems } from '@thirdlight/project-model/voxel-set-files';
import type { WorkspaceService } from '@thirdlight/workspace';

import { VOXEL_MAP_NOT_KTX2 as VOXEL_SET_NOT_KTX2 } from './voxel-map-files';

export interface VoxelSetProblemChecker {
  loaded(projectId: string): void;
  changed(projectId: string): void;
}

export function createVoxelSetProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): VoxelSetProblemChecker {
  /** Per project: the lines last logged. */
  const last = new Map<string, Set<string>>();
  const check = (projectId: string): void => {
    try {
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const before = last.get(projectId);
      const now = new Set(voxelSetFileProblems(captured.read.content as never).map(voxelSetFileProblemLine));
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, VOXEL_SET_NOT_KTX2, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, VOXEL_SET_NOT_KTX2, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`voxel set check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    // A change can re-import a bound texture as an image or bind one not imported yet, so every change looks again
    // (a read of the captured content and a pass over the materials' sets: no file is opened).
    changed(projectId) {
      if (deps.closed() || !last.has(projectId)) return;
      check(projectId);
    },
  };
}
