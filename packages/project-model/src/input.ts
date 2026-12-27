/**
 * Input actions (`content.input`).
 *
 * The game reads named actions instead of keys: `move` (a 1D axis), `jump`,
 * `attack`, `interact`, `pause`, `submit`, `cancel` (buttons), `navigate`
 * (a 2D axis) and any the project adds. Each action lists its bindings —
 * keyboard keys (`KeyboardEvent.code`), standard-mapped gamepad buttons and
 * axes, a gamepad's touchpad, the pointer, and composites (two keys → a 1D axis, four → a 2D axis) — and
 * optional processors (dead zone, invert, scale). Actions belong to a map:
 * `gameplay` (read by the game) or `ui` (menus).
 */
import { MAX_REQUEST_BYTES } from './content-limits';
import type { ModelErrorV2 } from './errors';
import { isPlainObject, utf8Length } from '@thirdlight/shared';

export type InputActionType = 'button' | 'axis1d' | 'axis2d';
export const INPUT_ACTION_TYPES = ['button', 'axis1d', 'axis2d'] as const;
export const INPUT_MAPS = ['gameplay', 'ui'] as const;
/** The device id of an input exercise's virtual pad (a generic standard pad: its glyphs are the generic family's). */
export const VIRTUAL_PAD_ID = 'Thirdlight virtual pad (STANDARD GAMEPAD)';

/** The step a move axis is quantized to in an action frame and a committed move intent. */
export const MOVE_QUANTUM = 1e-4;

/**
 * A move axis value clamped to [-1, 1] and rounded to {@link MOVE_QUANTUM}
 * (`Math.round(v·1e4)/1e4`, the literal keeps the result exact), negative zero
 * normalized to 0. The browser input, the frame validator and the intent
 * commit all quantize with it, so every frame the input emits validates unchanged.
 */
export function quantizeMove(v: number): number {
  const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
  const q = Math.round(clamped * 1e4) / 1e4;
  return q === 0 ? 0 : q;
}

export type InputBinding =
  | { kind: 'key'; code: string; hold?: number }
  | { kind: 'gamepadButton'; button: number; hold?: number; pad?: number }
  | { kind: 'gamepadAxis'; axis: number; pad?: number }
  | { kind: 'keys1d'; negative: string; positive: string }
  | { kind: 'keys2d'; up: string; down: string; left: string; right: string }
  | { kind: 'gamepadButtons1d'; negative: number; positive: number; pad?: number }
  | { kind: 'gamepadStick'; x: number; y: number; pad?: number }
  // The pointer (mouse, pen or touch). A button, the position in
  // the view (x, y 0–1 from the top left), the movement this step (a 2D axis,
  // up positive like a stick) or one axis of it (x, y up positive, or the wheel).
  | { kind: 'pointerButton'; button: PointerButtonName; hold?: number }
  | { kind: 'pointerPosition' }
  | { kind: 'pointerDelta'; unit?: PointerUnit }
  | { kind: 'pointerAxis'; axis: PointerAxisName; unit?: PointerUnit }
  // The touchpad of a gamepad that tells of the fingers on it. A swipe over it
  // (down for the one step it is made in), or how far the finger put down
  // first moved this step (a 2D axis, up positive, in percent of the
  // touchpad's width along both axes).
  | { kind: 'gamepadSwipe'; direction: SwipeDirection; pad?: number }
  | { kind: 'gamepadTouchMove'; pad?: number };

/**
 * What a movement of the pointer counts in. `view` (absent): percent of the
 * view, the same share of the screen whatever its size, for dragging and
 * pointing. `pixels`: hundreds of pixels, the same turn for the same
 * movement of the hand whatever the window's size, for looking around with
 * the mouse; while the cursor is locked the browser is then asked for the
 * mouse's own movement, without the system's pointer acceleration.
 */
export const POINTER_UNITS = ['view', 'pixels'] as const;
export type PointerUnit = (typeof POINTER_UNITS)[number];

/** The most an action's value carries in a step, each way: a stick's full push is 1, a movement across a tenth of the view 10. */
export const MAX_ACTION_VALUE = 10;
/**
 * The most hundreds of pixels a pointer movement counted in pixels carries in
 * a step, each way: a fine mouse flung across the desk passes a thousand
 * pixels in a frame, and a cut there would turn a quick look short.
 */
