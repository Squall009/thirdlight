import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CullView, SphereSide } from './view-cull';
import { SeenSpheres, ViewSlack } from './view-slack';

/** A repeatable source of numbers in [0, 1). */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Somebody who walks and looks round, now and then aims, and whose view ends nearer or farther as they go. */
function walker(seed: number): { readonly camera: THREE.PerspectiveCamera; step(): void } {
  const r = rng(seed);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 80);
  let yaw = 0, pitch = 0, turn = 0;
  return {
    camera,
    step() {
      if (r() < 0.05) turn = (r() - 0.5) * 0.04;
      yaw += turn;
      pitch = Math.max(-0.6, Math.min(0.6, pitch + (r() - 0.5) * 0.01));
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
      camera.position.x -= Math.sin(yaw) * 0.08;
      camera.position.z -= Math.cos(yaw) * 0.08;
      camera.far += (r() - 0.5) * 0.4;
      if (r() < 0.02) camera.fov = r() < 0.5 ? 60 : 35;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    },
  };
}

const spheres = (count: number, seed: number): number[][] => {
  const r = rng(seed);
  return Array.from({ length: count }, () => [(r() - 0.5) * 160, (r() - 0.5) * 12, (r() - 0.5) * 160, 0.2 + r() * 5]);
};

const inView = (view: CullView, s: readonly number[]): boolean => view.side(s[0]!, s[1]!, s[2]!, s[3]!) !== SphereSide.Outside;

describe('what a view was found to see, while it goes on', () => {
  it('stands exactly as long as it is still what the view sees, for each sphere by itself', () => {
    const { camera, step } = walker(3);
    const view = new CullView();
    const all = spheres(900, 5);
    const seen = new SeenSpheres();
    all.forEach((s) => seen.put(seen.take(), s[0]!, s[1]!, s[2]!, s[3]!));
    let asked = 0, turned = 0;
    for (let frame = 0; frame < 600; frame += 1) {
      step();
      view.set(camera);
      seen.look(view, () => void (turned += 1));
      asked += seen.asked;
      const wrong = all.filter((s, i) => (seen.seen[i] === 1) !== inView(view, s));
      expect(wrong, `frame ${frame}`).toEqual([]);
    }
    // They came and went, and few were asked again on a frame.
    expect(turned).toBeGreaterThan(300);
    expect(asked / 600 / all.length).toBeLessThan(0.12);
  });

  it('stands for a draw until one of its members may come into the view or leave it', () => {
    const { camera, step } = walker(8);
    const view = new CullView();
    const draws = Array.from({ length: 60 }, (_, k) => spheres(8, 20 + k)).map((members) => {
      const round = new THREE.Box3().setFromPoints(members.map((m) => new THREE.Vector3(m[0], m[1], m[2]))).getBoundingSphere(new THREE.Sphere());
      round.radius += 6;
      return { members, round, slack: new ViewSlack(), seen: [] as boolean[] };
    });
    let asked = 0;
    for (let frame = 0; frame < 600; frame += 1) {
      step();
      view.set(camera);
      for (const d of draws) {
        if (!d.slack.holds(view)) {
          asked += 1;
          d.slack.begin(view);
          const { center: c, radius } = d.round;
          const side = d.slack.side(view, c.x, c.y, c.z, radius);
          d.seen = d.members.map((m) => (side === SphereSide.Crossing ? d.slack.sees(view, m[0]!, m[1]!, m[2]!, m[3]!) : side === SphereSide.Inside));
        }
        expect(d.seen, `frame ${frame}`).toEqual(d.members.map((m) => inView(view, m)));
      }
    }
    expect(asked / 600 / draws.length).toBeLessThan(0.5);
  });

  it('does not stand through a cut to another camera, for several cameras, or for a lens without a vanishing point', () => {
    const at = (x: number): THREE.PerspectiveCamera => {
      const c = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
      c.position.x = x;
      c.updateMatrixWorld(true);
      return c;
    };
    const view = new CullView();
    const slack = new ViewSlack();
    const ask = (): boolean => {
      slack.begin(view);
      return slack.sees(view, 0, 0, -20, 1);
    };
    const [a, b] = [at(0), at(0)];
    view.set(a);
    expect(ask()).toBe(true);
    expect(slack.holds(view)).toBe(true);
    view.set(b);
    expect(slack.holds(view)).toBe(false);
    view.set([a, at(500)]);
    expect(ask()).toBe(true);
    expect(slack.holds(view)).toBe(false);
    const flat = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    flat.updateMatrixWorld(true);
    view.set(flat);
    expect(ask()).toBe(true);
    expect(slack.holds(view)).toBe(false);
    view.set(a);
    ask();
    view.clear();
    expect(slack.holds(view)).toBe(false);
  });

  it('asks a sphere that was put elsewhere, and none that was given back', () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.updateMatrixWorld(true);
    const view = new CullView();
    view.set(camera);
    const seen = new SeenSpheres();
    const [a, b] = [seen.take(), seen.take()];
    seen.put(a, 0, 0, -20, 1);
    seen.put(b, 0, 0, 20, 1);
    const turned: number[] = [];
    seen.look(view, (i) => turned.push(i));
    expect(turned).toEqual([a]);
    seen.look(view, (i) => turned.push(i));
    expect(seen.asked).toBe(0);
    seen.put(b, 0, 0, -30, 1);
    seen.look(view, (i) => turned.push(i));
    expect(turned).toEqual([a, b]);
    seen.give(a);
    expect(seen.seen[a]).toBe(0);
    camera.position.x = 1000;
    camera.updateMatrixWorld(true);
    view.set(camera);
    seen.look(view, (i) => turned.push(i));
    expect(turned).toEqual([a, b, b]);
    // Its place is taken by the next.
    expect(seen.take()).toBe(a);
  });

  it('has room for more than it began with', () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.updateMatrixWorld(true);
    const view = new CullView();
    view.set(camera);
    const seen = new SeenSpheres();
    for (let i = 0; i < 300; i += 1) seen.put(seen.take(), 0, 0, i % 2 === 0 ? -10 - i : 10 + i, 1);
    let n = 0;
    seen.look(view, () => void (n += 1));
    expect(n).toBe(150);
    expect([...seen.seen.subarray(0, 300)].filter((v, i) => v !== (i % 2 === 0 ? 1 : 0))).toEqual([]);
  });
});
