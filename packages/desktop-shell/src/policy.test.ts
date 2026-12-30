import { describe, expect, it } from 'vitest';
import { machineMemoryFromQuery } from '@thirdlight/shared';
import { allowDevice, allowNavigation, allowPermission, deniedUrlPatterns, GAME_SCHEME_PRIVILEGES, GAME_URL, gameUrlFor, GRAPHICS_START_MS, GRAPHICS_STARTS_MAX, graphicsGoneAction, PAGE_DIES_AGAIN_MS, pageGoneAction, shellKeyAction, WINDOW_OPEN_ANSWER } from './policy';

const key = (k: string, mods: Partial<{ alt: boolean; control: boolean; meta: boolean; shift: boolean }> = {}, type = 'keyDown') => ({ type, key: k, alt: false, control: false, meta: false, shift: false, ...mods });

describe('policy: what the desktop window lets through', () => {
  it('navigates only within tlgame://game', () => {
    expect(allowNavigation(GAME_URL)).toBe(true);
    expect(allowNavigation('tlgame://game/level2.html#x')).toBe(true);
    const refused = ['https://example.com/', 'http://127.0.0.1:8080/', 'file:///etc/passwd', 'tlgame://other/index.html', 'chrome://gpu', 'javascript:alert(1)', 'not a url'];
    expect(refused.filter((u) => !allowNavigation(u))).toHaveLength(refused.length);
  });

  it('refuses new windows, grants only fullscreen and pointer lock', () => {
    expect(WINDOW_OPEN_ANSWER).toEqual({ action: 'deny' });
    expect(allowPermission('fullscreen')).toBe(true);
    expect(allowPermission('pointerLock')).toBe(true);
    const refused = ['geolocation', 'media', 'notifications', 'openExternal', 'clipboard-read', 'hid', 'usb', 'unknown'];
    expect(refused.filter((p) => !allowPermission(p))).toHaveLength(refused.length);
  });

  it('gives the game a DualSense to use directly and no other device, and not one Steam hands on as its own pad', () => {
    const [dualSense, edge, otherPad, keyboard] = [[0x054c, 0x0ce6], [0x054c, 0x0df2], [0x045e, 0x0b13], [0x046d, 0xc31c]].map(([vendorId, productId]) => ({ vendorId, productId }));
    const allowed = (device: { vendorId?: number; productId?: number }, steamPads?: string, over = {}): boolean => allowDevice({ deviceType: 'hid', origin: 'tlgame://game', device, ...over }, steamPads);
    expect([dualSense, edge, otherPad, keyboard, {}].map((d) => allowed(d!))).toEqual([true, true, false, false, false]);
    expect(allowed(dualSense!, undefined, { deviceType: 'usb' })).toBe(false);
    expect(['https://example.com', 'tlgame://other', 'null', ''].filter((origin) => allowed(dualSense!, undefined, { origin }))).toEqual([]);

    expect([dualSense, edge].map((d) => allowed(d!, '0x28de/0x1142,0x054c/0x0ce6,0x045e/0x0b13'))).toEqual([false, true]);
    expect([dualSense, edge].map((d) => allowed(d!, '0x054C/0x0CE6, 0x054C/0x0DF2'))).toEqual([false, false]);
    expect(['', '0x28de/0x1142', '@file', ',,/'].map((steamPads) => allowed(dualSense!, steamPads))).toEqual([true, true, true, true]);
  });

  it('cancels http, https, ws, file and ftp requests, never wss and the game scheme; a game played online may open ws', () => {
    expect(deniedUrlPatterns(false)).toEqual(['http://*/*', 'https://*/*', 'ws://*/*', 'file://*/*', 'ftp://*/*']);
    expect(deniedUrlPatterns(true)).toEqual(['http://*/*', 'https://*/*', 'file://*/*', 'ftp://*/*']);
  });

  it('registers a standard secure scheme, never a CSP bypass or service workers', () => {
    expect(GAME_SCHEME_PRIVILEGES).toEqual({ standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true });
  });

  it('F11 and Alt+Enter toggle fullscreen; F12 opens devtools only in a debug build; Esc stays with the game', () => {
    expect(shellKeyAction(key('F11'), false)).toBe('toggle-fullscreen');
    expect(shellKeyAction(key('Enter', { alt: true }), false)).toBe('toggle-fullscreen');
    expect(shellKeyAction(key('Enter'), false)).toBeNull();
    expect(shellKeyAction(key('F11', {}, 'keyUp'), false)).toBeNull();
    expect(shellKeyAction(key('F12'), false)).toBeNull();
    expect(shellKeyAction(key('F12'), true)).toBe('devtools');
    expect(shellKeyAction(key('Escape'), true)).toBeNull();
  });

  it('starts a page whose process died again, and quits when it dies again soon after', () => {
    for (const reason of ['crashed', 'oom', 'killed', 'abnormal-exit', 'launch-failed']) {
      expect(pageGoneAction(reason, null)).toBe('restart');
      expect(pageGoneAction(reason, 200)).toBe('quit');
      expect(pageGoneAction(reason, PAGE_DIES_AGAIN_MS)).toBe('quit');
      // It ran well in between: that is another crash, not the same one going on.
      expect(pageGoneAction(reason, PAGE_DIES_AGAIN_MS + 1)).toBe('restart');
    }
    expect(pageGoneAction('clean-exit', null)).toBe('none');
    expect(pageGoneAction('clean-exit', 200)).toBe('none');
  });

  it('leaves a lost graphics process to the game, but starts again with the lesser modes where the first never came up', () => {
    // Chromium starts another each time: the game brings its picture back, or says that it cannot.
    expect(graphicsGoneAction(1, 500, false)).toBe('none');
    expect(graphicsGoneAction(GRAPHICS_STARTS_MAX - 1, 900, false)).toBe('none');
    for (const gone of [1, 3, 20]) expect(graphicsGoneAction(gone, GRAPHICS_START_MS + 1, false)).toBe('none');
    expect(graphicsGoneAction(GRAPHICS_STARTS_MAX, 1500, false)).toBe('fallback');
    expect(graphicsGoneAction(GRAPHICS_STARTS_MAX, GRAPHICS_START_MS, false)).toBe('fallback');
    // Started again already: Chromium chooses, and the shell starts nothing a second time.
    expect(graphicsGoneAction(GRAPHICS_STARTS_MAX, 1500, true)).toBe('none');
  });

  it("starts again without its own command for the graphics process where that starts none, and leaves Chromium's own start alone", () => {
    expect(graphicsGoneAction(1, 200, false, true, true)).toBe('no-launcher');
    // It started and crashed: that is not the command's doing.
    expect(graphicsGoneAction(1, 200, false, false, true)).toBe('none');
    // Without the command already.
    expect(graphicsGoneAction(1, 200, false, true, false)).toBe('none');
    expect(graphicsGoneAction(GRAPHICS_STARTS_MAX, 600, false, true, false)).toBe('fallback');
  });
});

