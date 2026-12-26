/** The controller's stance fields in the model: crouching and lying down. */
import { describe, expect, it } from 'vitest';

import { canonicalController, CONTROLLER_STANCE_FIELDS, controllerStancesOf, validateControllerComponent } from './components';
import type { ModelErrorV2 } from './errors';

const problems = (controller: Record<string, unknown>): string[] => {
  const errors: ModelErrorV2[] = [];
  validateControllerComponent(controller, '/c', errors, 4);
  return errors.map((e) => e.path).sort();
};

describe('the controller stances in the model', () => {
  it('a controller without the fields only stands; each low stance is off until it is switched on, and brings its defaults', () => {
    expect(controllerStancesOf({})).toEqual({ crouch: null, prone: null, time: 0.25 });
    expect(controllerStancesOf(null)).toEqual({ crouch: null, prone: null, time: 0.25 });
    // Heights and speeds alone switch nothing on.
    expect(controllerStancesOf({ crouchHeight: 1, proneSpeed: 1 })).toMatchObject({ crouch: null, prone: null });
    expect(controllerStancesOf({ crouch: true, prone: true })).toEqual({
      crouch: { height: 1.2, speed: 1, toggle: false, action: 'crouch' },
      prone: { height: 0.6, speed: 0.5, toggle: true, action: 'prone' },
      time: 0.25,
    });
    expect(controllerStancesOf({ crouch: true, crouchHeight: 1.1, crouchSpeed: 0, crouchToggle: true, crouchAction: 'duck', stanceTime: 0 })).toEqual({ crouch: { height: 1.1, speed: 0, toggle: true, action: 'duck' }, prone: null, time: 0 });
  });

  it('a low stance is never lower than its capsule can be, never taller than it stands', () => {
    const thick = controllerStancesOf({ capsule: { radius: 0.5, height: 1.1 }, crouch: true, prone: true });
    expect(thick.crouch!.height).toBe(1.1);
    expect(thick.prone!.height).toBe(1);
  });

  it('the fields are validated, and kept in canonical order between the swim fields and the plane; absent ones stay out', () => {
    const all = { crouch: true, crouchHeight: 1, crouchSpeed: 1.5, crouchToggle: true, crouchAction: 'duck', prone: true, proneHeight: 0.7, proneSpeed: 0.4, proneToggle: false, proneAction: 'flat', stanceTime: 0.3 };
    expect(problems(all)).toEqual([]);
    expect(Object.keys(canonicalController({ plane: null, ...Object.fromEntries(Object.entries(all).reverse()), swimSpeed: 2 }))).toEqual(['swimSpeed', ...CONTROLLER_STANCE_FIELDS, 'plane']);
    expect(canonicalController(all)).toEqual(all);
    expect(JSON.stringify(canonicalController({ crouch: true }))).toBe('{"crouch":true}');
    expect(problems({ crouch: 1, crouchHeight: 0, crouchSpeed: -1, crouchToggle: 'no', crouchAction: '1x', prone: null, proneHeight: 100, proneSpeed: 99, proneToggle: 0, proneAction: '', stanceTime: 6 })).toEqual([...CONTROLLER_STANCE_FIELDS].map((f) => `/c/${f}`).sort());
  });
});
