import { describe, expect, it } from 'vitest';

import { classifySystem, isSystemFamilies, SYSTEM_UNKNOWN } from './system-families';

/** Real user-agent strings (as the browsers send them) → the families a script reads. */
const TABLE: readonly [string, string, number, string, string][] = [
  ['Chrome on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 0, 'Chrome', 'Windows'],
  ['Edge on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70', 0, 'Edge', 'Windows'],
  ['Firefox on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0', 0, 'Firefox', 'Windows'],
  ['Safari on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 0, 'Safari', 'macOS'],
  ['Chrome on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 0, 'Chrome', 'macOS'],
  ['Firefox on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0', 0, 'Firefox', 'macOS'],
  ['Chrome on Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 0, 'Chrome', 'Linux'],
  ['Firefox on Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 0, 'Firefox', 'Linux'],
  ['Firefox on Ubuntu', 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 0, 'Firefox', 'Linux'],
  ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 5, 'Chrome', 'Android'],
  ['Edge on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.2903.87', 5, 'Edge', 'Android'],
  ['Firefox on Android', 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0', 5, 'Firefox', 'Android'],
  ['Samsung Internet on Android', 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36', 5, 'other', 'Android'],
  ['Safari on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 5, 'Safari', 'iOS'],
  ['Chrome on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1', 5, 'Chrome', 'iOS'],
  ['Firefox on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15', 5, 'Firefox', 'iOS'],
  ['Edge on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.2903.68 Mobile/15E148 Safari/605.1.15', 5, 'Edge', 'iOS'],
  ['Safari on an iPad asking for desktop pages', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 5, 'Safari', 'iOS'],
  ['the desktop build on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) thirdlight-game/1.0.0 Chrome/130.0.6723.191 Electron/33.4.0 Safari/537.36', 0, 'desktop', 'Windows'],
  ['the desktop build on Linux (a Steam Deck)', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) thirdlight-game/1.0.0 Chrome/130.0.6723.191 Electron/33.4.0 Safari/537.36', 0, 'desktop', 'Linux'],
  ['Opera on Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0', 0, 'other', 'Windows'],
  ['Chrome on ChromeOS', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 0, 'Chrome', 'other'],
  ['junk', 'curl/8.5.0', 0, 'other', 'other'],
  ['empty', '', 0, 'other', 'other'],
  ['very long junk', 'x'.repeat(100_000), 0, 'other', 'other'],
];

describe('classifySystem', () => {
  it.each(TABLE)('%s', (_name, ua, touch, browser, os) => {
    const s = classifySystem(ua, touch);
    expect(s).toEqual({ browser, os });
    expect(Object.isFrozen(s)).toBe(true);
    expect(isSystemFamilies(s)).toBe(true);
  });

  it('reads nothing but the two family names, and checks a recorded value by them', () => {
    expect(Object.keys(classifySystem(TABLE[0]![1], 0)).sort()).toEqual(['browser', 'os']);
    expect(SYSTEM_UNKNOWN).toEqual({ browser: 'other', os: 'other' });
    expect(Object.isFrozen(SYSTEM_UNKNOWN)).toBe(true);
    expect(isSystemFamilies({ browser: 'Chrome', os: 'Windows' })).toBe(true);
    expect(isSystemFamilies({ browser: 'chrome', os: 'Windows' })).toBe(false);
    expect(isSystemFamilies({ browser: 'Chrome', os: 'Windows', version: '131' })).toBe(false);
    expect(isSystemFamilies(null)).toBe(false);
    expect(classifySystem(undefined as unknown as string, Number.NaN)).toEqual({ browser: 'other', os: 'other' });
  });
});
