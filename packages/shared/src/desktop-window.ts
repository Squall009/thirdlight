/**
 * What a desktop build's page asks the program it runs in about its window: to take the whole screen, or to be a
 * window. As with playing online (`desktop-online`) it asks with plain requests at its own origin, and every answer
 * is how the window is after it.
 */

/** Where the page asks, below its origin. */
export const DESKTOP_WINDOW_PATH = 'desktop/window';

export interface DesktopWindowState {
  /** The game has the whole screen. */
  readonly full: boolean;
}

/** The request's query: what the window is to be (null: only how it is). */
export const desktopWindowQuery = (full: boolean | null): string => (full === null ? '' : `full=${full ? 'on' : 'off'}`);

/** What a query asks the window to be (null: nothing). */
export function readDesktopWindowQuery(query: string): boolean | null {
  const full = new URLSearchParams(query).get('full');
  return full === 'on' ? true : full === 'off' ? false : null;
}
