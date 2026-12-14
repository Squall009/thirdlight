/**
 * The engine text field holding the page's focus. While a field types, the game hears no keys (the input owner listens
 * on the game surface); when the field lets the focus go to nothing (Enter, Escape, a script moving the UI focus, the
 * field removed or hidden) the keyboard goes back to the game surface, so a keyboard player need not click the game
 * again. Focus the player moved to another element of the page stays there.
 */

/** A field's element (real inputs have `blur`). */
export interface FieldNode {
  blur?(): void;
}

/** Where the page's focus is (a real document has both; a headless page has neither and is not checked each frame). */
export interface FocusPage {
  readonly activeElement?: unknown;
  readonly body?: unknown;
}

export class FieldFocus {
  private field: { readonly el: FieldNode; readonly live: () => boolean } | null = null;

  constructor(
    private readonly page: FocusPage,
    private readonly focusGame: (() => void) | undefined,
  ) {}

  /** A field took the page's focus; `live`: it is still shown. */
  focused(el: FieldNode, live: () => boolean): void {
    this.field = { el, live };
  }

  /** A field's blur; `to` is where the focus goes (the event's `relatedTarget`; null: nowhere). */
  blurred(el: FieldNode, to: unknown): void {
    if (this.field?.el !== el) return;
    this.field = null;
    if (this.nowhere(to)) this.focusGame?.();
  }

  /** The player is typing in `el`: the page's focus is on it (a page without one: the field that took it last and kept it). */
  editing(el: unknown): boolean {
    return 'activeElement' in this.page ? this.page.activeElement === el : this.field?.el === el;
  }

  /** The UI focus moved to `el`: a field that is not it lets the page's focus go. */
  moved(el: unknown): void {
    if (this.field !== null && this.field.el !== el) this.release();
  }

  /** The field holding the page's focus (null: none). */
  get current(): FieldNode | null {
    return this.field?.el ?? null;
  }

  /** Each frame: a field removed without a blur, or hidden while focused, gives the keys back too. */
  frame(): void {
    const f = this.field;
    if (f === null || !('activeElement' in this.page)) return;
    const active = this.page.activeElement;
    if (active !== f.el) {
      // Removed from the page: browsers move the focus to the body without a blur.
      this.field = null;
      if (this.nowhere(active)) this.focusGame?.();
    } else if (!f.live()) this.release();
  }

  private release(): void {
    const f = this.field;
    if (f === null) return;
    f.el.blur?.();
    // A page whose blur raised no event: the field is let go all the same.
    if (this.field === f) this.blurred(f.el, null);
  }

  private nowhere(el: unknown): boolean {
    return el === null || el === undefined || el === this.page.body;
  }
}
