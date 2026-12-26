/**
 * The editor's fields for what a knock is and what it sounds like
 * (`impact-fields.ts`), as each component that has them shows them.
 *
 * Pure data.
 */
import { asset, num } from './descriptor-builders';
import type { FieldDescriptor } from './descriptor-types';
import { IMPACT_DEFAULTS, IMPACT_LIMITS } from './impact-fields';

/** The fields; `speed` and `full` say what is measured for this component. */
export function impactFieldDescriptors(tips: { readonly speed: string; readonly full: string }): readonly FieldDescriptor[] {
  const L = IMPACT_LIMITS;
  const D = IMPACT_DEFAULTS;
  return [
    num('impactSpeed', 'Impact speed', tips.speed, { group: 'Impact', min: L.impactSpeed.min, max: L.impactSpeed.max, step: 0.1, unit: 'm/s', default: D.impactSpeed }),
    asset('impactSound', 'Impact sound', 'What a knock sounds like: heard from where it hit, louder the harder it was.', ['audio'], { group: 'Impact' }),
    num('impactVolume', 'Impact volume', 'How loud a hard knock is.', { group: 'Impact', min: L.impactVolume.min, max: L.impactVolume.max, step: 0.05, default: D.impactVolume }),
    num('impactFullSpeed', 'Full volume at', tips.full, { group: 'Impact', min: L.impactFullSpeed.min, max: L.impactFullSpeed.max, step: 0.5, unit: 'm/s', default: D.impactFullSpeed }),
    num('impactRange', 'Heard within', 'How far away its knocks are heard.', { group: 'Impact', min: L.impactRange.min, max: L.impactRange.max, step: 1, unit: 'm', default: D.impactRange }),
  ];
}
