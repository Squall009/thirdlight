/**
 * What the particles of a play keep away from (the Flee characters block): of
 * everything that moves about the scene, the few nearest the play. Each
 * particle asks every one of them, so a play reads at most `EFFECT_MOVERS`.
 */
import type * as THREE from 'three';

import { EFFECT_MOVERS, type EffectMover } from '@thirdlight/effects';

/**
 * The movers a play reads: all of them, or past `EFFECT_MOVERS` those nearest
 * its bounds (`box`, in the world) and, of the ones inside, those nearest the
 * view (`eye`), where a particle that did not care would be seen.
 */
export function moversNear(all: readonly EffectMover[], box: THREE.Box3, eye: THREE.Vector3): readonly EffectMover[] {
  if (all.length <= EFFECT_MOVERS) return all;
  const near: { mover: EffectMover; toBox: number; toEye: number }[] = [];
  const p = eye.clone();
  for (const mover of all) {
    p.set(mover.position[0], mover.position[1], mover.position[2]);
    const m = { mover, toBox: box.distanceToPoint(p), toEye: eye.distanceTo(p) };
    let i = near.length;
    while (i > 0 && (m.toBox < near[i - 1]!.toBox || (m.toBox === near[i - 1]!.toBox && m.toEye < near[i - 1]!.toEye))) i -= 1;
    if (i === EFFECT_MOVERS) continue;
    near.splice(i, 0, m);
    if (near.length > EFFECT_MOVERS) near.pop();
  }
  return near.map((n) => n.mover);
}
