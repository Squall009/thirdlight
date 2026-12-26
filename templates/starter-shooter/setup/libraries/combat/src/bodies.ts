/**
 * Bodies that a bullet or a blow can meet: the player's, from how it stands
 * and where its eyes are, and a guard's, from the bones of its model. A body
 * is a few rounded parts, so what is seen of somebody is what can be hit.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, between, dot, from, length, mix, turned, unit, type Vec3 } from './vectors';

/** A part of a body: all within `round` metres of the line from `a` to `b`. A hit there counts `worth` times. */
export interface Part { readonly a: Vec3; readonly b: Vec3; readonly round: number; readonly worth: number }
/** The first part is the head. */
export type Body = readonly Part[];

/** The player: the object with the tag. */
export const playerOf = (ctx: BehaviorContext): string | undefined => ctx.tags.query(ctx.tags.mask('player'))[0];
export const guardsOf = (ctx: BehaviorContext): readonly string[] => ctx.tags.query(ctx.tags.mask('guard'));

// ---- the player ---------------------------------------------------------------------------------

/** How tall the player stands, as its controller has it. */
const STANDING = 1.8;
/** Under the eyes, where the neck ends. */
const NECK = 0.24;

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
  const head: Part = { a: eyes, b: eyes, round: 0.14, worth: 1.5 };
  if (me.stance === 'prone') {
    const flat = unit([eye.direction[0], 0, eye.direction[2]]);
    const hips = add([eyes[0], floor + 0.18, eyes[2]], flat, -0.75);
    return [head, { a: add(eyes, flat, -0.2), b: hips, round: 0.18, worth: 1 }, { a: hips, b: add(hips, flat, -0.85), round: 0.13, worth: 1 }];
  }
  const hips: Vec3 = [x, floor + me.height * 0.5, z];
  const neck: Vec3 = [mix(eyes[0], x, 0.25), eyes[1] - NECK, mix(eyes[2], z, 0.25)];
  return [head, { a: neck, b: hips, round: 0.2, worth: 1 }, { a: hips, b: [x, floor + 0.15, z], round: 0.14, worth: 1 }];
}

// ---- a guard ------------------------------------------------------------------------------------

/** The limbs, joint by joint, and how thick they are. */
const LIMBS: readonly (readonly [joints: readonly string[], round: number])[] = ['L', 'R'].flatMap((side): (readonly [string[], number])[] => [
  [[`upperleg_${side}`, `lowerleg_${side}`, `foot_${side}`], 0.09],
  [[`upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`], 0.065],
]);

/** Where a guard's body is: as its model stands, so one behind cover shows what is seen of it. */
export function figureOf(ctx: BehaviorContext, guard: string): Body | null {
  const bone = (name: string): { readonly at: Vec3; readonly up: Vec3 } | null => {
    const pose = ctx.sockets.nodePose(guard, name);
    return pose === null ? null : { at: pose.position, up: turned(pose.rotation, [0, 1, 0]) };
  };
  const [head, chest, hips] = [bone('head'), bone('chest'), bone('hips')];
  if (head === null || chest === null || hips === null) return null;
  const face = add(head.at, head.up, 0.1);
  const parts: Part[] = [{ a: face, b: face, round: 0.14, worth: 2.2 }, { a: add(chest.at, chest.up, 0.1), b: hips.at, round: 0.18, worth: 1 }];
  for (const [joints, round] of LIMBS) {
    const at = joints.map((name) => bone(name)?.at);
    for (let i = 1; i < at.length; i += 1) if (at[i - 1] !== undefined && at[i] !== undefined) parts.push({ a: at[i - 1], b: at[i], round, worth: 0.7 });
  }
  return parts;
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

/** How much of the player's body can be seen from `eye` (0 nothing, 1 all of it), and the best place to aim at. `past`: what does not stand in the way. */
export function look(ctx: BehaviorContext, eye: Vec3, body: Body, past: readonly string[] = []): { readonly share: number; readonly at: Vec3 } {
  const [head, torso, legs] = body;
  const points = [between(torso.a, torso.b, 0.3), torso.b, head.a, torso.a, between(legs.a, legs.b, 0.7)];
  const open = points.filter((p) => {
    const line = from(eye, p);
    const far = length(line);
    return far < 0.1 || ctx.physics.raycast(eye, unit(line), far - 0.05, { exclude: past }) === null;
  });
  return { share: open.length / points.length, at: open[0] ?? head.a };
}
