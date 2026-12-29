/**
 * Whether the mouse itself moved, or something moved under it. A menu that opens beneath a resting pointer (or a list
 * that scrolls there) makes the browser say that the pointer entered a widget; a player with a controller did not
 * choose that widget, and the one the menu starts at keeps the focus until the mouse is really used.
 */
import type { HostDom } from './dom';

interface Listens {
  addEventListener?(type: string, handler: (e?: unknown) => void, capture?: boolean): void;
  removeEventListener?(type: string, handler: (e?: unknown) => void, capture?: boolean): void;
}

/** Where an event's pointer is (null: the event does not say). */
function placeOf(e: unknown): string | null {
  const { clientX, clientY } = (e ?? {}) as { clientX?: unknown; clientY?: unknown };
  return typeof clientX === 'number' && typeof clientY === 'number' ? `${clientX}|${clientY}` : null;
}

export class PointerTravel {
  /** Where the pointer was last (null: not seen yet). */
  private at: string | null = null;
  /** The move being handed out now took the pointer elsewhere. */
  moving = false;
  private readonly page: Listens;

  constructor(dom: HostDom) {
    this.page = dom as unknown as Listens;
    // Before the widgets hear of it: they ask what this found.
    this.page.addEventListener?.('pointermove', this.onMove, true);
  }

  private readonly onMove = (e?: unknown): void => {
    const now = placeOf(e);
    this.moving = now === null || (this.at !== null && now !== this.at);
    if (now !== null) this.at = now;
  };

  /** Whether the pointer that entered a widget with `e` came there by itself. A pointer not seen before is taken to rest. */
  came(e: unknown): boolean {
    const now = placeOf(e);
    if (now === null) return true;
    if (this.at !== null) return now !== this.at;
    this.at = now;
    return false;
  }

  dispose(): void {
    this.page.removeEventListener?.('pointermove', this.onMove, true);
  }
}

/** Tell a widget when the mouse comes over it (`onto`: once, by its own way or with a press) and when the pointer leaves it. */
export function wireHover(on: (type: string, handler: (e?: unknown) => void) => void, travel: PointerTravel, onto: () => void, off: () => void): void {
  let over = false;
  const come = (used: boolean): void => {
    if (over || !used) return;
    over = true;
    onto();
  };
  on('pointerenter', (e) => come(travel.came(e)));
  on('pointermove', () => come(travel.moving));
  on('pointerdown', () => come(true));
  on('pointerleave', () => {
    over = false;
    off();
  });
}
