/** What stands for now in a kept map, against a plain map of the same: what is in it, where each was, and that the looks miss none. Counts, never time. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { StandingList } from './standing-list';

describe('the list of what stands for now', () => {
  it('has what was put into it and not taken, where and in what it was put last, whatever went before it; and a round of looks sees all of it', () => {
    let s = 7;
    const below = (n: number): number => Math.floor((((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32) * n);
    const things = Array.from({ length: 900 }, () => new THREE.Object3D());
    const list = new StandingList();
    const model = new Map<THREE.Object3D, { material: number; look: number; x: number; r: number }>();
    const at = new THREE.Sphere();
    /** Those there since the round of looks began, and not seen in it yet. */
    let unseen = new Set<THREE.Object3D>();
    let rounds = 0;
    let most = 0;
    const found = { asked: 0, ruledOut: 0, went: 0 };
    const check = (): void => {
      const all = new Map<THREE.Object3D, number>();
      list.forEach((o, sphere) => void all.set(o, sphere.center.x));
      expect(all).toEqual(new Map([...model].map(([o, m]) => [o, m.x])));
    };
    for (let step = 0; step < 4000; step += 1) {
      const o = things[below(things.length)]!;
      const what = below(10);
      if (what < 6) {
        const [material, look, x, r] = [below(50), below(5), below(100), 1 + below(3)];
        const known = below(20) !== 0;
        expect(list.put(o, material, look, known ? at.set(new THREE.Vector3(x, 0, 0), r) : null)).toBe(model.has(o));
        model.set(o, known ? { material, look, x, r } : { material, look, x: 0, r: Number.POSITIVE_INFINITY });
      } else if (what < 8) {
        list.take(o);
        model.delete(o);
        unseen.delete(o);
      } else if (what === 8 && step % 25 === 0) {
        const from = below(100);
        const odd = new Set([...model.keys()].filter(() => below(2) === 1));
        const asked = new Set<THREE.Object3D>();
        const went: THREE.Object3D[] = [];
        list.takeThose((x) => (asked.add(x), odd.has(x)), (sphere) => sphere.center.x + sphere.radius > from, (x) => void went.push(x));
        const near = [...model].filter(([, m]) => m.x + m.r > from).map(([x]) => x);
        expect(asked).toEqual(new Set(near));
        expect(new Set(went)).toEqual(new Set(near.filter((x) => odd.has(x))));
        found.asked += near.length;
        found.ruledOut += model.size - near.length;
        found.went += went.length;
        for (const x of went) {
          model.delete(x);
          unseen.delete(x);
        }
      } else {
        let seen = 0;
        list.lookAt(40, (x, material, look) => {
          seen += 1;
          expect([material, look]).toEqual([model.get(x)!.material, model.get(x)!.look]);
          unseen.delete(x);
        });
        // (Fewer than it was asked for: it came to the last one.)
        if (seen < 40) {
          expect(unseen.size).toBe(0);
          unseen = new Set(model.keys());
          rounds += 1;
        }
      }
      if (step % 100 === 0) check();
      most = Math.max(most, model.size);
      expect([list.size, list.has(o)]).toEqual([model.size, model.has(o)]);
      const m = model.get(o);
      const sphere = list.sphereOf(o);
      expect(sphere === null ? undefined : [sphere.center.x, sphere.radius]).toEqual(m === undefined ? undefined : [m.x, m.r]);
    }
    check();
    list.clear();
    list.forEach(() => expect.unreachable());
    expect([list.size, list.has(things[0]!), list.sphereOf(things[0]!)]).toEqual([0, false, null]);
    expect(rounds).toBeGreaterThan(10);
    expect(most).toBeGreaterThan(400);
    for (const n of Object.values(found)) expect(n).toBeGreaterThan(300);
  });
});
