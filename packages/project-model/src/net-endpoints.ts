/**
 * Network endpoints: the servers a game may connect to, as project data
 * (`content.netEndpoints`).
 *
 * A script never names a URL: it opens a connection by an endpoint's id
 * (`ctx.net.open('game')`), and the engine looks the address up. That keeps
 * addresses out of compiled scripts (their output scan refuses URLs and
 * socket constructors) and lets each place a game runs use its own server:
 *
 * - `url`: the address an exported game connects to. Always `wss://` (an
 *   exported page is served over the internet; an unencrypted socket from it
 *   is refused).
 * - `playUrl` (optional): the address Play connects to instead, e.g. a server
 *   on the author's machine. `ws://` is allowed here only for localhost and
 *   private addresses.
 *
 * Play's page may connect exactly to the declared Play addresses (its
 * content policy lists them and no other). An export writes the addresses to
 * a deploy file beside `index.html` (`NET_DEPLOY_FILE`), which can be edited
 * on the server without exporting again; the page reads it at start and
 * refuses any address in it that is not `wss://`.
 *
 * A player-chosen endpoint (`address: 'player'`) takes the address the game
 * gives `ctx.net.open(id, { url })` at run time (a server the player typed);
 * its `url` / `playUrl`, when present, are only the default. A typed address
 * is checked by the same rules (`netPlayerUrlProblem`), stricter in Play:
 * `ws://` only to this machine by name or loopback address, since Play's
 * policy lists a LAN server only when it is declared.
 *
 * Addresses carry no user name, password, query or fragment: a token belongs
 * in the game's own login message, never in an address a policy header or a
 * deploy file shows.
 *
 * Pure: no I/O.
 */
import type { ModelErrorV2 } from './errors';
import { fieldType, fieldValue, isPlainObject, pointerSegment, unexpectedField, withFound } from './validate';

/** One declared endpoint. */
export interface NetEndpoint {
  /** What a script opens it by. */
  id: string;
  /** The address an exported game connects to (`wss://`); for a player-chosen endpoint the default (optional). */
  url?: string;
  /** The address Play connects to instead (absent: `url`). */
  playUrl?: string;
  /** `'player'`: the game passes the address at run time (absent: the declared address is the one). */
  address?: 'player';
}

/** An endpoint id: a lower-case letter, then lower-case letters, digits, `_` or `-`. */
export const NET_ENDPOINT_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** The longest address. */
export const NET_URL_MAX_LENGTH = 512;
/** The deploy file an export writes beside `index.html` (each endpoint id → its address, and the player-chosen ids). */
export const NET_DEPLOY_FILE = 'network.json';
/** The `address` value of an endpoint whose address the player chooses. */
export const NET_ADDRESS_PLAYER = 'player';

const ENDPOINT_FIELDS = ['id', 'url', 'playUrl', 'address'];

/** Which rule refused an address: its length or characters, its scheme, a user name or password, a query or fragment. */
export type NetUrlRule = 'form' | 'scheme' | 'credentials' | 'query';
/** A refused address: the rule and what the address must be instead. */
export interface NetUrlProblem {
  readonly rule: NetUrlRule;
  readonly text: string;
}

/** Whether a host name is this machine or a private network address (where Play may use `ws://`). */
export function isLocalNetHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4 !== null) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // IPv6 unique local addresses (fc00::/7).
  return /^f[cd][0-9a-f]{0,2}:/.test(h);
}

/**
 * Whether a host is this machine by the two names Play's policy lists for a
 * typed address (`localhost`, `127.0.0.1`).
 */
export function isLoopbackNetHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1';
}

/**
 * Where `ws://` is allowed: nowhere (an export), a declared Play address
 * (this machine or a private network), a typed address in Play (this machine
 * by name or loopback address only).
 */
type WsHosts = 'none' | 'local' | 'loopback';

/** The one body of the address rules (see `netUrlProblem`, `netPlayerUrlProblem`). */
function addressProblem(url: unknown, ws: WsHosts): NetUrlProblem | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > NET_URL_MAX_LENGTH) return { rule: 'form', text: `an address of 1–${NET_URL_MAX_LENGTH} characters` };
  // Characters a policy header or a JSON file would read differently.
  if (/[\s;,'"\\]/.test(url)) return { rule: 'form', text: 'an address without spaces, quotes, commas, semicolons or backslashes' };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { rule: 'form', text: 'a wss:// address' };
  }
  if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return { rule: 'scheme', text: 'a wss:// address' };
  if (u.protocol === 'ws:') {
    if (ws === 'none') return { rule: 'scheme', text: 'a wss:// address (an exported game never uses ws://)' };
    if (ws === 'local' && !isLocalNetHost(u.hostname)) return { rule: 'scheme', text: 'wss://, or ws:// only for localhost and private addresses' };
    if (ws === 'loopback' && !isLoopbackNetHost(u.hostname)) return { rule: 'scheme', text: 'wss://, or ws:// only to localhost or 127.0.0.1 in Play' };
  }
  if (u.username !== '' || u.password !== '') return { rule: 'credentials', text: 'an address without a user name or password (send a token in the game\'s own messages)' };
  if (u.search !== '' || u.hash !== '' || url.includes('?') || url.includes('#')) return { rule: 'query', text: 'an address without a query or fragment' };
  return null;
}

/**
 * Why an address cannot be an endpoint's (null: it can). `local` allows
 * `ws://` for localhost and private addresses (Play only).
 */
export function netUrlProblem(url: unknown, local: boolean): string | null {
  return addressProblem(url, local ? 'local' : 'none')?.text ?? null;
}

