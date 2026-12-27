/**
 * A virtual standard gamepad for tests and tools — the relay's
 * `gamepad` frames read through the project's input bindings (the action
 * evaluator a real pad feeds), plus the menu edges a real pad gives (D-pad or
 * left stick past 0.6: up/down/left/right, A: submit, B: cancel, start:
 * pause, X: west, Y: north), the button that went down for `anyPressed`, the
 * fingers on its touchpad, and whether it was in
 * use (the last-used device a real pad makes itself). Pure: one call per
 * simulation step, in step order.
 */
import type { ActionValue, InputPress, TouchSample } from '@thirdlight/runtime';
import { createActionEvaluator, type InputConfigLike } from './actions';
import { DUALSENSE_TOUCHPAD_ASPECT } from './dualsense';
import { createTouchpad } from './touchpad';

/** The standard layout's buttons with the one some gamepads have past it (17: a PlayStation's touchpad pressed), and its axes. */
export const VIRTUAL_PAD_BUTTONS = 18;
export const VIRTUAL_PAD_AXES = 4;
/** A button counts as down at this value or more (triggers are analogue). */
export const VIRTUAL_PAD_BUTTON_DOWN = 0.5;
/** The stick deflection that is a menu direction (as a real pad's). */
const UI_STICK = 0.6;
/** A stick past this (either way) makes a pad the device in use, as a button down does. */
export const PAD_IN_USE_AXIS = 0.5;

/** One step's pad: button values 0–1 by standard index, axes −1..1, where each finger on the touchpad is (0–1 from the top left; the same place in the list: the same finger). Missing: at rest. */
export interface VirtualPadInput {
  readonly buttons?: readonly number[];
  readonly axes?: readonly number[];
  readonly touches?: readonly { readonly x: number; readonly y: number }[];
}

export type VirtualPadUiEdge = 'up' | 'down' | 'left' | 'right' | 'submit' | 'cancel' | 'pause' | 'west' | 'north';

export interface VirtualPadStep {
  /** Every action the pad drives this step (only the ones with a value or an edge). */
  readonly actions: Readonly<Record<string, ActionValue>>;
  /** The menu edges the pad gives this step (a fresh press). */
  readonly ui: readonly VirtualPadUiEdge[];
  /** The first button (lowest index) that went down this step (`ctx.input.anyPressed`), or null. */
  readonly press: InputPress | null;
  /** The fingers on its touchpad as a frame carries them (absent: none). */
  readonly touch?: readonly TouchSample[];
  /** A button is down, a stick is past {@link PAD_IN_USE_AXIS} or a finger swiped: the pad is the device in use. */
  readonly used: boolean;
}

/**
 * Read a virtual pad step by step. `stepMs` is the step's length (hold
 * bindings count held time with it). The pad starts at rest.
 */
export function createVirtualPad(config: InputConfigLike, stepMs: number): { step(pad: VirtualPadInput | null): VirtualPadStep } {
  const evaluator = createActionEvaluator(config);
  const touchpad = createTouchpad(DUALSENSE_TOUCHPAD_ASPECT);
  let n = 0;
  let prevUi: boolean[] = [];
  let prevButtons: boolean[] = [];
  return {
    step(pad: VirtualPadInput | null): VirtualPadStep {
      const values = Array.from({ length: VIRTUAL_PAD_BUTTONS }, (_, i) => pad?.buttons?.[i] ?? 0);
      const buttons = values.map((v) => v >= VIRTUAL_PAD_BUTTON_DOWN);
      const axes = Array.from({ length: VIRTUAL_PAD_AXES }, (_, i) => pad?.axes?.[i] ?? 0);
      touchpad.report((pad?.touches ?? []).map(({ x, y }, id) => ({ id, x, y })), n * stepMs);
      const touch = touchpad.take(n * stepMs);
      const all = evaluator.sample({ keys: new Set(), pressedKeys: new Set(), gamepad: { buttons, values, axes, ...(touch !== null ? { touch } : {}) }, pointer: null, now: n * stepMs });
      n += 1;
      const actions: Record<string, ActionValue> = {};
      for (const [name, a] of Object.entries(all)) if (a.v !== 0 || (a.x ?? 0) !== 0 || (a.y ?? 0) !== 0 || a.p !== 'none') actions[name] = a;
      const cur = [buttons[12] === true || axes[1]! < -UI_STICK, buttons[13] === true || axes[1]! > UI_STICK, buttons[14] === true || axes[0]! < -UI_STICK, buttons[15] === true || axes[0]! > UI_STICK, buttons[0] === true, buttons[1] === true, buttons[9] === true, buttons[2] === true, buttons[3] === true];
      const names: VirtualPadUiEdge[] = ['up', 'down', 'left', 'right', 'submit', 'cancel', 'pause', 'west', 'north'];
      const ui = names.filter((_, i) => cur[i] === true && prevUi[i] !== true);
      prevUi = cur;
      const hit = buttons.findIndex((d, i) => d && prevButtons[i] !== true);
      prevButtons = buttons;
      const press: InputPress | null = hit >= 0 ? { device: 'gamepad', code: `button${hit}` } : null;
      const used = hit >= 0 || buttons.some((d) => d) || axes.some((v) => Math.abs(v) > PAD_IN_USE_AXIS) || (touch?.swipes.length ?? 0) > 0;
      return { actions, ui, press, ...(touch !== null && touch.fingers.length > 0 ? { touch: touch.fingers } : {}), used };
    },
  };
}
