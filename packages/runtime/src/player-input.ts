/**
 * Several players in one step's input: a frame's `players` (what everybody
 * but the first local player does) and `roster` (who joined, who left, and
 * which character a player drives).
 *
 * A player has a **slot**, a number from 1 that is the same on every machine
 * of the game. The frame's own `actions`, `pointer` and `press` are the first
 * local player's, whichever slot that is; every other player's are under
 * their slot, with the same action names. A slot listed under `players` wins
 * over the frame's own fields, so a frame made just before the first local
 * player changed still says whose input is whose.
 *
 * Both ride on the frame because they come from outside the simulation (a
 * gamepad, a server): a recording that holds them replays the same game.
 */
import { MAX_PLAYERS } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { validateActionValues, validateInputPress, validatePointerSample, type ActionValue, type InputPress, type PointerSample } from './input-values';

/** One player's input in a step (each part absent: as a frame's own). */
export interface PlayerInput {
  readonly actions?: Readonly<Record<string, ActionValue>>;
  readonly pointer?: PointerSample;
  readonly press?: InputPress;
}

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
const SLOT_KEY_RE = /^[1-9][0-9]?$/;
/** The longest object id an entry names (a scene object's or a spawned copy's). */
const MAX_ENTITY_ID = 128;

const hasOwn = Object.prototype.hasOwnProperty;
const PLAYER_KEYS = ['actions', 'pointer', 'press'];
const ENTRY_KEYS: Readonly<Record<RosterEntry['op'], readonly string[]>> = { join: ['op', 'slot', 'id', 'name', 'local', 'character'], leave: ['op', 'slot'], drive: ['op', 'slot', 'entityId'] };

type Fail = { ok: false; field: string; message: string };

const isSlot = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_PLAYERS;

/** Why a text cannot be a player's name (null: it can): its length, or a character that is not printed. */
export function playerNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > MAX_PLAYER_NAME) return `a player's name is text of at most ${MAX_PLAYER_NAME} characters`;
  return /\p{Cc}/u.test(name) ? "a player's name has no control characters" : null;
}

/** One player's input, validated and frozen (the parts of `previous` that are equal are kept, as a frame's own are). */
function validatePlayerInput(raw: unknown, previous: PlayerInput | undefined, at: string): { ok: true; input: PlayerInput } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: at, message: "a player's input is { actions?, pointer?, press? }" };
  for (const k in raw) if (hasOwn.call(raw, k) && !PLAYER_KEYS.includes(k)) return { ok: false, field: `${at}/${k}`, message: `unknown field "${k}" in a player's input` };
  let actions: Readonly<Record<string, ActionValue>> | undefined;
  if (raw['actions'] !== undefined) {
    const a = validateActionValues(raw['actions'], previous?.actions);
    if (!a.ok) return { ok: false, field: `${at}/${a.field}`, message: a.message };
    actions = a.actions;
  }
  let pointer: PointerSample | undefined;
  if (raw['pointer'] !== undefined) {
    const p = validatePointerSample(raw['pointer']);
    if (!p.ok) return { ok: false, field: `${at}/pointer${p.field === '' ? '' : `/${p.field}`}`, message: p.message };
    pointer = p.pointer;
  }
  let press: InputPress | undefined;
  if (raw['press'] !== undefined) {
    const p = validateInputPress(raw['press']);
    if (!p.ok) return { ok: false, field: `${at}/${p.field}`, message: p.message };
    press = p.press;
  }
  if (previous !== undefined && previous.actions === actions && previous.pointer === undefined && previous.press === undefined && pointer === undefined && press === undefined) return { ok: true, input: previous };
  return { ok: true, input: Object.freeze({ ...(actions !== undefined ? { actions } : {}), ...(pointer !== undefined ? { pointer } : {}), ...(press !== undefined ? { press } : {}) }) };
}

/** Validate a frame's `players`: a slot (`'1'` to `MAX_PLAYERS`) to what that player does this step. */
export function validatePlayerInputs(raw: unknown, previous: Readonly<Record<string, PlayerInput>> | undefined): { ok: true; players: Readonly<Record<string, PlayerInput>> } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: 'players', message: "players maps slots to a player's input" };
  const out: Record<string, PlayerInput> = {};
  for (const key in raw) {
    if (!hasOwn.call(raw, key)) continue;
    if (!SLOT_KEY_RE.test(key) || !isSlot(Number(key))) return { ok: false, field: `players/${key}`, message: `players is keyed by slots 1-${MAX_PLAYERS}` };
    const p = validatePlayerInput(raw[key], previous?.[key], `players/${key}`);
    if (!p.ok) return p;
    out[key] = p.input;
  }
  return { ok: true, players: Object.freeze(out) };
}

/** Validate one roster entry (a frozen copy). */
export function validateRosterEntry(raw: unknown): { ok: true; entry: RosterEntry } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: '', message: 'a roster entry is { op, slot, … }' };
  const op = raw['op'];
  if (op !== 'join' && op !== 'leave' && op !== 'drive') return { ok: false, field: 'op', message: 'a roster entry is a join, a leave or a drive' };
  for (const k in raw) if (hasOwn.call(raw, k) && !ENTRY_KEYS[op].includes(k)) return { ok: false, field: k, message: `unknown field "${k}" in a ${op} entry` };
  const slot = raw['slot'];
  if (!isSlot(slot)) return { ok: false, field: 'slot', message: `slot is an integer 1-${MAX_PLAYERS}` };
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
