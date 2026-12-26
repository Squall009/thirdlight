/**
 * A thing that can be knocked over, pushed and thrown about: the
 * `physicsBody` component. With it an object's collider falls, slides, rolls
 * and stacks, and the characters that walk into it push it, each by its
 * weight and its strength (`controller-push.ts`); without it a collider
 * stands where it was placed.
 *
 * Its shape is the object's `collider` (a triangle mesh has no inside, so it
 * stays level geometry), with the shapes of the colliders on its children.
 * It is moved by physics alone: a component that moves the object some other
 * way excludes it, and one whose object a script or a timeline moves follows
 * that movement and pushes what is in its way instead of being pushed.
 *
 * Every value is data with a genre-neutral default, written once here:
 *
 * - `density` 100 kg/m³, a hollow wooden box as a whole. A crate 1 m across
 *   weighs 100 kg, the heaviest thing the default character shoves, and one
 *   0.6 m across 22 kg, which it walks through. Solid things weigh what the
 *   engine's material profiles say (wood 700, stone 2500: the ready-made
 *   values take them from there). `mass` gives the weight itself.
 * - `friction` 0.5, wood on wood or on stone (0.3 to 0.6).
 * - `bounce` 0.1: a crate lands with a thud. A rubber ball has about 0.8.
 * - `drag` 0.05 1/s, so a falling crate does not notice the air (10 makes it
 *   sink like a leaf, at about 2 m/s).
 * - `spinDrag` 0.5 1/s: a ball kicked along a floor slows down and comes to
 *   rest instead of rolling on for ever.
 * - `gravityScale` 1, `turn` free, awake at the start.
 * - `impactSpeed` 1 m/s: a drop of a hand's breadth is a knock to hear, a
 *   crate that scrapes along or settles on another is not.
 * - `impactSound` none. Where one is named it is as loud as
 *   `impactVolume` (1) when the body is knocked by `impactFullSpeed` (8 m/s,
 *   a drop of a little over three metres on Earth) or more, quieter in
 *   proportion below it, and gone `impactRange` (30 m, a script's sound's
 *   own default) away.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';

/** How a physics body turns: any way, only about its upright axis (it never falls over), or not at all. */
export const PHYSICS_BODY_TURNS = ['free', 'upright', 'fixed'] as const;
export type PhysicsBodyTurn = (typeof PHYSICS_BODY_TURNS)[number];

export interface PhysicsBodyComponent {
  /** kg (absent: the volume of its shapes times `density`). */
  mass?: number;
  /** kg/m³, read while `mass` is absent (absent: 100). */
  density?: number;
  /** How it grips what it lies on: 0 slides as on ice (absent: 0.5). */
  friction?: number;
  /** The share of its speed it keeps when it hits something (absent: 0.1). */
  bounce?: number;
  /** 1/s: how quickly its speed fades (absent: 0.05). */
  drag?: number;
  /** 1/s: how quickly its spin fades (absent: 0.5). */
  spinDrag?: number;
  /** Multiplies the project's gravity for it (absent: 1; 0: it hangs in the air; below 0: it rises). */
  gravityScale?: number;
  /** How it turns (absent: `free`). */
  turn?: PhysicsBodyTurn;
  /** It stays exactly where it was placed until something touches it (absent: false). */
  startAsleep?: boolean;
  /** m/s: a knock that changes its speed by at least this is an `impact` event, and is heard (absent: 1). */
  impactSpeed?: number;
  /** An audio asset: what a knock sounds like, played where it hit (absent: nothing). */
  impactSound?: string;
  /** 0–1: how loud a hard knock is (absent: 1). */
  impactVolume?: number;
  /** m/s: a knock that changes its speed by this much or more is at full volume (absent: 8). */
  impactFullSpeed?: number;
  /** m: how far away it is heard (absent: 30). */
  impactRange?: number;
}

/**
 * The components beside a collider that move or turn their object some other
 * way: an object with one of them has no physics body. (A controller, a
 * patrol, a gravity body and a socket already exclude the collider it needs.)
 */
export const PHYSICS_BODY_CONFLICTS = Object.freeze(['mover', 'netTransform', 'faceMovement'] as const);

