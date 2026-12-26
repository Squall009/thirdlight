/**
 * A desktop build's `resources/app/app.json`: which game this is, written by the packager. The shell refuses a
 * file of another shell version rather than guessing at its fields.
 */
import { join } from 'node:path';

/** The `app.json` version this shell reads. */
export const SHELL_VERSION = 3;

export interface ShellConfig {
  /** The project id: the saves folder's name and the export's `localStorage` key. */
  readonly projectId: string;
  /** The program's and window's name. */
  readonly name: string;
  readonly revision: number;
  readonly buildId: string;
  /** The export's `debug_console`: F12 opens devtools and the shell logs to stdout. */
  readonly debug: boolean;
  /** The build ships three's Basis transcoder: the page's policy lets scripts build functions at run time. */
  readonly allowEval: boolean;
  /** The game is played online, and its servers listen at this port unless told otherwise (null: on one machine only). */
  readonly online: { readonly port: number } | null;
  readonly shellVersion: number;
}

const FIELDS = ['projectId', 'name', 'revision', 'buildId', 'debug', 'allowEval', 'online', 'shellVersion'];

/** Parse and check `app.json`. */
export function parseShellConfig(text: string): { ok: true; value: ShellConfig } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: 'app.json is not JSON' };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'app.json is not an object' };
  const o = raw as Record<string, unknown>;
  if (o['shellVersion'] !== SHELL_VERSION) return { ok: false, message: `app.json is shell version ${String(o['shellVersion'])}; this shell reads ${SHELL_VERSION}` };
  const unknown = Object.keys(o).filter((k) => !FIELDS.includes(k));
  if (unknown.length > 0) return { ok: false, message: `app.json has unknown field(s): ${unknown.join(', ')}` };
  const { projectId, name, revision, buildId, debug, allowEval, online } = o;
  if (typeof projectId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(projectId)) return { ok: false, message: 'app.json: projectId is not a project id' };
  if (typeof name !== 'string' || !/^[A-Za-z0-9 _-]{1,64}$/.test(name)) return { ok: false, message: 'app.json: name must be 1–64 of A–Z, a–z, 0–9, space, _ and -' };
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return { ok: false, message: 'app.json: revision is not a revision' };
  if (typeof buildId !== 'string' || buildId === '') return { ok: false, message: 'app.json: buildId is missing' };
  if (typeof debug !== 'boolean') return { ok: false, message: 'app.json: debug is not true or false' };
  if (typeof allowEval !== 'boolean') return { ok: false, message: 'app.json: allowEval is not true or false' };
  const port = online === null ? null : (online as { port?: unknown } | undefined)?.port;
  if (port !== null && (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65_535)) return { ok: false, message: 'app.json: online is null or { port }' };
  return { ok: true, value: { projectId, name, revision, buildId, debug, allowEval, online: port === null ? null : { port: port as number }, shellVersion: SHELL_VERSION } };
}

/**
 * The profile folder for a game: one per project id under the platform's app data folder (Windows `%APPDATA%`,
 * Linux `~/.config`), so every revision of a game opens the same saves and two games never share them.
 */
export function shellUserDataDir(appData: string, projectId: string): string {
  return join(appData, 'Thirdlight', projectId);
}
