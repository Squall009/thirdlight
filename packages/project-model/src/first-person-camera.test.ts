/** The first person camera's data, a pointer movement's unit and a character that faces the view: what is accepted, what is refused, and their place in the stored form. */
import { describe, expect, it } from 'vitest';

import { canonicalVirtualCamera, validateVirtualCameraComponent, virtualCameraOcclusion, type VirtualCameraComponent } from './cameras';
import { canonicalController, character3DSettingsOf, validateControllerComponent } from './components';
import type { ModelErrorV2 } from './errors';
import { validateInput } from './input';

const camera = (value: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateVirtualCameraComponent(value, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};
const binding = (b: unknown, type = 'axis2d'): string[] => {
  const errors: ModelErrorV2[] = [];
  validateInput({ actions: [{ name: 'look', type, map: 'gameplay', bindings: [b] }] }, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};

describe('the first person camera', () => {
  it('has fields of its own, which no other rig carries', () => {
    const own = { eyeDrop: 0.12, leanAction: 'lean', leanDistance: 0.5, leanAngle: 10, leanTime: 0.25, stepSmoothing: 0.1, showTarget: true };
    expect(camera({ rig: 'firstPerson', pointerSpeed: 4, ...own })).toEqual([]);
    expect(camera({ rig: 'fixed', ...own })).toEqual(Object.keys(own).map((k) => `field_unexpected /${k}`));
    // The mouse turns a follow camera by the distance it moved too; the others are not turned by it.
    expect(camera({ rig: 'follow', pointerSpeed: 4 })).toEqual([]);
    expect(camera({ rig: 'topDown', pointerSpeed: 4 })).toEqual(['field_unexpected /pointerSpeed']);
    expect(camera({ rig: 'firstPerson', eyeDrop: -1, pointerSpeed: 361, leanAction: '1', leanDistance: 6, leanAngle: 46, leanTime: 11, stepSmoothing: 3, showTarget: 1 }).sort()).toEqual(
      ['eyeDrop', 'leanAction', 'leanAngle', 'leanDistance', 'leanTime', 'pointerSpeed', 'stepSmoothing'].map((k) => `field_value /${k}`).concat('field_type /showTarget').sort(),
    );
  });

  it('a stick has a tilt speed, a curve and a rim of its own, on the rigs it turns', () => {
    const stick = { tiltSpeed: 60, lookCurve: 2, rimBoost: 2, rimTime: 0.2 };
    for (const rig of ['firstPerson', 'follow']) expect(camera({ rig, ...stick })).toEqual([]);
    expect(camera({ rig: 'orbitPoint', ...stick })).toEqual(['field_unexpected /rimBoost', 'field_unexpected /rimTime']);
    expect(camera({ rig: 'fixed', ...stick })).toEqual(Object.keys(stick).map((k) => `field_unexpected /${k}`));
    expect(camera({ rig: 'follow', lookCurve: 0, rimBoost: 0.5 })).toEqual(['field_value /lookCurve', 'field_value /rimBoost']);
    expect(Object.keys(canonicalVirtualCamera({ rimTime: 0, lookCurve: 2, showTarget: true, rig: 'firstPerson' } as VirtualCameraComponent))).toEqual(['rig', 'showTarget', 'lookCurve', 'rimTime']);
  });

  it('is stored after every older field, so an older camera keeps its bytes', () => {
    const c = canonicalVirtualCamera({ showTarget: true, eyeDrop: 0.1, pixelsPerMetre: 16, pointerSpeed: 5, rig: 'firstPerson', target: 'hero' } as VirtualCameraComponent);
    expect(Object.keys(c)).toEqual(['rig', 'target', 'pixelsPerMetre', 'eyeDrop', 'pointerSpeed', 'showTarget']);
  });

  it('does nothing about occluders, whatever the project sets: it sits in its target', () => {
    expect(virtualCameraOcclusion({ rig: 'firstPerson', occlusion: 'pullIn' }, true)).toBe('none');
    expect(virtualCameraOcclusion({ rig: 'follow' }, true)).toBe('seeThrough');
  });
});

describe('a pointer movement and its unit', () => {
  it('counts in percent of the view or in pixels; no other binding has a unit', () => {
    for (const unit of [undefined, 'view', 'pixels']) {
      expect(binding({ kind: 'pointerDelta', ...(unit !== undefined ? { unit } : {}) })).toEqual([]);
      expect(binding({ kind: 'pointerAxis', axis: 'x', ...(unit !== undefined ? { unit } : {}) }, 'axis1d')).toEqual([]);
    }
    expect(binding({ kind: 'pointerDelta', unit: 'metres' })).toEqual(['field_value /actions/0/bindings/0/unit']);
    expect(binding({ kind: 'pointerPosition', unit: 'pixels' })).toEqual(['field_unexpected /actions/0/bindings/0/unit']);
  });
});

describe('a character that faces the view', () => {
  it('is off by default, true or false, and stored between the stances and the plane', () => {
    const settings = { run_speed: 6, jump_velocity: 5, gravity_y: -20, max_fall_speed: -30, max_slope_climb_deg: 45 };
    expect(character3DSettingsOf({}, settings).faceView).toBe(false);
    expect(character3DSettingsOf({ faceView: true }, settings).faceView).toBe(true);
    const errors: ModelErrorV2[] = [];
    validateControllerComponent({ faceView: 'yes' }, '', errors, 4);
    expect(errors.map((e) => `${e.code} ${e.path}`)).toEqual(['field_type /faceView']);
    expect(Object.keys(canonicalController({ plane: null, faceView: true, stanceTime: 0.2 }))).toEqual(['stanceTime', 'faceView', 'plane']);
  });
});
