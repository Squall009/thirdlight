/**
 * How a bullet flies and how a strike lands: what is in the way first, be it
 * a wall or somebody's body, what that is told and takes of it, and what is
 * seen there.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { beside, bodyOf, meets, ownerOf, passes, playersOf, type Body } from './bodies';
import { TELL } from './words';
import { add, from, length, sides, unit, type Vec3 } from './vectors';

/** How fast the streak of a bullet is seen to fly; the hit itself is at once. */
const STREAK_SPEED = 260;
/** A bullet's push for each point of damage (kg·m/s): on what is loose, and on somebody, who staggers with it. */
const PUSH = 0.35;
const STAGGER = 3;
/** Who a bullet passes this near is told so (metres). */
const NEAR = 0.9;
/** A body is looked at more closely when its object is this near to the ray (metres). */
const REACH = 2.2;
/** Seconds a hole stays in a wall. */
const STAYS = 60;

/** What is first along a ray. */
export interface Met {
  readonly entityId: string;
  /** Whose body that is: a player's character, or somebody with a Character body. Null: a thing. */
  readonly who: string | null;
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly distance: number;
  /** Times the damage: a head counts for more than an arm. */
  readonly worth: number;
}
/** What a shot or a strike met, and whether that took it from its Health. */
export interface Hit extends Met { readonly hurt: boolean }

interface Ray { readonly origin: Vec3; readonly way: Vec3; readonly range: number }
interface Somebody { readonly id: string; readonly body: Body }

/** Those near a ray whose bodies are known, without `by`. */
function bodies(ctx: BehaviorContext, { origin, way, range }: Ray, by: string): Somebody[] {
  const found: Somebody[] = [];
  for (const id of new Set([...playersOf(ctx), ...ctx.world.withComponent('health')])) {
    const at = id === by ? undefined : ctx.world.worldTransform(id)?.position;
    if (at === undefined || beside(origin, way, range, at) > REACH || ctx.entity(id)?.get('object')?.active === false) continue;
    const body = bodyOf(ctx, id);
    if (body !== null) found.push({ id, body });
  }
  return found;
}

function firstOf(ctx: BehaviorContext, { origin, way, range }: Ray, past: readonly string[], those: readonly Somebody[]): Met | null {
  // Whose body is known is met there, not at the collider round it.
  const hit = ctx.physics.raycast(origin, way, range, { exclude: [...past, ...those.map((s) => s.id)].slice(0, 64) });
  let best: Met | null = hit === null ? null : { entityId: hit.entityId, who: ownerOf(ctx, hit.entityId, 'characterBody'), point: hit.point, normal: hit.normal, distance: hit.distance, worth: 1 };
  for (const { id, body } of those) {
    const met = meets(origin, way, body);
    if (met === null || met.distance > (best?.distance ?? range)) continue;
    best = { entityId: id, who: id, point: add(origin, way, met.distance), normal: [-way[0], -way[1], -way[2]], distance: met.distance, worth: met.worth };
  }
  return best;
}

/** What is first along a ray: something solid, or somebody's body. `past` is passed by, and so is `by`, who looks. */
export function first(ctx: BehaviorContext, origin: Vec3, way: Vec3, range: number, by: string, past: readonly string[] = []): Met | null {
  const ray = { origin, way, range };
  return firstOf(ctx, ray, past, bodies(ctx, ray, by));
}

/** Whether something solid stands between two points; people do not count. */
export function walled(ctx: BehaviorContext, a: Vec3, b: Vec3): boolean {
  const line = from(a, b);
  const far = length(line);
  const past: string[] = [];
  while (far > 0.01 && past.length < 8) {
    const hit = ctx.physics.raycast(a, line, far, { exclude: past });
    if (hit === null) return false;
    if (ownerOf(ctx, hit.entityId, 'characterBody') === null) return true;
    past.push(hit.entityId);
  }
  return false;
}

/** Does damage: tells what was hit of it, and takes it from its Health, or from that of the nearest object above it. True: that took some. */
export function hurts(ctx: BehaviorContext, id: string, how: 'shot' | 'blow', damage: number, by: string): boolean {
  const whose = ownerOf(ctx, id, 'health');
  ctx.messages.send(TELL[how], damage, id);
  if (whose === null) return false;
  if (whose !== id) ctx.messages.send(TELL[how], damage, whose);
  return ctx.health.damage(whose, damage, by);
}

