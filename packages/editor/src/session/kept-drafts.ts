/**
 * Edits that are not published yet, kept in this browser until they are: a
 * reload, a closed tab or a page that went down brings them back. One entry
 * per item, so two browser tabs editing different items do not write over
 * each other. Never part of the project.
 *
 * Pure: the storage is passed in.
 */

/** An edit is written at most this long after it was made (ms). */
export const KEEP_DRAFT_AFTER_MS = 400;

export interface DraftForm<D> {
  /** Whether it differs from what is published: only then is there something to keep. */
  edited(draft: D): boolean;
  /** A kept draft as it is read back (null: not one, it is dropped). */
  read(raw: unknown): D | null;
}

export class KeptDrafts<D> {
  private readonly drafts = new Map<string, D>();
  /** Edited since it was written (still here after a write: this browser refused it). */
  private readonly unwritten = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null,
    /** Before an item's id in the storage's keys. */
    private readonly prefix: string,
    private readonly form: DraftForm<D>,
    /** An item became edited, or is no longer. */
    private readonly changed: () => void,
  ) {
    this.readAll();
  }

  get(id: string): D | undefined {
    return this.drafts.get(id);
  }

  set(id: string, draft: D): void {
    const was = this.edited(id);
    this.drafts.set(id, draft);
    const is = this.edited(id);
    if (is) {
      this.unwritten.add(id);
      this.timer ??= setTimeout(() => this.keepNow(), KEEP_DRAFT_AFTER_MS);
    } else {
      this.unwritten.delete(id);
      if (was) this.forget(id);
    }
    if (was !== is) this.changed();
  }

  edited(id: string): boolean {
    const draft = this.drafts.get(id);
    return draft !== undefined && this.form.edited(draft);
  }

  /** The items with edits, in the order they were first opened. */
  editedIds(): string[] {
    return [...this.drafts.keys()].filter((id) => this.edited(id));
  }

  /** Writes what waits. False: this browser could not store some of it, so leaving the page loses it. */
  keepNow(): boolean {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const id of [...this.unwritten]) {
      try {
        if (this.storage === null) break;
        this.storage.setItem(this.prefix + id, JSON.stringify(this.drafts.get(id)));
        this.unwritten.delete(id);
      } catch {
        // The storage is full or blocked: it stays unwritten, and the page asks before it is left.
      }
    }
    return this.unwritten.size === 0;
  }

  private forget(id: string): void {
    try {
      this.storage?.removeItem(this.prefix + id);
    } catch {
      // Blocked: nothing was kept there either.
    }
  }

  private readAll(): void {
    try {
      for (let i = 0; i < (this.storage?.length ?? 0); i++) {
        const key = this.storage?.key(i) ?? '';
        if (!key.startsWith(this.prefix)) continue;
        const draft = this.readOne(key);
        if (draft !== null) this.drafts.set(key.slice(this.prefix.length), draft);
      }
    } catch {
      // Blocked: every item opens as it is published.
    }
  }

  private readOne(key: string): D | null {
    try {
      return this.form.read(JSON.parse(this.storage?.getItem(key) ?? 'null'));
    } catch {
      // Damaged text: the item opens as it is published.
      return null;
    }
  }
}
