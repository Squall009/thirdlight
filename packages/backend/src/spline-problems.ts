/**
 * Splines whose voxels a rewrite would change go to the project's problems: one line a spline, naming it, its world
 * and the command that writes it again. A spline is rewritten only when its definition changes, so a river an older
 * spline writer wrote keeps that writer's cells in a project made before it (its banks, its waterline) until edited;
 * the project is never rewritten on open (a change to the world the person did not make), the line says how.
 *
 * Checked once when the project loads in a backend run (it loads the splines' chunks and runs the writer over them,
 * so not after every change) and again after a `rewriteSplines`, which withdraws the lines it settled.
 */
export const SPLINES_PROBLEM = 'splines_need_rewriting';

export interface SplineProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  /** A `rewriteSplines` ran: the lines checked again (the promise settles when they are). */
  rewritten(projectId: string): Promise<void>;
}

/** The problem line of a spline a rewrite would change. */
export const splineProblemLine = (entityId: string, world: string): string =>
  `spline ${entityId} holds voxels in world ${world} other than the spline writer writes for it now (written by an older writer version, or the ground beside it changed since): send rewriteSplines {world: "${world}"} to write it again (one undo step)`;

export function createSplineProblemChecker(deps: {
  due: (projectId: string) => Promise<ReadonlyArray<{ readonly entityId: string; readonly world: string }>>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): SplineProblemChecker {
  /** Per project: the lines last logged. */
  const last = new Map<string, Set<string>>();
  const check = async (projectId: string): Promise<void> => {
    try {
      const now = new Set((await deps.due(projectId)).map((s) => splineProblemLine(s.entityId, s.world)));
      if (deps.closed()) return;
      const before = last.get(projectId);
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, SPLINES_PROBLEM, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, SPLINES_PROBLEM, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`spline check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    loaded(projectId) {
      if (last.has(projectId)) return;
      last.set(projectId, new Set());
      void check(projectId);
    },
    rewritten: (projectId) => check(projectId),
  };
}

/**
 * A world made a layer stack whose splines' cells had been changed by hand: those cells stay in its base as they
 * were (the road's ground came back everywhere else under the spline layer), so a later move of the spline leaves
 * them where they are.
 */
export const LAYER_BASE_MISFITS_PROBLEM = 'layer_base_misfits';

/** The problem line of a world made a stack with hand-changed spline cells (world cells; the first few named). */
export function layerBaseMisfitsLine(world: string, misfits: ReadonlyArray<{ readonly entityId: string; readonly x: number; readonly y: number; readonly z: number }>): string {
  const splines = [...new Set(misfits.map((m) => m.entityId))].sort();
  const some = misfits.slice(0, 3).map((m) => `(${m.x}, ${m.y}, ${m.z})`).join(', ');
  return `voxel world ${world} became a layer stack with ${misfits.length} cell(s) changed by hand over spline(s) ${splines.join(', ')} (cells ${some}${misfits.length > 3 ? ', …' : ''}): they stay in the base layer as they were, so moving the spline leaves them in place; edit them on a layer above to keep them with the road`;
}
