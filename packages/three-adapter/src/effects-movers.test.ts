/** Which of everything that moves about a scene the particles of a play keep away from. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { EFFECT_MOVERS, type EffectMover } from '@thirdlight/effects';

import { moversNear } from './effects-movers';

const BOX = new THREE.Box3(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 20, 10));
const EYE = [0, 0, 30];
const at = (x: number, z = 0): EffectMover => ({ position: [x, 1, z], radius: 0.5 });

describe('the movers a play reads', () => {
  it('are all of them while they are few', () => {
    const all = [at(500), at(0), at(-90)];
    expect(moversNear(all, BOX, EYE)).toBe(all);
  });

  it('are those nearest its bounds past that, whatever order they come in, a crowd elsewhere pushing none out', () => {
    const crowd = Array.from({ length: 300 }, (_, i) => at(100 + i));
    const near = [at(12), at(-11), at(3)];
    const picked = moversNear([...crowd.slice(0, 150), ...near, ...crowd.slice(150)], BOX, EYE);
    expect(picked).toHaveLength(EFFECT_MOVERS);
    expect(picked.slice(0, 3)).toEqual([at(3), at(-11), at(12)]);
    expect(picked.slice(3)).toEqual(crowd.slice(0, EFFECT_MOVERS - 3));
  });

  it('and of a crowd within its bounds, those nearest the view', () => {
    const inside = Array.from({ length: 20 }, (_, i) => at(0, i - 10));
    const picked = moversNear(inside, BOX, EYE);
    expect(picked).toHaveLength(EFFECT_MOVERS);
    expect(picked[0]).toBe(inside[19]);
    expect(picked).not.toContain(inside[0]);
    // Seen from both ends: those in the middle care for nobody's sight.
    const both = moversNear(inside, BOX, [...EYE, 0, 0, -30]);
    expect(both).toContain(inside[0]);
    expect(both).toContain(inside[19]);
    expect(both).not.toContain(inside[10]);
  });
});
