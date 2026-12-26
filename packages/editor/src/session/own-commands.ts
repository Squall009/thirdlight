/**
 * This editor's own commands, in the order the user made them.
 *
 * Learning the result of its own command only from the WS
 * `mutation.applied` event is not enough: when the page's main thread is busy
 * (a heavy Scene-view frame, a large redraw), the browser runs input events
 * before network tasks, so a second edit made right after the first (Enter in
 * one field, then the next field) would be sent while the first one's result
 * had not been applied yet: a stale `expectedRevision` (refused with
 * `revision_conflict`) and args built from the stale state (a whole-document
 * setter would also undo the first edit). Three parts prevent that:
 *
 * - own commands are sent one at a time, in the order they were made
 *   (`enqueue`), and the HTTP ack's change is applied before the next one is
 *   sent (the WS event for it is then a duplicate, deduped by requestId);
 * - a command whose view was behind only by this editor's own acked commands
 *   is sent against the current revision (`rebase`) before it goes; one
 *   refused because anyone else (MCP, another tool) edited in between is
 *   sent once more after the change feed brought that edit (the client's
 *   `command`), unless its args are a whole document built from the older
 *   view;
 * - a whole-document edit is re-applied onto the current document
 *   (`mergeDocumentEdit`): only the parts the edit changed are written.
 *
 * Pure: no I/O.
 */
import { VOXEL_WORLD_OPS } from '@thirdlight/protocol';

/**
 * Ops whose args carry a whole document (the shell, one material, …) rather
 * than a patch. Sent against a newer revision with args built from an older
 * view they would silently undo the edits in between, so they are rebased
 * only when their args are built at send time. `setSettings` is not one: it
 * carries only the keys it sets and the backend merges them, so a second
 * setting changed before the first one's answer reached the page goes on top
 * of it instead of being refused.
 */
/**
 * Ops whose revision is a voxel world's, not the project's (a stroke `editVoxels`, a large plant's override): sent
 * without the project's revision (they apply to their world as the world stands), never rebased or sent again, and
 * their answer, which carries the world's revision, is never applied to the projection.
 */
export const WORLD_REVISION_OPS: ReadonlySet<string> = new Set(VOXEL_WORLD_OPS);

export const WHOLE_DOCUMENT_OPS: ReadonlySet<string> = new Set([
  'setTags',
  'setAssetOptions',
  'setMaterial',
  'setEnvironment',
  'setScenePlane',
  'setLighting',
  'setAnimator',
  'setInput',
  'setCollisionLayers',
  'setLightLayers',
  'setNetEndpoints',
  // Game modes and behavior groups (whole lists).
  'setModes',
  'setBehaviorGroups',
  // The event → cue table (whole list).
  'setEventCues',
  // The game shell (the whole block).
  'setShell',
  // The players the game is for (the whole block).
  'setPlayers',
  // How the game is played online (the whole block).
  'setOnline',
  'setSaveSchema',
  'setStartScenes',
  'setGraph',
  'setEffect',
  'setKit',
  'setMaterialProfile',
  // Project UI documents and themes.
  'setUiDocument',
  'setUiTheme',
  // Dialogue (a conversation's name, a speaker, the settings).
  'setDialogue',
  'setSpeaker',
  'setDialogueSettings',
  // timelines.
  'setTimeline',
]);

/** How many of our own revisions are remembered for `rebase` (a burst of edits is far smaller). */
const OWN_REVISIONS_KEPT = 256;

export class OwnCommands {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly own = new Set<number>();
  private readonly order: number[] = [];

  /** Run `send` once every earlier own command has finished (resolved or failed). */
  enqueue<T>(send: () => Promise<T>): Promise<T> {
    const run = this.tail.then(send, send);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** A revision this editor's own command produced (acked by the backend). */
  recordOwnRevision(revision: number): void {
    if (this.own.has(revision)) return;
    this.own.add(revision);
    this.order.push(revision);
    while (this.order.length > OWN_REVISIONS_KEPT) this.own.delete(this.order.shift()!);
  }

  /**
   * The revision to send: `current` when every revision after `expected` up
   * to `current` was made by this editor (the view was behind only by its own
   * edits), otherwise `expected` unchanged (the backend decides).
   */
  rebase(expected: number, current: number): number {
    if (current <= expected || current - expected > OWN_REVISIONS_KEPT) return expected;
    for (let r = expected + 1; r <= current; r++) if (!this.own.has(r)) return expected;
    return current;
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A whole-document edit made on `base`, re-applied onto `current` (the
 * document as it is now): the top-level parts where `next` differs from
 * `base` are taken from `next`, every other part keeps `current`'s value. With
 * `current` equal to `base` the result is `next`. `null` (no document) on any
 * side leaves the edit as it is.
 */
export function mergeDocumentEdit<T extends object>(base: T | null, next: T | null, current: T | null): T | null {
  if (next === null || base === null || current === null || same(base, current)) return next;
  const b = base as Record<string, unknown>;
  const n = next as Record<string, unknown>;
  const out: Record<string, unknown> = { ...(current as Record<string, unknown>) };
  for (const k of new Set([...Object.keys(b), ...Object.keys(n)])) {
    if (same(b[k], n[k])) continue;
    if (n[k] === undefined) delete out[k];
    else out[k] = n[k];
  }
  return out as T;
}

/**
 * A whole-list edit made on `base`, re-applied onto
 * `current` (the list as it is now) — row by row with `mergeDocumentEdit`
 * when the edit kept the number of rows and the list still has that many
 * (an edit of one row's field keeps the others' newer values); an edit that
 * adds or removes rows is sent as made. `null` on any side leaves the edit as
 * it is.
 */
export function mergeListEdit<T extends object>(base: readonly T[] | null, next: readonly T[], current: readonly T[] | null): T[] {
  if (base === null || current === null || base.length !== next.length || current.length !== base.length) return [...next];
  return next.map((row, i) => mergeDocumentEdit(base[i] ?? null, row, current[i] ?? null) ?? row);
}

/**
 * How long a command refused for an edit the change feed has not brought yet
 * waits for the feed before the state is read again instead. The feed brings
 * an edit within a frame or two; this bounds a stalled socket.
 */
export const CHANGE_FEED_CATCH_UP_MS = 3000;

/** How often that wait looks at the projection's revision. */
export const CHANGE_FEED_POLL_MS = 16;
