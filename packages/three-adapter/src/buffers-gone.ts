/**
 * Which of three's buffers were let go, told by the buffers themselves.
 *
 * three counts how many it destroyed, so that a draw looks for its own only where the count is another one. While a level
 * comes and goes round a player that is in most frames, and every kept draw then looked for each of its buffers and took up
 * anew what it holds of them. So a buffer that goes is marked with its turn: a draw of whose buffers none was
 * marked since it last looked has nothing to look for.
 */

/** On a buffer: its turn among all that were let go, when it was last. */
const GONE_AT = Symbol('gone at');
type Marked = object & { [GONE_AT]?: number };

let gone = 0;
const told = new WeakSet<object>();

/** Have `attributes`, three's record of the buffers it holds, mark what it lets go of. */
export function marksGone(attributes: object): void {
  if (told.has(attributes)) return;
  told.add(attributes);
  const of = attributes as { delete(buffer: object): unknown };
  const { delete: letGo } = of;
  of.delete = function letGoMarked(buffer) {
    const held = letGo.call(this, buffer);
    if (held !== null) (buffer as Marked)[GONE_AT] = gone += 1;
    return held;
  };
}

/** How many buffers were let go so far. */
export const goneSoFar = (): number => gone;

/** Whether `buffer` was let go after the first `since` were. */
export const goneSince = (buffer: object, since: number): boolean => ((buffer as Marked)[GONE_AT] ?? 0) > since;
