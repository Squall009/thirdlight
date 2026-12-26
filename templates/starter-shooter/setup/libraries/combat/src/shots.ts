/**
 * How a bullet flies and how a strike lands: what is in the way first, be it
 * a wall or somebody's body, and what that is told of it.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { bodyOf, figureOf, guardsOf, meets, passes, playerOf, type Body } from './bodies';
import { TELL } from './words';
import { add, from, length, sides, unit, type Vec3 } from './vectors';

/** How fast the streak of a bullet is seen to fly; the hit itself is at once. */
const STREAK_SPEED = 260;
/** A bullet's push for each point of damage (kg·m/s): on what is loose, and on a guard, who staggers with it. */
const PUSH = 0.35;
const STAGGER = 3;
/** A guard ducks from a bullet that passes this near (metres). */
const NEAR = 0.9;
/** A body is looked at more closely when its object is this near to the ray (metres). */
const REACH = 1.4;

/** What is first along a ray. */
export interface Met {
  readonly entityId: string;
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly distance: number;
  /** Whose body it is; null: a thing. */
  readonly whose: 'player' | 'guard' | null;
  /** Times the damage: a head counts for more than an arm. */
  readonly worth: number;
}
/** Somebody a ray may meet. */
interface Somebody { readonly id: string; readonly whose: 'player' | 'guard'; readonly body: Body }

/** The bodies near a ray, without that of `by`. */
function bodies(ctx: BehaviorContext, origin: Vec3, way: Vec3, range: number, by: string): Somebody[] {
  const near = (id: string): boolean => {
    const at = from(origin, ctx.world.worldTransform(id).position);
    const along = Math.max(0, Math.min(range, at[0] * way[0] + at[1] * way[1] + at[2] * way[2]));
    return length(from(add([0, 0, 0], way, along), at)) < REACH;
  };
  const found: Somebody[] = [];
  const player = playerOf(ctx);
  if (player !== undefined && player !== by && near(player)) {
    const body = bodyOf(ctx, player);
    if (body !== null) found.push({ id: player, whose: 'player', body });
  }
  for (const id of guardsOf(ctx)) {
    if (id === by || !near(id)) continue;
    const body = figureOf(ctx, id);
    if (body !== null) found.push({ id, whose: 'guard', body });
  }
  return found;
}

function firstOf(ctx: BehaviorContext, origin: Vec3, way: Vec3, range: number, past: readonly string[], who: readonly Somebody[]): Met | null {
  const hit = ctx.physics.raycast(origin, way, range, { exclude: past });
  let best: Met | null = hit === null ? null : { entityId: hit.entityId, point: hit.point, normal: hit.normal, distance: hit.distance, whose: null, worth: 1 };
  for (const { id, whose, body } of who) {
    const met = meets(origin, way, body);
    if (met === null || met.distance > (best?.distance ?? range)) continue;
    best = { entityId: id, point: add(origin, way, met.distance), normal: [-way[0], -way[1], -way[2]], distance: met.distance, whose, worth: met.worth };
  }
  return best;
}

/** What is first along a ray: something solid, or somebody's body. `past` is passed by, and so is `by`, who looks. */
export const first = (ctx: BehaviorContext, origin: Vec3, way: Vec3, range: number, by: string, past: readonly string[] = []): Met | null => firstOf(ctx, origin, way, range, past, bodies(ctx, origin, way, range, by));

export interface Shot {
  readonly origin: Vec3;
  readonly way: Vec3;
  readonly damage: number;
  readonly range: number;
  /** Where the streak is seen to start: the muzzle, not the eye the shot is aimed with. */
  readonly muzzle: Vec3;
  /** Who fires: it is not hit itself. */
  readonly by: string;
  /** The shooter's own objects, which its bullets pass. */
  readonly past?: readonly string[];
  /** Guards stop each other's bullets and are none the worse for it. */
  readonly spares?: 'guard';
}

/** Fires: finds what is hit, pushes it and tells it. */
export function shoot(ctx: BehaviorContext, s: Shot): Met | null {
  const who = bodies(ctx, s.origin, s.way, s.range, s.by);
  const met = firstOf(ctx, s.origin, s.way, s.range, s.past ?? [], who);
  const distance = met?.distance ?? s.range;
  const flight = from(s.muzzle, add(s.origin, s.way, distance));
  if (length(flight) > 4) {
    const way = unit(flight);
    ctx.effects.play('tracer', { position: [...add(s.muzzle, way, 1)], params: { velocity: [way[0] * STREAK_SPEED, way[1] * STREAK_SPEED, way[2] * STREAK_SPEED], life: length(flight) / STREAK_SPEED } });
  }
  for (const { id, whose, body } of who) if (whose === 'guard' && s.spares !== 'guard' && id !== met?.entityId && passes(s.origin, s.way, body, distance) < NEAR) ctx.messages.send(TELL.near, s.damage, id);
  if (met === null) return null;
  if (met.whose !== 'player') ctx.messages.send(TELL.struck, [met.entityId, ...[...met.point, ...met.normal].map((v) => v.toFixed(3))].join(' '));
  if (met.whose === 'guard' && s.spares === 'guard') return met;
  const damage = s.damage * met.worth;
  if (met.whose === 'player') ctx.health.damage(met.entityId, damage, s.by);
  else {
    const push = damage * (met.whose === 'guard' ? STAGGER : PUSH);
    ctx.body.push(met.entityId, [s.way[0] * push, s.way[1] * push, s.way[2] * push], met.point);
    ctx.messages.send(TELL.shot, damage, met.entityId);
  }
  return met;
}

/** Where a strike lands: looked for a hand's breadth to every side of `way`. What can be struck down goes before a wall that is a little nearer. */
export function strike(ctx: BehaviorContext, origin: Vec3, way: Vec3, reach: number, damage: number, by: string): Met | null {
  const { right, up } = sides(way);
  let best: { met: Met; way: Vec3 } | null = null;
  for (const [x, y] of [[0, 0], [0.16, 0], [-0.16, 0], [0, -0.16], [0.1, -0.3], [-0.1, -0.3]]) {
    const to = unit(add(add(way, right, x), up, y));
    const met = first(ctx, origin, to, reach, by);
    if (met !== null && (best === null || met.distance < best.met.distance - 0.05 || (best.met.whose === null && met.whose !== null))) best = { met, way: to };
  }
  if (best === null) return null;
  const { met, way: to } = best;
  if (met.whose === 'player') {
    ctx.health.damage(met.entityId, damage, by);
    return met;
  }
  ctx.body.push(met.entityId, [to[0] * damage * 0.9, to[1] * damage * 0.9 + 10, to[2] * damage * 0.9], met.point);
  ctx.messages.send(TELL.blow, damage, met.entityId);
  return met;
}