/** The component's fields in canonical order. */
export const PHYSICS_BODY_FIELDS: readonly string[] = Object.freeze(['mass', 'density', 'friction', 'bounce', 'drag', 'spinDrag', 'gravityScale', 'turn', 'startAsleep', 'impactSpeed', 'impactSound', 'impactVolume', 'impactFullSpeed', 'impactRange']);

/** The values of absent fields (the header says why; `mass` and `impactSound` have none). */
export const PHYSICS_BODY_DEFAULTS = Object.freeze({
  density: 100,
  friction: 0.5,
  bounce: 0.1,
  drag: 0.05,
  spinDrag: 0.5,
  gravityScale: 1,
  turn: 'free' as PhysicsBodyTurn,
  startAsleep: false,
  impactSpeed: 1,
  impactVolume: 1,
  impactFullSpeed: 8,
  impactRange: 30,
});

/**
 * The number fields' ranges. A gram to a thousand tonnes covers what a game
 * throws about; the densest matter is under 23 000 kg/m³; the level itself
 * grips at 2, so more would change nothing; a drag of 100 stops a body
 * within a few steps.
 */
export const PHYSICS_BODY_LIMITS = Object.freeze({
  mass: Object.freeze({ min: 0.001, max: 1_000_000 }),
  density: Object.freeze({ min: 1, max: 25_000 }),
  friction: Object.freeze({ min: 0, max: 2 }),
  bounce: Object.freeze({ min: 0, max: 1 }),
  drag: Object.freeze({ min: 0, max: 100 }),
  spinDrag: Object.freeze({ min: 0, max: 100 }),
  gravityScale: Object.freeze({ min: -10, max: 10 }),
  impactSpeed: Object.freeze({ min: 0, max: 100 }),
  impactVolume: Object.freeze({ min: 0, max: 1 }),
  impactFullSpeed: Object.freeze({ min: 0.1, max: 100 }),
  impactRange: Object.freeze({ min: 0.5, max: 500 }),
});

type NumberField = keyof typeof PHYSICS_BODY_LIMITS;
const NUMBER_FIELDS = Object.keys(PHYSICS_BODY_LIMITS) as readonly NumberField[];
const UNITS: Readonly<Record<NumberField, string>> = { mass: 'kg', density: 'kg/m³', friction: 'a factor', bounce: 'a share', drag: '1/s', spinDrag: '1/s', gravityScale: 'a factor', impactSpeed: 'm/s', impactVolume: 'a share', impactFullSpeed: 'm/s', impactRange: 'm' };

const inRange = (v: unknown, r: { readonly min: number; readonly max: number }): v is number => typeof v === 'number' && Number.isFinite(v) && v >= r.min && v <= r.max;
const isSound = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
const isTurn = (v: unknown): v is PhysicsBodyTurn => (PHYSICS_BODY_TURNS as readonly unknown[]).includes(v);
function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

export function validatePhysicsBodyComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `physicsBody is an object { ${PHYSICS_BODY_FIELDS.map((k) => `${k}?`).join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!PHYSICS_BODY_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown physicsBody field "${k}" (${PHYSICS_BODY_FIELDS.join(', ')})`, k);
  for (const k of NUMBER_FIELDS) {
    const lim = PHYSICS_BODY_LIMITS[k];
    if (value[k] !== undefined && !inRange(value[k], lim)) err(errors, 'field_value', `${path}/${k}`, `${k} is ${lim.min}-${lim.max} (${UNITS[k]})`, value[k]);
  }
  if (value['turn'] !== undefined && !isTurn(value['turn'])) err(errors, 'field_value', `${path}/turn`, `turn is ${PHYSICS_BODY_TURNS.join(', ')}`, value['turn']);
  if (value['startAsleep'] !== undefined && typeof value['startAsleep'] !== 'boolean') err(errors, 'field_type', `${path}/startAsleep`, 'startAsleep is true or false', value['startAsleep']);
  if (value['impactSound'] !== undefined && !isSound(value['impactSound'])) err(errors, 'field_value', `${path}/impactSound`, 'impactSound names an audio asset', value['impactSound']);
}

