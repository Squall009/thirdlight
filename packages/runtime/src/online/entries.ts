/**
 * What the host asks and tells a game's online part, as the frame of a step
 * carries it (`ActionFrame.online`): a recording holds it, so it joins and
 * leaves at the same steps again. A password stays beside the queue and is in
 * no frame.
 */
import { MAX_LOCAL_PLAYERS, MAX_PLAYERS } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import type { OnlineGameFound, OnlineHosted } from '../types-online';
import { PLAYER_NAME_MAX } from './messages';

/** Join a server. */
export interface OnlineJoinEntry {
  readonly op: 'join';
  readonly address: string;
  readonly names?: readonly string[];
}

/** Leave it. */
export interface OnlineLeaveEntry {
  readonly op: 'leave';
}

/** How the server this machine started beside its game is (`hosted` null: there is none any more); once it is open the game joins it at `address`, its players called `names`. */
export interface OnlineHostedEntry {
  readonly op: 'hosted';
  readonly hosted: OnlineHosted | null;
  readonly address?: string;
  readonly names?: readonly string[];
}

/** The games found on the local network now. */
export interface OnlineGamesEntry {
  readonly op: 'games';
  readonly games: readonly OnlineGameFound[];
}

export type OnlineEntry = OnlineJoinEntry | OnlineLeaveEntry | OnlineHostedEntry | OnlineGamesEntry;

/** Entries one frame carries; more wait for the next. */
export const MAX_FRAME_ONLINE_ENTRIES = 8;
/** The longest address of a server. */
export const ONLINE_ADDRESS_MAX = 512;
/** Games of the local network that are listed. */
export const ONLINE_GAMES_MAX = 64;
const TEXT_MAX = 256;

const KEYS: Readonly<Record<OnlineEntry['op'], readonly string[]>> = { join: ['op', 'address', 'names'], leave: ['op'], hosted: ['op', 'hosted', 'address', 'names'], games: ['op', 'games'] };
const isText = (v: unknown, most = TEXT_MAX): v is string => typeof v === 'string' && v.length <= most;
const isCount = (v: unknown, most: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= most;

function hostedOf(v: unknown): OnlineHosted | null {
  if (!isPlainObject(v) || (v['state'] !== 'starting' && v['state'] !== 'open' && v['state'] !== 'failed') || !isCount(v['port'], 65_535) || !isText(v['message'])) return null;
  return Object.freeze({ state: v['state'], port: v['port'], message: v['message'] });
}

function gameOf(v: unknown): OnlineGameFound | null {
  if (!isPlainObject(v) || !isText(v['name']) || !isText(v['address'], ONLINE_ADDRESS_MAX) || !isCount(v['players'], MAX_PLAYERS) || !isCount(v['maxPlayers'], MAX_PLAYERS) || typeof v['locked'] !== 'boolean' || typeof v['fits'] !== 'boolean') return null;
  return Object.freeze({ name: v['name'], address: v['address'], players: v['players'], maxPlayers: v['maxPlayers'], locked: v['locked'], fits: v['fits'] });
}

type Fail = { readonly ok: false; readonly field: string; readonly message: string };

/** Validate one entry (a frozen copy). */
export function validateOnlineEntry(raw: unknown): { readonly ok: true; readonly entry: OnlineEntry } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: '', message: 'an online entry is { op, … }' };
  const op = raw['op'];
  if (op !== 'join' && op !== 'leave' && op !== 'hosted' && op !== 'games') return { ok: false, field: 'op', message: `an online entry is one of ${Object.keys(KEYS).join(', ')}` };
  for (const k of Object.keys(raw)) if (!KEYS[op].includes(k)) return { ok: false, field: k, message: `unknown field "${k}" in a ${op} entry` };
  if (op === 'leave') return { ok: true, entry: Object.freeze({ op }) };
  const { address, names } = raw;
  if (names !== undefined && (!Array.isArray(names) || names.length < 1 || names.length > MAX_LOCAL_PLAYERS || !names.every((n) => typeof n === 'string' && n.length <= PLAYER_NAME_MAX))) return { ok: false, field: 'names', message: `names are 1 to ${MAX_LOCAL_PLAYERS} texts of at most ${PLAYER_NAME_MAX} characters` };
  const called = names !== undefined ? { names: Object.freeze([...(names as string[])]) } : {};
  if (op === 'games') {
    const games = Array.isArray(raw['games']) && raw['games'].length <= ONLINE_GAMES_MAX ? raw['games'].map(gameOf) : [null];
    if (games.includes(null)) return { ok: false, field: 'games', message: `games is a list of at most ${ONLINE_GAMES_MAX} { name, address, players, maxPlayers, locked, fits }` };
    return { ok: true, entry: Object.freeze({ op, games: Object.freeze(games as OnlineGameFound[]) }) };
  }
  if (op === 'hosted') {
    const hosted = raw['hosted'] === null ? null : hostedOf(raw['hosted']);
    if (hosted === null && raw['hosted'] !== null) return { ok: false, field: 'hosted', message: 'hosted is null or { state: starting | open | failed, port, message }' };
    if (address !== undefined && !isText(address, ONLINE_ADDRESS_MAX)) return { ok: false, field: 'address', message: 'address is where the game joins it' };
    return { ok: true, entry: Object.freeze({ op, hosted, ...(address !== undefined ? { address } : {}), ...called }) };
  }
  if (typeof address !== 'string' || address.length === 0 || address.length > ONLINE_ADDRESS_MAX) return { ok: false, field: 'address', message: `an address is text of 1 to ${ONLINE_ADDRESS_MAX} characters` };
  return { ok: true, entry: Object.freeze({ op, address, ...called }) };
}

/** Validate a frame's `online` (frozen copies, in order). */
export function validateOnlineEntries(raw: unknown): { readonly ok: true; readonly entries: readonly OnlineEntry[] } | Fail {
  if (!Array.isArray(raw) || raw.length > MAX_FRAME_ONLINE_ENTRIES) return { ok: false, field: 'online', message: `online is a list of at most ${MAX_FRAME_ONLINE_ENTRIES} entries` };
  const entries: OnlineEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const e = validateOnlineEntry(raw[i]);
    if (!e.ok) return { ok: false, field: `online/${i}${e.field === '' ? '' : `/${e.field}`}`, message: e.message };
    entries.push(e.entry);
  }
  return { ok: true, entries: Object.freeze(entries) };
}
