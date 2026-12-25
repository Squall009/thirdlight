/**
 * What to ask again of a read over the network, and what to take for an answer.
 *
 * A line that dropped, a server that restarts and a proxy that finds no server behind it say nothing of the file: the
 * same read succeeds a moment later. A file that is not there, or a refusal in the server's own words, is an answer.
 * {@link reach} tells the two apart (the first throws an {@link UnreachableError}), {@link readAgain} asks again.
 *
 * The caller sends the request: nothing here reaches the network by itself.
 */

/** Answers that say "not now" (no server behind the proxy, one that starts or is asked too much) when no words come with them. */
const NOT_NOW: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Whether an HTTP status without the server's own words says nothing of the file (undefined: no answer came). */
export function noAnswer(status: number | undefined): boolean {
  return status === undefined || NOT_NOW.has(status);
}

/** A read that got no answer about its file: the same read may succeed later. */
export class UnreachableError extends Error {
  override readonly name = 'UnreachableError';
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What a refusal says in the server's own words (`{"error": {"message"}}`; null: none, as from a proxy or a plain file server). */
async function refusalWords(r: Response): Promise<string | null> {
  try {
    const body = (await r.json()) as { error?: { message?: unknown } } | null;
    return typeof body?.error?.message === 'string' ? body.error.message : null;
  } catch {
    return null;
  }
}

/**
 * Sends a request for `what` (named in what is thrown): its bytes and status where the server gave them (2xx, and 416:
 * a range past the file's end). Throws {@link UnreachableError} where asking again may help, an Error where it will not.
 */
export async function reach(what: string, send: () => Promise<Response>): Promise<{ readonly status: number; readonly bytes: ArrayBuffer }> {
  let r: Response;
  try {
    r = await send();
  } catch (e) {
    throw new UnreachableError(`no answer for ${what} (${messageOf(e)})`);
  }
  if (!r.ok && r.status !== 416) {
    const words = await refusalWords(r);
    if (words === null && noAnswer(r.status)) throw new UnreachableError(`no answer for ${what} (HTTP ${String(r.status)})`);
    throw new Error(words ?? `read failed for ${what} (HTTP ${String(r.status)})`);
  }
  try {
    return { status: r.status, bytes: await r.arrayBuffer() };
  } catch (e) {
    throw new UnreachableError(`the answer for ${what} broke off (${messageOf(e)})`);
  }
}

/** Waits between the tries of a game's own files (ms): half a minute in all. A short drop passes unseen; a longer one is told. */
export const READ_AGAIN_WAITS_MS: readonly number[] = [250, 500, 1000, 2000, 4000, 8000, 8000, 8000];

/** The wait (ms) of a reader that asks again for as long as it wants what it asked for (the ground round the player, the far view). */
export const UNREACHABLE_WAIT_MS = 2000;

/** `ms` before asking again, up to a quarter shorter or longer: the players of a server that comes back do not all ask at once. */
const about = (ms: number): number => ms * (0.75 + Math.random() / 2);

/** The wait (ms) before the next try of what has failed `failed` times in a row, for a caller that keeps its own timer and goes on trying. */
export function againInMs(failed: number): number {
  return about(READ_AGAIN_WAITS_MS[Math.min(Math.max(failed, 1), READ_AGAIN_WAITS_MS.length) - 1]!);
}

/**
 * `read`, and again while it throws {@link UnreachableError}: `waits` are the waits between the tries (its last error
 * is thrown when they are used up), or what each next wait is for (null: no more tries).
 */
export async function readAgain<T>(read: () => Promise<T>, waits: readonly number[] | (() => number | null) = READ_AGAIN_WAITS_MS): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (e) {
      const ms = e instanceof UnreachableError ? (typeof waits === 'function' ? waits() : (waits[i] ?? null)) : null;
      if (ms === null) throw e;
      await new Promise((ok) => setTimeout(ok, about(ms)));
    }
  }
}
