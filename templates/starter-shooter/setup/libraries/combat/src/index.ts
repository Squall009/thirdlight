/**
 * What the scripts of this game share: the words they send each other, how a
 * bullet flies and what it leaves behind, and how much of the player can be
 * seen from somewhere. Give a surface other sparks or another sound here and
 * every weapon has them.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, between, dot, from, length, mix, sides, unit, type Quat, type Vec3 } from './vectors';

export * from './vectors';

/** The messages between the scripts, and what each carries. */
export const TELL = {
  /** To what a bullet struck: its damage. */
  shot: 'shot',
  /** To what a strike met: its damage. */
  blow: 'blow',
  /** To everyone: something to put down is there, and later that it is down (the name of its group). */
  there: 'there',
  down: 'down',
  /** To everyone: a shot or a strike did something (true: it finished it). */
  scored: 'scored',
  /** To everyone: the player fired a round. */
  fired: 'fired',
  /** To the weapons: the one of this number comes out, the others go away. */
  take: 'take',
  /** To the weapons: ammunition for all. */
  refill: 'refill',
} as const;

/** How long a step of the game is, in seconds. */
export const stepOf = (ctx: BehaviorContext): number => 1 / (ctx.settings.fixed_step_hz ?? 120);
/** Seconds since the game began. */
export const timeOf = (ctx: BehaviorContext): number => ctx.stepIndex * stepOf(ctx);

/** The player: the object with the tag. */
export const playerOf = (ctx: BehaviorContext): string | undefined => ctx.tags.query(ctx.tags.mask('player'))[0];

// ---- a bullet ---------------------------------------------------------------------------------

interface Surface {
  /** The effect at the spot, turned out of the surface. */
  readonly effect: string;
  readonly sounds: readonly string[];
  /** How large the hole is that stays (0: none). */
  readonly hole: number;
}
/** What a surface does when it is hit, by the tag of the object; one without a tag is stone. */
const SURFACES: Readonly<Record<string, Surface>> = {
  metal: { effect: 'hit-metal', sounds: ['hit-metal-1', 'hit-metal-2'], hole: 0.75 },
  wood: { effect: 'hit-wood', sounds: ['hit-wood-1', 'hit-wood-2'], hole: 0.9 },
  soft: { effect: 'hit-soft', sounds: ['hit-soft'], hole: 0.6 },
};
const STONE: Surface = { effect: 'hit-stone', sounds: ['hit-stone-1', 'hit-stone-2'], hole: 1.2 };

const surfaceOf = (ctx: BehaviorContext, id: string): Surface => {
  for (const [tag, surface] of Object.entries(SURFACES)) if (ctx.tags.has(id, ctx.tags.mask(tag))) return surface;
  return STONE;
};

/** How fast the streak of a bullet is seen to fly; the hit itself is at once. */
const STREAK_SPEED = 260;
/** A bullet's push on what is loose, for each point of damage (kg·m/s). */
const PUSH = 0.35;

export interface Shot {
  readonly origin: Vec3;
  readonly way: Vec3;
  readonly damage: number;
  readonly range: number;
  /** Where the streak is seen to start: the muzzle, not the eye the shot is aimed with. */
  readonly muzzle: Vec3;
  /** The shooter's own objects, which its bullets pass. */
  readonly past: readonly string[];
  /** Nothing is hit from here on (the player's body was, before the wall behind). */
  readonly until?: number;
}

/** Fires: finds what is hit, marks it, tells it. Answers how far the bullet came. */
export function shoot(ctx: BehaviorContext, s: Shot): number {
  const far = Math.min(s.range, s.until ?? s.range);
  const hit = ctx.physics.raycast(s.origin, s.way, far, { exclude: s.past });
  const distance = hit?.distance ?? far;
  const end = add(s.origin, s.way, distance);
  const flight = from(s.muzzle, end);
  if (length(flight) > 4) {
    const way = unit(flight);
    ctx.effects.play('tracer', { position: [...add(s.muzzle, way, 1)], params: { velocity: [way[0] * STREAK_SPEED, way[1] * STREAK_SPEED, way[2] * STREAK_SPEED], life: length(flight) / STREAK_SPEED } });
  }
  if (hit === null) return distance;
  const surface = surfaceOf(ctx, hit.entityId);
  ctx.effects.play(surface.effect, { position: hit.point, params: { out: hit.normal } });
  if (surface.hole > 0) ctx.decals.spawn('bullet-hole', { position: hit.point, normal: hit.normal, angle: ctx.random.range(0, 360), scale: surface.hole * ctx.random.range(0.85, 1.2), lifetime: 90, entityId: hit.entityId });
  ctx.audio.play(ctx.random.pick(surface.sounds), { position: hit.point, volume: 0.9, pitch: ctx.random.range(0.92, 1.1), refDistance: 3, maxDistance: 60, owner: 'none' });
  ctx.body.push(hit.entityId, [s.way[0] * s.damage * PUSH, s.way[1] * s.damage * PUSH, s.way[2] * s.damage * PUSH], hit.point);
  ctx.messages.send(TELL.shot, s.damage, hit.entityId);
  return distance;
}

