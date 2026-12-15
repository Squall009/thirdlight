/**
 * What a project still holds of the formats the voxel world retired (block
 * layers, heightfield terrain, generated architecture and what served them)
 * goes to its problems: one line a scene and kind naming the objects, one a
 * content kind naming the entries (project-model retired-problems.ts). The
 * data is kept in the project files, so the lines come back in every backend
 * run until it is removed; a line whose objects changed is withdrawn and
 * logged again with what is left, and one whose kind is gone is withdrawn.
 *
 * Checked when the project loads and, while it holds any, after each change.
 */
import { RETIRED_SYSTEMS_PROBLEM, retiredSystemsProblemLines, type WorkspaceService } from '@thirdlight/workspace';

export interface RetiredSystemsProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  changed(projectId: string): void;
}

export function createRetiredSystemsProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): RetiredSystemsProblemChecker {
  /** Per project: the lines last logged (empty: it holds none, nothing to check after changes). */
  const last = new Map<string, Set<string>>();
  const check = (projectId: string): void => {
    try {
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const before = last.get(projectId);
      const now = new Set(retiredSystemsProblemLines(captured.read.scenes ?? [], captured.read.content));
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, RETIRED_SYSTEMS_PROBLEM, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, RETIRED_SYSTEMS_PROBLEM, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`retired-systems check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    // Once per backend run (the Problems query calls it each time): a restart lists what is still held again.
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    // Nothing can add a retired format, so a project that held none never needs another look.
    changed(projectId) {
      if (deps.closed() || (last.get(projectId)?.size ?? 0) === 0) return;
      check(projectId);
    },
  };
}
