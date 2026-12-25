/**
 * What the lamps are told of movers: a figure that stands and breathes is there but has not moved, one that steps or
 * turns has, a slow move counts once it adds up to something a shadow can show, and what comes, goes or casts from now
 * on counts once.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { SceneMovers } from './scene-movers';
import { MOVING_CASTER_KEY, STATIC_CASTER_KEY } from './shadow-casters';

/** The lamps asked about: one at the origin reaching 10 m. */
const LAMP = [0, 0, 0, 10];

function box(x: number, casts = true): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  m.castShadow = casts;
  // As the render graph keeps what it places: nothing composes its matrices but the graph.
  m.matrixAutoUpdate = false;
  m.matrixWorldAutoUpdate = false;
  at(m, x);
  return m;
}

function at(o: THREE.Object3D, x: number): void {
  o.matrixWorld.makeTranslation(x, 0, 0);
}

/** A figure 2 m tall with a spine and an arm, modelled in units of `scale` metres, posed by its joints' world matrices. */
function figure(x: number, scale = 1) {
  const skin = new THREE.SkinnedMesh(new THREE.CapsuleGeometry(0.4, 1.2), new THREE.MeshBasicMaterial());
  const bones = [new THREE.Bone(), new THREE.Bone()];
  skin.castShadow = true;
  skin.matrixAutoUpdate = false;
  skin.matrixWorldAutoUpdate = false;
  skin.userData[MOVING_CASTER_KEY] = true;
  // Its bounds as the engine sets them: those of its clips, a sphere of 1 m.
  skin.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1 / scale);
  const e = new THREE.Euler();
  const q = new THREE.Quaternion();
  const pose = (px: number, lift = 0, turn = 0): void => {
    skin.matrixWorld.compose(new THREE.Vector3(px, 0, 0), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale));
    bones[0]!.matrixWorld.copy(skin.matrixWorld);
    bones[1]!.matrixWorld.compose(new THREE.Vector3(px + 0.3, lift, 0), q.setFromEuler(e.set(0, 0, turn)), new THREE.Vector3(scale, scale, scale));
  };
  pose(x);
  skin.skeleton = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4()));
  return { skin, pose };
}

/** The spheres of a frame as [moved, still] (x of each), after the frame's update. */
function frame(m: SceneMovers, lamps: readonly number[] = LAMP): [number[], number[]] {
  m.update();
  const { moved, still } = m.movers(lamps);
  const xs = (s: ArrayLike<number>): number[] => Array.from({ length: s.length / 4 }, (_, i) => Math.round(s[i * 4]! * 1000) / 1000);
  return [xs(moved), xs(still)];
}

describe('what moves near the lamps', () => {
  it('a figure that stands is there and has not moved, though it is posed every frame; one that steps, lifts or turns a joint has', () => {
    for (const scale of [1, 0.01, 3]) {
      const m = new SceneMovers();
      const { skin, pose } = figure(2, scale);
      m.listed(skin);
      // It comes into the scene.
      expect(frame(m)[0].length, `scale ${scale}`).toBeGreaterThan(0);
      expect(frame(m)).toEqual([[], [2]]);
      const next = (): [number[], number[]] => {
        // The graph says so each frame it poses it.
        m.moved(skin);
        return frame(m);
      };
      expect(next()).toEqual([[], [2]]);
      pose(2, 0.006);
      expect(next()).toEqual([[2], []]);
      expect(next()).toEqual([[], [2]]);
      // Its arm turns: 5 mm at a quarter of its radius.
      pose(2, 0.006, 0.01);
      expect(next()).toEqual([[], [2]]);
      pose(2, 0.006, 0.03);
      expect(next()).toEqual([[2], []]);
      pose(2.5, 0.006, 0.03);
      expect(next()).toEqual([[2.5], []]);
    }
  });

  it('a slow move counts each time it has added up to 5 mm, not every frame and not never', () => {
    const m = new SceneMovers();
    const { skin, pose } = figure(2);
    m.listed(skin);
    frame(m);
    let counted = 0;
    for (let f = 1; f <= 100; f += 1) {
      pose(2 + f * 0.001);
      counted += frame(m)[0].length;
    }
    expect(counted).toBeGreaterThanOrEqual(15);
    expect(counted).toBeLessThanOrEqual(20);
  });

  it('looks only at figures near the lamps, each once a frame, and once for the meshes that share a skeleton', () => {
    const m = new SceneMovers();
    const near = figure(2);
    const far = figure(50);
    const coat = new THREE.SkinnedMesh(near.skin.geometry, near.skin.material);
    coat.castShadow = true;
    coat.boundingSphere = near.skin.boundingSphere;
    coat.matrixAutoUpdate = false;
    coat.matrixWorldAutoUpdate = false;
    coat.matrixWorld = near.skin.matrixWorld;
    coat.skeleton = near.skin.skeleton;
    for (const s of [near.skin, coat, far.skin]) m.listed(s);
    frame(m);
    frame(m);
    near.pose(2.2);
    far.pose(50.2);
    expect(frame(m)).toEqual([[2.2, 2.2], []]);
    // Asked again in the frame, for other lamps too: the ones looked at stand as found, the far one is looked at now.
    const again = m.movers([...LAMP, 50, 0, 0, 10]);
    expect(again.moved.length / 4).toBe(3);
    expect(frame(m)).toEqual([[], [2.2, 2.2]]);
    expect(frame(m, [])).toEqual([[], []]);
  });

  it('a part of an animated hierarchy has moved when it did, however far its hinge is; one the graph places has when the graph says so', () => {
    const m = new SceneMovers();
    const door = box(3);
    door.userData[MOVING_CASTER_KEY] = true;
    // Its far edge is 2 m from the hinge it turns on.
    door.geometry.translate(1.5, 0, 0);
    const crate = box(-3);
    for (const o of [door, crate]) m.listed(o);
    frame(m);
    const xs = (): number[] => {
      m.moved(door);
      return frame(m)[0];
    };
    expect(xs()).toEqual([]);
    door.matrixWorld.makeRotationY(0.001).setPosition(3, 0, 0);
    expect(xs()).toEqual([]);
    door.matrixWorld.makeRotationY(0.004).setPosition(3, 0, 0);
    expect(xs().length).toBe(1);
    expect(xs()).toEqual([]);
    at(crate, -2.9);
    m.moved(crate);
    expect(xs()).toEqual([-2.9]);
  });

  it('what comes into the scene, leaves it or casts from now on counts once; what casts nothing never, and a static caster is the static shadows\' to tell', () => {
    const m = new SceneMovers();
    const crate = box(1);
    const ghost = box(2, false);
    const wall = box(3);
    wall.userData[STATIC_CASTER_KEY] = true;
    for (const o of [crate, ghost, wall]) m.listed(o);
    expect(frame(m)).toEqual([[1], []]);
    expect(frame(m)).toEqual([[], []]);
    for (const o of [ghost, wall]) m.moved(o);
    expect(frame(m)).toEqual([[], []]);
    // Its model's shadow flags came after its meshes were listed.
    const root = new THREE.Group();
    root.add(ghost, box(9));
    ghost.castShadow = true;
    m.castsNow(root);
    expect(frame(m)).toEqual([[2], []]);
    m.unlisted(crate);
    m.dropped(crate);
    expect(frame(m)).toEqual([[1], []]);
    m.moved(crate);
    // Copies of an instance set written in place are told as they are.
    m.noteMoved([7, 0, 0, 1]);
    expect(frame(m)).toEqual([[7], []]);
  });
});
