/**
 * Where a shot goes: where the pointer is, where the view looks while the
 * cursor is hidden, and ahead with a gamepad, where a shot that goes nearly
 * at somebody goes at them.
 */
import { add, dot, feetOf, first, from, length, unit, walled, type Vec3 } from '@lib/guards';

import { friend, type Gun } from './gun';

/** Where a shot starts, the way it goes, and whether the player looks out of the eyes of their character. */
export interface Aim { readonly from: Vec3; readonly way: Vec3; readonly eyes: boolean }

/** How high a gun at the shoulder is, as a share of how tall somebody is, and somebody's chest over their feet (metres). */
const SHOULDER = 0.76;
const CHEST = 1.15;
/** Whoever points nearer to their character than this means ahead (metres). */
const AT_ONESELF = 0.8;
/** How far a gamepad gets help (metres). */
const HELPS = 45;

/** Whether the player looks out of the eyes of their character. */
function inside({ player: { camera }, who }: Gun): boolean {
  const live = camera.live();
  const view = live === null ? null : camera.get(live);
  return view?.rig === 'firstPerson' && view.target === who;
}
/** Whether a shot goes where the middle of the view is: no pointer to be seen says so. */
export const centred = (gun: Gun): boolean => inside(gun) || (!gun.player.input.usingGamepad() && gun.player.input.pointer()?.locked === true);

export function aims(gun: Gun): Aim {
  const { ctx, p, player: { camera, input }, who } = gun;
  if (inside(gun)) {
    const { origin, direction } = camera.screenToRay(0.5, 0.5);
    return { from: origin, way: direction, eyes: true };
  }
  const me = ctx.physics.characterState(who)!;
  const up: Vec3 = [0, me.height * SHOULDER, 0];
  const at = add(feetOf(ctx, who)!, up);
  const pointer = input.usingGamepad() ? null : input.pointer();
  if (pointer !== null && (pointer.locked || pointer.over)) {
    const { origin, direction } = camera.screenToRay(pointer.x, pointer.y);
    // What stands between the camera and the player does not count.
    const start = add(origin, direction, Math.max(0, dot(from(origin, at), direction)));
    const met = first(ctx, start, direction, p.range, who);
    const spot = met?.point ?? add(start, direction, p.range);
    // The ground is meant at the height of the gun: whoever points at somebody's feet means them.
    const line = from(at, met !== null && met.who === null && met.normal[1] > 0.7 ? add(spot, up) : spot);
    if (Math.hypot(line[0], line[2]) > AT_ONESELF) return { from: at, way: unit(line), eyes: false };
  }
  const facing = (me.facing * Math.PI) / 180;
  return { from: at, way: helped(gun, at, [Math.sin(facing), 0, Math.cos(facing)]), eyes: false };
}

/** The way to somebody who is nearly ahead, or ahead. */
function helped({ ctx, p, who }: Gun, at: Vec3, ahead: Vec3): Vec3 {
  let best: { readonly way: Vec3; readonly cost: number } | null = null;
  for (const id of ctx.world.withComponent('health')) {
    const feet = id === who || (ctx.health.get(id)?.current ?? 0) <= 0 || friend(ctx, id) ? null : feetOf(ctx, id);
    if (feet === null) continue;
    const chest = add(feet, [0, CHEST, 0]);
    const line = from(at, chest);
    const flat = unit([line[0], 0, line[2]]);
    const off = (Math.acos(Math.max(-1, Math.min(1, dot(flat, ahead)))) * 180) / Math.PI;
    const cost = off + length(line) * 0.3;
    if (off > p.helps || length(line) > HELPS || (best !== null && cost > best.cost) || walled(ctx, at, chest)) continue;
    best = { way: unit(line), cost };
  }
  return best?.way ?? ahead;
}
