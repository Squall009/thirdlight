/**
 * What the Input window offers to bind to an action, and how it names a
 * binding. Plain data without React, so that every choice can be held against
 * the rules a project's bindings are checked by.
 */
import { PAD_BUTTON_NAMES, SWIPE_DIRECTIONS } from '@thirdlight/project-model/limits';
import type { InputActionType, InputBinding } from '@thirdlight/project-model';

const padButton = (button: number): string => PAD_BUTTON_NAMES[button] ?? String(button);

export function bindingLabel(b: InputBinding): string {
  switch (b.kind) {
    case 'key':
      return b.code;
    case 'gamepadButton':
      return `Pad ${padButton(b.button)}`;
    case 'gamepadAxis':
      return `Pad axis ${b.axis}`;
    case 'keys1d':
      return `${b.negative} / ${b.positive}`;
    case 'keys2d':
      return `${b.up} ${b.left} ${b.down} ${b.right}`;
    case 'gamepadButtons1d':
      return `Pad ${padButton(b.negative)} / ${padButton(b.positive)}`;
    case 'gamepadStick':
      return `Pad stick ${b.x},${b.y}`;
    case 'gamepadSwipe':
      return `Pad swipe ${b.direction}`;
    case 'gamepadTouchMove':
      return 'Pad touchpad movement';
    case 'pointerButton':
      return `Mouse ${b.button}`;
    case 'pointerPosition':
      return 'Pointer position';
    case 'pointerDelta':
      return 'Pointer movement';
    case 'pointerAxis':
      return b.axis === 'wheel' ? 'Mouse wheel' : `Pointer ${b.axis}`;
  }
}

/** One thing to bind, as the list names it. */
export interface BindingChoice {
  readonly label: string;
  readonly binding: InputBinding;
}

/** The pointer bindings that fit an action type (the "+ pointer" choices). */
export const POINTER_CHOICES: Readonly<Record<InputActionType, readonly BindingChoice[]>> = {
  button: [
    { label: 'left button', binding: { kind: 'pointerButton', button: 'left' } },
    { label: 'right button', binding: { kind: 'pointerButton', button: 'right' } },
    { label: 'middle button', binding: { kind: 'pointerButton', button: 'middle' } },
  ],
  axis1d: [
    { label: 'movement x', binding: { kind: 'pointerAxis', axis: 'x' } },
    { label: 'movement y', binding: { kind: 'pointerAxis', axis: 'y' } },
    { label: 'wheel', binding: { kind: 'pointerAxis', axis: 'wheel' } },
    { label: 'left button', binding: { kind: 'pointerButton', button: 'left' } },
    { label: 'right button', binding: { kind: 'pointerButton', button: 'right' } },
  ],
  axis2d: [
    { label: 'position', binding: { kind: 'pointerPosition' } },
    { label: 'movement', binding: { kind: 'pointerDelta' } },
  ],
};

/** The triggers' places among a gamepad's buttons. */
const LEFT_TRIGGER = 6;
const RIGHT_TRIGGER = 7;

/** The gamepad bindings that fit an action type (the "+ gamepad" choices): also what no press can say, as a stick, a trigger's pull or a swipe. */
export const GAMEPAD_CHOICES: Readonly<Record<InputActionType, readonly BindingChoice[]>> = {
  button: [
    ...PAD_BUTTON_NAMES.map((label, button): BindingChoice => ({ label, binding: { kind: 'gamepadButton', button } })),
    ...SWIPE_DIRECTIONS.map((direction): BindingChoice => ({ label: `touchpad swipe ${direction}`, binding: { kind: 'gamepadSwipe', direction } })),
  ],
  axis1d: [
    { label: 'left trigger pull', binding: { kind: 'gamepadButton', button: LEFT_TRIGGER } },
    { label: 'right trigger pull', binding: { kind: 'gamepadButton', button: RIGHT_TRIGGER } },
    { label: 'both triggers (left −, right +)', binding: { kind: 'gamepadButtons1d', negative: LEFT_TRIGGER, positive: RIGHT_TRIGGER } },
    { label: 'left stick, sideways', binding: { kind: 'gamepadAxis', axis: 0 } },
    { label: 'left stick, up and down (down +)', binding: { kind: 'gamepadAxis', axis: 1 } },
    { label: 'right stick, sideways', binding: { kind: 'gamepadAxis', axis: 2 } },
    { label: 'right stick, up and down (down +)', binding: { kind: 'gamepadAxis', axis: 3 } },
    { label: 'D-pad, left and right', binding: { kind: 'gamepadButtons1d', negative: 14, positive: 15 } },
    { label: 'D-pad, down and up', binding: { kind: 'gamepadButtons1d', negative: 13, positive: 12 } },
  ],
  axis2d: [
    { label: 'left stick', binding: { kind: 'gamepadStick', x: 0, y: 1 } },
    { label: 'right stick', binding: { kind: 'gamepadStick', x: 2, y: 3 } },
    { label: 'touchpad movement', binding: { kind: 'gamepadTouchMove' } },
  ],
};
