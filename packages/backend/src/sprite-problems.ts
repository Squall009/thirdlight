/**
 * The project's sprite sheets against its textures, and what its objects show
 * against their sheets, in Problems (project-model `spriteSheetProblems`,
 * `spriteUseProblems`): one line a cause; a line whose cause is gone is
 * withdrawn.
 *
 * Checked when the project loads and a moment after a change to a sheet, an
 * asset, an animator, a timeline or an object. The check reads the captured content only,
 * never a file.
 */
import { spriteSheetProblems, spriteUseProblems } from '@thirdlight/project-model/sprite-sheet-check';
import type { WorkspaceService } from '@thirdlight/workspace';

import { IMPORT_CHANGES } from './asset-changes';

/** How long after the last change a check runs: a burst of edits settles first. */
const SETTLE_MS = 100;

/** The changes that can make or cure a line. */
const CHANGES = new Set([
  ...['setSpriteSheet', 'editSpriteSheet', ...IMPORT_CHANGES, 'removeAsset', 'importResources', 'deleteResources', 'setAssetOptions'],
  // A controller's states and a timeline's keys name a sheet's animations.
  ...['setAnimator', 'setTimeline'],
  // An object that shows a sheet: placed, changed, gone, or in another scene.
  ...['setComponent', 'createEntity', 'pasteEntities', 'updateEntity', 'deleteEntity', 'restoreSubtree', 'moveEntitiesScene', 'setSceneIndex', 'createPrefab', 'updatePrefab', 'removePrefab', 'instantiatePrefab'],
]);

export interface SpriteProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  /** `change`: the applied change (its `type`, the kind of change). */
  changed(projectId: string, change: unknown): void;
}

export function createSpriteProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): SpriteProblemChecker {
  /** Per project: the lines last logged, with their codes. */
  const last = new Map<string, ReadonlyMap<string, string>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const check = (projectId: string): void => {
    try {
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const before = last.get(projectId);
      const { content, scenes } = captured.read;
      const now = new Map([...spriteSheetProblems(content as never), ...spriteUseProblems(content as never, scenes ?? [])].map((p) => [p.line, p.code] as const));
      for (const [line, code] of before ?? []) if (now.get(line) !== code) deps.withdrawProblem(projectId, code, line);
      for (const [line, code] of now) if (before?.get(line) !== code) deps.recordProblem(projectId, code, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`sprite sheet check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    changed(projectId, change) {
      const type = (change as { type?: unknown } | null)?.type;
      if (deps.closed() || !last.has(projectId) || typeof type !== 'string' || !CHANGES.has(type)) return;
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
