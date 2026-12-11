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
  /** The address an exported game connects to (`wss://`). */
  url: string;
  /** The address Play connects to instead (absent: `url`). */
  playUrl?: string;
}

/** An endpoint id: a lower-case letter, then lower-case letters, digits, `_` or `-`. */
export const NET_ENDPOINT_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** The longest address. */
export const NET_URL_MAX_LENGTH = 512;
/** The deploy file an export writes beside `index.html` (each endpoint id → its address). */
export const NET_DEPLOY_FILE = 'network.json';

const ENDPOINT_FIELDS = ['id', 'url', 'playUrl'];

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
 * Why an address cannot be an endpoint's (null: it can). `local` allows
 * `ws://` for localhost and private addresses (Play only).
 */
export function netUrlProblem(url: unknown, local: boolean): string | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > NET_URL_MAX_LENGTH) return `an address of 1–${NET_URL_MAX_LENGTH} characters`;
  // Characters a policy header or a JSON file would read differently.
  if (/[\s;,'"\\]/.test(url)) return 'an address without spaces, quotes, commas, semicolons or backslashes';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'a wss:// address';
  }
  if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return 'a wss:// address';
  if (u.protocol === 'ws:' && !(local && isLocalNetHost(u.hostname))) return local ? 'wss://, or ws:// only for localhost and private addresses' : 'a wss:// address (an exported game never uses ws://)';
  if (u.username !== '' || u.password !== '') return 'an address without a user name or password (send a token in the game\'s own messages)';
  if (u.search !== '' || u.hash !== '' || url.includes('?') || url.includes('#')) return 'an address without a query or fragment';
  return null;
}

/** Validate `content.netEndpoints`: a list of { id, url, playUrl? } with unique ids. */
export function validateNetEndpoints(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(v)) {
    errors.push(fieldType(path, v, 'array of { id, url, playUrl? }'));
    return;
  }
  const seen = new Set<string>();
  v.forEach((e, i) => {
    const p = `${path}/${i}`;
    if (!isPlainObject(e)) {
      errors.push(fieldType(p, e, 'object { id, url, playUrl? }'));
      return;
    }
    for (const k of Object.keys(e)) if (!ENDPOINT_FIELDS.includes(k)) errors.push(unexpectedField(`${p}/${pointerSegment(k)}`, k, 'id, url, playUrl (optional)'));
    const id = e['id'];
    if (typeof id !== 'string' || !NET_ENDPOINT_ID_RE.test(id)) errors.push(fieldValue(`${p}/id`, id, '^[a-z][a-z0-9_-]{0,31}$', 'an endpoint id is a lower-case name'));
    else if (seen.has(id)) errors.push(withFound({ code: 'id_duplicate', path: `${p}/id`, message: 'two endpoints use the same id', expected: 'a unique endpoint id' } as ModelErrorV2, id));
    else seen.add(id);
    const why = netUrlProblem(e['url'], false);
    if (why !== null) errors.push(fieldValue(`${p}/url`, e['url'], why, 'the address an exported game connects to'));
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
    .map((e) => ({ id: e.id, url: e.url, ...(e.playUrl !== undefined ? { playUrl: e.playUrl } : {}) }));
}

/** The deploy file's bytes for an export: `{ "endpoints": { id: url } }` (the export addresses). */
export function netDeployFileText(list: readonly NetEndpoint[]): string {
  const endpoints: Record<string, string> = {};
  for (const e of canonicalNetEndpoints(list)) endpoints[e.id] = e.url;
  return `${JSON.stringify({ endpoints }, null, 2)}\n`;
}

/**
 * Read a deploy file (an exported page, at start): the addresses by id, and
 * a line for each entry it refuses (not an endpoint id, or not a `wss://`
 * address). A file that is not that shape gives no endpoints and one line.
 */
export function parseNetDeployFile(text: string): { endpoints: Record<string, string>; problems: string[] } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { endpoints: {}, problems: [`${NET_DEPLOY_FILE} is not JSON`] };
  }
  const map = isPlainObject(doc) ? doc['endpoints'] : undefined;
  if (!isPlainObject(map)) return { endpoints: {}, problems: [`${NET_DEPLOY_FILE} has no "endpoints" object`] };
  const endpoints: Record<string, string> = {};
  const problems: string[] = [];
  for (const [id, url] of Object.entries(map)) {
    if (!NET_ENDPOINT_ID_RE.test(id)) {
      problems.push(`${NET_DEPLOY_FILE}: "${id.slice(0, 40)}" is not an endpoint id`);
      continue;
    }
    const why = netUrlProblem(url, false);
    if (why !== null) problems.push(`${NET_DEPLOY_FILE}: endpoint "${id}" is refused: ${why}`);
    else endpoints[id] = url as string;
  }
  return { endpoints, problems };
}
