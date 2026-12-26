/**
 * The files an update from Thirdlight Studio brought, following its undo. The
 * undo and redo of the update's commands put the assets' own files back and
 * forth themselves; what else came with them (the receipt that says what the
 * files are, a kit's set-up, a file that was new) is nobody's asset. Without
 * it, an update taken back would leave a receipt that calls the old files the
 * new ones.
 *
 * Each update is known by its first command: applied or not in the project's
 * undo list, its files are in place or taken back. The undo list is kept
 * as long as the project is open, and so are these.
 */
import { takenBack, type PlacedFile, type WorkspaceService } from '@thirdlight/workspace';

interface Followed {
  /** The update's first command: the last one undone, the first one done again. */
  readonly requestId: string;
  readonly files: readonly PlacedFile[];
  applied: boolean;
}

export interface UpdateUndos {
  /** Have files follow the command `requestId` from now on. */
  add(projectId: string, requestId: string, files: readonly PlacedFile[]): void;
  /** A command of the project was applied, undone or done again: put the files where they belong now. */
  follow(projectId: string): void;
}

/** `moved`: files of a project went back or forth. */
export function createUpdateUndos(service: Pick<WorkspaceService, 'undoHistory' | 'placeGameFiles'>, moved: (projectId: string) => void): UpdateUndos {
  const projects = new Map<string, Followed[]>();
  return {
    add: (projectId, requestId, files) => {
      if (files.length > 0) projects.set(projectId, [...(projects.get(projectId) ?? []), { requestId, files, applied: true }]);
    },
    follow: (projectId) => {
      const known = projects.get(projectId);
      if (known === undefined) return;
      const history = service.undoHistory(projectId);
      const at = new Map(history?.requestIds.map((id, i) => [id, i]));
      // One the list has dropped can be neither undone nor done again.
      const held = known.filter((f) => at.has(f.requestId));
      if (held.length === 0) projects.delete(projectId);
      else projects.set(projectId, held);
      let any = false;
      for (const f of held) {
        const applied = at.get(f.requestId)! < history!.cursor;
        if (applied === f.applied) continue;
        f.applied = applied;
        any = true;
        // Each for itself: one changed since is somebody's work and stays, the others go.
        for (const file of applied ? f.files : takenBack(f.files)) service.placeGameFiles(projectId, [file]);
      }
      if (any) moved(projectId);
    },
  };
}