export const MAX_PIXEL_AMOUNT = 100;

/** An action value kept within what it may carry (`amount` 2: hundreds of pixels). */
export function clampActionValue(v: number, amount?: 1 | 2): number {
  const most = amount === 2 ? MAX_PIXEL_AMOUNT : MAX_ACTION_VALUE;
  return v > most ? most : v < -most ? -most : v;
}

/** The pointer buttons an action binds. */
export type PointerButtonName = 'left' | 'right' | 'middle';
export const POINTER_BUTTONS = ['left', 'right', 'middle'] as const;
/** One axis of the pointer's movement (x, y) or the wheel. */
export type PointerAxisName = 'x' | 'y' | 'wheel';
export const POINTER_AXES = ['x', 'y', 'wheel'] as const;
/**
 * A gamepad's buttons by their index in the standard layout, in the words of
 * the gamepad most PC games print; the last is past that layout: a
 * PlayStation's touchpad pressed down (other gamepads have another button there).
 */
export const PAD_BUTTON_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'left stick press', 'right stick press', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Home', 'touchpad press'] as const;
/** The way a finger swipes over a gamepad's touchpad. */
export const SWIPE_DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
export type SwipeDirection = (typeof SWIPE_DIRECTIONS)[number];
/** The cursor while a map is active — free (visible, moves) or locked (hidden, held in the view; the movement still counts). */
export type CursorMode = 'free' | 'locked';
export const CURSOR_MODES = ['free', 'locked'] as const;

export interface InputAction {
  name: string;
  type: InputActionType;
  /** The map it belongs to: gameplay, ui, or one of the project's `maps`. */
  map: InputMapName;
  bindings: InputBinding[];
  /** Axis values within this are 0 (then rescaled); default 0.2 for stick axes. */
  deadZone?: number;
  invert?: boolean;
  scale?: number;
}

/** An input map name — the engine's gameplay and ui, or one the project declares in `input.maps`. */
export type InputMapName = 'gameplay' | 'ui' | (string & {});

export interface InputConfig {
  actions: InputAction[];
  /**
   * The project's own input maps besides gameplay and ui (a
   * game mode activates maps; absent: none). A map name is a letter or _,
   * then up to 31 letters, digits or _.
   */
  maps?: string[];
  /**
   * The project's own glyph images — a glyph key (an icon id of
   * the engine's generic set such as `pad-south`, `mouse-left` or `key`,
   * optionally for one gamepad family `xbox:pad-south` or one key
   * `key:Space`) → a texture asset shown instead of the generic icon.
   */
  glyphs?: Record<string, string>;
  /**
   * The cursor while each map is active (absent: free —
   * a pointer-driven game needs a visible cursor; mouse-look opts in to locked).
   * Keyed by any map — gameplay, ui or one of `maps`.
   */
  cursor?: { gameplay?: CursorMode; ui?: CursorMode; [map: string]: CursorMode | undefined };
}

/**
 * Every input map a project has — the engine's gameplay and ui,
 * then its own `input.maps` (an unvalidated value reads as none of its own).
 */
export function projectInputMaps(input: unknown): string[] {
  const own = isPlainObject(input) && Array.isArray(input['maps']) ? input['maps'].filter((m): m is string => typeof m === 'string') : [];
  return [...INPUT_MAPS, ...own.filter((m) => !(INPUT_MAPS as readonly string[]).includes(m))];
}

/**
 * The input settings' size: no count of actions, maps or glyphs, since a game
 * with many abilities, hotbar slots or modes names as many as it needs. The
 * settings are one value that one `setInput` writes whole, so they are bounded
 * by the request's bytes, and a project file is held to the same bytes so
 * every bound derived from them holds for what is on disk too.
 */
export const INPUT_SETTINGS_MAX_BYTES = MAX_REQUEST_BYTES;
/**
 * The most actions settings within {@link INPUT_SETTINGS_MAX_BYTES} can name
 * (each takes at least the bytes of the smallest valid action and its comma):
 * what a frame, a snapshot's action maps or an input status may carry. It
 * follows from the bytes; a project meets the byte bound first.
 */
export const INPUT_ACTIONS_BOUND = Math.floor(INPUT_SETTINGS_MAX_BYTES / (utf8Length(JSON.stringify({ name: 'a', type: 'button', map: 'a', bindings: [] })) + 1));
export const MAX_INPUT_BINDINGS = 8;

