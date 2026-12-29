/**
 * Whether the game has the whole screen or a window: changed by the player's keys (F11, Alt+Enter) and by the game's
 * page (its settings menu), and as they left it at the next start. A first start has the whole screen.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readDesktopWindowQuery, type DesktopWindowState } from '@thirdlight/shared';

/** The file in the game's data folder that keeps it. */
export const WINDOW_FILE = 'window.json';
/** How large the window is that a game on the whole screen goes back to (px). */
export const WINDOW_SIZE = Object.freeze({ width: 1280, height: 720 });

/** The part of Electron's window it uses. */
export interface ScreenWindow {
  isFullScreen(): boolean;
  setFullScreen(full: boolean): void;
  on(event: 'enter-full-screen' | 'leave-full-screen', listener: () => void): unknown;
}

export class GameWindow {
  /** What it is, or is on its way to: the system takes a moment to turn a window. */
  full: boolean;
  private window: ScreenWindow | null = null;
  private readonly file: string;

  constructor(folder: string, private readonly log: (line: string) => void) {
    this.file = join(folder, WINDOW_FILE);
    this.full = this.kept();
  }

  /** The window is there. */
  attach(window: ScreenWindow): void {
    this.window = window;
    // The system may turn it by itself.
    window.on('enter-full-screen', () => this.is(true));
    window.on('leave-full-screen', () => this.is(false));
  }

  set(full: boolean): void {
    this.window?.setFullScreen(full);
    this.is(full);
  }

  /** A question of the page's, and how the window is after it. */
  ask(query: string): DesktopWindowState {
    const full = readDesktopWindowQuery(query);
    if (full !== null && full !== this.full) this.set(full);
    return { full: this.full };
  }

  private is(full: boolean): void {
    if (full === this.full) return;
    this.full = full;
    try {
      writeFileSync(this.file, JSON.stringify({ full }));
    } catch (e) {
      this.log(`the window's state was not kept: ${String(e)}`);
    }
  }

  private kept(): boolean {
    try {
      return (JSON.parse(readFileSync(this.file, 'utf8')) as { full?: unknown } | null)?.full !== false;
    } catch {
      return true;
    }
  }
}
