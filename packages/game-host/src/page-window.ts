/**
 * The window a game's page is in: the whole screen or not, for the player's graphics settings.
 *
 * In a browser that is the page's own full screen, which the browser grants only just after a click, a key or a pad
 * button, and which the player may leave with Escape at any time. A desktop build asks the program around the page
 * for its window; there the player's keys (F11, Alt+Enter) turn it too, and the page asks again whenever its size
 * changed.
 */
import type { DesktopWindowState } from '@thirdlight/shared';

export interface PageWindow {
  /** The game can take the whole screen and give it back. */
  readonly can: boolean;
  /** It has the whole screen. */
  readonly full: boolean;
  set(full: boolean): void;
  dispose(): void;
}

const refused = (e: unknown): void => console.warn(`[game-host] full screen was not changed: ${e instanceof Error ? e.message : String(e)}`);

function browserWindow(doc: Document): PageWindow {
  // (Turned by the browser's own key it is no element's, and only the browser gives it back.)
  const byBrowser = (): boolean => doc.defaultView?.matchMedia?.('(display-mode: fullscreen)').matches === true;
  return {
    get can() {
      return doc.fullscreenEnabled === true;
    },
    get full() {
      return doc.fullscreenElement != null || byBrowser();
    },
    set(full) {
      if (full) void doc.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(refused);
      else if (doc.fullscreenElement != null) void doc.exitFullscreen().catch(refused);
      else console.warn("[game-host] the browser's own full screen (F11) is left with its key");
    },
    dispose: () => undefined,
  };
}

function programWindow(page: Window, ask: (full: boolean | null) => Promise<DesktopWindowState>): PageWindow {
  let full = true;
  let asked = 0;
  const hear = (want: boolean | null): void => {
    const mine = ++asked;
    // An answer to an earlier question is out of date.
    ask(want).then((now) => {
      if (mine === asked) full = now.full;
    }, refused);
  };
  const again = (): void => hear(null);
  page.addEventListener('resize', again);
  hear(null);
  return {
    can: true,
    get full() {
      return full;
    },
    set: hear,
    dispose: () => page.removeEventListener('resize', again),
  };
}

export function pageWindow(doc: Document, desktop?: (full: boolean | null) => Promise<DesktopWindowState>): PageWindow {
  return desktop !== undefined && doc.defaultView !== null ? programWindow(doc.defaultView, desktop) : browserWindow(doc);
}
