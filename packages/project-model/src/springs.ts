/**
 * How much a model's spring joints swing on one object (`model.springs`): hair, cloth and soft tissue each, and how much
 * of the wind reaches them. What swings and how is the model file's own (`extras.thirdlight.springs`, read by the
 * renderer); a model without spring joints ignores this. Presentation only.
 */
import { isPlainObject } from '@thirdlight/shared';

import type { ModelErrorV2 } from './errors';
import { fieldType, fieldValue, pointerSegment, unexpectedField } from './validate';

/** The most of the wind that may reach an object's springs (1: as it blows). */
export const SPRING_WIND_MAX = 3;

/** Each 0 (off: the clips' own pose) to 1 (as the file says); `wind` 0 to {@link SPRING_WIND_MAX}. Absent: 1. */
export interface ModelSprings {
  hair?: number;
  cloth?: number;
  body?: number;
  wind?: number;
}

const FIELDS: readonly (keyof ModelSprings)[] = ['hair', 'cloth', 'body', 'wind'];

export function validateModelSprings(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) return void errors.push(fieldType(path, value, 'object { hair?, cloth?, body?, wind? }'));
  for (const [k, v] of Object.entries(value)) {
    if (!(FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, FIELDS.join(', ')));
    else {
      const most = k === 'wind' ? SPRING_WIND_MAX : 1;
      if (typeof v !== 'number' || !(v >= 0 && v <= most)) errors.push(fieldValue(`${path}/${k}`, v, `a number 0-${most}`, `${k} is how much it swings (0: off)`));
    }
  }
}
