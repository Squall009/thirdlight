/**
 * What the desktop window lets through. The game is a page from one fixed origin; it never navigates elsewhere,
 * opens windows or embeds webviews, and the only network it reaches is its own `wss://` sockets. Permissions are
 * the two a game asks for (fullscreen and pointer lock; gamepads need none). Pure, so each rule is tested in Node;
 * the shell's main module only hands Electron's events to these functions.
 */

export const GAME_SCHEME = 'tlgame';
/** Fixed, so the origin (and with it the saves) never depends on how a project id is spelled. */
export const GAME_HOST = 'game';
export const GAME_URL = `${GAME_SCHEME}://${GAME_HOST}/index.html`;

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

/** A key the shell acts on before the page sees it, or null (the page gets it; Esc always does). */
export function shellKeyAction(input: { type: string; key: string; alt: boolean; control: boolean; meta: boolean; shift: boolean }, debug: boolean): 'toggle-fullscreen' | 'devtools' | null {
  if (input.type !== 'keyDown') return null;
  if (input.key === 'F11' && !input.alt && !input.control && !input.meta) return 'toggle-fullscreen';
  if (input.key === 'Enter' && input.alt && !input.control && !input.meta) return 'toggle-fullscreen';
  if (input.key === 'F12' && debug) return 'devtools';
  return null;
}
