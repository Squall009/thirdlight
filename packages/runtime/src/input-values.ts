/**
 * What one player's input in a step is made of: the named actions, the
 * pointer, the key or button that went down, and the fingers on a gamepad's
 * touchpad. A frame carries these for
 * the first local player as its own fields and for everybody else under
 * `players` (player-input.ts), checked by the same rules.
 */
import { INPUT_ACTIONS_BOUND, MAX_ACTION_VALUE, MAX_PIXEL_AMOUNT, MOVE_QUANTUM, quantizeMove } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { KEY_CODE_RE } from './input-status';

/** The four jump phases. */
export type JumpPhase = 'none' | 'pressed' | 'held' | 'released';

/** Canonical `JumpPhase` order. */
export const JUMP_PHASES: readonly JumpPhase[] = ['none', 'pressed', 'held', 'released'];

/** One input action's value in a step. */
export interface ActionValue {
  readonly v: number;
  readonly x?: number;
  readonly y?: number;
  readonly p: JumpPhase;
  /**
   * Set when the value is an amount per sample (pointer movement, wheel)
   * rather than a level: a further step of the same sample sees 0, and two
   * samples merged before a step add up. 1: percent of the view, or the
   * wheel's notches; 2: hundreds of pixels (a movement bound with the unit
   * `pixels`), which may reach `MAX_PIXEL_AMOUNT`.
   */
  readonly i?: 1 | 2;
}

/**
 * One pointer sample. Positions are fractions of the game view
 * (x 0 left → 1 right, y 0 top → 1 bottom — the camera's screen
 * coordinates), quantized to 1e-4; with a locked cursor the position is the
 * view's centre and only the movement counts. Buttons are bits: 1 left,
 * 2 right, 4 middle.
 */
export interface PointerSample {
  readonly x: number;
  readonly y: number;
  /** Movement since the last sample, as fractions of the view's width / height (y down); absent 0. */
  readonly dx?: number;
  readonly dy?: number;
  /** Wheel notches since the last sample (positive towards the user); absent 0. */
  readonly wheel?: number;
  /** Buttons held now (bits); absent 0. */
  readonly buttons?: number;
  /** Buttons that went down / up since the last sample (a click between two samples sets both); absent 0. The runtime also derives them from `buttons`. */
  readonly pressed?: number;
  readonly released?: number;
  /** The pointer is over the game view; absent true. */
  readonly over?: boolean;
  /** The cursor is locked (hidden, held in the view); absent false. */
  readonly locked?: boolean;
  /**
   * The pointer is over a UI element that takes it (a project UI
   * document's button, input or modal backdrop, the engine pause panel) — a
   * press there went to the UI, not the game; absent false.
   */
  readonly overUi?: boolean;
}

/**
 * A button that went down (`ctx.input.anyPressed()`): its device and code —
 * a key's `KeyboardEvent.code` (`KeyK`, `Space`), a mouse button (`left`,
 * `right`, `middle`) or a standard-layout pad button (`button0` … `button31`).
 */
export interface InputPress {
  readonly device: 'keyboard' | 'mouse' | 'gamepad';
  readonly code: string;
}

/**
 * A finger on the player's gamepad's touchpad. Its place is a share of the
 * touchpad from the top left, quantized to 1e-4.
 */
export interface TouchSample {
  /** The same for as long as the finger stays down. */
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** Movement since the last sample, as shares of the touchpad's width / height (y down); absent 0. */
  readonly dx?: number;
  readonly dy?: number;
}
/** Fingers a touchpad tells apart at once. */
export const MAX_TOUCHES = 2;
const TOUCH_ID_MAX = 255;
const TOUCH_KEYS = new Set(['id', 'x', 'y', 'dx', 'dy']);

/** The pointer's button bits (DOM `buttons`). */
export const POINTER_BUTTON_BITS = Object.freeze({ left: 1, right: 2, middle: 4 } as const);
const POINTER_KEYS = new Set(['x', 'y', 'dx', 'dy', 'wheel', 'buttons', 'pressed', 'released', 'over', 'locked', 'overUi']);

/** Most named actions in a frame: as many as a project's input settings can name. */
export const MAX_FRAME_ACTIONS = INPUT_ACTIONS_BOUND;
const ACTION_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

// Movement quantization: the model's step and rounding.
export { MOVE_QUANTUM, quantizeMove };

const hasOwn = Object.prototype.hasOwnProperty;

