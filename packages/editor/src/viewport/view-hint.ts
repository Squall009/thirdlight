/**
 * A line of text over the Scene view's lower edge while something goes on
 * there (what a flight's keys do): an element laid over the canvas, so it
 * shows wherever the canvas is lent to and redraws no frame.
 *
 * Browser-only (DOM).
 */
export class ViewHint {
  private el: HTMLElement | null = null;

  constructor(private readonly canvas: () => HTMLElement) {}

  /** Show a text (null: nothing). */
  say(text: string | null): void {
    const host = this.canvas().parentElement;
    if (text === null || host === null) {
      this.el?.remove();
      this.el = null;
      return;
    }
    if (this.el === null) {
      this.el = document.createElement('div');
      this.el.className = 'tl-view-hint';
      this.el.setAttribute('role', 'status');
      host.appendChild(this.el);
    }
    this.el.textContent = text;
  }
}
