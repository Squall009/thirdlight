/**
 * Bodies that a bullet or a blow can meet: a few rounded parts by the bones
 * of somebody's model, so what is seen of them is what can be hit. A player
 * who looks through their character's own eyes has them where the view is.
 */
import type { BehaviorCamera, BehaviorContext } from '@thirdlight/runtime';

import { add, dot, from, length, mix, turned, unit, type Vec3 } from './vectors';

/** A part of a body: all within `round` metres of the line from `a` to `b`. A hit there counts `worth` times. */
export interface Part { readonly a: Vec3; readonly b: Vec3; readonly round: number; readonly worth: number }
/** The first part is the head. */
export type Body = readonly Part[];

// ---- who there is -------------------------------------------------------------------------------

/** The characters players play. */
export const playersOf = (ctx: BehaviorContext): readonly string[] => ctx.world.withComponent('controller');
const isPlayer = (ctx: BehaviorContext, id: string): boolean => playersOf(ctx).includes(id);

/** The object with a component that something belongs to: itself, or the nearest one above it. */
export function ownerOf(ctx: BehaviorContext, id: string, component: string): string | null {
  const those = ctx.world.withComponent(component);
  for (let at: string | null = id; at !== null; at = (ctx.entity(at)?.get('object')?.parentId as string | null | undefined) ?? null) if (those.includes(at)) return at;
  return null;
}

/** Whether an object has a tag. A tag the project does not know nobody has. */
export function tagged(ctx: BehaviorContext, id: string, tag: string): boolean {
  try {
    return ctx.tags.has(id, ctx.tags.mask(tag));
  } catch {
    return false;
  }
}

/** Whether somebody is out for another one: the players and the tags their Senses look out for. */
export function hunts(ctx: BehaviorContext, who: string, other: string): boolean {
  const senses = other === who ? null : ctx.entity(who)?.get('senses');
  if (senses == null) return false;
  if (senses.players !== false && isPlayer(ctx, other)) return true;
  return ((senses.tags ?? []) as string[]).some((tag) => tagged(ctx, other, tag));
}

// ---- where they are -----------------------------------------------------------------------------

/** How somebody stands: where their feet are, how tall they are just now, and how thick. */
interface Stands { readonly feet: Vec3; readonly tall: number; readonly round: number }
/** That of a player, or of somebody with a Character body, by the capsule of it. Null: neither, or not there. */
function standsOf(ctx: BehaviorContext, id: string): Stands | null {
  const it = ctx.entity(id);
  const how = it?.get('controller') ?? it?.get('characterBody');
  const me = ctx.physics.characterState(id);
  const at = me !== undefined ? ([me.position.x, me.position.y, me.position.z] as const) : ctx.world.worldTransform(id)?.position;
  if (how == null || at === undefined) return null;
  const { radius = 0.3, height = 1.8, offset = [] } = (how.capsule ?? {}) as { radius?: number; height?: number; offset?: readonly number[] };
  return { feet: [at[0] + (offset[0] ?? 0), at[1] + (offset[1] ?? 0) - height / 2, at[2] + (offset[2] ?? 0)], tall: me?.height ?? height, round: radius };
}
/** Where somebody's feet are (null: nobody of that name). */
export const feetOf = (ctx: BehaviorContext, id: string): Vec3 | null => standsOf(ctx, id)?.feet ?? null;

// ---- a player -----------------------------------------------------------------------------------

/** Under the eyes, where the neck ends. */
const NECK = 0.24;
/** A hit in the head counts for more, and for less when a player takes it: they cannot see each one coming. */
const [HEADS, PLAYERS_HEAD] = [2.2, 1.5];

/** The camera a player looks through, when that is out of this character's eyes. */
function eyesOf(ctx: BehaviorContext, player: string): BehaviorCamera | null {
  const who = ctx.players.of(player);
  if (who?.local === false) return null;
  const camera = who?.camera ?? ctx.camera;
  const live = camera.live();
  const view = live === null ? null : camera.get(live);
  return view?.rig === 'firstPerson' && view.target === player ? camera : null;
}

/**
 * The body under a player's own eyes: one that leans round a corner shows its head and little else, and one that lies
 * down is a low thing with its legs behind.
 */
function underEyes(ctx: BehaviorContext, player: string, camera: BehaviorCamera): Body | null {
  const stands = standsOf(ctx, player);
  if (stands === null) return null;
  const { feet: [x, floor, z], tall } = stands;
  const eye = camera.screenToRay(0.5, 0.5);
  const eyes: Vec3 = [eye.origin[0], eye.origin[1], eye.origin[2]];
  const head: Part = { a: eyes, b: eyes, round: 0.14, worth: PLAYERS_HEAD };
  if (ctx.physics.characterState(player)?.stance === 'prone') {
    const flat = unit([eye.direction[0], 0, eye.direction[2]]);
    const hips = add([eyes[0], floor + 0.18, eyes[2]], flat, -0.75);
    return [head, { a: add(eyes, flat, -0.2), b: hips, round: 0.18, worth: 1 }, { a: hips, b: add(hips, flat, -0.85), round: 0.13, worth: 1 }];
  }
  const hips: Vec3 = [x, floor + tall * 0.5, z];
  const neck: Vec3 = [mix(eyes[0], x, 0.25), eyes[1] - NECK, mix(eyes[2], z, 0.25)];
  return [head, { a: neck, b: hips, round: 0.2, worth: 1 }, { a: hips, b: [x, floor + 0.15, z], round: 0.14, worth: 1 }];
}

