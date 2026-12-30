/** What stands in a kept shadow view, thing by thing: what is new since it was drawn, and where something stands no more or is otherwise. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { PassDrawList } from './pass-draw-list';
import { ViewPatch } from './shadow-patch';
import { CameToStand, StoodInView } from './stood-in-view';

const SIZE = 256;
const REACH = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 20);

/** Looks along -z from the middle, 90° wide. */
function view(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(90, 1, 0.5, 20);
  c.updateMatrixWorld(true);
  return c;
}

const box = (x: number, z: number): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  m.position.set(x, 0, z);
  m.updateMatrixWorld(true);
  return m;
};

/** One that stands: its thing, the number it goes by, its mesh and what it is handed on in. */
type Standing = [thing: THREE.Object3D, as: number, o: THREE.Object3D, draw: THREE.Object3D];

/** A view drawn with `before`, looked at again with `after`: what came, whether the view sees it, and the texels of what changed (null: none). */
function between(before: readonly Standing[], after: readonly Standing[]) {
  const list = (all: readonly Standing[]): PassDrawList => ({ eachUnmarked: (_: THREE.Sphere, see: (...of: Standing) => void) => all.forEach((s) => see(...s)) }) as unknown as PassDrawList;
  const stood = new StoodInView();
  const look = (all: readonly Standing[]) => {
    const came = new CameToStand();
    const changed = new ViewPatch();
    stood.compare(list(all), REACH, view(), came, changed);
    const rect = { x: 0, y: 0, width: 0, height: 0 };
    return { things: [...came.things], draws: came.draws, seen: came.seen, rect: changed.texels(SIZE, rect) ? rect : null };
  };
  stood.take(list(before), REACH);
  const first = look(after);
  // It is drawn so from then on.
  expect(look(after)).toEqual({ things: [], draws: [], seen: false, rect: null });
  return first;
}

describe('what stands in a kept shadow view', () => {
  const [ahead, left, behind] = [box(0, -8), box(-6, -8), box(0, 8)];

  it('is only what is new, where nothing else changed', () => {
    const one: Standing = [ahead, 1, ahead, ahead];
    expect(between([one], [one])).toEqual({ things: [], draws: [], seen: false, rect: null });
    expect(between([one], [one, [left, 2, left, left]])).toEqual({ things: [left], draws: [left], seen: true, rect: null });
    // Beside the view: it is known from now on, and nothing is drawn.
    expect(between([one], [one, [behind, 3, behind, behind]])).toMatchObject({ things: [behind], seen: false, rect: null });
  });

  it('has the place of one that is gone drawn again, and of one that moved and stands again both places', () => {
    const one: Standing = [ahead, 1, ahead, ahead];
    const gone = between([one, [left, 2, left, left]], [one]);
    expect(gone.things).toEqual([]);
    // The middle of the picture is where the other stands.
    expect(gone.rect!.x + gone.rect!.width).toBeLessThan(SIZE / 2);
    expect(between([one, [behind, 2, behind, behind]], [one]).rect).toBeNull();

    const moved = box(-6, -8);
    const list: Standing = [moved, 1, moved, moved];
    const stood = new StoodInView();
    const listing = (as: number): PassDrawList => ({ eachUnmarked: (_: THREE.Sphere, see: (...of: Standing) => void) => see(list[0], as, list[2], list[3]) }) as unknown as PassDrawList;
    stood.take(listing(1), REACH);
    moved.position.set(6, 0, -8);
    moved.updateMatrixWorld(true);
    const came = new CameToStand();
    const changed = new ViewPatch();
    stood.compare(listing(2), REACH, view(), came, changed);
    const rect = { x: 0, y: 0, width: 0, height: 0 };
    expect(changed.texels(SIZE, rect)).toBe(true);
    expect(rect.x + rect.width).toBeLessThan(SIZE / 2);
    expect(came).toMatchObject({ draws: [moved], seen: true });
  });

  it('takes the meshes of one thing together, and the members of a batch by their batch', () => {
    const lod = new THREE.LOD();
    const [trunk, leaves] = [box(-6, -8), box(6, -8)];
    const batch = box(0, 0);
    const two = between([], [[lod, 1, trunk, trunk], [lod, 1, leaves, leaves], [ahead, 2, ahead, batch], [left, 3, left, batch]]);
    expect(two).toMatchObject({ things: [lod, ahead, left], draws: [trunk, leaves, batch], seen: true });
    // It leaves with all of its meshes: from one to the other.
    const gone = between([[lod, 1, trunk, trunk], [lod, 1, leaves, leaves]], []).rect!;
    expect(gone.x).toBeLessThan(SIZE / 4);
    expect(gone.x + gone.width).toBeGreaterThan((SIZE * 3) / 4);
  });

  it('has all of it drawn again for one nobody knows the place of', () => {
    const anywhere = box(0, -8);
    anywhere.frustumCulled = false;
    expect(between([], [[anywhere, 1, anywhere, anywhere]])).toMatchObject({ seen: true, rect: null });
    expect(between([[anywhere, 1, anywhere, anywhere]], []).rect).toEqual({ x: 0, y: 0, width: SIZE, height: SIZE });
  });
});
