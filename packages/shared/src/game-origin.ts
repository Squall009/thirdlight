/**
 * The desktop shell's fixed origin. Only the desktop shell registers and serves
 * this scheme, so the page's origin is the authoritative signal for whether the
 * page runs inside the desktop shell (never the user-agent string).
 */

export const GAME_SCHEME = 'tlgame';
/** Fixed, so the origin (and with it the saves) never depends on how a project id is spelled. */
export const GAME_HOST = 'game';
export const GAME_ORIGIN = `${GAME_SCHEME}://${GAME_HOST}`;
export const GAME_URL = `${GAME_ORIGIN}/index.html`;

/** True only on a page served by the desktop shell's origin outside Play. */
export function canQuitFromOrigin(origin: string | undefined, isPlay = false): boolean {
  return !isPlay && origin === GAME_ORIGIN;
}
