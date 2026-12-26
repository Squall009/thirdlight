/**
 * A character's ledges, walls and obstacles: what it takes hold of and how it
 * moves there (both controller profiles).
 *
 * Each of the three says what it takes: `off`; `marked`, what a climb mark
 * allows (climb-marks.ts); `any`, whatever has a fitting edge or side, but
 * for what a mark leaves out. `marked` is the default, so a scene without a
 * mark plays as before.
 *
 * Genre-neutral reasons for the numbers. The hands hold 0.25 m over the top
 * of its head (raised arms, bent a little). It moves along a ledge at 1.2 m/s
 * and pulls itself up in 0.9 s, both slower than the default 2 m/s walk and
 * climb: hand over hand. It jumps up a wall to a ledge 3.5 m over its feet
 * (twice a person's height: a running step up the wall and the arms' reach)
 * and leaps 2 m from one ledge to another. It vaults what comes to its chest
 * (1.2 m) and is as deep as its arms carry it over (1.2 m).
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { fieldValue } from './validate';

/**
 * What a character does with its hands: `grab` (it catches an edge or a
 * wall), `hang` (it holds an edge, still or moving along it), `corner` (it
 * goes round a corner of what it holds), `climbUp` (onto a top), `jumpUp` (up
 * a wall to an edge), `leap` (from one hold to the next), `wall` (it climbs a
 * wall) or `vault` (over an obstacle or onto it). An animator is told which
 * by its place in this list, counted from 1.
 */
export const PARKOUR_MOVES = ['grab', 'hang', 'corner', 'climbUp', 'jumpUp', 'leap', 'wall', 'vault'] as const;
export type ParkourMove = (typeof PARKOUR_MOVES)[number];

/** What a character takes hold of: nothing, what is marked, or anything that fits. */
export const PARKOUR_TAKES = ['off', 'marked', 'any'] as const;
export type ParkourTake = (typeof PARKOUR_TAKES)[number];

export const DEFAULT_CONTROLLER_PARKOUR = Object.freeze({
  ledgeGrab: 'marked' as ParkourTake,
  wallClimb: 'marked' as ParkourTake,
  vault: 'marked' as ParkourTake,
  ledgeReach: 0.25,
  ledgeSpeed: 1.2,
  ledgeJump: 3.5,
  ledgeLeap: 2,
  climbUpTime: 0.9,
  vaultHeight: 1.2,
  vaultDepth: 1.2,
});

/** The number fields' ranges (m, m/s, s). */
export const CONTROLLER_PARKOUR_LIMITS: Readonly<Record<'ledgeReach' | 'ledgeSpeed' | 'ledgeJump' | 'ledgeLeap' | 'climbUpTime' | 'vaultHeight' | 'vaultDepth', { readonly min: number; readonly max: number }>> = Object.freeze({
  /** Negative: the hands hold below the top of its head (a child, a creature with short arms). */
  ledgeReach: { min: -1, max: 3 },
  ledgeSpeed: { min: 0.1, max: 50 },
  /** 0: it never jumps up a wall. */
  ledgeJump: { min: 0, max: 50 },
  /** 0: it never leaps from a ledge to another. */
  ledgeLeap: { min: 0, max: 50 },
  climbUpTime: { min: 0.05, max: 10 },
  vaultHeight: { min: 0.1, max: 10 },
  /** 0: it always climbs onto the obstacle, never over it. */
  vaultDepth: { min: 0, max: 20 },
});
const TAKE_FIELDS = ['ledgeGrab', 'wallClimb', 'vault'] as const;

/** The ledge, wall and obstacle fields, in canonical order (the controller's last). */
export const CONTROLLER_PARKOUR_FIELDS = [...TAKE_FIELDS, 'ledgeReach', 'ledgeSpeed', 'ledgeJump', 'ledgeLeap', 'climbUpTime', 'vaultHeight', 'vaultDepth', 'letGoAction'] as const;

/** A controller's ledge, wall and obstacle settings, resolved. */
export interface ControllerParkourSettings {
  /** The edges it hangs from. */
  ledgeGrab: ParkourTake;
  /** The sides it climbs. */
  wallClimb: ParkourTake;
  /** The obstacles it jumps over. */
  vault: ParkourTake;
  /** m: how far over the top of its capsule its hands hold a ledge. */
  ledgeReach: number;
  /** m/s along a ledge. */
  ledgeSpeed: number;
  /** m: the highest ledge over its feet it jumps up a wall to. */
  ledgeJump: number;
  /** m: the farthest it leaps from the ledge it hangs from to another. */
  ledgeLeap: number;
  /** s: how long it takes to climb onto a ledge it hangs from. */
  climbUpTime: number;
  /** m: the highest obstacle over its feet it jumps over or onto with its hands. */
  vaultHeight: number;
  /** m: the deepest obstacle it passes over (a deeper one it ends up on). */
  vaultDepth: number;
  /** The input action that lets go of what it holds (null: none; pulling away lets go too). */
  letGoAction: string | null;
}

/** The ledge, wall and obstacle settings a controller describes (each absent field at its default). */
export function controllerParkourOf(controller: unknown): ControllerParkourSettings {
  const c = isPlainObject(controller) ? controller : {};
  const D = DEFAULT_CONTROLLER_PARKOUR;
  const take = (k: (typeof TAKE_FIELDS)[number]): ParkourTake => ((PARKOUR_TAKES as readonly unknown[]).includes(c[k]) ? (c[k] as ParkourTake) : D[k]);
  const num = (k: keyof typeof CONTROLLER_PARKOUR_LIMITS): number => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? (c[k] as number) : D[k]);
  return {
    ledgeGrab: take('ledgeGrab'),
    wallClimb: take('wallClimb'),
    vault: take('vault'),
    ledgeReach: num('ledgeReach'),
    ledgeSpeed: num('ledgeSpeed'),
    ledgeJump: num('ledgeJump'),
    ledgeLeap: num('ledgeLeap'),
    climbUpTime: num('climbUpTime'),
    vaultHeight: num('vaultHeight'),
    vaultDepth: num('vaultDepth'),
    letGoAction: typeof c['letGoAction'] === 'string' && c['letGoAction'] !== '' ? c['letGoAction'] : null,
  };
}

/** The ledge, wall and obstacle fields' values (`letGoAction` is checked with the other action names). */
export function validateControllerParkour(c: Record<string, unknown>, path: string, errors: ModelErrorV2[]): void {
  for (const k of TAKE_FIELDS) {
    if (c[k] !== undefined && !(PARKOUR_TAKES as readonly unknown[]).includes(c[k])) errors.push(fieldValue(`${path}/${k}`, c[k], PARKOUR_TAKES.join(' | '), `controller ${k} is ${PARKOUR_TAKES.join(', ')}`));
  }
  for (const [k, lim] of Object.entries(CONTROLLER_PARKOUR_LIMITS)) {
    const v = c[k];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < lim.min || v > lim.max)) errors.push(fieldValue(`${path}/${k}`, v, `a number ${lim.min}-${lim.max}`, `controller ${k} must be ${lim.min}-${lim.max}`));
  }
}
