/**
 * Somebody who walks to places by themselves: the `walker` component. Sent
 * somewhere (by a script, or along the waypoints of a patrol on the same
 * object) they find the way over the floors of the level, go round what
 * stands and who walks there, and turn to where they go.
 *
 * It says how they walk. How wide and how tall they are, and so where they
 * fit through, is their `characterBody`; without one they are as big as an
 * adult and nobody bumps into them.
 *
 * Every value is data with a genre-neutral default, written once here:
 *
 * - `speed` 1.4 m/s: the pace people walk at when nothing hurries them.
 * - `acceleration` 5 m/s²: they are at that pace after half a step, and a
 *   run is braked within a metre or two.
 * - `turnSpeed` 360 °/s: they turn right round in half a second.
 * - `avoids` true: they go round others in good time. Off, they walk straight
 *   on, whoever is in their way (a machine, a sleepwalker).
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';

export interface WalkerComponent {
  /** m/s: how fast they walk when they are told no other pace (absent: 1.4). */
  speed?: number;
  /** m/s in a second: how quickly they get up to their pace, stop and change direction (absent: 5). */
  acceleration?: number;
  /** degrees in a second they turn at most (absent: 360). */
  turnSpeed?: number;
  /** Whether they go round others (absent: true). */
  avoids?: boolean;
}

/**
 * What else would say where the object is, step by step: an object with one of
 * them does not walk by itself. (A patrol sends a walker to its waypoints.)
 */
export const WALKER_CONFLICTS = Object.freeze(['controller', 'mover', 'physicsBody', 'socketAttach', 'netTransform'] as const);

/** The component's fields in canonical order. */
export const WALKER_FIELDS: readonly string[] = Object.freeze(['speed', 'acceleration', 'turnSpeed', 'avoids']);

/** The values of absent fields (the header says why). */
export const WALKER_DEFAULTS = Object.freeze({ speed: 1.4, acceleration: 5, turnSpeed: 360, avoids: true });

/** The number fields' ranges (from a snail to a racing car). */
export const WALKER_LIMITS = Object.freeze({
  speed: Object.freeze({ min: 0.01, max: 50 }),
  acceleration: Object.freeze({ min: 0.1, max: 500 }),
  turnSpeed: Object.freeze({ min: 5, max: 3600 }),
});

type NumberField = keyof typeof WALKER_LIMITS;
const NUMBER_FIELDS = Object.keys(WALKER_LIMITS) as readonly NumberField[];
const UNITS: Readonly<Record<NumberField, string>> = { speed: 'm/s', acceleration: 'm/s²', turnSpeed: 'degrees a second' };

const inRange = (v: unknown, r: { readonly min: number; readonly max: number }): v is number => typeof v === 'number' && Number.isFinite(v) && v >= r.min && v <= r.max;
function err(errors: ModelErrorV2[], code: string, path: string, message: string, found: unknown): void {
  errors.push({ code, path, message, found } as ModelErrorV2);
}

export function validateWalkerComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `walker is an object { ${WALKER_FIELDS.map((k) => `${k}?`).join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!WALKER_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown walker field "${k}" (${WALKER_FIELDS.join(', ')})`, k);
  for (const k of NUMBER_FIELDS) {
    const lim = WALKER_LIMITS[k];
    if (value[k] !== undefined && !inRange(value[k], lim)) err(errors, 'field_value', `${path}/${k}`, `${k} is ${lim.min}-${lim.max} (${UNITS[k]})`, value[k]);
  }
  if (value['avoids'] !== undefined && typeof value['avoids'] !== 'boolean') err(errors, 'field_type', `${path}/avoids`, 'avoids is true or false', value['avoids']);
}

/** `walker` in canonical form, rebuilt field by field (absent fields left out). */
export function canonicalWalker(c: WalkerComponent): WalkerComponent {
  return {
    ...(c.speed !== undefined ? { speed: c.speed } : {}),
    ...(c.acceleration !== undefined ? { acceleration: c.acceleration } : {}),
    ...(c.turnSpeed !== undefined ? { turnSpeed: c.turnSpeed } : {}),
    ...(c.avoids !== undefined ? { avoids: c.avoids } : {}),
  };
}

/** How a walker walks, every value given. */
export type WalkerSettings = Readonly<Required<WalkerComponent>>;

/** What a `walker` describes (each absent field at its default). */
export function walkerOf(component: unknown): WalkerSettings {
  const c = isPlainObject(component) ? component : {};
  const pick = (k: NumberField): number => (inRange(c[k], WALKER_LIMITS[k]) ? (c[k] as number) : WALKER_DEFAULTS[k]);
  return { speed: pick('speed'), acceleration: pick('acceleration'), turnSpeed: pick('turnSpeed'), avoids: typeof c['avoids'] === 'boolean' ? c['avoids'] : WALKER_DEFAULTS.avoids };
}
