/** The game's window: turned by keys and by the page, and as the player left it at the next start. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { desktopWindowQuery } from '@thirdlight/shared';

import { GameWindow, WINDOW_FILE } from './game-window';

const folder = mkdtempSync(join(tmpdir(), 'tl-window-'));
afterEach(() => rmSync(join(folder, WINDOW_FILE), { force: true }));

function screen() {
  const on: Record<string, () => void> = {};
  const set: boolean[] = [];
  return { set, fire: (event: string) => on[event]!(), window: { isFullScreen: () => set.at(-1) ?? true, setFullScreen: (full: boolean) => void set.push(full), on: (event: string, f: () => void) => void (on[event] = f) } };
}

it('starts on the whole screen, and the next time as it was left', () => {
  const first = new GameWindow(folder, () => undefined);
  const s = screen();
  first.attach(s.window);
  expect(first.full).toBe(true);
  expect(first.ask(desktopWindowQuery(false))).toEqual({ full: false });
  expect(first.ask(desktopWindowQuery(null))).toEqual({ full: false });
  expect(s.set).toEqual([false]);
  expect(new GameWindow(folder, () => undefined).full).toBe(false);
  // The system turned it by itself.
  s.fire('enter-full-screen');
  expect([first.full, new GameWindow(folder, () => undefined).full]).toEqual([true, true]);
});

it('a file that cannot be read is a first start', () => {
  writeFileSync(join(folder, WINDOW_FILE), '{');
  expect(new GameWindow(folder, () => undefined).full).toBe(true);
});
