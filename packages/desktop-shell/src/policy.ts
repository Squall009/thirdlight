/**
 * What the desktop window lets through. The game is a page from one fixed origin; it never navigates elsewhere,
 * opens windows or embeds webviews, and the only network it reaches is its own `wss://` sockets. Permissions are
 * the two a game asks for (fullscreen and pointer lock; gamepads need none). Pure, so each rule is tested in Node;
 * the shell's main module only hands Electron's events to these functions.
 */

import { GAME_HOST, GAME_SCHEME, GAME_URL, machineMemoryQuery, PROFILE_CAPTURE_QUERY, shellPageFlag } from '@thirdlight/shared';

export { GAME_HOST, GAME_SCHEME, GAME_URL };

/**
 * The game's URL with what the shell reports of the machine's memory: the system's (`os.totalmem()`, bytes) bucketed to
 * a power-of-two GiB with the reporter's margin (shared `bucketSystemMemoryGiB`: 15.8 GiB reads as 16, 12 as 8), as the
 * one query field `sysmem` (null or unreadable: none). Nothing else of the machine crosses:
 * Electron's GPU report (`app.getGPUInfo`, Chromium's GPUInfo on the pinned release) carries no dedicated GPU memory
 * figure, so the shell sends no `gpumem`, and the load never waits on it. No GPU name, vendor or driver.
 * With `--tl-capture=<seconds>` the shell adds `capture=<seconds>`: the page writes a profile capture every window.
 * With `--tl-page` it adds the page flags the shared list allows (`SHELL_PAGE_FLAGS`), nothing else.
 */
export function gameUrlFor(systemBytes: number | null, captureSeconds: number | null = null, page: readonly { readonly name: string; readonly value: string }[] = []): string {
  const memory = systemBytes === null || !Number.isFinite(systemBytes) ? '' : machineMemoryQuery({ systemGiB: systemBytes / 2 ** 30 });
  // Page flags only as the shared list has them (names and values checked again here: the URL takes nothing else).
  const flags = page.filter((f) => shellPageFlag(`${f.name}=${f.value}`).ok).map((f) => `${f.name}=${f.value}`);
  const query = [memory, captureSeconds !== null ? `${PROFILE_CAPTURE_QUERY}=${captureSeconds}` : '', ...flags].filter((q) => q !== '').join('&');
  return query === '' ? GAME_URL : `${GAME_URL}?${query}`;
}

/** The scheme's privileges: a standard, secure origin with fetch, CORS, streaming and code caching; never a CSP bypass or service workers. */
export const GAME_SCHEME_PRIVILEGES = Object.freeze({
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  codeCache: true,
});

/** May the page navigate (or be redirected) to `url`? Only within the game's origin. */
export function allowNavigation(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === `${GAME_SCHEME}:` && u.host === GAME_HOST;
  } catch {
    return false;
  }
}

const ALLOWED_PERMISSIONS: readonly string[] = ['fullscreen', 'pointerLock'];

/** Is a permission request (or check) granted? */
export function allowPermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.includes(permission);
}

/** The schemes no request may use (the filter given to `session.webRequest.onBeforeRequest`); `wss://` is not one. */
export const DENIED_URL_PATTERNS: readonly string[] = Object.freeze(['http://*/*', 'https://*/*', 'ws://*/*', 'file://*/*', 'ftp://*/*']);
const DENIED_SCHEMES = DENIED_URL_PATTERNS.map((p) => p.slice(0, p.indexOf(':') + 1));

/** Is this request cancelled? Every request of a denied scheme is. */
export function denyRequest(url: string): boolean {
  const colon = url.indexOf(':');
  return colon > 0 && DENIED_SCHEMES.includes(url.slice(0, colon + 1).toLowerCase());
}

/** A new window: always refused. */
export const WINDOW_OPEN_ANSWER = Object.freeze({ action: 'deny' as const });

/** A page that dies again this soon after it was started again (ms) would only go on dying. */
export const PAGE_DIES_AGAIN_MS = 60_000;

/**
 * What the shell does when the page's process is gone: start the page again, once; with a second death
 * {@link PAGE_DIES_AGAIN_MS} or less after that (`sinceRestart`, null: it was not started again yet), say so and quit.
 * The window would otherwise stay up with nothing in it. A process that ended by itself needs nothing.
 */
export function pageGoneAction(reason: string, sinceRestart: number | null): 'none' | 'restart' | 'quit' {
  if (reason === 'clean-exit') return 'none';
  return sinceRestart !== null && sinceRestart <= PAGE_DIES_AGAIN_MS ? 'quit' : 'restart';
}

/** What the player is told before the shell quits over a page that will not stay up. */
export const PAGE_GONE_MESSAGE = 'The game stopped twice in a row and could not go on. Please start it again.';

/** Graphics processes that end this soon after the start (ms), {@link GRAPHICS_STARTS_MAX} of them: the graphics mode does not work on this machine. */
export const GRAPHICS_START_MS = 60_000;
export const GRAPHICS_STARTS_MAX = 3;

/**
 * What the shell does when the graphics process is gone (`gone`: how many are by now; `sinceStart`: ms since the start).
 * Chromium starts another and the game draws again on it, in the same graphics mode (switches.ts). A mode that never
 * came up would go on dying behind a black window: there the program starts again and leaves Chromium its lesser modes
 * (`fallback`: it was started so).
 */
export function graphicsGoneAction(gone: number, sinceStart: number, fallback: boolean): 'none' | 'fallback' {
  return !fallback && gone >= GRAPHICS_STARTS_MAX && sinceStart <= GRAPHICS_START_MS ? 'fallback' : 'none';
}

/** A key the shell acts on before the page sees it, or null (the page gets it; Esc always does). */
export function shellKeyAction(input: { type: string; key: string; alt: boolean; control: boolean; meta: boolean; shift: boolean }, debug: boolean): 'toggle-fullscreen' | 'devtools' | null {
  if (input.type !== 'keyDown') return null;
  if (input.key === 'F11' && !input.alt && !input.control && !input.meta) return 'toggle-fullscreen';
  if (input.key === 'Enter' && input.alt && !input.control && !input.meta) return 'toggle-fullscreen';
  if (input.key === 'F12' && debug) return 'devtools';
  return null;
}