/** Where a point of something held in the view is seen in the world: it is drawn with a field of view of its own. */
export function seenAt(ctx: BehaviorContext, place: Vec3, own: number, view: number): Vec3 {
  const eye = ctx.camera.screenToRay(0.5, 0.5);
  const { right, up } = sides(eye.direction);
  const k = Math.tan((view * Math.PI) / 360) / Math.tan((own * Math.PI) / 360);
  return add(add(add(eye.origin, right, place[0] * k), up, place[1] * k), eye.direction, place[2]);
}

/** Turns a script's own object to `rotation` where it is (what it collides with turns along); only in the transform phase. */
export const turnTo = (ctx: BehaviorContext, rotation: Quat): boolean => ctx.emit({ kind: 'pose', entityId: ctx.entityId, quaternion: rotation });

// ---- the player's body ------------------------------------------------------------------------

/** How tall the player stands, as its controller has it. */
const STANDING = 1.8;
/** Under the eyes, where the neck ends. */
const NECK = 0.24;

/** A part of a body: all within `round` metres of the line from `a` to `b`. */
interface Part { readonly a: Vec3; readonly b: Vec3; readonly round: number }
export interface Body { readonly eyes: Vec3; readonly parts: readonly Part[] }

/**
 * Where the player's body is. The eyes are where the view is, so one that
 * leans round a corner shows its head and little else, and one that lies
 * down is a low thing with its legs behind.
 */
export function bodyOf(ctx: BehaviorContext, player: string): Body | null {
  const me = ctx.physics.characterState(player);
  if (me === undefined) return null;
  const { x, y, z } = me.position;
  const floor = y - STANDING / 2;
  const eye = ctx.camera.screenToRay(0.5, 0.5);
  const eyes: Vec3 = [eye.origin[0], eye.origin[1], eye.origin[2]];
  if (me.stance === 'prone') {
    const flat = unit([eye.direction[0], 0, eye.direction[2]]);
    const hips = add([eyes[0], floor + 0.18, eyes[2]], flat, -0.75);
    return { eyes, parts: [{ a: eyes, b: eyes, round: 0.14 }, { a: add(eyes, flat, -0.2), b: hips, round: 0.18 }, { a: hips, b: add(hips, flat, -0.85), round: 0.13 }] };
  }
  const hips: Vec3 = [x, floor + me.height * 0.5, z];
  const neck: Vec3 = [mix(eyes[0], x, 0.25), eyes[1] - NECK, mix(eyes[2], z, 0.25)];
  return { eyes, parts: [{ a: eyes, b: eyes, round: 0.14 }, { a: neck, b: hips, round: 0.2 }, { a: hips, b: [x, floor + 0.15, z], round: 0.14 }] };
}

/** How far along a ray a body is hit, and whether its head is; null: it passes. */
export function meets(origin: Vec3, way: Vec3, body: Body): { readonly distance: number; readonly head: boolean } | null {
  let best: { distance: number; head: boolean } | null = null;
  body.parts.forEach((p, i) => {
    // The nearest points of the ray and of the part's line.
    const line = from(p.a, p.b);
    const start = from(p.a, origin);
    const [ll, lw, ls, ws] = [dot(line, line), dot(line, way), dot(line, start), dot(way, start)];
    const flat = ll - lw * lw;
    const along = ll < 1e-6 ? 0 : Math.max(0, Math.min(1, flat > 1e-6 ? (ls - lw * ws) / flat : 0));
    const on = add(p.a, line, along);
    const distance = dot(from(origin, on), way);
    if (distance <= 0 || length(from(add(origin, way, distance), on)) > p.round) return;
    if (best === null || distance < best.distance) best = { distance, head: i === 0 };
  });
  return best;
}

/** How much of a body can be seen from `eye` (0 nothing, 1 all of it), and the best place to aim at. `past`: what does not stand in the way. */
export function look(ctx: BehaviorContext, eye: Vec3, body: Body, past: readonly string[] = []): { readonly share: number; readonly at: Vec3 } {
  const [, torso, legs] = body.parts;
  const points = [between(torso.a, torso.b, 0.3), torso.b, body.eyes, torso.a, between(legs.a, legs.b, 0.7)];
  const open = points.filter((p) => {
    const line = from(eye, p);
    const far = length(line);
    return far < 0.1 || ctx.physics.raycast(eye, unit(line), far - 0.05, { exclude: past }) === null;
  });
  return { share: open.length / points.length, at: open[0] ?? body.eyes };
}
