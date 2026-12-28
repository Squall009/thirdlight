/**
 * The effect player's starts within a build budget a frame: a play not taken from the pool builds its executor,
 * its draw objects and their programs (and on WebGPU a new batch of passes when its effect's batches are full).
 * Many effects started in one step (a village set alight at a cue) would build all of that in one frame; past the
 * budget a start waits for the next frames, in the order asked. A budget of work a frame, never a cap: every start
 * is played. Before the first picture nobody sees a frame, and that picture has what plays then: nothing waits.
 */

/** New plays built a frame. */
export const EFFECT_PLAY_BUILDS_PER_FRAME = 4;

/** A start waiting for the budget: what it plays, who asked, and what it does with its play once it starts. */
export interface WaitingStart<P, Params> {
  readonly effectId: string;
  readonly params: Params;
  readonly entityId: string | null;
  readonly handle: number;
  readonly component: boolean;
  begin(play: P): void;
}

export class EffectStartBudget<P, Params> {
  private readonly waiting: WaitingStart<P, Params>[] = [];
  /** Plays built since the last frame's update ended (a frame's requests arrive before its update). */
  private built = 0;
  /** No frame is seen: every start at once. */
  unseen = false;

  /** A play was built (not taken from the pool). */
  counted(): void {
    this.built += 1;
  }

  /** Whether a start must wait: the budget is spent and `pooled` (a finished play of it waits in the pool) is false. */
  spent(pooled: boolean): boolean {
    return !this.unseen && this.built >= EFFECT_PLAY_BUILDS_PER_FRAME && !pooled;
  }

  /** Start now (`start` gives its play, or null when refused), or queue behind the starts already waiting. */
  startOrWait(w: WaitingStart<P, Params>, pooled: boolean, start: () => P | null): void {
    if (this.waiting.length > 0 || this.spent(pooled)) {
      this.waiting.push(w);
      return;
    }
    const p = start();
    if (p !== null) w.begin(p);
  }

  /** At a frame's update: the queued starts, in order, while the budget lasts (`pooled` and `start` as above). */
  startWaiting(pooled: (w: WaitingStart<P, Params>) => boolean, start: (w: WaitingStart<P, Params>) => P | null): void {
    while (this.waiting.length > 0 && !this.spent(pooled(this.waiting[0]!))) {
      const w = this.waiting.shift()!;
      const p = start(w);
      if (p !== null) w.begin(p);
    }
  }

  /** The frame's update ended: the next frame's budget counts from here. */
  frameEnd(): void {
    this.built = 0;
  }

  /** Waiting starts that `match` names start with other parameters (`change` of their own): a play changed before it began. */
  retune(match: (w: WaitingStart<P, Params>) => boolean, change: (params: Params) => Params): void {
    for (let i = 0; i < this.waiting.length; i++) {
      const w = this.waiting[i]!;
      if (match(w)) this.waiting[i] = { ...w, params: change(w.params) };
    }
  }

  /** Waiting starts that `gone` names are dropped (stopped, their entity gone). */
  drop(gone: (w: WaitingStart<P, Params>) => boolean): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) if (gone(this.waiting[i]!)) this.waiting.splice(i, 1);
  }

  get count(): number {
    return this.waiting.length;
  }

  clear(): void {
    this.waiting.length = 0;
  }
}
