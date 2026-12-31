import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { meetsAny, SphereList, type Listed, type WorldBox } from './sphere-list';
import { SphereSide, ViewCuller, type CullView } from './view-cull';

/** A repeatable source of numbers in [0, 1). */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Thing extends Listed {
  readonly name: number;
}

/** A list many things came into, moved in and left, and the things in it. */
function filled(seed: number): { readonly list: SphereList<Thing>; readonly things: ReadonlySet<Thing> } {
  const r = rng(seed);
  const list = new SphereList<Thing>();
  const things = new Set<Thing>();
  const place = (t: Thing): void => {
    t.sphere.center.set((r() - 0.5) * 200, (r() - 0.5) * 20, (r() - 0.5) * 200);
    t.sphere.radius = 0.2 + r() * 12;
    list.put(t);
  };
  for (let name = 0; name < 700; name += 1) {
    const t: Thing = { name, sphere: new THREE.Sphere(), listedAt: -1 };
    things.add(t);
    place(t);
    const other = [...things][Math.floor(r() * things.size)]!;
    if (r() < 0.3) place(other);
    else if (r() < 0.4) {
      list.drop(other);
      things.delete(other);
    }
  }
  return { list, things };
}

const names = (things: Iterable<Thing>): number[] => [...things].map((t) => t.name).sort((a, b) => a - b);

describe('spheres side by side', () => {
  it('hold what is in the list, each at its own place', () => {
    const { list, things } = filled(7);
    expect(things.size).toBeGreaterThan(300);
    expect(names(list.all)).toEqual(names(things));
    expect(list.all.every((t, i) => t.listedAt === i)).toBe(true);
    for (const t of [...things]) list.drop(t);
    expect(list.all).toEqual([]);
  });

  it('are in view where the view says so of each, whatever band is kept round it, and in each picture of a split screen', () => {
    const { list, things } = filled(11);
    const left = new THREE.PerspectiveCamera(60, 2, 0.1, 90), right = new THREE.PerspectiveCamera(40, 1, 0.1, 60);
    right.position.set(30, 2, -10);
    right.rotation.y = 2;
    for (const c of [left, right]) c.updateMatrixWorld(true);
    const culler = new ViewCuller();
    culler.update([left, right]);
    const guard = culler.view.guard!;
    // (Within the band: what it holds is grown, and is not what the view itself sees.)
    left.position.x += 0.5;
    left.updateMatrixWorld(true);
    culler.update([left, right]);
    const seenIn = (view: CullView, i: number): Map<Thing, number> => {
      const seen = new Map<Thing, number>();
      list.inView(view, i, (t, away) => seen.set(t, away));
      return seen;
    };
    const counts: number[] = [];
    for (const view of [culler.view, guard]) {
      for (const i of [0, 1]) {
        const seen = seenIn(view, i);
        counts.push(seen.size);
        expect(names(seen.keys())).toEqual(names([...things].filter(({ sphere: { center: c, radius } }) => view.sideOf(i, c.x, c.y, c.z, radius) !== SphereSide.Outside)));
        const eye = new THREE.Vector3(...view.eyes.subarray(i * 3, i * 3 + 3));
        for (const [t, away] of seen) expect(away).toBeCloseTo(t.sphere.center.distanceTo(eye) - t.sphere.radius, 6);
      }
    }
    expect(counts[2]).toBeGreaterThan(counts[0]!);
    expect(counts.every((n) => n > 5 && n < things.size - 50)).toBe(true);
  });

  it('lie near a box where the box round each meets it', () => {
    const { list, things } = filled(13);
    const boxes: WorldBox[] = [
      { min: [-40, -3, -40], max: [-20, 3, 10] },
      { min: [50, -1, 50], max: [51, 1, 51] },
    ];
    const near = new Set<Thing>();
    list.near(boxes, (t) => near.add(t));
    expect(names(near)).toEqual(names([...things].filter(({ sphere: { center: c, radius } }) => meetsAny(c.x, c.y, c.z, radius, boxes))));
    expect(near.size).toBeGreaterThan(5);
    expect(near.size).toBeLessThan(things.size / 2);
  });
});
