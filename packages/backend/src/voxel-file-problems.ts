/**
 * Voxel world files that cannot be read (cut short, damaged, gone while
 * their world lists them): one Problems line a file, which names it and
 * says what is missing meanwhile. The world stays open round them and
 * nothing writes them, so a good copy put back is all it takes.
 *
 * Told each time a page opens a world (the store looks at its files then):
 * a file that reads again takes its line with it.
 */
import type { UnreadableVoxelFile } from '@thirdlight/workspace';

import { PROBLEM_LINE_CHARS } from './problem-line';

/** The problems log code of a voxel world's file that cannot be read. */
export const VOXEL_FILE_UNREADABLE = 'voxel_file_unreadable';

/** A file's line: past what the log keeps the reason gives way, so what to do is never cut. */
export function voxelFileLine(f: UnreadableVoxelFile): string {
  const line = (why: string): string => `${f.file} cannot be read (${why}). Its ground is missing and cannot be edited; nothing was changed. Put back a good copy, then reload.`;
  const room = PROBLEM_LINE_CHARS - line('').length;
  return line(f.why.length > room ? `${f.why.slice(0, Math.max(0, room - 1))}…` : f.why);
}

export interface VoxelFileProblems {
  /** A world's files as they read now: `unreadable` those that do not (none: all read). */
  read(projectId: string, world: string, unreadable: readonly UnreadableVoxelFile[]): void;
  /** Forgets what it recorded for the project (its log was cleared): the next page that opens a world records again what still holds. */
  forget(projectId: string): void;
}

export function createVoxelFileProblems(deps: {
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
}): VoxelFileProblems {
  /** Per project and world: the lines last recorded. */
  const last = new Map<string, Map<string, ReadonlySet<string>>>();
  return {
    read(projectId, world, unreadable) {
      const worlds = last.get(projectId) ?? new Map<string, ReadonlySet<string>>();
      const before = worlds.get(world);
      const now = new Set(unreadable.map(voxelFileLine));
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, VOXEL_FILE_UNREADABLE, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, VOXEL_FILE_UNREADABLE, line);
      worlds.set(world, now);
      last.set(projectId, worlds);
    },
    forget(projectId) {
      last.delete(projectId);
    },
  };
}
