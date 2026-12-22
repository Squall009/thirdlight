/**
 * The parts a running game wrote on its characters, worn on the page.
 *
 * Which part each slot wears is simulation state (the runtime's written
 * slots over each object's authored `parts` component); the page reads the
 * written slots every frame and, when they moved (their revision), hands each
 * changed object its whole slot map — authored, then written — to the models
 * realization, which loads a new part on first use and keeps the old one
 * drawn until it is ready (character-parts.ts). An object whose writes went
 * (a new run, a load) wears its authored slots again.
 *
 * A part the realization could not wear (bones its rig lacks, binds that do
 * not fit, made for another rig) is reported once to the host's problem
 * channel (the play's problems) beside the realization's `failures()`.
 *
 * No three.js here: bookkeeping over the realization's two calls.
 */
import type { PartSlot } from '@thirdlight/project-model';

/** The runtime's written slots (`WrittenVisuals.parts`). */
export interface PartWritesLike {
  readonly revision: number;
  readonly slots: ReadonlyMap<string, Readonly<Record<string, PartSlot>>>;
}

export interface PartWritesTarget {
  setParts(entityId: string, slots: Readonly<Record<string, PartSlot>> | null): void;
  /** How many part files failed so far (asked every frame: a count, never a walk of the characters). */
  partFailures(): number;
  failures(): ReadonlyMap<string, { readonly code: string; readonly message: string }>;
}

/** An entity document as a scene hands it to the adapter. */
interface PartsDocLike {
  readonly id: string;
  readonly components: object;
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether `after` differs from `before` only in the parts it wears (an edit
 * of a slot in the editor, its undo): the rig, every other component, its
 * parent, tags and flags the same (a transform is followed apart from the
 * document). Such a change is worn in place: the rig, its pose and its
 * animator stay, and only the changed part comes or goes.
 */
export function partsOnlyChange(before: PartsDocLike | undefined, after: PartsDocLike | undefined): boolean {
  if (before === undefined || after === undefined || before.id !== after.id) return false;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (k !== 'components' && !sameValue((before as unknown as Record<string, unknown>)[k], (after as unknown as Record<string, unknown>)[k])) return false;
  }
  const a = before.components as Readonly<Record<string, unknown>>;
  const b = after.components as Readonly<Record<string, unknown>>;
  if (a['model'] === undefined) return false;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k !== 'parts' && k !== 'transform' && !sameValue(a[k], b[k])) return false;
  }
  return !sameValue(a['parts'], b['parts']);
}

/** Codes of the parts' own failures (a model's load failures are reported where models are). */
const PART_FAILURE = /^part_/;

export class PartWritesSync {
  private seen: PartWritesLike | null = null;
  private seenRevision = -1;
  /** What each object was last given, by the written record it came from. */
  private readonly applied = new Map<string, Readonly<Record<string, PartSlot>>>();
  /** Written objects not on the page yet: given their slots once they come. */
  private readonly pending = new Set<string>();
  private readonly reported = new Set<string>();
  private failedSeen = 0;

  constructor(private readonly onProblem: ((code: string, message: string) => void) | null) {}

  /**
   * One frame: the written slots (undefined: the runtime writes none), the
   * objects' authored components (undefined: the object is not on the page).
   */
  update(writes: PartWritesLike | undefined, components: (entityId: string) => unknown, target: PartWritesTarget): void {
    if (writes !== undefined && (writes !== this.seen || writes.revision !== this.seenRevision)) {
      this.seen = writes;
      this.seenRevision = writes.revision;
      for (const id of new Set([...writes.slots.keys(), ...this.applied.keys()])) {
        const written = writes.slots.get(id);
        if (written !== undefined && this.applied.get(id) === written) continue;
        if (written === undefined) this.applied.delete(id);
        else this.applied.set(id, written);
        this.pending.add(id);
      }
    }
    for (const id of this.pending) {
      const c = components(id) as { parts?: { slots?: Readonly<Record<string, PartSlot>> } } | undefined;
      const written = this.seen?.slots.get(id);
      // An object not on the page yet takes its written slots when it comes (an object gone with its writes: nothing).
      if (c === undefined) {
        if (written === undefined) this.pending.delete(id);
        continue;
      }
      this.pending.delete(id);
      const authored = c.parts?.slots;
      target.setParts(id, written === undefined ? (authored ?? null) : { ...(authored ?? {}), ...written });
    }
    this.report(target);
  }

  /** New part failures go to the problems once each. */
  private report(target: PartWritesTarget): void {
    if (this.onProblem === null) return;
    const failed = target.partFailures();
    if (failed === this.failedSeen) return;
    this.failedSeen = failed;
    for (const [assetId, f] of target.failures()) {
      if (!PART_FAILURE.test(f.code) || this.reported.has(assetId)) continue;
      this.reported.add(assetId);
      this.onProblem(f.code, f.message);
    }
  }
}
