/**
 * Who comes into a game, who goes and what a player drives: the entries a
 * step's input frame carries (`roster`), and who is there when a game starts
 * (a play's start options, a recording's header).
 *
 * They are data every part of the engine speaks: the runtime applies them,
 * a server names the players with them, a tool that plays the game sends
 * them, and a recording holds them.
 *
 * Pure: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import { isPlayerSlot, MAX_LOCAL_PLAYERS, MAX_PLAYERS } from './players';

/** A player comes into the game. */
export interface RosterJoinEntry {
  readonly op: 'join';
  readonly slot: number;
  /** A short text that stays one person's across reconnects (`local-1` for a player at this machine). */
  readonly id: string;
  /** The name shown for them ('' for none). */
  readonly name: string;
  /** Whether they play on this machine (their view is drawn here and their devices are read here). */
  readonly local: boolean;
  /**
   * `given`: they have no character until a `drive` entry hands them one (a
   * client whose server sends the copy). Absent: the game gives them theirs,
   * the one placed for their slot or a copy of the project's character prefab.
   */
  readonly character?: 'given';
}

/** A player goes. */
export interface RosterLeaveEntry {
  readonly op: 'leave';
  readonly slot: number;
}

/** A player drives another character from now on (null: none). */
export interface RosterDriveEntry {
  readonly op: 'drive';
  readonly slot: number;
  readonly entityId: string | null;
}

export type RosterEntry = RosterJoinEntry | RosterLeaveEntry | RosterDriveEntry;

/** Roster entries one frame carries (a whole game coming in at once: everybody joins and is handed a character); more wait for the next. */
export const MAX_ROSTER_ENTRIES = 2 * MAX_PLAYERS;
/** The longest player name (it is drawn over a head or in a list). */
export const MAX_PLAYER_NAME = 32;
/** A player's id. */
export const PLAYER_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** The longest object id an entry names (a scene object's or a spawned copy's). */
const MAX_ENTITY_ID = 128;

const hasOwn = Object.prototype.hasOwnProperty;
const ENTRY_KEYS: Readonly<Record<RosterEntry['op'], readonly string[]>> = { join: ['op', 'slot', 'id', 'name', 'local', 'character'], leave: ['op', 'slot'], drive: ['op', 'slot', 'entityId'] };

type Fail = { ok: false; field: string; message: string };

/** Why a text cannot be a player's name (null: it can): its length, or a character that is not printed. */
export function playerNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > MAX_PLAYER_NAME) return `a player's name is text of at most ${MAX_PLAYER_NAME} characters`;
  return /\p{Cc}/u.test(name) ? "a player's name has no control characters" : null;
}

/** Validate one roster entry (a frozen copy). */
export function validateRosterEntry(raw: unknown): { ok: true; entry: RosterEntry } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: '', message: 'a roster entry is { op, slot, … }' };
  const op = raw['op'];
  if (op !== 'join' && op !== 'leave' && op !== 'drive') return { ok: false, field: 'op', message: 'a roster entry is a join, a leave or a drive' };
  for (const k in raw) if (hasOwn.call(raw, k) && !ENTRY_KEYS[op].includes(k)) return { ok: false, field: k, message: `unknown field "${k}" in a ${op} entry` };
  const slot = raw['slot'];
  if (!isPlayerSlot(slot)) return { ok: false, field: 'slot', message: `slot is an integer 1-${MAX_PLAYERS}` };
  if (op === 'leave') return { ok: true, entry: Object.freeze({ op, slot }) };
  if (op === 'drive') {
    const entityId = raw['entityId'];
    if (entityId !== null && (typeof entityId !== 'string' || entityId.length === 0 || entityId.length > MAX_ENTITY_ID)) return { ok: false, field: 'entityId', message: 'entityId is an object id, or null for none' };
    return { ok: true, entry: Object.freeze({ op, slot, entityId }) };
  }
  const { id, name, local, character } = raw;
  if (typeof id !== 'string' || !PLAYER_ID_RE.test(id)) return { ok: false, field: 'id', message: "a player's id is 1-64 of A-Z a-z 0-9 _ . : -" };
  const nameProblem = playerNameProblem(name);
  if (nameProblem !== null) return { ok: false, field: 'name', message: nameProblem };
  if (typeof local !== 'boolean') return { ok: false, field: 'local', message: 'local is true or false' };
  if (character !== undefined && character !== 'given') return { ok: false, field: 'character', message: "character is 'given' or absent" };
  return { ok: true, entry: Object.freeze({ op, slot, id, name: name as string, local, ...(character !== undefined ? { character: 'given' as const } : {}) }) };
}

/** Validate a frame's `roster` (frozen copies, in order). */
export function validateRoster(raw: unknown): { ok: true; entries: readonly RosterEntry[] } | Fail {
  if (!Array.isArray(raw) || raw.length > MAX_ROSTER_ENTRIES) return { ok: false, field: 'roster', message: `roster is a list of at most ${MAX_ROSTER_ENTRIES} entries` };
  const entries: RosterEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const e = validateRosterEntry(raw[i]);
    if (!e.ok) return { ok: false, field: `roster/${i}${e.field === '' ? '' : `/${e.field}`}`, message: e.message };
    entries.push(e.entry);
  }
  return { ok: true, entries: Object.freeze(entries) };
}

/** The id of a player who plays at this machine under a slot (a server gives its players ids of its own). */
export function localPlayerId(slot: number): string {
  return `local-${slot}`;
}

/** A player sits down at this machine. */
export function localJoin(slot: number, name = ''): RosterJoinEntry {
  return Object.freeze({ op: 'join', slot, id: localPlayerId(slot), name, local: true });
}

/** An entry as a tool writes it: a join needs its slot alone and is then a player's at this machine (validated, frozen). */
export function completeRosterEntry(raw: unknown): { ok: true; entry: RosterEntry } | Fail {
  if (!isPlainObject(raw) || raw['op'] !== 'join' || !isPlayerSlot(raw['slot'])) return validateRosterEntry(raw);
  return validateRosterEntry({ ...localJoin(raw['slot']), ...raw });
}

/**
 * Who is there when a game starts, from what a tool says: how many play at
 * this machine, or each of them (`{ slot }`, with a name when they have one;
 * a recording's also say who plays elsewhere).
 */
export function startingRoster(raw: unknown): { ok: true; players: readonly RosterJoinEntry[] } | Fail {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0 || raw > MAX_LOCAL_PLAYERS) return { ok: false, field: '', message: `at most ${MAX_LOCAL_PLAYERS} players play on one machine` };
    return { ok: true, players: Object.freeze(Array.from({ length: raw }, (_, i) => localJoin(i + 1))) };
  }
  if (!Array.isArray(raw) || raw.length > MAX_PLAYERS) return { ok: false, field: '', message: `the players at the start are a number, or a list of at most ${MAX_PLAYERS} { slot, name?, … }` };
  const players: RosterJoinEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const e = completeRosterEntry(isPlainObject(raw[i]) ? { ...(raw[i] as Record<string, unknown>), op: 'join' } : raw[i]);
    if (!e.ok) return { ok: false, field: `${i}${e.field === '' ? '' : `/${e.field}`}`, message: e.message };
    const join = e.entry as RosterJoinEntry;
    if (players.some((p) => p.slot === join.slot)) return { ok: false, field: `${i}/slot`, message: `player ${join.slot} is listed twice` };
    players.push(join);
  }
  return { ok: true, players: Object.freeze(players) };
}
