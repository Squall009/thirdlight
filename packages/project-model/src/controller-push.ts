/**
 * What a player character brings to the things it walks into: its weight and
 * how hard it pushes (the controller's fields for physics bodies,
 * `physics-body.ts`).
 *
 * The weight decides a bump: a runner knocks a light crate away without
 * slowing down, and is thrown by a boulder. The strength decides a push: how
 * heavy a thing it can shove along flat ground, and how fast. It is given in
 * kilograms of a thing with a physics body's default friction, since a crate
 * says more than a force in newtons.
 *
 * Genre-neutral defaults: 80 kg is an adult with clothes on, and 100 kg is
 * what one shoves along with an effort (a push of a little over half its own
 * weight).
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import { PHYSICS_BODY_DEFAULTS } from './physics-body';

export const DEFAULT_CONTROLLER_PUSH: Readonly<{ weight: number; pushStrength: number }> = Object.freeze({ weight: 80, pushStrength: 100 });

/** The fields' ranges (kg; a strength of 0 only bumps things, it never shoves them). */
export const CONTROLLER_PUSH_LIMITS: Readonly<Record<'weight' | 'pushStrength', { readonly min: number; readonly max: number }>> = Object.freeze({
  weight: Object.freeze({ min: 0.1, max: 100_000 }),
  pushStrength: Object.freeze({ min: 0, max: 100_000 }),
});

/** The fields, in canonical order. */
export const CONTROLLER_PUSH_FIELDS = ['weight', 'pushStrength'] as const;

/** What a controller pushes with. */
export interface ControllerPushSettings {
  /** kg. */
  readonly weight: number;
  /** kg: the heaviest thing it shoves along flat ground. */
  readonly pushStrength: number;
}

/** The weight and strength a controller describes (each absent field at its default). */
export function controllerPushOf(controller: unknown): ControllerPushSettings {
  const c = isPlainObject(controller) ? controller : {};
  const num = (k: keyof ControllerPushSettings): number => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? (c[k] as number) : DEFAULT_CONTROLLER_PUSH[k]);
  return { weight: num('weight'), pushStrength: num('pushStrength') };
}

/** N: the push along the ground that just moves `kg` of a thing with the default friction under a gravity of `g` m/s². */
export function pushForceOf(kg: number, g: number): number {
  return kg * PHYSICS_BODY_DEFAULTS.friction * Math.abs(g);
}
