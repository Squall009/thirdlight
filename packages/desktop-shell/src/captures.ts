/**
 * Where a desktop build started with `--tl-capture` puts the page's profile captures: the game hands each one to the
 * browser as a download, and the shell saves it without a dialog into `<user data>/captures/` under its own name,
 * keeping the newest {@link CAPTURES_KEPT}. Only a download that is a `blob:` of the game's own origin and whose name is
 * exactly a capture's is taken; any other download is left to Electron's own handling, and without the flag the
 * handler is not installed at all. Nothing is sent anywhere: the request policy is not touched. The folder keeps the
 * newest {@link CAPTURES_KEPT} of each kind of the shell's files: captures, the CPU profiles beside them, traces.
 */
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { CPU_PROFILE_FILE_PATTERN, PROFILE_CAPTURE_FILE_PATTERN, TRACE_FILE_PATTERN } from '@thirdlight/shared';
import { GAME_HOST, GAME_SCHEME } from './policy';

/** Captures kept in the folder: a game left running writes one a window and does not fill the disk. */
export const CAPTURES_KEPT = 30;
/** The folder's name under the game's user-data folder. */
export const CAPTURES_DIR = 'captures';

/** Where a download is saved, or null when it is not a capture of this game (its URL and its suggested file name). */
export function captureSavePath(url: string, fileName: string, userData: string): string | null {
  if (!url.startsWith(`blob:${GAME_SCHEME}://${GAME_HOST}/`)) return null;
  if (!PROFILE_CAPTURE_FILE_PATTERN.test(fileName)) return null;
  return join(userData, CAPTURES_DIR, fileName);
}

/** The shell's files in the folder, each kind kept to the newest few: captures, the CPU profiles beside them (a pair each), traces. */
const KEPT_KINDS = [PROFILE_CAPTURE_FILE_PATTERN, CPU_PROFILE_FILE_PATTERN, TRACE_FILE_PATTERN];

/** Of a folder's file names, the shell's files past the newest `keep` of their kind (names sort by the time they were saved). */
export function capturesToPrune(names: readonly string[], keep: number = CAPTURES_KEPT): string[] {
  return KEPT_KINDS.flatMap((kind) => {
    const files = names.filter((n) => kind.test(n)).sort();
    return files.slice(0, Math.max(0, files.length - keep));
  });
}

/** Deletes the captures past the newest {@link CAPTURES_KEPT} in `dir`; the names deleted. Other files are left. */
export function pruneCaptures(dir: string): string[] {
  const gone = capturesToPrune(readdirSync(dir));
  for (const n of gone) unlinkSync(join(dir, n));
  return gone;
}

/** The part of Electron's download item the handler uses. */
export interface CaptureDownload {
  getURL(): string;
  getFilename(): string;
  setSavePath(path: string): void;
  once(event: 'done', listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown;
}

/** The part of Electron's session the handler uses. */
export interface CaptureSession {
  on(event: 'will-download', listener: (event: unknown, item: CaptureDownload) => void): unknown;
}

/**
 * Installs the capture download handler on `session` when the shell was started with the flag (`captureSeconds` not
 * null); without it nothing is installed and downloads are as before. True when installed.
 */
export function installCaptureSaves(session: CaptureSession, captureSeconds: number | null, userData: string, log: (line: string) => void, onCapture?: (fileName: string) => void): boolean {
  if (captureSeconds === null) return false;
  const dir = join(userData, CAPTURES_DIR);
  session.on('will-download', (_event, item) => {
    const path = captureSavePath(item.getURL(), item.getFilename(), userData);
    if (path === null) return;
    mkdirSync(dir, { recursive: true });
    item.setSavePath(path);
    // The page has just written the capture: what follows a capture (the CPU profile's turn) falls in that interval.
    onCapture?.(item.getFilename());
    item.once('done', (_e, state) => {
      if (state !== 'completed') return;
      log(`capture saved: ${path}`);
      for (const n of pruneCaptures(dir)) log(`capture deleted (keeping ${CAPTURES_KEPT}): ${n}`);
    });
  });
  log(`captures every ${captureSeconds} s into ${dir}`);
  return true;
}
