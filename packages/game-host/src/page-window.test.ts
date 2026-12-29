/** The page's window: the browser's own full screen, or the desktop program's. */
import { describe, expect, it } from 'vitest';

import type { DesktopWindowState } from '@thirdlight/shared';

import { pageWindow } from './page-window';

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('in a browser', () => {
  it('takes the whole screen and gives it back, and says how it is', () => {
    const doc = {
      fullscreenEnabled: true,
      fullscreenElement: null as unknown,
      defaultView: null,
      documentElement: { requestFullscreen: async () => void (doc.fullscreenElement = doc.documentElement) },
      exitFullscreen: async () => void (doc.fullscreenElement = null),
    };
    const w = pageWindow(doc as never);
    expect([w.can, w.full]).toEqual([true, false]);
    w.set(true);
    expect(w.full).toBe(true);
    w.set(false);
    expect(w.full).toBe(false);
    doc.fullscreenEnabled = false;
    expect(w.can).toBe(false);
  });
});

describe('in a desktop build', () => {
  it('asks the program around the page, again after a resize, and takes only its last answer', async () => {
    const heard: (() => void)[] = [];
    const page = { addEventListener: (_: string, f: () => void) => void heard.push(f), removeEventListener: (_: string, f: () => void) => void heard.splice(heard.indexOf(f), 1) };
    const asked: (boolean | null)[] = [];
    const answers: ((now: DesktopWindowState) => void)[] = [];
    const w = pageWindow({ defaultView: page } as never, (full) => (asked.push(full), new Promise((r) => answers.push(r))));
    answers[0]!({ full: true });
    await settled();
    expect(w.full).toBe(true);
    w.set(false);
    heard[0]!();
    answers[2]!({ full: false });
    await settled();
    answers[1]!({ full: true });
    await settled();
    expect([asked, w.full]).toEqual([[null, false, null], false]);
    w.dispose();
    expect(heard).toEqual([]);
  });
});
