/**
 * The player's browser and operating system as a game may know them: family names only, never a version or any
 * finer detail, so the description names a device to its player ("Firefox on Linux") without becoming a fingerprint.
 *
 * Read from the user-agent string with regular expressions alone (no client hints: they are not in every browser
 * and ask for more than a family). The page classifies once at its start and hands the families on; the string
 * itself goes nowhere else. Shared here because the page that reads it and the simulation that hands the result to
 * scripts are different packages, and both name the same families.
 */

/** A browser family; `desktop` is the engine's own desktop build, `other` anything not named. */
export type SystemBrowser = 'Chrome' | 'Firefox' | 'Safari' | 'Edge' | 'desktop' | 'other';
/** An operating-system family; `other` anything not named. */
export type SystemOs = 'Windows' | 'macOS' | 'Linux' | 'Android' | 'iOS' | 'other';

/** The browser and operating-system families a game runs on. */
export interface SystemFamilies {
  /**
   * `'Chrome'`, `'Firefox'`, `'Safari'`, `'Edge'`, `'desktop'` (the desktop build) or `'other'`.
   * @graphNode Browser
   */
  readonly browser: SystemBrowser;
  /**
   * `'Windows'`, `'macOS'`, `'Linux'`, `'Android'`, `'iOS'` or `'other'`.
   * @graphNode Operating system
   */
  readonly os: SystemOs;
}

export const SYSTEM_BROWSERS: readonly SystemBrowser[] = Object.freeze(['Chrome', 'Firefox', 'Safari', 'Edge', 'desktop', 'other']);
export const SYSTEM_OSES: readonly SystemOs[] = Object.freeze(['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'other']);

/** What a run reads where no real families are known (every Play, a headless run). */
export const SYSTEM_UNKNOWN: SystemFamilies = Object.freeze({ browser: 'other', os: 'other' });

/** The longest prefix of a user-agent string read (a real one is far shorter; a longer one costs the regexes nothing more). */
const USER_AGENT_READ_CHARS = 512;

/**
 * The browser family. Order matters: browsers built on Chromium name Chrome and Safari too, so the ones that are
 * not Chrome are ruled out first; Chrome and Firefox on iOS name themselves by their own tokens.
 */
function browserOf(ua: string): SystemBrowser {
  if (/\bElectron\//.test(ua)) return 'desktop';
  if (/\bEdg(?:e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/\b(?:OPR|Opera|SamsungBrowser|YaBrowser|UCBrowser|Vivaldi)\b/.test(ua)) return 'other';
  if (/\b(?:Firefox|FxiOS)\//.test(ua)) return 'Firefox';
  if (/\b(?:Chrome|Chromium|CriOS)\//.test(ua)) return 'Chrome';
  if (/\bVersion\/[\d.]+.*\bSafari\//.test(ua)) return 'Safari';
  return 'other';
}

/** The operating-system family; an iPad asking for desktop pages says it is a Mac, and only its touch points tell. */
function osOf(ua: string, maxTouchPoints: number): SystemOs {
  if (/\bWindows\b/.test(ua)) return 'Windows';
  if (/\bAndroid\b/.test(ua)) return 'Android';
  if (/\b(?:iPhone|iPad|iPod)\b/.test(ua)) return 'iOS';
  if (/\bMac(?:intosh| OS X)\b/.test(ua)) return maxTouchPoints > 1 ? 'iOS' : 'macOS';
  if (/\bCrOS\b/.test(ua)) return 'other';
  if (/\b(?:Linux|X11)\b/.test(ua)) return 'Linux';
  return 'other';
}

/** The families of a user-agent string and the device's touch points (`navigator.maxTouchPoints`); frozen. */
export function classifySystem(userAgent: string, maxTouchPoints: number): SystemFamilies {
  const ua = typeof userAgent === 'string' ? userAgent.slice(0, USER_AGENT_READ_CHARS) : '';
  const touch = Number.isFinite(maxTouchPoints) ? maxTouchPoints : 0;
  return Object.freeze({ browser: browserOf(ua), os: osOf(ua, touch) });
}

/** Whether a value is a families record (both names known): how a start argument or a recording's header is checked. */
export function isSystemFamilies(v: unknown): v is SystemFamilies {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return Object.keys(r).length === 2 && SYSTEM_BROWSERS.includes(r['browser'] as SystemBrowser) && SYSTEM_OSES.includes(r['os'] as SystemOs);
}