/**
 * A binding's hold modifier — the binding counts only after it
 * has been held this long (seconds): a hold instead of a tap. 0.05 s is
 * about three frames at 60 Hz (shorter is indistinguishable from a tap);
 * 10 s bounds a deliberate long hold.
 */
export const INPUT_HOLD_MIN = 0.05;
export const INPUT_HOLD_MAX = 10;
/** The binding kinds that take the hold modifier (the single on/off ones). */
export const HOLD_BINDING_KINDS = ['key', 'gamepadButton', 'pointerButton'] as const;
/** The binding kinds that may name one pad (`pad`) instead of the one used last. */
export const PAD_BINDING_KINDS = ['gamepadButton', 'gamepadAxis', 'gamepadButtons1d', 'gamepadStick', 'gamepadSwipe', 'gamepadTouchMove'] as const;
/** The binding kinds that read a gamepad's touchpad: only a gamepad the game uses directly tells of it. */
export const TOUCHPAD_BINDING_KINDS = ['gamepadSwipe', 'gamepadTouchMove'] as const;
/**
 * The pad slots a binding may name — `navigator.getGamepads()` indexes
 * (the browsers keep four slots: the standard's four players), so each
 * player of a local co-op game can be bound to a pad of their own.
 */
export const INPUT_PAD_SLOTS = 4;
/** The gamepad families glyphs distinguish (detected from the pad's id). */
export const GAMEPAD_FAMILIES = ['xbox', 'playstation', 'switch', 'generic'] as const;
export type GamepadFamily = (typeof GAMEPAD_FAMILIES)[number];
/**
 * The pad button style a player may choose (the `padStyle` engine setting):
 * `auto` shows the family detected from the pad's id; a family forces its
 * labels (a pad presented under another vendor's id, e.g. through a
 * translation layer). Display only: button indices and bindings stay.
 */
export const PAD_STYLES = ['auto', ...GAMEPAD_FAMILIES] as const;
export type PadStyle = (typeof PAD_STYLES)[number];
/** The pad style a stored or sent value names (undefined: none). */
export const padStyleOf = (v: unknown): PadStyle | undefined => ((PAD_STYLES as readonly unknown[]).includes(v) ? (v as PadStyle) : undefined);
/** A glyph key — `[family:]icon[:code]` (see `InputConfig.glyphs`). */
export const GLYPH_KEY_RE = /^(?:(?:xbox|playstation|switch|generic):)?[a-z][a-z0-9-]{0,31}(?::[A-Za-z0-9]{1,32})?$/;

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const CODE_RE = /^[A-Za-z0-9]{1,32}$/;

/** The side-view controls (`move` along the plane), plus the actions menus and gameplay blocks use. */
export const DEFAULT_INPUT: Readonly<InputConfig> = Object.freeze({
  actions: [
    { name: 'move', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'keys1d', negative: 'KeyA', positive: 'KeyD' }, { kind: 'keys1d', negative: 'ArrowLeft', positive: 'ArrowRight' }, { kind: 'gamepadButtons1d', negative: 14, positive: 15 }, { kind: 'gamepadAxis', axis: 0 }] },
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'Space' }, { kind: 'gamepadButton', button: 0 }] },
    { name: 'attack', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyJ' }, { kind: 'gamepadButton', button: 2 }] },
    { name: 'interact', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyE' }, { kind: 'gamepadButton', button: 3 }] },
    { name: 'pause', type: 'button', map: 'ui', bindings: [{ kind: 'key', code: 'Escape' }, { kind: 'gamepadButton', button: 9 }] },
    { name: 'submit', type: 'button', map: 'ui', bindings: [{ kind: 'key', code: 'Enter' }, { kind: 'gamepadButton', button: 0 }] },
    { name: 'cancel', type: 'button', map: 'ui', bindings: [{ kind: 'key', code: 'Backspace' }, { kind: 'gamepadButton', button: 1 }] },
    { name: 'navigate', type: 'axis2d', map: 'ui', bindings: [{ kind: 'keys2d', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }, { kind: 'keys2d', up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { kind: 'gamepadStick', x: 0, y: 1 }] },
  ],
} as InputConfig);

