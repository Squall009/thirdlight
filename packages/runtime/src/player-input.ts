/**
 * Several players in one step's input: a frame's `players`, what everybody
 * but the first local player does. Who joined, who left and which character
 * a player drives is the frame's `roster` (its entries are project-model's
 * `roster.ts`).
 *
 * A player has a **slot**, a number from 1 that is the same on every machine
 * of the game. The frame's own `actions`, `pointer`, `press` and `touch` are the first
 * local player's, whichever slot that is; every other player's are under
 * their slot, with the same action names. A slot listed under `players` wins
 * over the frame's own fields, so a frame made just before the first local
 * player changed still says whose input is whose.
 *
 * Both ride on the frame because they come from outside the simulation (a
 * gamepad, a server): a recording that holds them replays the same game.
 */
import { isPlayerSlot, MAX_PLAYERS } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { validateActionValues, validateInputPress, validatePointerSample, validateTouches, type ActionValue, type InputPress, type PointerSample, type TouchSample } from './input-values';

/** One player's input in a step (each part absent: as a frame's own). */
export interface PlayerInput {
  readonly actions?: Readonly<Record<string, ActionValue>>;
  readonly pointer?: PointerSample;
  readonly press?: InputPress;
  readonly touch?: readonly TouchSample[];
}

const SLOT_KEY_RE = /^[1-9][0-9]?$/;

const hasOwn = Object.prototype.hasOwnProperty;
const PLAYER_KEYS = ['actions', 'pointer', 'press', 'touch'];

type Fail = { ok: false; field: string; message: string };

const onlyActions = (input: PlayerInput): boolean => input.pointer === undefined && input.press === undefined && input.touch === undefined;

/** One player's input, validated and frozen (the parts of `previous` that are equal are kept, as a frame's own are). */
function validatePlayerInput(raw: unknown, previous: PlayerInput | undefined, at: string): { ok: true; input: PlayerInput } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: at, message: "a player's input is { actions?, pointer?, press?, touch? }" };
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
  let touch: readonly TouchSample[] | undefined;
  if (raw['touch'] !== undefined) {
    const t = validateTouches(raw['touch']);
    if (!t.ok) return { ok: false, field: `${at}/${t.field}`, message: t.message };
    touch = t.touches;
  }
  if (previous !== undefined && previous.actions === actions && onlyActions(previous) && pointer === undefined && press === undefined && touch === undefined) return { ok: true, input: previous };
  return { ok: true, input: Object.freeze({ ...(actions !== undefined ? { actions } : {}), ...(pointer !== undefined ? { pointer } : {}), ...(press !== undefined ? { press } : {}), ...(touch !== undefined ? { touch } : {}) }) };
}

/** Validate a frame's `players`: a slot (`'1'` to `MAX_PLAYERS`) to what that player does this step. */
export function validatePlayerInputs(raw: unknown, previous: Readonly<Record<string, PlayerInput>> | undefined): { ok: true; players: Readonly<Record<string, PlayerInput>> } | Fail {
  if (!isPlainObject(raw)) return { ok: false, field: 'players', message: "players maps slots to a player's input" };
  const out: Record<string, PlayerInput> = {};
  for (const key in raw) {
    if (!hasOwn.call(raw, key)) continue;
    if (!SLOT_KEY_RE.test(key) || !isPlayerSlot(Number(key))) return { ok: false, field: `players/${key}`, message: `players is keyed by slots 1-${MAX_PLAYERS}` };
    const p = validatePlayerInput(raw[key], previous?.[key], `players/${key}`);
    if (!p.ok) return p;
    out[key] = p.input;
  }
  return { ok: true, players: Object.freeze(out) };
}
