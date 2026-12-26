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
 * - `buoyancy` 1: a fluid lifts it by the weight of what it pushes aside, so
 *   what is lighter for its size than water floats (the hollow box a tenth
 *   under). 0 sinks whatever it weighs; more is for what holds more air than
 *   its collider says, or has to carry more than it could.
 * - `fluidDrag` 1: a fluid holds it back, and takes it along where it flows,
 *   as a thing of its size and shape. 0 lets it glide through.
 *
 * What a knock is and what it sounds like: `impact-fields.ts`; here it is a
 * change of the body's own speed.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { canonicalImpactFields, IMPACT_DEFAULTS, IMPACT_FIELDS, IMPACT_LIMITS, IMPACT_UNITS, validateImpactSound, type ImpactFields } from './impact-fields';

/** How a physics body turns: any way, only about its upright axis (it never falls over), or not at all. */
export const PHYSICS_BODY_TURNS = ['free', 'upright', 'fixed'] as const;
export type PhysicsBodyTurn = (typeof PHYSICS_BODY_TURNS)[number];

export interface PhysicsBodyComponent extends ImpactFields {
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
  /** How strongly a fluid lifts it: a factor on the weight of what it pushes aside (absent: 1). */
  buoyancy?: number;
  /** How strongly a fluid holds it back and takes it along: a factor (absent: 1). */
  fluidDrag?: number;
  /** Multiplies the project's gravity for it (absent: 1; 0: it hangs in the air; below 0: it rises). */
  gravityScale?: number;
  /** How it turns (absent: `free`). */
  turn?: PhysicsBodyTurn;
  /** It stays exactly where it was placed until something touches it (absent: false). */
  startAsleep?: boolean;
}

/**
 * The components beside a collider that move or turn their object some other
 * way: an object with one of them has no physics body. (A controller, a
 * patrol, a gravity body and a socket already exclude the collider it needs.)
 */
export const PHYSICS_BODY_CONFLICTS = Object.freeze(['mover', 'netTransform', 'faceMovement'] as const);

/** The component's fields in canonical order. */
export const PHYSICS_BODY_FIELDS: readonly string[] = Object.freeze(['mass', 'density', 'friction', 'bounce', 'drag', 'spinDrag', 'buoyancy', 'fluidDrag', 'gravityScale', 'turn', 'startAsleep', ...IMPACT_FIELDS]);

/** The values of absent fields (the header says why; `mass` has none). */
export const PHYSICS_BODY_DEFAULTS = Object.freeze({
  density: 100,
  friction: 0.5,
  bounce: 0.1,
  drag: 0.05,
  spinDrag: 0.5,
  buoyancy: 1,
  fluidDrag: 1,
  gravityScale: 1,
  turn: 'free' as PhysicsBodyTurn,
  startAsleep: false,
  ...IMPACT_DEFAULTS,
});

/**
 * The number fields' ranges. A gram to a thousand tonnes covers what a game
 * throws about; the densest matter is under 23 000 kg/m³; the level itself
 * grips at 2, so more would change nothing; a drag of 100 stops a body
 * within a few steps; a fluid that lifts and holds ten times as strongly makes
 * a raft of a stone, and a wall of water.
 */
export const PHYSICS_BODY_LIMITS = Object.freeze({
  mass: Object.freeze({ min: 0.001, max: 1_000_000 }),
  density: Object.freeze({ min: 1, max: 25_000 }),
  friction: Object.freeze({ min: 0, max: 2 }),
  bounce: Object.freeze({ min: 0, max: 1 }),
  drag: Object.freeze({ min: 0, max: 100 }),
  spinDrag: Object.freeze({ min: 0, max: 100 }),
  buoyancy: Object.freeze({ min: 0, max: 10 }),
  fluidDrag: Object.freeze({ min: 0, max: 10 }),
  gravityScale: Object.freeze({ min: -10, max: 10 }),
  ...IMPACT_LIMITS,
});

type NumberField = keyof typeof PHYSICS_BODY_LIMITS;
const NUMBER_FIELDS = Object.keys(PHYSICS_BODY_LIMITS) as readonly NumberField[];
const UNITS: Readonly<Record<NumberField, string>> = { mass: 'kg', density: 'kg/m³', friction: 'a factor', bounce: 'a share', drag: '1/s', spinDrag: '1/s', buoyancy: 'a factor', fluidDrag: 'a factor', gravityScale: 'a factor', ...IMPACT_UNITS };

const inRange = (v: unknown, r: { readonly min: number; readonly max: number }): v is number => typeof v === 'number' && Number.isFinite(v) && v >= r.min && v <= r.max;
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
  validateImpactSound(value, path, errors);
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
    ...(c.buoyancy !== undefined ? { buoyancy: c.buoyancy } : {}),
    ...(c.fluidDrag !== undefined ? { fluidDrag: c.fluidDrag } : {}),
    ...(c.gravityScale !== undefined ? { gravityScale: c.gravityScale } : {}),
    ...(c.turn !== undefined ? { turn: c.turn } : {}),
    ...(c.startAsleep !== undefined ? { startAsleep: c.startAsleep } : {}),
    ...canonicalImpactFields(c),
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
  readonly buoyancy: number;
  readonly fluidDrag: number;
  readonly gravityScale: number;
  readonly turn: PhysicsBodyTurn;
  readonly startAsleep: boolean;
  readonly impactSpeed: number;
}

/** How a `physicsBody` moves (each absent field at its default). */
export function physicsBodyOf(component: unknown): PhysicsBodySettings {
  const c = isPlainObject(component) ? component : {};
  const D = PHYSICS_BODY_DEFAULTS;
  const pick = (k: Exclude<NumberField, 'mass'>): number => (inRange(c[k], PHYSICS_BODY_LIMITS[k]) ? (c[k] as number) : D[k]);
  return {
    mass: inRange(c['mass'], PHYSICS_BODY_LIMITS.mass) ? c['mass'] : null,
    density: pick('density'),
    friction: pick('friction'),
    bounce: pick('bounce'),
    drag: pick('drag'),
    spinDrag: pick('spinDrag'),
    buoyancy: pick('buoyancy'),
    fluidDrag: pick('fluidDrag'),
    gravityScale: pick('gravityScale'),
    turn: isTurn(c['turn']) ? c['turn'] : D.turn,
    startAsleep: typeof c['startAsleep'] === 'boolean' ? c['startAsleep'] : D.startAsleep,
    impactSpeed: pick('impactSpeed'),
  };
}