/**
 * The default actions of a free (not side-view) game without its own
 * input — the side-view defaults with `move` as a 2D axis (W/A/S/D,
 * the arrow keys and the left stick: forward, back and sideways) and a `run`
 * button (Shift, the left-stick press — the usual sprint controls), which
 * the character controller reads.
 */
export const DEFAULT_INPUT_3D: Readonly<InputConfig> = Object.freeze({
  actions: [
    { name: 'move', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'keys2d', up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }, { kind: 'keys2d', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' }, { kind: 'gamepadStick', x: 0, y: 1 }] },
    { name: 'run', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'ShiftLeft' }, { kind: 'key', code: 'ShiftRight' }, { kind: 'gamepadButton', button: 10 }] },
    ...DEFAULT_INPUT.actions.filter((a) => a.name !== 'move'),
  ],
} as InputConfig);

/** The default actions of a game that starts in a side view (a start scene with a default plane), or of a free one. */
export function defaultInputFor(sideView: boolean): Readonly<InputConfig> {
  return sideView ? DEFAULT_INPUT : DEFAULT_INPUT_3D;
}

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}
const button = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 31;
const axis = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 7;
const code = (v: unknown): boolean => typeof v === 'string' && CODE_RE.test(v);

const BINDING_KEYS: Record<InputBinding['kind'], readonly string[]> = {
  key: ['code'],
  gamepadButton: ['button'],
  gamepadAxis: ['axis'],
  keys1d: ['negative', 'positive'],
  keys2d: ['up', 'down', 'left', 'right'],
  gamepadButtons1d: ['negative', 'positive'],
  gamepadStick: ['x', 'y'],
  pointerButton: ['button'],
  pointerPosition: [],
  pointerDelta: [],
  pointerAxis: ['axis'],
  gamepadSwipe: ['direction'],
  gamepadTouchMove: [],
};
/** The binding kinds whose field is one name of a list. */
const NAMED: { readonly [kind in InputBinding['kind']]?: { readonly names: readonly string[]; readonly what: string } } = {
  pointerButton: { names: POINTER_BUTTONS, what: 'a pointer button: left, right or middle' },
  pointerAxis: { names: POINTER_AXES, what: 'a pointer axis: x, y or wheel' },
  gamepadSwipe: { names: SWIPE_DIRECTIONS, what: 'a swipe goes up, down, left or right' },
};
/** The binding kinds whose movement counts in a unit ({@link POINTER_UNITS}). */
export const UNIT_BINDING_KINDS = ['pointerDelta', 'pointerAxis'] as const;
/** Which bindings fit which action type. */
export const BINDING_FITS: Readonly<Record<InputActionType, readonly InputBinding['kind'][]>> = {
  button: ['key', 'gamepadButton', 'pointerButton', 'gamepadSwipe'],
  axis1d: ['keys1d', 'gamepadButtons1d', 'gamepadAxis', 'key', 'gamepadButton', 'pointerAxis', 'pointerButton'],
  axis2d: ['keys2d', 'gamepadStick', 'pointerPosition', 'pointerDelta', 'gamepadTouchMove'],
};

