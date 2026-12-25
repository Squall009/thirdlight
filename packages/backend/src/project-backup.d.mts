/** Types of `project-backup.mjs` (plain JavaScript so the backup tool runs it without a build). */
export declare const BACKUP_VERSION: number;
export declare const FOLDER_BACKUP_VERSION: number;
export declare const AUTO_DIR: string;
export declare const LIGHT_WITHOUT: readonly string[];
export declare const KEEP_ALL_MS: number;
export declare const KEEP_DAILY_MS: number;
export declare const KEEP_WEEKLY_MS: number;

export declare class BackupError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export interface BackupFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly exec?: true;
}

export interface BackupManifest {
  readonly backupVersion: number;
  readonly projectId: string;
  readonly createdAt: string;
  readonly revision: number | null;
  readonly scope?: 'game-folder';
  readonly folder?: string;
  readonly marker?: { readonly name?: string; readonly projectDir?: string; readonly [key: string]: unknown };
  readonly projectDir?: string;
  readonly without?: readonly string[];
  readonly links?: readonly { readonly path: string; readonly target: string }[];
  readonly emptyDirs?: readonly string[];
  readonly files: readonly BackupFile[];
  readonly inventoryDigest: string;
}

/** Seams of a backup's making: how it waits between two looks, and the free and whole size of a folder's disk. */
export interface BackupSeams {
  readonly pause?: (ms: number) => void;
  readonly space?: (dir: string) => { free: number; total: number };
}

export declare function stampOf(ms: number): string;
export declare function timeOfStamp(name: string): number | null;

export declare function locateProject(dataRoot: string, projectId: string): { projectDir: string; folder: string | null; marker: BackupManifest['marker'] | null };

export declare function createBackup(o: { dataRoot: string; projectId: string; outRoot: string; now?: Date } & BackupSeams): { dir: string; manifest: BackupManifest };

/** `root`: the backup folder; `made`: the new backup's folder, null when nothing had changed; `stored`: the bytes it took. */
export interface AutoBackupTask {
  readonly dataRoot: string;
  readonly projectId: string;
  readonly root: string;
  readonly now?: number;
}
export declare function autoBackup(o: AutoBackupTask & BackupSeams): { made: string | null; stored: number; removed: string[] };
export declare function keepBackup(o: AutoBackupTask & BackupSeams): { made: string };
export declare function keptTimes(times: readonly number[], now: number): Set<number>;

/** One backup of a project by its folder's name: `id` is the folder below the backup folder, `at` its time (ms). */
export interface ProjectBackup {
  readonly id: string;
  readonly at: number;
  readonly automatic: boolean;
}
export declare function projectBackups(root: string, projectId: string): ProjectBackup[];
export declare function backedUpProjects(root: string): string[];
export declare function backedUpProject(dir: string): { readonly name: string | null; readonly inPlace: boolean };

export type ListedBackup =
  | { readonly dir: string; readonly complete: false }
  | { readonly dir: string; readonly complete: true; readonly projectId: string; readonly createdAt: string; readonly revision: number | null; readonly files: number };
export declare function listBackups(root: string): ListedBackup[];

export declare function verifyBackup(backupDir: string): { ok: boolean; manifest: BackupManifest | null; problems: string[] };

export interface RestoreTask {
  readonly backupDir: string;
  readonly dataRoot: string;
  readonly as?: string;
  readonly folder?: string | null;
  readonly name?: string;
}
export declare function restoreBackup(o: RestoreTask): { dir: string; projectId: string; revision: number | null; folder?: string; files?: number };

export declare function placeForCopy(o: { dataRoot: string; projectId: string; root: string; id: string }): { projectId: string; folder: string | null };
