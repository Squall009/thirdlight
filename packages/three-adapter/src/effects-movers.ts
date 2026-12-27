/**
 * What the particles of a play keep away from (the Flee characters block): of
 * everything that moves about the scene, the few nearest the play. Each
 * particle asks every one of them, so a play reads at most `EFFECT_MOVERS`.
 */
import type * as THREE from 'three';

import { EFFECT_MOVERS, type EffectMover } from '@thirdlight/effects';

import { boxDistance, type EyePlaces } from './eye-places';

/**
 * The movers a play reads: all of them, or past `EFFECT_MOVERS` those nearest
 * its bounds (`box`, in the world) and, of the ones inside, those nearest a
 * view (`eyes`), where a particle that did not care would be seen.
 */
export function moversNear(all: readonly EffectMover[], box: THREE.Box3, eyes: EyePlaces): readonly EffectMover[] {
  if (all.length <= EFFECT_MOVERS) return all;
  const near: { mover: EffectMover; toBox: number; toEye: number }[] = [];
  const [min, max] = [box.min.toArray(), box.max.toArray()];
  for (const mover of all) {
    const at = mover.position;
    const m = { mover, toBox: boxDistance(min, max, at), toEye: boxDistance(at, at, eyes) };
    let i = near.length;
    while (i > 0 && (m.toBox < near[i - 1]!.toBox || (m.toBox === near[i - 1]!.toBox && m.toEye < near[i - 1]!.toEye))) i -= 1;
    if (i === EFFECT_MOVERS) continue;
    near.splice(i, 0, m);
    if (near.length > EFFECT_MOVERS) near.pop();
  }
  return near.map((n) => n.mover);
}
