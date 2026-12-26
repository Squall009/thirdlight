/**
 * A person or an animal that can be bumped into: the `characterBody`
 * component. Without it players and other characters walk through the object,
 * or stop dead at its collider; with it they push it aside. It gives way,
 * staggers when the bump was hard, and goes back to where it was.
 *
 * It says what the body is, not what moves it: the object may stand still,
 * walk a patrol, follow a mover or its server, or be moved by a script or a
 * timeline. A push displaces it from there, and it finds its way back while
 * whatever moves it goes on.
 *
 * Every value is data with a genre-neutral default, written once here:
 *
 * - `capsule` 0.3 m radius, 1.8 m tall round the object's origin, the player
 *   controller's own default, so a copy of a player's model fits. `length` is
 *   for what is longer than it is wide, along the object's Z axis: a dog, a
 *   cow, a horse.
 * - `weight` 75 kg, an adult. It decides who moves whom, by the strength and
 *   the weight of the one who comes (`controller-push.ts`).
 * - `givesWay` true. Off, it stands like a post: a guard, a sleeping bear.
 * - `balance` 3 m/s: at a walk (2 m/s) it is moved aside on its feet, and
 *   somebody running into it throws it back.
 * - `sway` 1: how far its upper body goes with a bump (0: it stays upright).
 * - `stepAside` 0 s: it does not see a player coming. At 0.5 it starts to
 *   make room half a second before they would touch.
 * - `returns` true, after `returnDelay` 0.8 s, at `returnSpeed` 1.2 m/s: the
 *   time to notice that the other one has passed, and an unhurried step.
 * - `animate` true: the animators on it and below it are told how it moves,
 *   under the names a player's are.
 *
 * What a bump is and what it sounds like: `impact-fields.ts`; here it is the
 * speed at which the two come together.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import { CAPSULE_LIMITS, controllerCapsuleOf, controllerCapsuleOffsetZ, DEFAULT_CONTROLLER_CAPSULE, validateCapsule } from './components';
import { CONTROLLER_PUSH_LIMITS } from './controller-push';
import type { ModelErrorV2 } from './errors';
import { canonicalImpactFields, IMPACT_DEFAULTS, IMPACT_FIELDS, IMPACT_LIMITS, IMPACT_UNITS, validateImpactSound, type ImpactFields } from './impact-fields';

export interface CharacterBodyComponent extends ImpactFields {
  /** m: how wide and how tall it is, end caps included, and its middle from the object's origin (absent: 0.3 m radius, 1.8 m tall, round the origin). */
  capsule?: { radius: number; height: number; offset?: [number, number] | [number, number, number] };
  /** m: how long it is along the object's Z axis (absent, or no more than it is wide: as long as it is wide). */
  length?: number;
  /** kg (absent: 75). */
  weight?: number;
  /** Whether a push moves it (absent: true). */
  givesWay?: boolean;
  /** m/s: a faster bump throws it back, a slower one only moves it aside (absent: 3). */
  balance?: number;
  /** Multiplies how far it leans and turns with a bump (absent: 1; 0: it stays upright). */
  sway?: number;
  /** s: how long before a player would run into it it starts to make room (absent: 0, it does not). */
  stepAside?: number;
  /** Whether it goes back to where it was pushed from (absent: true). */
  returns?: boolean;
  /** s: how long after the last push it starts back (absent: 0.8). */
  returnDelay?: number;
  /** m/s: how fast it goes back (absent: 1.2). */
  returnSpeed?: number;
  /** Whether its animators get its speed and its bumps (absent: true). */
  animate?: boolean;
}

/** What else would say what the object is to a bump, or hold it: an object with one of them has no character body. */
export const CHARACTER_BODY_CONFLICTS = Object.freeze(['controller', 'physicsBody', 'socketAttach'] as const);

/** The component's fields in canonical order. */
export const CHARACTER_BODY_FIELDS: readonly string[] = Object.freeze(['capsule', 'length', 'weight', 'givesWay', 'balance', 'sway', 'stepAside', 'returns', 'returnDelay', 'returnSpeed', 'animate', ...IMPACT_FIELDS]);

/** The values of absent fields (the header says why; `length` has none). */
export const CHARACTER_BODY_DEFAULTS = Object.freeze({
  weight: 75,
  givesWay: true,
  balance: 3,
  sway: 1,
  stepAside: 0,
  returns: true,
  returnDelay: 0.8,
  returnSpeed: 1.2,
  animate: true,
  ...IMPACT_DEFAULTS,
});

/** The number fields' ranges (a hundred tonnes and forty metres cover what walks in a game, a dragon included). */
export const CHARACTER_BODY_LIMITS = Object.freeze({
  length: Object.freeze({ min: 2 * CAPSULE_LIMITS.minRadius, max: 40 }),
  weight: CONTROLLER_PUSH_LIMITS.weight,
  balance: Object.freeze({ min: 0, max: 100 }),
  sway: Object.freeze({ min: 0, max: 3 }),
  stepAside: Object.freeze({ min: 0, max: 3 }),
  returnDelay: Object.freeze({ min: 0, max: 600 }),
  returnSpeed: Object.freeze({ min: 0.05, max: 50 }),
  ...IMPACT_LIMITS,
});