function actionNumber(x: unknown, most: number = MAX_ACTION_VALUE): boolean {
  return typeof x === 'number' && Number.isFinite(x) && x >= -most && x <= most;
}

/** How many own keys an object has. */
export function ownKeyCount(o: object): number {
  let n = 0;
  for (const k in o) if (hasOwn.call(o, k)) n += 1;
  return n;
}

/** The `index`-th own key of `o` (for-in order, as `Object.keys`). */
function keyAt(o: object, index: number): string | undefined {
  let i = 0;
  for (const k in o) {
    if (!hasOwn.call(o, k)) continue;
    if (i === index) return k;
    i += 1;
  }
  return undefined;
}

/** A validated raw action value equals a frozen one (the same fields; an absent x/y stays absent). */
function sameActionValue(prev: ActionValue | undefined, a: unknown): boolean {
  if (prev === undefined) return false;
  const r = a as Record<string, unknown>;
  return Object.is(prev.v, r['v']) && prev.p === r['p'] && prev.i === r['i'] && Object.is(prev.x, r['x']) && Object.is(prev.y, r['y']) && ('x' in prev) === (r['x'] !== undefined) && ('y' in prev) === (r['y'] !== undefined);
}

/** Validate one frame's press strictly (a frozen copy). */
export function validateInputPress(value: unknown): { ok: true; press: InputPress } | { ok: false; field: string; message: string } {
  if (!isPlainObject(value)) return { ok: false, field: 'press', message: 'press is { device, code }' };
  for (const k in value) if (hasOwn.call(value, k) && k !== 'device' && k !== 'code') return { ok: false, field: `press/${k}`, message: `unknown press field "${k}"` };
  const device = value['device'];
  if (device !== 'keyboard' && device !== 'mouse' && device !== 'gamepad') return { ok: false, field: 'press/device', message: 'press device is keyboard, mouse or gamepad' };
  const code = value['code'];
  if (typeof code !== 'string' || !KEY_CODE_RE.test(code)) return { ok: false, field: 'press/code', message: 'press code is 1–32 letters or digits' };
  return { ok: true, press: Object.freeze({ device, code }) };
}

/**
 * Validate one pointer sample strictly (numbers finite; x, y in
 * [0, 1]; movement and wheel in [-10, 10]; button masks 0–7; booleans).
 * Returns a frozen copy with only the fields given.
 */
export function validatePointerSample(value: unknown): { ok: true; pointer: PointerSample } | { ok: false; field: string; message: string } {
  if (!isPlainObject(value)) return { ok: false, field: '', message: 'pointer is { x, y, dx?, dy?, wheel?, buttons?, pressed?, released?, over?, locked?, overUi? }' };
  for (const k in value) if (hasOwn.call(value, k) && !POINTER_KEYS.has(k)) return { ok: false, field: k, message: `unknown pointer field "${k}"` };
  const unit = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const mask = (v: unknown): boolean => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 7);
  const amount = (v: unknown): boolean => v === undefined || actionNumber(v);
  const flag = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
  if (!unit(value['x'])) return { ok: false, field: 'x', message: 'pointer x is a number in [0, 1] (0 = the left of the view)' };
  if (!unit(value['y'])) return { ok: false, field: 'y', message: 'pointer y is a number in [0, 1] (0 = the top of the view)' };
  for (const k of ['dx', 'dy', 'wheel'] as const) if (!amount(value[k])) return { ok: false, field: k, message: `pointer ${k} is a number in [-10, 10]` };
  for (const k of ['buttons', 'pressed', 'released'] as const) if (!mask(value[k])) return { ok: false, field: k, message: `pointer ${k} is a button mask 0-7 (1 left, 2 right, 4 middle)` };
  for (const k of ['over', 'locked', 'overUi'] as const) if (!flag(value[k])) return { ok: false, field: k, message: `pointer ${k} is true or false` };
  const out: Record<string, number | boolean> = { x: value['x'] as number, y: value['y'] as number };
  for (const k of ['dx', 'dy', 'wheel', 'buttons', 'pressed', 'released', 'over', 'locked', 'overUi'] as const) if (value[k] !== undefined) out[k] = value[k] as number | boolean;
  return { ok: true, pointer: Object.freeze(out) as unknown as PointerSample };
}

