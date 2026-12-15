import { describe, expect, it } from 'vitest';
import { allowNavigation, allowPermission, DENIED_URL_PATTERNS, denyRequest, GAME_SCHEME_PRIVILEGES, GAME_URL, gameUrlFor, shellKeyAction, WINDOW_OPEN_ANSWER } from './policy';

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

  it('cancels http, https, ws, file and ftp requests and lets wss and the game scheme pass', () => {
    expect(DENIED_URL_PATTERNS).toEqual(['http://*/*', 'https://*/*', 'ws://*/*', 'file://*/*', 'ftp://*/*']);
    const denied = ['https://example.com/x.js', 'HTTP://example.com/', 'http://127.0.0.1:9/', 'ws://host/', 'file:///etc/passwd', 'ftp://h/f'];
    expect(denied.filter(denyRequest)).toHaveLength(denied.length);
    expect(denyRequest('wss://play.example.com/room')).toBe(false);
    expect(denyRequest('tlgame://game/index.html')).toBe(false);
    expect(denyRequest('blob:tlgame://game/123')).toBe(false);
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
});

describe("the game's URL and the machine's memory", () => {
  const GIB = 2 ** 30;
  it('carries only the system memory, rounded down to a power-of-two GiB; nothing when unknown; never a GPU field', () => {
    expect(gameUrlFor(16 * GIB)).toBe(`${GAME_URL}?sysmem=16`);
    // A 15.8 GiB report (memory the firmware keeps) and a 24 GiB one round down.
    expect(gameUrlFor(15.8 * GIB)).toBe(`${GAME_URL}?sysmem=8`);
    expect(gameUrlFor(24 * GIB)).toBe(`${GAME_URL}?sysmem=16`);
    expect(gameUrlFor(64 * GIB + 12345)).toBe(`${GAME_URL}?sysmem=64`);
    for (const unknown of [null, Number.NaN, 0, 0.5 * GIB]) expect(gameUrlFor(unknown)).toBe(GAME_URL);
    const u = new URL(gameUrlFor(32 * GIB));
    expect([...u.searchParams.keys()]).toEqual(['sysmem']);
    expect(u.searchParams.get('sysmem')).toBe('32');
    expect(allowNavigation(gameUrlFor(32 * GIB))).toBe(true);
  });
});