/** What only a collider that stays can be: a triangle mesh (it has no inside) and a one-way platform. */
export function physicsBodyShapeProblem(collider: unknown, shapeTypes: readonly unknown[]): { readonly field: 'shape' | 'oneWay'; readonly message: string } | null {
  if (shapeTypes.includes('mesh')) return { field: 'shape', message: 'a mesh collider is static level geometry; a physics body uses box, sphere, capsule, cylinder or convex' };
  if (isPlainObject(collider) && collider['oneWay'] === true) return { field: 'oneWay', message: 'a one-way platform stays where it is; a physics body is solid from every side' };
  return null;
}

/** `physicsBody` in canonical form, rebuilt field by field (absent fields left out). */
export function canonicalPhysicsBody(c: PhysicsBodyComponent): PhysicsBodyComponent {
  return {
    ...(c.mass !== undefined ? { mass: c.mass } : {}),
    ...(c.density !== undefined ? { density: c.density } : {}),
    ...(c.friction !== undefined ? { friction: c.friction } : {}),
    ...(c.bounce !== undefined ? { bounce: c.bounce } : {}),
    ...(c.drag !== undefined ? { drag: c.drag } : {}),
    ...(c.spinDrag !== undefined ? { spinDrag: c.spinDrag } : {}),
    ...(c.gravityScale !== undefined ? { gravityScale: c.gravityScale } : {}),
    ...(c.turn !== undefined ? { turn: c.turn } : {}),
    ...(c.startAsleep !== undefined ? { startAsleep: c.startAsleep } : {}),
    ...(c.impactSpeed !== undefined ? { impactSpeed: c.impactSpeed } : {}),
    ...(c.impactSound !== undefined ? { impactSound: c.impactSound } : {}),
    ...(c.impactVolume !== undefined ? { impactVolume: c.impactVolume } : {}),
    ...(c.impactFullSpeed !== undefined ? { impactFullSpeed: c.impactFullSpeed } : {}),
    ...(c.impactRange !== undefined ? { impactRange: c.impactRange } : {}),
  };
}

/** What moves a body, every value given (`mass` null: its shapes' volume times `density`). */
export interface PhysicsBodySettings {
  readonly mass: number | null;
  readonly density: number;
  readonly friction: number;
  readonly bounce: number;
  readonly drag: number;
  readonly spinDrag: number;
  readonly gravityScale: number;
  readonly turn: PhysicsBodyTurn;
  readonly startAsleep: boolean;
  readonly impactSpeed: number;
}

/** What a body's knocks sound like. */
export interface PhysicsBodySound {
  readonly assetId: string;
  /** 0–1, at `fullSpeed` (m/s) and more. */
  readonly volume: number;
  readonly fullSpeed: number;
  /** m. */
  readonly range: number;
}

/** A number field's value (its default where it is absent or no such number). */
function pickNumber(c: Readonly<Record<string, unknown>>, k: Exclude<NumberField, 'mass'>): number {
  return inRange(c[k], PHYSICS_BODY_LIMITS[k]) ? (c[k] as number) : PHYSICS_BODY_DEFAULTS[k];
}

/** The sound a `physicsBody` names (null: none). */
export function physicsBodySoundOf(component: unknown): PhysicsBodySound | null {
  if (!isPlainObject(component) || !isSound(component['impactSound'])) return null;
  return { assetId: component['impactSound'], volume: pickNumber(component, 'impactVolume'), fullSpeed: pickNumber(component, 'impactFullSpeed'), range: pickNumber(component, 'impactRange') };
}

/** How a `physicsBody` moves (each absent field at its default). */
export function physicsBodyOf(component: unknown): PhysicsBodySettings {
  const c = isPlainObject(component) ? component : {};
  const D = PHYSICS_BODY_DEFAULTS;
  const pick = (k: Exclude<NumberField, 'mass'>): number => pickNumber(c, k);
  return {
    mass: inRange(c['mass'], PHYSICS_BODY_LIMITS.mass) ? c['mass'] : null,
    density: pick('density'),
    friction: pick('friction'),
    bounce: pick('bounce'),
    drag: pick('drag'),
    spinDrag: pick('spinDrag'),
    gravityScale: pick('gravityScale'),
    turn: isTurn(c['turn']) ? c['turn'] : D.turn,
    startAsleep: typeof c['startAsleep'] === 'boolean' ? c['startAsleep'] : D.startAsleep,
    impactSpeed: pick('impactSpeed'),
  };
}
