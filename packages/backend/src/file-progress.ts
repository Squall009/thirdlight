/**
 * How far the backend is with a project's file work (a folder's files
 * imported, changed files imported again), told to the project's editors
 * while it runs: thousands of pictures to encode take minutes, and an editor
 * also sees the import an agent started.
 *
 * A frame is `{ type: 'files.progress', done, total }`, the sum of every job
 * of the project running now; `total` 0: none is.
 */

/** A job is told about only once it has run this long: a short one is over before anyone could read it. */
const TOLD_AFTER_MS = 500;
/** At most one frame per this long. */
const FRAME_EVERY_MS = 250;

export interface FileJob {
  /** One more file is done. */
  done(): void;
  /** The job is over (always called, also when it failed). */
  end(): void;
}

/** Start a job of so many files. */
export type FileProgress = (projectId: string, total: number) => FileJob;

export function createFileProgress(deps: { sendToProject: (projectId: string, frame: Record<string, unknown>) => void; nowMs: () => number }): FileProgress {
  interface Running {
    done: number;
    readonly total: number;
    readonly since: number;
  }
  const projects = new Map<string, { jobs: Set<Running>; sentAt: number | null }>();
  return (projectId, total) => {
    const p = projects.get(projectId) ?? { jobs: new Set<Running>(), sentAt: null };
    projects.set(projectId, p);
    const job: Running = { done: 0, total, since: deps.nowMs() };
    p.jobs.add(job);
    const send = (): void => {
      const jobs = [...p.jobs];
      p.sentAt = deps.nowMs();
      deps.sendToProject(projectId, { type: 'files.progress', done: jobs.reduce((n, j) => n + j.done, 0), total: jobs.reduce((n, j) => n + j.total, 0) });
    };
    return {
      done: () => {
        job.done = Math.min(job.done + 1, total);
        const now = deps.nowMs();
        if (now - job.since >= TOLD_AFTER_MS && (p.sentAt === null || now - p.sentAt >= FRAME_EVERY_MS)) send();
      },
      end: () => {
        if (!p.jobs.delete(job)) return;
        if (p.sentAt !== null) send();
        if (p.jobs.size === 0) projects.delete(projectId);
      },
    };
  };
}
