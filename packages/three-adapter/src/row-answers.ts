/**
 * What the culler reads back of its table's arguments (`occlusion-instances.ts`): the copies each row drew, and which
 * views saw each draw tested whole. The answer comes frames later, when other rows are listed; what it needs to know
 * of those it was asked for is noted as it is asked, in lists kept from one read to the next (there is one at a time).
 */
import { ARGS_PASS, ARGS_STRIDE } from './occlusion-dispatches';

/** What a row asked for is ({@link RowAnswers.ask}; bits). */
export const ASKED_FIRST = 1;
export const ASKED_WHOLE = 2;
export const ASKED_TERRAIN = 4;
export const ASKED_COPIES = 8;
/** The row of a copy set whose list the others of its level draw too: its copies are counted once. */
export const ASKED_OWNER = 16;
export const ASKED_COVER = 32;
/** What its second pass draws is counted as late. */
export const ASKED_LATE = 64;

/** A draw tested whole: told which views (bits) saw it, of those that were asked. */
export interface AnswersWhole {
  answer(seen: number, asked: number): void;
}

/** The last read-back, summed (what each is: `InstanceOcclusionDiagnostics`). */
export interface RowTally {
  readonly tested: number;
  readonly drawn1: number;
  readonly drawn2: number;
  readonly pass1Left: number;
  readonly whole: { readonly tested: number; readonly second: number; readonly culled: number };
  readonly terrain: { readonly tested: number; readonly culled: number };
  readonly copies: { readonly drawn: number; readonly coverDrawn: number };
}

export class RowAnswers {
  private readonly places: number[] = [];
  private readonly kinds: number[] = [];
  private readonly copies: number[] = [];
  private readonly wholes: (AnswersWhole | null)[] = [];
  /** Copies the second pass drew late, at the last {@link tally}. */
  late = 0;

  /** Another read: nothing is asked for yet. */
  begin(): void {
    this.places.length = this.kinds.length = this.copies.length = this.wholes.length = 0;
  }

  /** The row at `place`, of which `copies` are tested (`whole`: the draw it is, tested whole). */
  ask(place: number, kind: number, copies: number, whole: AnswersWhole | null): void {
    this.places.push(place);
    this.kinds.push(kind);
    this.copies.push(copies);
    this.wholes.push(whole);
  }

  get length(): number {
    return this.places.length;
  }

  /** The arguments read back, by place: `asked` are the views tested then, `view` the one whose picture is counted. */
  tally(args: Uint32Array, asked: number, view: number): RowTally {
    const { places, kinds, copies, wholes } = this;
    let tested = 0;
    let drawn1 = 0;
    let drawn2 = 0;
    let pass1Left = 0;
    const whole = { tested: 0, second: 0, culled: 0 };
    const terrain = { tested: 0, culled: 0 };
    const drawn = { drawn: 0, coverDrawn: 0 };
    this.late = 0;
    for (let i = 0; i < places.length; i += 1) {
      const at = places[i]! * ARGS_STRIDE;
      const kind = kinds[i]!;
      const first = (kind & ASKED_FIRST) !== 0;
      if ((kind & ASKED_WHOLE) !== 0) {
        const seen = args[at + 1]!;
        whole.tested += 1;
        if (!first) {
          whole.second += 1;
          if ((seen & view) === 0) whole.culled += 1;
        }
        wholes[i]!.answer(seen, asked);
        continue;
      }
      const n1 = first ? args[at + 1]! : 0;
      const n2 = args[at + ARGS_PASS + 1]!;
      if ((kind & ASKED_LATE) !== 0) this.late += n2;
      // (What the view drew of a copy set's list after the pyramid: its tests count in the copies' own report.)
      if ((kind & ASKED_OWNER) !== 0) drawn[(kind & ASKED_COVER) !== 0 ? 'coverDrawn' : 'drawn'] += n1 + n2;
      if ((kind & ASKED_COPIES) !== 0) continue;
      const n = copies[i]!;
      tested += n;
      drawn1 += n1;
      drawn2 += n2;
      if (first) pass1Left += n - n1;
      if ((kind & ASKED_TERRAIN) !== 0) {
        terrain.tested += n;
        terrain.culled += Math.max(0, n - n1 - n2);
      }
    }
    this.begin();
    return { tested, drawn1, drawn2, pass1Left, whole, terrain, copies: drawn };
  }
}
