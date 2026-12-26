/**
 * Held bytes put in the places of game-folder files, all of them or none:
 * what another program made anew (a model, its receipt, a file that is new
 * with it) goes in together, and comes out together when it is taken back.
 *
 * Every file says what it holds now and what it is to hold. One that holds
 * something else is somebody's work since, and nothing is touched then. What
 * a file held is itself held, so the same list turned round
 * (`takenBack`) puts everything back.
 */
import type { CommandError } from '@thirdlight/commands';

import { checkGamePath, gamePathTaken, holdBytes, holdGameFile, isHeld, putHeld, readGameFile, removeEmptyFolder } from './asset-files';
import { committedDigest, resolveProjectFile, type ContentConfig, type ContentContext } from './content-store';
import { pathRejected } from './errors';
import type { WriteOps } from './write';

export interface PlacedFile {
  readonly path: string;
  /** The digest of what is there now (null: nothing is). */
  readonly had: string | null;
  /** The digest of what is to be there (null: nothing). */
  readonly want: string | null;
}

/** The list that undoes `files`. */
export const takenBack = (files: readonly PlacedFile[]): PlacedFile[] => files.map(({ path, had, want }) => ({ path, had: want, want: had }));

export function placeFiles(core: { ops: WriteOps; content: ContentConfig }, ctx: ContentContext, files: readonly PlacedFile[]): { ok: true } | { ok: false; error: CommandError } {
  const holds = (path: string): string | null => {
    const r = resolveProjectFile(ctx, path);
    return r.ok ? committedDigest(ctx, r.real) : null;
  };
  // One that holds what it is to hold already is done (another program brought the same).
  const todo = files.filter((f) => holds(f.path) !== f.want || (f.want === null && gamePathTaken(ctx, f.path)));
  for (const { path, had, want } of todo) {
    const target = checkGamePath(ctx, path);
    if (!target.ok) return target;
    if (holds(path) !== had || (had === null && gamePathTaken(ctx, path))) return { ok: false, error: pathRejected(path, had === null ? `something else is at ${path}` : `${path} was changed since it was looked at`) };
    if (want !== null && !isHeld(ctx, want)) return { ok: false, error: pathRejected(path, `what is to go to ${path} is no longer held`) };
  }
  /** Where bytes went that were held once: a second file with the same ones is a copy of that. */
  const went = new Map<string, string>();
  const put = (path: string, want: string | null): string | null => {
    if (want === null) {
      const out = holdGameFile(core, ctx, path);
      return out.ok ? null : out.error.message;
    }
    const there = readGameFile(ctx, path);
    const kept = there === null ? null : holdBytes(core, ctx, there);
    if (kept?.ok === false) return kept.error.message;
    const why = putHeld(core, ctx, path, want, went.get(want) ?? null);
    if (why === null) went.set(want, path);
    return why;
  };
  for (const [i, f] of todo.entries()) {
    const why = put(f.path, f.want);
    if (why === null) continue;
    went.clear();
    for (const done of todo.slice(0, i).reverse()) put(done.path, done.had);
    return { ok: false, error: pathRejected(f.path, `${f.path} could not be written: ${why}`) };
  }
  // A folder that was only there for what is gone goes with it.
  const left = todo.filter((f) => f.want === null && f.path.includes('/')).map((f) => f.path.slice(0, f.path.lastIndexOf('/')));
  for (const folder of [...new Set(left)].sort((a, b) => b.length - a.length)) removeEmptyFolder(ctx, folder);
  return { ok: true };
}
