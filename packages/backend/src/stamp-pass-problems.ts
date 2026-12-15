/**
 * Stamped objects whose cells do not collide but that bring no collider of
 * their own (`stamp_pass_no_collider`): their model says `stampNoCollide`,
 * so the collision derive leaves their cells out, and with no `collider`
 * component nothing stands there for bodies (they fall through a deck). One
 * Problems line an object; the line is withdrawn when the object gets a
 * collider, the switch goes off, or the object goes.
 *
 * Checked when the project loads and a moment after any change (a scan of
 * the scenes' objects in the captured content: no file is read), since an
 * undo or a prefab edit can bring either half back.
 */
import { stampCellsPass } from '@thirdlight/project-model/model-stamp';
import type { WorkspaceService } from '@thirdlight/workspace';

/** The problem code of the lines. */
export const STAMP_PASS_NO_COLLIDER = 'stamp_pass_no_collider';
/** How long after the last change a check runs: a burst of edits settles first. */
const SETTLE_MS = 100;

type SceneEntity = { id?: unknown; name?: unknown; static?: unknown; components?: Record<string, unknown> };

/** The lines of the project's scenes' objects whose cells pass with no collider (one an object, in scene order). */
export function stampPassProblemLines(scenes: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const sc of scenes) {
    const s = sc as { sceneId?: unknown; entities?: unknown } | null;
    if (!Array.isArray(s?.entities)) continue;
    for (const e of s.entities as SceneEntity[]) {
      if (typeof e?.id !== 'string' || !stampCellsPass(e) || e.components?.['collider'] !== undefined) continue;
      const named = typeof e.name === 'string' ? `"${e.name}" (${e.id})` : e.id;
      out.push(`${named} in scene "${String(s.sceneId)}": its stamped cells do not collide (stampNoCollide) but it has no collider, so bodies fall through it; add a collider or turn stampNoCollide off`);
    }
  }
  return out;
}

export interface StampPassProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  changed(projectId: string): void;
}

export function createStampPassProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): StampPassProblemChecker {
  /** Per project: the lines last logged. */
  const last = new Map<string, Set<string>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const check = (projectId: string): void => {
    try {
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const before = last.get(projectId);
      const now = new Set(stampPassProblemLines((captured.read.scenes ?? []) as unknown[]));
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, STAMP_PASS_NO_COLLIDER, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, STAMP_PASS_NO_COLLIDER, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`stamp pass check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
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