/** A player whose model has no bones to go by: a head on something as tall and as thick as their character. */
function shapeOf(ctx: BehaviorContext, player: string): Body | null {
  const stands = standsOf(ctx, player);
  if (stands === null) return null;
  const { feet, tall, round } = stands;
  const at = (up: number): Vec3 => add(feet, [0, Math.max(round, up), 0]);
  return [{ a: at(tall - 0.12), b: at(tall - 0.12), round: Math.min(round, 0.14), worth: PLAYERS_HEAD }, { a: at(tall - 0.24 - round), b: at(round), round, worth: 1 }];
}

// ---- everybody else -----------------------------------------------------------------------------

/** The limbs, joint by joint, and how thick they are. */
const LIMBS: readonly (readonly [joints: readonly string[], round: number])[] = ['L', 'R'].flatMap((side): (readonly [string[], number])[] => [
  [[`upperleg_${side}`, `lowerleg_${side}`, `foot_${side}`], 0.09],
  [[`upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`], 0.065],
]);

/** Where somebody's body is, as their model stands: one behind cover shows what is seen of them. Null: it has no bones of these names. */
export function figureOf(ctx: BehaviorContext, id: string, head = HEADS): Body | null {
  const bone = (name: string): { readonly at: Vec3; readonly up: Vec3 } | null => {
    const pose = ctx.sockets.nodePose(id, name);
    return pose === null ? null : { at: pose.position, up: turned(pose.rotation, [0, 1, 0]) };
  };
  const [skull, chest, hips] = [bone('head'), bone('chest'), bone('hips')];
  if (skull === null || chest === null || hips === null) return null;
  const face = add(skull.at, skull.up, 0.1);
  const parts: Part[] = [{ a: face, b: face, round: 0.14, worth: head }, { a: add(chest.at, chest.up, 0.1), b: hips.at, round: 0.18, worth: 1 }];
  for (const [joints, round] of LIMBS) {
    const at = joints.map((name) => bone(name)?.at);
    for (let i = 1; i < at.length; i += 1) if (at[i - 1] !== undefined && at[i] !== undefined) parts.push({ a: at[i - 1], b: at[i], round, worth: 0.7 });
  }
  return parts;
}

/** Where somebody's body is. Null: nobody knows, their collider has to do. */
export function bodyOf(ctx: BehaviorContext, id: string): Body | null {
  if (!isPlayer(ctx, id)) return figureOf(ctx, id);
  const eyes = eyesOf(ctx, id);
  return eyes !== null ? underEyes(ctx, id, eyes) : (figureOf(ctx, id, PLAYERS_HEAD) ?? shapeOf(ctx, id));
}

// ---- what a ray makes of them -------------------------------------------------------------------

/** Where a ray comes nearest to a part's line: how far along the ray, and how far from it. */
function nearest(origin: Vec3, way: Vec3, p: Part): { readonly distance: number; readonly off: number } {
  const line = from(p.a, p.b);
  const start = from(p.a, origin);
  const [ll, lw, ls, ws] = [dot(line, line), dot(line, way), dot(line, start), dot(way, start)];
  const flat = ll - lw * lw;
  const along = ll < 1e-6 ? 0 : Math.max(0, Math.min(1, flat > 1e-6 ? (ls - lw * ws) / flat : 0));
  const on = add(p.a, line, along);
  const distance = Math.max(0, dot(from(origin, on), way));
  return { distance, off: length(from(add(origin, way, distance), on)) };
}

/** How far along a ray a body is hit, and what the hit is worth; null: it passes. */
export function meets(origin: Vec3, way: Vec3, body: Body): { readonly distance: number; readonly worth: number } | null {
  let best: { distance: number; worth: number } | null = null;
  for (const p of body) {
    const { distance, off } = nearest(origin, way, p);
    if (distance > 0 && off <= p.round && (best === null || distance < best.distance)) best = { distance, worth: p.worth };
  }
  return best;
}

/** How near a ray that ends after `until` metres passes a body (metres from its surface; 0: it meets it). */
export const passes = (origin: Vec3, way: Vec3, body: Body, until: number): number => Math.max(0, Math.min(...body.map((p) => {
  const { distance, off } = nearest(origin, way, p);
  return distance > until ? Infinity : off - p.round;
})));

/** How far a point is from a line that goes `far` metres along `way`. */
export function beside(origin: Vec3, way: Vec3, far: number, point: Vec3): number {
  const at = from(origin, point);
  return length(add(at, way, -Math.max(0, Math.min(far, dot(at, way)))));
}
