/**
 * What a desktop build's page asks the program it runs in about playing with
 * others: to host a game, to stop, and to look for games on the local network.
 * It asks with plain requests at its own origin, and every answer is how
 * things stand after it. Only the desktop shell answers them.
 */

/** Where the page asks, below its origin. */
export const DESKTOP_ONLINE_PATH = 'desktop/online';

/** What it asks: host a game with these settings; stop hosting; look for games of this build ('' to look no more). Nothing: only how it is. */
export type DesktopOnlineAsk = { readonly host: Readonly<Record<string, unknown>> } | { readonly stop: true } | { readonly look: string } | Record<string, never>;

/** A game on the local network. */
export interface DesktopOnlineGame {
  readonly name: string;
  readonly address: string;
  readonly players: number;
  readonly maxPlayers: number;
  readonly locked: boolean;
  /** It runs the build that was asked for. */
  readonly fits: boolean;
}

export interface DesktopOnlineState {
  /** The server this game started (null: none); `addresses`: what others on the network type to join it, while it is open. */
  readonly hosted: { readonly state: 'starting' | 'open' | 'failed'; readonly port: number; readonly message: string; readonly addresses: readonly string[] } | null;
  readonly games: readonly DesktopOnlineGame[];
}

/** The request's query. */
export function desktopOnlineQuery(ask: DesktopOnlineAsk): string {
  const q = new URLSearchParams();
  if ('host' in ask) q.set('host', JSON.stringify(ask.host));
  else if ('stop' in ask) q.set('stop', '');
  else if ('look' in ask) q.set('look', ask.look as string);
  return q.toString();
}

/** What a query asks (null: it is not one of these). */
export function readDesktopOnlineQuery(query: string): DesktopOnlineAsk | null {
  const q = new URLSearchParams(query);
  const host = q.get('host');
  const look = q.get('look');
  if (q.has('stop')) return { stop: true };
  if (look !== null) return { look };
  if (host === null) return {};
  try {
    const settings = JSON.parse(host) as unknown;
    return settings !== null && typeof settings === 'object' && !Array.isArray(settings) ? { host: settings as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}
