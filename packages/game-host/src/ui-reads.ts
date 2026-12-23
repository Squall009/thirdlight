/**
 * What the documents' widgets read of the view model: each widget knows the paths it and everything below it have
 * read, so an output that sets a few values visits only the widgets those values reach, not every widget of every
 * document (a HUD's clock ticking leaves the hidden inventory alone).
 *
 * A widget's reads only grow. A value that decides which other value is read is itself a read, so the widget is
 * visited when it changes and the new read is noted then.
 */

/** One path of the view model some widget reads. */
export interface UiRead {
  /** The round its value (or one above or below it) was last set in. */
  round: number;
}

/** What notes its reads: a widget's record, and those it is built in. */
export interface UiReader {
  reads?: Set<UiRead>;
  readonly parent?: UiReader;
}

export class UiReads {
  private readonly known = new Map<string, UiRead>();
  /** The reads each set path reaches (made anew when a path is first read). */
  private readonly reached = new Map<string, readonly UiRead[]>();
  private round = 1;
  private any = false;

  /** `reader` reads `path`: noted for it and for all it is built in. */
  note(path: string, reader: UiReader): void {
    let read = this.known.get(path);
    if (read === undefined) {
      // Never set since it is read: only a later change makes its readers stale.
      this.known.set(path, (read = { round: 0 }));
      this.reached.clear();
    }
    // Whoever has it noted it upwards already.
    for (let r: UiReader | undefined = reader; r !== undefined; r = r.parent) {
      if (r.reads === undefined) r.reads = new Set();
      else if (r.reads.has(read)) return;
      r.reads.add(read);
    }
  }

  /** The value at `path` was set or removed: the reads of it, of what holds it and of what it holds are stale. */
  set(path: string): void {
    let reads = this.reached.get(path);
    if (reads === undefined) {
      const out: UiRead[] = [];
      for (const [p, read] of this.known) if (p === path || p.startsWith(`${path}.`) || path.startsWith(`${p}.`)) out.push(read);
      this.reached.set(path, (reads = out));
    }
    for (const r of reads) r.round = this.round;
    if (reads.length > 0) this.any = true;
  }

  /** Some read is stale since the last {@link settled}. */
  get stale(): boolean {
    return this.any;
  }

  /** Whether `reader`, or something below it, reads a value set since the last {@link settled}. */
  touches(reader: UiReader): boolean {
    if (reader.reads !== undefined) for (const r of reader.reads) if (r.round === this.round) return true;
    return false;
  }

  /** Whether the value at `path` was set since the last {@link settled}. */
  isStale(path: string): boolean {
    return this.known.get(path)?.round === this.round;
  }

  /** Every reader is up to date. */
  settled(): void {
    this.round += 1;
    this.any = false;
  }
}
