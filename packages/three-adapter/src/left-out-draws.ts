/**
 * What a kept picture was drawn without.
 *
 * A live frame has a render pipeline it lacks made on the driver's own threads, and three leaves the draws that need
 * it out of the pass until it is there (`drawWithAsyncPipelines`, node-builds.ts). A picture drawn anew each frame
 * shows them a few frames late. One that is kept (the sun's static map, a lamp's tiles in the shadow atlas) would go on
 * without them: its pass notes here what it left out, and its holder draws it again once all of that can be drawn.
 * One draw of a live frame notes it as well where something else can be drawn in its place (`first-draws.ts`).
 */

/** What a backend keeps of a render pipeline: the GPU's own once it is made, or that the device refused it. */
export interface PipelineRecord {
  readonly pipeline?: unknown;
  readonly error?: boolean;
}

export class LeftOutDraws {
  private readonly waiting = new Set<PipelineRecord>();

  /** A draw of the picture was left out for want of `p`. One the device refused is not waited for: no drawing shows it. */
  note(p: PipelineRecord): void {
    if (p.error !== true) this.waiting.add(p);
  }

  /** Whether the picture lacks anything. */
  any(): boolean {
    return this.waiting.size > 0;
  }

  /** Whether the picture drawn now would hold what it lacks (it lacks nothing: false). */
  ready(): boolean {
    if (this.waiting.size === 0) return false;
    for (const p of this.waiting) if (p.error !== true && (p.pipeline === undefined || p.pipeline === null)) return false;
    return true;
  }

  /** The picture is drawn anew: it lacks what this drawing leaves out alone. */
  clear(): void {
    this.waiting.clear();
  }

  /** The picture `other` notes for became part of this one. */
  take(other: LeftOutDraws): void {
    for (const p of other.waiting) this.waiting.add(p);
    other.clear();
  }
}

/** What each renderer draws now that has to hear of it. */
const drawing = new WeakMap<object, LeftOutDraws>();

/** Run `pass`, which draws a kept picture (or one draw) with `renderer`: what it leaves out is noted in `into`. */
export function notingLeftOut<T>(renderer: object, into: LeftOutDraws, pass: () => T): T {
  const outer = drawing.get(renderer);
  drawing.set(renderer, into);
  try {
    return pass();
  } finally {
    if (outer === undefined) drawing.delete(renderer);
    else drawing.set(renderer, outer);
  }
}

/** `renderer` left a draw out for want of the pipeline `p` (nothing to note while nobody has to hear of it). */
export function noteLeftOut(renderer: object, p: PipelineRecord): void {
  drawing.get(renderer)?.note(p);
}
