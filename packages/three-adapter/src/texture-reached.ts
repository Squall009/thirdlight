/**
 * The levels a game's textures were asked for, from one start of its page to the next: what a player came to before is
 * read ahead of the need (`texture-streaming.ts`), so a landing or a new district does not wait for its textures.
 */

/** Where they are kept between starts. */
export interface ReachedLevels {
  /** By texture id: the largest level it was asked for. */
  read(): Promise<ReadonlyMap<string, number>>;
  /** The same with what this page asked for. */
  keep(levels: ReadonlyMap<string, number>): void;
}

/** How often they are handed on to be kept, where they changed (ms). */
const KEEP_MS = 5000;

export class TextureReached {
  private readonly levels = new Map<string, number>();
  private keptAt: number;
  private changed = false;
  /** Whether what was kept is there (or there is nothing to come). */
  known: boolean;

  /** `store` absent: nothing is remembered. `came`: what was kept is there. */
  constructor(private readonly store: ReachedLevels | undefined, private readonly now: () => number, came: () => void) {
    this.keptAt = now();
    this.known = store === undefined;
    store?.read().then((had) => {
      for (const [id, level] of had) this.levels.set(id, Math.min(level, this.of(id)));
      this.known = true;
      came();
    }, () => void (this.known = true));
  }

  /** The largest level a texture was asked for (∞: none is known). */
  of(id: string): number {
    return this.levels.get(id) ?? Infinity;
  }

  /** What the scene asks for now. */
  asked(streams: Iterable<{ readonly id: string; readonly wanted: number; readonly tail: number; readonly closed: boolean }>): void {
    if (this.store === undefined) return;
    for (const s of streams) {
      if (s.closed || s.wanted >= Math.min(s.tail, this.of(s.id))) continue;
      this.levels.set(s.id, s.wanted);
      this.changed = true;
    }
    if (!this.changed || this.now() - this.keptAt < KEEP_MS) return;
    this.keptAt = this.now();
    this.changed = false;
    this.store.keep(this.levels);
  }
}