/**
 * Why an address a player typed cannot be connected to (null: it can), by
 * rule. `inPlay`: `ws://` to `localhost` or `127.0.0.1` too (an export:
 * `wss://` only). The socket is given the parsed address (`new URL(url).href`).
 */
export function netPlayerUrlProblem(url: unknown, inPlay: boolean): NetUrlProblem | null {
  return addressProblem(url, inPlay ? 'loopback' : 'none');
}

/** Validate `content.netEndpoints`: a list of { id, url, playUrl?, address? } with unique ids (`url` optional for a player-chosen one). */
export function validateNetEndpoints(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(v)) {
    errors.push(fieldType(path, v, 'array of { id, url, playUrl?, address? }'));
    return;
  }
  const seen = new Set<string>();
  v.forEach((e, i) => {
    const p = `${path}/${i}`;
    if (!isPlainObject(e)) {
      errors.push(fieldType(p, e, 'object { id, url, playUrl?, address? }'));
      return;
    }
    for (const k of Object.keys(e)) if (!ENDPOINT_FIELDS.includes(k)) errors.push(unexpectedField(`${p}/${pointerSegment(k)}`, k, 'id, url, playUrl (optional), address (optional)'));
    const player = e['address'] === NET_ADDRESS_PLAYER;
    if (e['address'] !== undefined && !player) errors.push(fieldValue(`${p}/address`, e['address'], `"${NET_ADDRESS_PLAYER}" or absent`, 'who chooses the address: the player, or the project (absent)'));
    const id = e['id'];
    if (typeof id !== 'string' || !NET_ENDPOINT_ID_RE.test(id)) errors.push(fieldValue(`${p}/id`, id, '^[a-z][a-z0-9_-]{0,31}$', 'an endpoint id is a lower-case name'));
    else if (seen.has(id)) errors.push(withFound({ code: 'id_duplicate', path: `${p}/id`, message: 'two endpoints use the same id', expected: 'a unique endpoint id' } as ModelErrorV2, id));
    else seen.add(id);
    if (e['url'] !== undefined || !player) {
      const why = netUrlProblem(e['url'], false);
      if (why !== null) errors.push(fieldValue(`${p}/url`, e['url'], why, 'the address an exported game connects to'));
    }
    if (e['playUrl'] !== undefined) {
      const whyPlay = netUrlProblem(e['playUrl'], true);
      if (whyPlay !== null) errors.push(fieldValue(`${p}/playUrl`, e['playUrl'], whyPlay, 'the address Play connects to'));
    }
  });
}

/** The canonical list: field by field, in id order. */
export function canonicalNetEndpoints(list: readonly NetEndpoint[]): NetEndpoint[] {
  return [...list]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) => ({ id: e.id, ...(e.url !== undefined ? { url: e.url } : {}), ...(e.playUrl !== undefined ? { playUrl: e.playUrl } : {}), ...(e.address !== undefined ? { address: e.address } : {}) }));
}

/** The ids of the endpoints whose address the player chooses, in id order. */
export function netPlayerEndpointIds(list: readonly NetEndpoint[]): string[] {
  return canonicalNetEndpoints(list)
    .filter((e) => e.address === NET_ADDRESS_PLAYER)
    .map((e) => e.id);
}

/**
 * The deploy file's bytes for an export: `{ "endpoints": { id: url }, "player": [id] }` (the export addresses; a
 * player-chosen endpoint's default when it has one, and its id in `player`).
 */
export function netDeployFileText(list: readonly NetEndpoint[]): string {
  const endpoints: Record<string, string> = {};
  for (const e of canonicalNetEndpoints(list)) if (e.url !== undefined) endpoints[e.id] = e.url;
  return `${JSON.stringify({ endpoints, player: netPlayerEndpointIds(list) }, null, 2)}\n`;
}

/**
 * Read a deploy file (an exported page, at start): the addresses by id, the
 * player-chosen ids, and a line for each entry it refuses (not an endpoint
 * id, or not a `wss://` address). A file that is not that shape gives no
 * endpoints and one line.
 */
export function parseNetDeployFile(text: string): { endpoints: Record<string, string>; player: string[]; problems: string[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { endpoints: {}, player: [], problems: [`${NET_DEPLOY_FILE} is not JSON`] };
  }
  const map = isPlainObject(doc) ? doc['endpoints'] : undefined;
  if (!isPlainObject(map)) return { endpoints: {}, player: [], problems: [`${NET_DEPLOY_FILE} has no "endpoints" object`] };
  const endpoints: Record<string, string> = {};
  const player: string[] = [];
  const problems: string[] = [];
  const ids = isPlainObject(doc) ? doc['player'] : undefined;
  if (!Array.isArray(ids)) problems.push(`${NET_DEPLOY_FILE} has no "player" list (the endpoints whose address the player chooses; [] for none)`);
  else {
    for (const id of ids) {
      if (typeof id !== 'string' || !NET_ENDPOINT_ID_RE.test(id)) problems.push(`${NET_DEPLOY_FILE}: "player" entry "${String(id).slice(0, 40)}" is not an endpoint id`);
      else if (!player.includes(id)) player.push(id);
    }
  }
  for (const [id, url] of Object.entries(map)) {
    if (!NET_ENDPOINT_ID_RE.test(id)) {
      problems.push(`${NET_DEPLOY_FILE}: "${id.slice(0, 40)}" is not an endpoint id`);
      continue;
    }
    const why = netUrlProblem(url, false);
    if (why !== null) problems.push(`${NET_DEPLOY_FILE}: endpoint "${id}" is refused: ${why}`);
    else endpoints[id] = url as string;
  }
  return { endpoints, player, problems };
}
