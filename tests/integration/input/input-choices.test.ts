/**
 * What the editor's Input window offers to bind, held against the rules of the
 * project's data: every choice is one a project may hold, for the action type
 * it is listed under, and each reads differently.
 */
import { INPUT_ACTION_TYPES, validateInput, type ModelErrorV2 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { bindingLabel, GAMEPAD_CHOICES, POINTER_CHOICES } from '../../../packages/editor/src/ui/input-choices';

const problems = (config: object): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateInput(config, '/input', errors);
  return errors;
};

describe('the bindings the Input window offers', () => {
  it.each(INPUT_ACTION_TYPES)('fit a %s action', (type) => {
    for (const { binding } of [...GAMEPAD_CHOICES[type], ...POINTER_CHOICES[type]]) {
      expect(problems({ actions: [{ name: 'use', type, map: 'gameplay', bindings: [binding] }] }), JSON.stringify(binding)).toEqual([]);
    }
  });

  it.each(INPUT_ACTION_TYPES)('are told apart in the list and once bound to a %s action', (type) => {
    for (const choices of [GAMEPAD_CHOICES[type], POINTER_CHOICES[type]]) {
      expect(new Set(choices.map((c) => c.label)).size).toBe(choices.length);
      expect(new Set(choices.map((c) => bindingLabel(c.binding))).size).toBe(choices.length);
    }
  });

  it('name a gamepad’s buttons, and say the number of one past them', () => {
    expect(bindingLabel({ kind: 'gamepadButton', button: 17 })).toBe('Pad touchpad press');
    expect(bindingLabel({ kind: 'gamepadButtons1d', negative: 6, positive: 7 })).toBe('Pad LT / RT');
    expect(bindingLabel({ kind: 'gamepadButton', button: 21 })).toBe('Pad 21');
    expect(bindingLabel({ kind: 'gamepadSwipe', direction: 'left' })).toBe('Pad swipe left');
  });
});