export function validateInput(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'input is { actions }', value);
  for (const k of Object.keys(value)) if (k !== 'actions' && k !== 'cursor' && k !== 'glyphs' && k !== 'maps') err(errors, 'field_unexpected', `${path}/${k}`, `unknown field "${k}"`, k, 'actions, maps, cursor, glyphs');
  const bytes = utf8Length(JSON.stringify(value));
  if (bytes > INPUT_SETTINGS_MAX_BYTES) err(errors, 'limits_exceeded', path, `the input settings take ${bytes} bytes; they are written by one command, at most ${INPUT_SETTINGS_MAX_BYTES}`, bytes, `at most ${INPUT_SETTINGS_MAX_BYTES} bytes`);
  // The project's own maps (unique names, not gameplay/ui).
  const maps = value['maps'];
  const mapNames = new Set<string>(INPUT_MAPS);
  if (maps !== undefined) {
    if (!Array.isArray(maps)) err(errors, 'field_value', `${path}/maps`, 'maps is a list of names', maps);
    else
      maps.forEach((m, i) => {
        if (typeof m !== 'string' || !NAME_RE.test(m)) err(errors, 'field_value', `${path}/maps/${i}`, 'a map name is a letter or _ then up to 31 letters, digits or _', m);
        else if (mapNames.has(m)) err(errors, 'field_value', `${path}/maps/${i}`, (INPUT_MAPS as readonly string[]).includes(m) ? `"${m}" is an engine map (always there)` : 'map names are unique', m);
        else mapNames.add(m);
      });
  }
  const glyphs = value['glyphs'];
  if (glyphs !== undefined) {
    if (!isPlainObject(glyphs)) err(errors, 'field_type', `${path}/glyphs`, 'glyphs maps glyph keys to texture assets', glyphs);
    else
      for (const [k, v] of Object.entries(glyphs)) {
        if (!GLYPH_KEY_RE.test(k)) err(errors, 'field_value', `${path}/glyphs/${k}`, 'a glyph key is [family:]icon[:key code] (e.g. pad-south, xbox:pad-south, key:Space)', k);
        else if (typeof v !== 'string' || v.length === 0 || v.length > 128) err(errors, 'field_value', `${path}/glyphs/${k}`, 'a glyph names a texture asset', v);
      }
  }
  const cursor = value['cursor'];
  if (cursor !== undefined) {
    if (!isPlainObject(cursor)) err(errors, 'field_type', `${path}/cursor`, 'cursor maps input maps (gameplay, ui or the project\'s own) to free or locked', cursor);
    else
      for (const [k, v] of Object.entries(cursor)) {
        // Any map the project has (the engine's and its own).
        if (!mapNames.has(k)) err(errors, 'field_unexpected', `${path}/cursor/${k}`, `"${k}" is not an input map of this project`, k, [...mapNames].join(', '));
        else if (!(CURSOR_MODES as readonly unknown[]).includes(v)) err(errors, 'field_value', `${path}/cursor/${k}`, 'the cursor is free or locked', v);
      }
  }
  const actions = value['actions'];
  if (!Array.isArray(actions)) return err(errors, 'field_value', `${path}/actions`, 'actions is a list', actions);
  const names = new Set<string>();
  actions.forEach((a, i) => {
    const p = `${path}/actions/${i}`;
    if (!isPlainObject(a)) return err(errors, 'field_type', p, 'an action is an object', a);
    const ACTION_KEYS = ['name', 'type', 'map', 'bindings', 'deadZone', 'invert', 'scale'];
    for (const k of Object.keys(a)) if (!ACTION_KEYS.includes(k)) err(errors, 'field_unexpected', `${p}/${k}`, `unknown field "${k}"`, k, ACTION_KEYS.join(', '));
    if (typeof a['name'] !== 'string' || !NAME_RE.test(a['name'])) err(errors, 'field_value', `${p}/name`, 'an action name is a letter or _ then up to 31 letters, digits or _', a['name']);
    else if (names.has(a['name'])) err(errors, 'field_value', `${p}/name`, 'action names are unique', a['name']);
    else names.add(a['name']);
    const type = a['type'] as InputActionType;
    if (!(INPUT_ACTION_TYPES as readonly unknown[]).includes(type)) return err(errors, 'field_value', `${p}/type`, 'type is button, axis1d or axis2d', type);
    if (typeof a['map'] !== 'string' || !mapNames.has(a['map'])) err(errors, 'field_value', `${p}/map`, mapNames.size > INPUT_MAPS.length ? `map is one of ${[...mapNames].join(', ')}` : 'map is gameplay or ui', a['map']);
    if (a['deadZone'] !== undefined && !(typeof a['deadZone'] === 'number' && a['deadZone'] >= 0 && a['deadZone'] < 1)) err(errors, 'field_value', `${p}/deadZone`, 'deadZone is in [0, 1)', a['deadZone']);
    if (a['invert'] !== undefined && typeof a['invert'] !== 'boolean') err(errors, 'field_type', `${p}/invert`, 'invert is true or false', a['invert']);
    if (a['scale'] !== undefined && !(typeof a['scale'] === 'number' && Number.isFinite(a['scale']) && a['scale'] > 0 && a['scale'] <= 10)) err(errors, 'field_value', `${p}/scale`, 'scale is in (0, 10]', a['scale']);
    const bindings = a['bindings'];
    if (!Array.isArray(bindings) || bindings.length > MAX_INPUT_BINDINGS) return err(errors, 'field_value', `${p}/bindings`, `bindings is a list of at most ${MAX_INPUT_BINDINGS}`, bindings);
    bindings.forEach((b, j) => {
      const bp = `${p}/bindings/${j}`;
      if (!isPlainObject(b)) return err(errors, 'field_type', bp, 'a binding is an object', b);
      const kind = b['kind'] as InputBinding['kind'];
      const keys = BINDING_KEYS[kind];
      if (keys === undefined) return err(errors, 'field_value', `${bp}/kind`, `kind is one of ${Object.keys(BINDING_KEYS).join(', ')}`, kind);
      if (!BINDING_FITS[type].includes(kind)) return err(errors, 'field_value', `${bp}/kind`, `a ${kind} binding does not fit a ${type} action`, kind);
      const holdable = (HOLD_BINDING_KINDS as readonly string[]).includes(kind);
      const padded = (PAD_BINDING_KINDS as readonly string[]).includes(kind);
      const measured = (UNIT_BINDING_KINDS as readonly string[]).includes(kind);
      for (const k of Object.keys(b)) if (k !== 'kind' && !keys.includes(k) && !(holdable && k === 'hold') && !(padded && k === 'pad') && !(measured && k === 'unit')) err(errors, 'field_unexpected', `${bp}/${k}`, `unknown field "${k}"`, k, ['kind', ...keys, ...(holdable ? ['hold'] : []), ...(padded ? ['pad'] : []), ...(measured ? ['unit'] : [])].join(', '));
      if (b['unit'] !== undefined && measured && !(POINTER_UNITS as readonly unknown[]).includes(b['unit'])) err(errors, 'field_value', `${bp}/unit`, `unit is one of ${POINTER_UNITS.join(', ')}`, b['unit']);
      if (b['pad'] !== undefined && padded && !(Number.isInteger(b['pad']) && (b['pad'] as number) >= 0 && (b['pad'] as number) < INPUT_PAD_SLOTS)) err(errors, 'field_value', `${bp}/pad`, `pad is a gamepad slot 0–${INPUT_PAD_SLOTS - 1}`, b['pad']);
      if (b['hold'] !== undefined && holdable && !(typeof b['hold'] === 'number' && Number.isFinite(b['hold']) && b['hold'] >= INPUT_HOLD_MIN && b['hold'] <= INPUT_HOLD_MAX)) err(errors, 'field_value', `${bp}/hold`, `hold is the seconds to hold, in [${INPUT_HOLD_MIN}, ${INPUT_HOLD_MAX}]`, b['hold']);
      const named = NAMED[kind];
      if (named !== undefined) {
        const v = b[keys[0]!];
        if (!(named.names as readonly unknown[]).includes(v)) err(errors, 'field_value', `${bp}/${keys[0]}`, named.what, v);
        return;
      }
      for (const k of keys) {
        const v = b[k];
        const ok = kind === 'key' || kind === 'keys1d' || kind === 'keys2d' ? code(v) : kind === 'gamepadAxis' || kind === 'gamepadStick' ? axis(v) : button(v);
        if (!ok) err(errors, 'field_value', `${bp}/${k}`, kind.startsWith('key') ? 'a KeyboardEvent.code' : kind === 'gamepadAxis' || kind === 'gamepadStick' ? 'a gamepad axis index 0–7' : 'a gamepad button index 0–31', v);
      }
    });
  });
}

export function canonicalInput(c: InputConfig): InputConfig {
  return {
    actions: c.actions.map((a) => ({
      name: a.name,
      type: a.type,
      map: a.map,
      bindings: a.bindings.map((b) => ({ ...b })),
      ...(a.deadZone !== undefined ? { deadZone: a.deadZone } : {}),
      ...(a.invert !== undefined ? { invert: a.invert } : {}),
      ...(a.scale !== undefined ? { scale: a.scale } : {}),
    })),
    ...(c.maps !== undefined && c.maps.length > 0 ? { maps: [...c.maps] } : {}),
    // Gameplay, ui, then the project's own maps in their order.
    ...(c.cursor !== undefined ? { cursor: Object.fromEntries([...INPUT_MAPS, ...(c.maps ?? [])].filter((m) => c.cursor![m] !== undefined).map((m) => [m, c.cursor![m]!])) } : {}),
    // Glyph images by key (sorted, so the canonical bytes do not depend on insertion order).
    ...(c.glyphs !== undefined ? { glyphs: Object.fromEntries(Object.keys(c.glyphs).sort().map((k) => [k, c.glyphs![k]!])) } : {}),
  };
}
