/**
 * What the host asks of a game's online part, as the frame of a step carries
 * it (`ActionFrame.online`): a recording holds it, so it joins and leaves at
 * the same steps again. A password stays beside the queue and is in no frame.
 */
import { MAX_LOCAL_PLAYERS } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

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

export type OnlineEntry = OnlineJoinEntry | OnlineLeaveEntry;

/** Entries one frame carries; more wait for the next. */
export const MAX_FRAME_ONLINE_ENTRIES = 8;
/** The longest address of a server. */
export const ONLINE_ADDRESS_MAX = 512;

const KEYS: Readonly<Record<OnlineEntry['op'], readonly string[]>> = { join: ['op', 'address', 'names'], leave: ['op'] };

type Fail = { readonly ok: false; readonly field: string; readonly message: string };

/** Validate one entry (a frozen copy). */
export function validateOnlineEntry(raw: unknown): { readonly ok: true; readonly entry: OnlineEntry } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: '', message: 'an online entry is { op, … }' };
  const op = raw['op'];
  if (op !== 'join' && op !== 'leave') return { ok: false, field: 'op', message: 'an online entry is a join or a leave' };
  for (const k of Object.keys(raw)) if (!KEYS[op].includes(k)) return { ok: false, field: k, message: `unknown field "${k}" in a ${op} entry` };
  if (op === 'leave') return { ok: true, entry: Object.freeze({ op }) };
  const { address, names } = raw;
  if (typeof address !== 'string' || address.length === 0 || address.length > ONLINE_ADDRESS_MAX) return { ok: false, field: 'address', message: `an address is text of 1 to ${ONLINE_ADDRESS_MAX} characters` };
  if (names !== undefined && (!Array.isArray(names) || names.length < 1 || names.length > MAX_LOCAL_PLAYERS || !names.every((n) => typeof n === 'string' && n.length <= PLAYER_NAME_MAX))) return { ok: false, field: 'names', message: `names are 1 to ${MAX_LOCAL_PLAYERS} texts of at most ${PLAYER_NAME_MAX} characters` };
  return { ok: true, entry: Object.freeze({ op, address, ...(names !== undefined ? { names: Object.freeze([...(names as string[])]) } : {}) }) };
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