/** Pushes what was hit; players stand their ground. */
function pushes(ctx: BehaviorContext, { entityId, who, point }: Met, by: Vec3): void {
  if (who === null || !playersOf(ctx).includes(who)) ctx.body.push(who ?? entityId, by, point);
}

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
  /** Whom it stops at and does nothing to: the shooter's own side. */
  readonly spares?: (who: string) => boolean;
}

/** Fires: finds what is hit, pushes it, hurts it and tells it. */
export function shoot(ctx: BehaviorContext, s: Shot): Hit | null {
  const spares = (who: string): boolean => s.spares?.(who) === true;
  const those = bodies(ctx, s, s.by);
  const met = firstOf(ctx, s, s.past ?? [], those);
  const distance = met?.distance ?? s.range;
  const flight = from(s.muzzle, add(s.origin, s.way, distance));
  if (length(flight) > 4) {
    const way = unit(flight);
    ctx.effects.play('guard-tracer', { position: [...add(s.muzzle, way, 1)], params: { velocity: [way[0] * STREAK_SPEED, way[1] * STREAK_SPEED, way[2] * STREAK_SPEED], life: length(flight) / STREAK_SPEED } });
  }
  for (const { id, body } of those) if (id !== met?.entityId && !spares(id) && passes(s.origin, s.way, body, distance) < NEAR) ctx.messages.send(TELL.near, s.damage, id);
  if (met === null) return null;
  ctx.messages.send(TELL.struck, [met.entityId, ...[...met.point, ...met.normal].map((v) => v.toFixed(3))].join(' '));
  if (met.who !== null && spares(met.who)) return { ...met, hurt: false };
  const damage = s.damage * met.worth;
  const push = damage * (met.who !== null ? STAGGER : PUSH);
  pushes(ctx, met, [s.way[0] * push, s.way[1] * push, s.way[2] * push]);
  return { ...met, hurt: hurts(ctx, met.entityId, 'shot', damage, s.by) };
}

/** Where a strike lands: looked for a hand's breadth to every side of `way`. Somebody goes before a wall that is a little nearer. */
export function strike(ctx: BehaviorContext, origin: Vec3, way: Vec3, reach: number, damage: number, by: string, spares?: (who: string) => boolean): Hit | null {
  const { right, up } = sides(way);
  let best: { met: Met; way: Vec3 } | null = null;
  for (const [x, y] of [[0, 0], [0.16, 0], [-0.16, 0], [0, -0.16], [0.1, -0.3], [-0.1, -0.3]]) {
    const to = unit(add(add(way, right, x), up, y));
    const met = first(ctx, origin, to, reach, by);
    if (met !== null && (best === null || met.distance < best.met.distance - 0.05 || (best.met.who === null && met.who !== null))) best = { met, way: to };
  }
  if (best === null) return null;
  const { met, way: to } = best;
  if (met.who !== null && spares?.(met.who) === true) return { ...met, hurt: false };
  pushes(ctx, met, [to[0] * damage * 0.9, to[1] * damage * 0.9 + 10, to[2] * damage * 0.9]);
  return { ...met, hurt: hurts(ctx, met.entityId, 'blow', damage, by) };
}

/** What is seen and heard where a bullet hits: sparks from somebody; dust, a chip of a sound and a hole from a thing. */
export function marks(ctx: BehaviorContext, met: Met, chip: string): void {
  const position: [number, number, number] = [met.point[0], met.point[1], met.point[2]];
  const normal: [number, number, number] = [met.normal[0], met.normal[1], met.normal[2]];
  ctx.effects.play(met.who !== null ? 'guard-sparks' : 'guard-dust', { position, params: { out: normal } });
  if (met.who !== null) return;
  ctx.audio.play(chip, { position, volume: 0.8, pitch: ctx.random.range(0.92, 1.1), refDistance: 3, maxDistance: 60 });
  ctx.decals.spawn('guard-hole', { position, normal, angle: ctx.random.range(0, 360), scale: ctx.random.range(0.85, 1.2), lifetime: STAYS, entityId: met.entityId });
}
