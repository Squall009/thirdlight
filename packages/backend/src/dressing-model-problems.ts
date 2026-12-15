/**
 * The dressings' species against their models' files in the project's
 * Problems (workspace `dressingModelRows`): a species whose model is missing,
 * has one level only, or ends on a level over the advised triangle count.
 * One line a species and cause; a line whose cause is gone (the model back,
 * the species changed, the dressing deleted) is withdrawn.
 *
 * Checked when the project loads and a moment after any change, since an
 * undo can take a model away or bring it back as any other command can. A
 * check reads the captured content and only the model versions it has not
 * read before (a version's file never changes), so most checks open no file.
 */
import { dressingModelRows, type DressingModelLevels, type WorkspaceService } from '@thirdlight/workspace';

/** How long after the last change a check runs: a burst of edits settles first. */
const SETTLE_MS = 100;

export interface DressingModelProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  changed(projectId: string): void;
  /** Checks run since start, and model files read (the tests count them). */
  readonly stats: { checks: number; reads: number };
}

export function createDressingModelProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3' | 'readBlob'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): DressingModelProblemChecker {
  /** Per project: the lines last logged, with their codes. */
  const last = new Map<string, Map<string, string>>();
  const levels = new Map<string, DressingModelLevels>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const stats = { checks: 0, reads: 0 };
  const check = (projectId: string): void => {
    try {
      stats.checks++;
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const read = (assetId: string, version: number): Uint8Array | null => {
        stats.reads++;
        const r = deps.service.readBlob(projectId, { assetId, version });
        return r.ok ? r.bytes : null;
      };
      const result = dressingModelRows(captured.read.content, read, levels.get(projectId));
      levels.set(projectId, result.levels);
      const before = last.get(projectId);
      const now = new Map(result.rows.map((r) => [r.line, r.code] as const));
      for (const [line, code] of before ?? []) if (now.get(line) !== code) deps.withdrawProblem(projectId, code, line);
      for (const [line, code] of now) if (before?.get(line) !== code) deps.recordProblem(projectId, code, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`dressing model check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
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
    changed(projectId) {
      if (deps.closed() || !last.has(projectId)) return;
      const old = timers.get(projectId);
      if (old !== undefined) clearTimeout(old);
      const t = setTimeout(() => {
        timers.delete(projectId);
        if (!deps.closed()) check(projectId);
      }, SETTLE_MS);
      (t as { unref?: () => void }).unref?.();
      timers.set(projectId, t);
    },
  };
}