/** Validate a sample of the touchpad strictly: the fingers on it (frozen copies with only the fields given). */
export function validateTouches(raw: unknown): { ok: true; touches: readonly TouchSample[] } | { ok: false; field: string; message: string } {
  if (!Array.isArray(raw) || raw.length > MAX_TOUCHES) return { ok: false, field: 'touch', message: `touch lists at most ${MAX_TOUCHES} fingers on the touchpad` };
  const unit = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= 1;
  const moved = (v: unknown): boolean => v === undefined || (typeof v === 'number' && v >= -1 && v <= 1);
  const touches: TouchSample[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const t: unknown = raw[i];
    if (!isPlainObject(t) || !Number.isInteger(t['id']) || (t['id'] as number) < 0 || (t['id'] as number) > TOUCH_ID_MAX || !unit(t['x']) || !unit(t['y']) || !moved(t['dx']) || !moved(t['dy'])) {
      return { ok: false, field: `touch/${i}`, message: `a finger on the touchpad is { id: 0-${TOUCH_ID_MAX}, x, y (0-1 from the top left), dx?, dy? (-1 to 1) }` };
    }
    for (const k in t) if (hasOwn.call(t, k) && !TOUCH_KEYS.has(k)) return { ok: false, field: `touch/${i}/${k}`, message: `unknown field "${k}" of a finger on the touchpad` };
    touches.push(Object.freeze({ id: t['id'] as number, x: t['x'] as number, y: t['y'] as number, ...(t['dx'] !== undefined ? { dx: t['dx'] as number } : {}), ...(t['dy'] !== undefined ? { dy: t['dy'] as number } : {}) }));
  }
  return { ok: true, touches: Object.freeze(touches) };
}

/**
 * Validate a map of action values strictly. The frozen values of `previous`
 * (the last step's map) are reused where they are equal, and the whole map
 * when all of it is: they are immutable, so sharing them is invisible, and
 * steady input makes no objects per step.
 */
export function validateActionValues(raw: unknown, previous: Readonly<Record<string, ActionValue>> | undefined): { ok: true; actions: Readonly<Record<string, ActionValue>> } | { ok: false; field: string; message: string } {
  if (!isPlainObject(raw) || ownKeyCount(raw) > MAX_FRAME_ACTIONS) {
    return { ok: false, field: 'actions', message: `actions must map at most ${MAX_FRAME_ACTIONS} action names to values` };
  }
  let same = previous !== undefined;
  let index = 0;
  for (const name in raw) {
    if (!hasOwn.call(raw, name)) continue;
    const a = raw[name];
    const most = isPlainObject(a) && a['i'] === 2 ? MAX_PIXEL_AMOUNT : MAX_ACTION_VALUE;
    if (!ACTION_NAME_RE.test(name) || !isPlainObject(a) || !actionNumber(a['v'], most) || !JUMP_PHASES.includes(a['p'] as JumpPhase) || (a['x'] !== undefined && !actionNumber(a['x'], most)) || (a['y'] !== undefined && !actionNumber(a['y'], most)) || (a['i'] !== undefined && a['i'] !== 1 && a['i'] !== 2)) {
      return { ok: false, field: `actions/${name}`, message: `an action value is { v, x?, y? (numbers in [-${MAX_ACTION_VALUE}, ${MAX_ACTION_VALUE}], with i: 2 in [-${MAX_PIXEL_AMOUNT}, ${MAX_PIXEL_AMOUNT}]), p: none | pressed | held | released, i?: 1 | 2 }` };
    }
    for (const k in a) if (hasOwn.call(a, k) && k !== 'v' && k !== 'x' && k !== 'y' && k !== 'p' && k !== 'i') return { ok: false, field: `actions/${name}/${k}`, message: `unknown action value field "${k}"` };
    if (same && !(sameActionValue(previous![name], a) && keyAt(previous!, index) === name)) same = false;
    index += 1;
  }
  if (same && ownKeyCount(previous!) === index) return { ok: true, actions: previous! };
  const actions: Record<string, ActionValue> = {};
  for (const name in raw) {
    if (!hasOwn.call(raw, name)) continue;
    const a = raw[name] as Record<string, unknown>;
    const prev = previous?.[name];
    actions[name] =
      prev !== undefined && sameActionValue(prev, a)
        ? prev
        : Object.freeze({ v: a['v'] as number, ...(a['x'] !== undefined ? { x: a['x'] as number } : {}), ...(a['y'] !== undefined ? { y: a['y'] as number } : {}), p: a['p'] as JumpPhase, ...(a['i'] !== undefined ? { i: a['i'] as 1 | 2 } : {}) });
  }
  return { ok: true, actions: Object.freeze(actions) };
}