type NumberField = keyof typeof CHARACTER_BODY_LIMITS;
const NUMBER_FIELDS = Object.keys(CHARACTER_BODY_LIMITS) as readonly NumberField[];
const UNITS: Readonly<Record<NumberField, string>> = { length: 'm', weight: 'kg', balance: 'm/s', sway: 'a factor', stepAside: 's', returnDelay: 's', returnSpeed: 'm/s', ...IMPACT_UNITS };
const SWITCHES = ['givesWay', 'returns', 'animate'] as const;

const inRange = (v: unknown, r: { readonly min: number; readonly max: number }): v is number => typeof v === 'number' && Number.isFinite(v) && v >= r.min && v <= r.max;
function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

export function validateCharacterBodyComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `characterBody is an object { ${CHARACTER_BODY_FIELDS.map((k) => `${k}?`).join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!CHARACTER_BODY_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown characterBody field "${k}" (${CHARACTER_BODY_FIELDS.join(', ')})`, k);
  if (value['capsule'] !== undefined) validateCapsule(value['capsule'], `${path}/capsule`, errors);
  for (const k of NUMBER_FIELDS) {
    const lim = CHARACTER_BODY_LIMITS[k];
    if (value[k] !== undefined && !inRange(value[k], lim)) err(errors, 'field_value', `${path}/${k}`, `${k} is ${lim.min}-${lim.max} (${UNITS[k]})`, value[k]);
  }
  for (const k of SWITCHES) if (value[k] !== undefined && typeof value[k] !== 'boolean') err(errors, 'field_type', `${path}/${k}`, `${k} is true or false`, value[k]);
  validateImpactSound(value, path, errors);
}

/** `characterBody` in canonical form, rebuilt field by field (absent fields left out). */
export function canonicalCharacterBody(c: CharacterBodyComponent): CharacterBodyComponent {
  const o = c.capsule?.offset;
  return {
    ...(c.capsule !== undefined ? { capsule: { radius: c.capsule.radius, height: c.capsule.height, ...(o !== undefined ? { offset: [...o] as typeof o } : {}) } } : {}),
    ...(c.length !== undefined ? { length: c.length } : {}),
    ...(c.weight !== undefined ? { weight: c.weight } : {}),
    ...(c.givesWay !== undefined ? { givesWay: c.givesWay } : {}),
    ...(c.balance !== undefined ? { balance: c.balance } : {}),
    ...(c.sway !== undefined ? { sway: c.sway } : {}),
    ...(c.stepAside !== undefined ? { stepAside: c.stepAside } : {}),
    ...(c.returns !== undefined ? { returns: c.returns } : {}),
    ...(c.returnDelay !== undefined ? { returnDelay: c.returnDelay } : {}),
    ...(c.returnSpeed !== undefined ? { returnSpeed: c.returnSpeed } : {}),
    ...(c.animate !== undefined ? { animate: c.animate } : {}),
    ...canonicalImpactFields(c),
  };
}

/** A character body, every value given. */
export interface CharacterBodySettings {
  readonly radius: number;
  readonly height: number;
  /** Along the object's Z axis, round ends included (never less than it is wide). */
  readonly length: number;
  /** The middle of its height from the object's origin. */
  readonly offset: readonly [number, number, number];
  readonly weight: number;
  readonly givesWay: boolean;
  readonly balance: number;
  readonly sway: number;
  readonly stepAside: number;
  readonly returns: boolean;
  readonly returnDelay: number;
  readonly returnSpeed: number;
  readonly animate: boolean;
  readonly impactSpeed: number;
}

/** What a `characterBody` describes (each absent field at its default). */
export function characterBodyOf(component: unknown): CharacterBodySettings {
  const c = isPlainObject(component) ? component : {};
  const D = CHARACTER_BODY_DEFAULTS;
  const pick = (k: Exclude<NumberField, 'length'>): number => (inRange(c[k], CHARACTER_BODY_LIMITS[k]) ? (c[k] as number) : D[k]);
  const flag = (k: (typeof SWITCHES)[number]): boolean => (typeof c[k] === 'boolean' ? c[k] : D[k]);
  const { radius, height, offset } = isPlainObject(c['capsule']) ? controllerCapsuleOf(c) : DEFAULT_CONTROLLER_CAPSULE;
  return {
    radius,
    height,
    length: Math.max(2 * radius, inRange(c['length'], CHARACTER_BODY_LIMITS.length) ? c['length'] : 0),
    offset: [offset[0], offset[1], controllerCapsuleOffsetZ(c)],
    weight: pick('weight'),
    givesWay: flag('givesWay'),
    balance: pick('balance'),
    sway: pick('sway'),
    stepAside: pick('stepAside'),
    returns: flag('returns'),
    returnDelay: pick('returnDelay'),
    returnSpeed: pick('returnSpeed'),
    animate: flag('animate'),
    impactSpeed: pick('impactSpeed'),
  };
}
