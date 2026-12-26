/**
 * Objects showing a piece their model's file does not hold, in the project's
 * Problems (workspace `missingPieceLines`): one line a piece, withdrawn when
 * the objects show another one or the file holds it again.
 *
 * Checked when the project loads and a moment after any change: an import can
 * take a piece away, and an undo or any edit of an object can bring either
 * half back. A check reads the captured content and only the files of model
 * versions it has not read before, so most checks open no file.
 */
import { missingPieceLines, MODEL_PIECE_MISSING, type ModelPieceNames, type WorkspaceService } from '@thirdlight/workspace';

/** How long after the last change a check runs: a burst of edits settles first. */
const SETTLE_MS = 100;

export interface MissingPieceProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  changed(projectId: string): void;
}

export function createMissingPieceProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3' | 'readBlob'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): MissingPieceProblemChecker {
  /** Per project: the lines last logged. */
  const last = new Map<string, Set<string>>();
  const names = new Map<string, ModelPieceNames>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const check = (projectId: string): void => {
    try {
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const { content, scenes } = captured.read;
      const read = (assetId: string, version: number): Uint8Array | null => {
        const r = deps.service.readBlob(projectId, { assetId, version });
        return r.ok ? r.bytes : null;
      };
      const result = missingPieceLines(content, scenes ?? [], read, names.get(projectId));
      names.set(projectId, result.names);
      const before = last.get(projectId);
      const now = new Set(result.lines);
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, MODEL_PIECE_MISSING, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, MODEL_PIECE_MISSING, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`model piece check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    changed(projectId) {
      if (deps.closed() || !last.has(projectId)) return;
      clearTimeout(timers.get(projectId));
      const t = setTimeout(() => {
        timers.delete(projectId);
        if (!deps.closed()) check(projectId);
      }, SETTLE_MS);
      (t as { unref?: () => void }).unref?.();
      timers.set(projectId, t);
    },
  };
}
