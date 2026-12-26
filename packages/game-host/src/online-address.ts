/**
 * The address of a game's server as a player writes it (`192.168.1.20`,
 * `play.example.com:27750`, `wss://example.com/mygame/play`, the link of a
 * game's page), read as the socket addresses it can mean.
 *
 * Without a scheme nobody says whether the server has a certificate: near by
 * hardly one has, out in the internet most do, so both are named, the
 * likelier one first. Pure: nothing is looked up or opened.
 */
import { ONLINE_PATH } from '@thirdlight/runtime';
import { isNearHost, isOwnHost, JOIN_QUERY } from '@thirdlight/shared';

export interface ServerAddressOptions {
  /** The port of an address that names none. */
  readonly port: number;
  /** This page came over a secure connection: it may open no other one, but for this machine's. */
  readonly secureOnly: boolean;
}

export type ServerAddresses =
  /** Where to try, one after the other. */
  | { readonly ok: true; readonly urls: readonly string[] }
  /** `message`: a sentence for the player. */
  | { readonly ok: false; readonly message: string };

const SCHEMES: Readonly<Record<string, 'ws' | 'wss'>> = { ws: 'ws', wss: 'wss', http: 'ws', https: 'wss' };
/** An address whose colons are an IPv6 one's, without the brackets a port would take. */
const BARE_V6 = /^[0-9a-f]*:[0-9a-f:]*:[0-9a-f:.]*$/i;

const no = (message: string): ServerAddresses => ({ ok: false, message });

export function serverAddresses(text: string, o: ServerAddressOptions): ServerAddresses {
  const given = text.trim();
  if (given === '') return no('Type the address of a server.');
  const wrong = no(`"${given.length > 80 ? `${given.slice(0, 80)}…` : given}" is no address of a server.`);
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(given)?.[1]?.toLowerCase();
  if (scheme !== undefined && !Object.hasOwn(SCHEMES, scheme)) return wrong;
  const rest = scheme === undefined ? given : given.slice(scheme.length + 3);
  const typed = /^[^/?#]*/.exec(rest)![0];
  if (typed === '') return wrong;
  const authority = BARE_V6.test(typed) ? `[${typed}]` : typed;
  let url: URL;
  try {
    url = new URL(`http://${authority}${rest.slice(typed.length)}`);
  } catch {
    return wrong;
  }
  if (url.username !== '' || url.password !== '') return wrong;
  const page = scheme === 'http' || scheme === 'https';
  // A link to a game's page may name the server to join itself.
  const named = page ? (url.searchParams.get(JOIN_QUERY) ?? '').trim() : '';
  if (named !== '' && !/^https?:/i.test(named)) return serverAddresses(named, o);
  // The port as typed: a parsed address leaves out the one its scheme has anyway.
  const port = /:(\d+)$/.exec(authority)?.[1] ?? (scheme === undefined ? String(o.port) : null);
  // The server is beside the page a link leads to; the path of any other address is the server's own.
  const path = page ? url.pathname.replace(/[^/]*$/, '').concat(ONLINE_PATH.slice(1)) : url.pathname === '/' ? ONLINE_PATH : url.pathname;
  const kinds = scheme !== undefined ? [SCHEMES[scheme]!] : isNearHost(url.hostname) ? (['ws', 'wss'] as const) : (['wss', 'ws'] as const);
  const urls = kinds.filter((k) => k === 'wss' || !o.secureOnly || isOwnHost(url.hostname)).map((k) => `${k}://${url.hostname}${port === null ? '' : `:${port}`}${path}`);
  return urls.length > 0 ? { ok: true, urls } : no('A game in the browser can only join servers with a secure address (https:// or wss://).');
}
