/** What a map of the key light takes of the casters (cached-shadow-casters.ts). */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { MapCasters } from './cached-shadow-casters';
import { castByPass } from './pass-casters';
import type { ViewFootprint } from './shadow-view-footprint';
import { markStatic } from './static-merge';

const box = (): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());

describe('the casters three looks at for the dynamic map', () => {
  /** A dynamic map read everywhere, over a static one that holds `held`; `asked` counts how often it was asked where something is. */
  function dynamic(held: ReadonlySet<THREE.Object3D>, standing: boolean) {
    const casters = new MapCasters(false);
    const asked = { times: 0 };
    casters.views = [{ meetsSphere: () => ((asked.times += 1), true) } as unknown as ViewFootprint];
    casters.held = (o) => held.has(o);
    if (standing) casters.stands = (o) => held.has(o);
    return { casters, asked };
  }

  it('are without those that may move and are in the static map for now, which are not asked where they are', () => {
    const [stands, moves] = [box(), box()];
    const { casters, asked } = dynamic(new Set([stands]), true);
    expect([stands, moves].map((o) => casters.walked(o))).toEqual([false, true]);
    expect(asked.times).toBe(1);
    // As it is judged when three comes to draw it.
    expect([stands, moves].map((o) => casters.of(o, false, null))).toEqual(['nothing', null]);
  });

  it('are none of those the static map holds whole', () => {
    const [stands, moves, still, lacks] = [box(), box(), box(), box()];
    for (const o of [still, lacks]) markStatic(o, 'level');
    const source = new THREE.BoxGeometry();
    const batch = (...members: THREE.Mesh[]): THREE.Mesh => {
      const copies = createAttributeInstancedMesh(source, new THREE.MeshStandardMaterial(), members.length);
      copies.count = members.length;
      copies.markChanged();
      castByPass(copies, source, (i) => members[i]);
      return copies.mesh;
    };
    const [whole, part] = [batch(stands), batch(stands, moves)];
    const all = [stands, moves, still, lacks, whole, part];
    const { casters } = dynamic(new Set([stands, still]), true);
    casters.reach = () => true;
    // (Whether it holds a batch is asked of what it says of itself.)
    expect(all.map(casters.holdsWhole)).toEqual([true, false, true, false, false, false]);
    casters.holding = { losses: 1, gains: 2 };
    expect(all.map(casters.holdsWhole)).toEqual([true, false, true, false, true, false]);
    expect(all.map((o) => casters.walked(o))).toEqual([false, true, false, true, false, true]);
    // Nothing is known to stand for now: only what is marked static is in it.
    casters.stands = null;
    expect(all.map(casters.holdsWhole)).toEqual([false, false, true, false, false, false]);
    casters.held = null;
    expect(all.some(casters.holdsWhole)).toBe(false);
  });

  it('are none of the static members of a batch that is not static, once the static map has taken them', () => {
    const [fixed, moves] = [box(), box()];
    markStatic(fixed, 'level');
    const source = new THREE.BoxGeometry();
    const copies = createAttributeInstancedMesh(source, new THREE.MeshStandardMaterial(), 2);
    copies.count = 2;
    copies.markChanged();
    const cast = castByPass(copies, source, (i) => [fixed, moves][i]);
    // (Who follows what moves knows nothing of a static one.)
    const nobody = (): boolean => false;
    const still = new MapCasters(true);
    still.stands = nobody;
    const takes = still.of(copies.mesh, false, cast) as (o: THREE.Object3D, i: number) => boolean;
    expect([takes(fixed, 0), takes(moves, 1)]).toEqual([true, false]);
    expect(still.standing).toEqual([fixed]);
    const held = new Set<THREE.Object3D>();
    const { casters } = dynamic(held, true);
    casters.stands = nobody;
    casters.reach = () => true;
    const moving = casters.of(copies.mesh, false, cast) as (o: THREE.Object3D, i: number) => boolean;
    expect([moving(fixed, 0), moving(moves, 1)]).toEqual([true, true]);
    expect(casters.lacking).toEqual([fixed]);
    held.add(fixed);
    expect([moving(fixed, 0), moving(moves, 1)]).toEqual([false, true]);
  });

  it('are all that may move where the static map holds none of those', () => {
    const moves = box();
    const { casters } = dynamic(new Set([moves]), false);
    expect(casters.walked(moves)).toBe(true);
    expect(casters.of(moves, false, null)).toBe(null);
  });
});
