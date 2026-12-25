/**
 * The rectangle of a box being dragged over the Scene view: an element laid
 * over the canvas (a drag redraws no frame).
 *
 * Browser-only (DOM).
 */

/** A point on the page (CSS pixels, as pointer events give them). */
export interface ClientPoint {
  readonly x: number;
  readonly y: number;
}

/** A rectangle on the page. */
export interface ClientBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The rectangle between two corners, whichever way it was dragged. */
export function boxBetween(a: ClientPoint, b: ClientPoint): ClientBox {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) };
}

export class ScreenBox {
  private el: HTMLElement | null = null;

  /** Draw the box over `canvas`. */
  draw(canvas: HTMLElement, box: ClientBox): void {
    const host = canvas.parentElement;
    if (host === null) return;
    if (this.el === null) {
      this.el = document.createElement('div');
      this.el.className = 'tl-screen-box';
      this.el.setAttribute('aria-hidden', 'true');
      host.appendChild(this.el);
    }
    const at = host.getBoundingClientRect();
    Object.assign(this.el.style, { left: `${box.left - at.left}px`, top: `${box.top - at.top}px`, width: `${box.right - box.left}px`, height: `${box.bottom - box.top}px` });
  }

  clear(): void {
    this.el?.remove();
    this.el = null;
  }
}
