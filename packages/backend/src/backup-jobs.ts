/** The work of a backup, as one job: what a thread is given, what it answers, and which thread it is. */
import type { Worker } from 'node:worker_threads';

import { endThread, startThread } from './ending-threads';
import { autoBackup, BackupError, keepBackup, restoreBackup, type AutoBackupTask, type RestoreTask } from './project-backup.mjs';

export type BackupJob = ({ readonly kind: 'auto' | 'keep' } & AutoBackupTask) | ({ readonly kind: 'restore' } & RestoreTask);

/** `made`: the backup's or the copy's folder (null: nothing had changed since the last backup). */
export type BackupAnswer = { readonly ok: true; readonly made: string | null } | { readonly ok: false; readonly code: string; readonly message: string };

const failed = (e: unknown): BackupAnswer => ({ ok: false, code: e instanceof BackupError ? e.code : 'backup_failed', message: e instanceof Error ? e.message : String(e) });

/** Does the job here and now (it blocks until the files are written). */
export function doBackupJob(job: BackupJob): BackupAnswer {
  try {
    switch (job.kind) {
      case 'auto':
        return { ok: true, made: autoBackup(job).made };
      case 'keep':
        return { ok: true, made: keepBackup(job).made };
      case 'restore':
        return { ok: true, made: restoreBackup(job).dir };
    }
  } catch (e) {
    return failed(e);
  }
}

export interface BackupThread {
  readonly run: (job: BackupJob) => Promise<BackupAnswer>;
  /** Ends the job under way; what it had written so far is no backup and is removed by the next one. */
  readonly close: () => void;
}

/** Does backup jobs on a thread of the script at `url`, a new one for each (null, run from source: in this thread). */
export function backupThread(url: URL | null): BackupThread {
  if (url === null) return { run: (job) => Promise.resolve(doBackupJob(job)), close: () => undefined };
  const running = new Set<Worker>();
  return {
    run: (job) =>
      new Promise((resolve) => {
        const worker = startThread(url, { workerData: job });
        running.add(worker);
        // A server that is stopped does not wait for a backup.
        worker.unref();
        worker.once('message', resolve);
        worker.once('error', (e) => resolve(failed(e)));
        worker.once('exit', () => {
          running.delete(worker);
          resolve({ ok: false, code: 'backup_failed', message: 'the backup was stopped before it was done' });
        });
      }),
    close: () => {
      for (const w of running) void endThread(w);
    },
  };
}