describe("the game's URL and the machine's memory", () => {
  const GIB = 2 ** 30;
  it('carries the system memory, bucketed with the margin to a power-of-two GiB, and that of the graphics card as the size it is sold with; nothing when unknown', () => {
    // What an operating system reports of installed sizes (firmware and graphics keep some) lifts to the size; odd sizes go below.
    const table: ReadonlyArray<readonly [number, number]> = [[7.6, 8], [7.7, 8], [7.8, 8], [8, 8], [12, 8], [13.9, 16], [15.8, 16], [16, 16], [24, 16], [31.3, 32], [32, 32], [63.7, 64], [64, 64], [125.7, 128], [1, 1]];
    for (const [gib, sysmem] of table) expect(gameUrlFor(gib * GIB), `${gib} GiB`).toBe(`${GAME_URL}?sysmem=${sysmem}`);
    expect(gameUrlFor(64 * GIB + 12345)).toBe(`${GAME_URL}?sysmem=64`);
    // The page's own reading rounds down strictly (a hand-written field gets no margin).
    expect(machineMemoryFromQuery('?sysmem=15&gpumem=11')).toEqual({ systemGiB: 8, gpuGiB: 11 });
    expect(machineMemoryFromQuery(new URL(gameUrlFor(15.8 * GIB)).search)).toEqual({ systemGiB: 16 });
    for (const unknown of [null, Number.NaN, 0, 0.5 * GIB]) expect(gameUrlFor(unknown)).toBe(GAME_URL);
    const u = new URL(gameUrlFor(32 * GIB));
    expect([...u.searchParams.keys()]).toEqual(['sysmem']);
    expect(u.searchParams.get('sysmem')).toBe('32');
    expect(allowNavigation(gameUrlFor(32 * GIB))).toBe(true);
    // A driver keeps some of a card's memory back: 32 GB read as 31.43 GiB, 24 as 23.7, 8 as 7.99.
    for (const [gib, gpumem] of [[31.43, 32], [31.84, 32], [23.7, 24], [15.92, 16], [11.99, 12], [10.75, 11], [7.99, 8], [7, 6], [2, 2]] as const) {
      const url = gameUrlFor(64 * GIB, null, [], gib * GIB);
      expect(url, `${gib} GiB`).toBe(`${GAME_URL}?sysmem=64&gpumem=${gpumem}`);
      expect(machineMemoryFromQuery(new URL(url).search)).toEqual({ systemGiB: 64, gpuGiB: gpumem });
    }
    // An integrated GPU's few reserved megabytes are no card.
    expect(gameUrlFor(null, null, [], 0.125 * GIB)).toBe(GAME_URL);
  });
});
