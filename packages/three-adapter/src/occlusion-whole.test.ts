import * as THREE from 'three';
import { OCCLUSION_MIN_TRIANGLES } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import type { Occludee } from './occludees';
import type { InstanceOcclusion, WholeRow } from './occlusion-instances';
import { LateCopiesFrame } from './occlusion-late';
import { culledWhole, TestView, viewRangeOf, WholeOcclusion, wholeTestOf } from './occlusion-whole';

/** The part of the instanced copies' culler a draw culled whole uses, on the CPU. */
class FakeHost {
  next = 0;
  released: number[] = [];
  boxes = new Map<number, number[]>();
  rows: WholeRow[] = [];
  secondListed = true;
  readonly args = { name: 'args' };
  readonly lateCopies = new LateCopiesFrame(() => undefined);
  /** One frame of `cameras`, as the table runs it: the views' clock, then the draws listed. */
  frame(wholes: WholeOcclusion, list: readonly Occludee[], cameras: readonly THREE.Camera[], occluder: (o: Occludee) => boolean): void {
    this.rows = [];
    this.lateCopies.next(cameras);
    wholes.update(new Set(list), cameras, occluder)(this as unknown as InstanceOcclusion);
  }
  placeWhole(): number {
    return this.next++;
  }
  releaseWhole(base: number): void {
    this.released.push(base);
  }
  wholeBox(base: number, box: ArrayLike<number>): void {
    this.boxes.set(base, Array.from(box));
  }
  addWhole(w: WholeRow): void {
    w.row = this.rows.length;
    this.rows.push(w);
  }
  secondArgs(row: number): { args: unknown; offset: number } {
    return { args: this.args, offset: (row * 10 + 5) * 4 };
  }
}

/** A sphere-ish mesh of about `triangles` triangles at `z` (in front of a camera at the origin looking down -z). */
function meshAt(z: number, triangles = 2 * OCCLUSION_MIN_TRIANGLES): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9).fill(0).map((_, i) => (i % 3 === 0 ? i / 3 : 0)), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(triangles * 3), 1));
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1, -0.5, -0.25), new THREE.Vector3(1, 0.5, 0.25));
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
  m.position.set(0, 0, z);
  m.updateMatrixWorld();
  return m;
}

const camera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  c.updateMatrixWorld();
  return c;
};

describe('draws culled whole', () => {
  it('are block and architecture chunks, merged cells and models alone', () => {
    expect(['merged', 'blocks', 'architecture', 'single'].every((k) => culledWhole(k as never))).toBe(true);
    expect(['instanced', 'terrain', 'transparent'].some((k) => culledWhole(k as never))).toBe(false);
  });

  it('draw one range: the draw range within the index and the one group, never several groups or a wireframe', () => {
    const m = meshAt(-10, 100);
    const c = camera();
    expect(viewRangeOf(m, c)).toEqual({ count: 300, first: 0 });
    m.geometry.setDrawRange(30, 120);
    expect(viewRangeOf(m, c)).toEqual({ count: 120, first: 30 });
    m.geometry.addGroup(60, 300, 0);
    expect(viewRangeOf(m, c), 'the group cuts the draw range').toEqual({ count: 90, first: 60 });
    m.geometry.addGroup(0, 60, 1);
    expect(viewRangeOf(m, c), 'two groups: not one range').toBeNull();
    const w = meshAt(-10, 100);
    (w.material as THREE.MeshStandardMaterial).wireframe = true;
    expect(viewRangeOf(w, c), 'a wireframe draws its own index').toBeNull();
  });

  it('are listed in the first pass until an answer says hidden, then tested in the second until seen again', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const near = meshAt(-10);
    const behind = meshAt(-30);
    const glassy = meshAt(-20);
    const list: Occludee[] = [
      { object: near, kind: 'single', role: 'surface' },
      { object: behind, kind: 'blocks', role: 'early' },
      { object: glassy, kind: 'single', role: 'none' },
    ];
    const c = camera();
    const frame = (): void => host.frame(wholes, list, [c], (o) => o.role !== 'none');
    frame();
    expect(host.rows.length).toBe(3);
    expect(wholes.count).toBe(3);
    // No answer yet: occluders in the first pass, the rest in the second.
    expect([wholes.second(near), wholes.second(behind), wholes.second(glassy)]).toEqual([false, false, true]);
    expect(host.boxes.get((host.rows[1] as WholeRow).base), 'tested as its world box').toEqual([-1, -0.5, -30.25, 1, 0.5, -29.75]);
    // The read-back: `behind` hidden.
    host.rows[1]!.answer(0, 1);
    frame();
    expect(wholes.second(behind), 'hidden: tested in the second pass').toBe(true);
    expect(wholes.second(near)).toBe(false);
    host.rows[1]!.answer(1, 1);
    frame();
    expect(wholes.second(behind), 'seen again: the first pass draws it').toBe(false);
  });

  it('are drawn first or tested for each picture by its own answers; one that no picture saw is told hidden', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const [one, other] = [camera(), camera()];
    // The other looks the other way: what is behind it is in the first one's view alone.
    other.rotation.y = Math.PI;
    other.updateMatrixWorld();
    const ahead = meshAt(-10);
    const back = meshAt(10);
    const list: Occludee[] = [ahead, back].map((object) => ({ object, kind: 'single', role: 'surface' }));
    const seconds = (cameras: THREE.Camera[]): boolean[][] => {
      host.frame(wholes, list, cameras, () => true);
      return cameras.map((c) => {
        host.lateCopies.enter(c);
        return [wholes.second(ahead), wholes.second(back)];
      });
    };
    expect(seconds([one, other])).toEqual([[false, false], [false, false]]);
    expect(host.rows, 'listed when one of the views has it').toHaveLength(2);
    // Both pictures were tested: the first saw neither, the other the one behind it.
    host.rows[0]!.answer(0, 3);
    host.rows[1]!.answer(2, 3);
    expect(seconds([one, other])).toEqual([[true, true], [true, false]]);
    expect([wholes.answeredHidden(ahead), wholes.answeredHidden(back)]).toEqual([true, false]);
    // A read-back of a frame that tested the first picture alone says nothing of the other.
    host.rows[0]!.answer(1, 1);
    expect(seconds([one, other])).toEqual([[false, true], [true, false]]);
    // The other player leaves, and somebody else's picture takes the place: nothing is known of what they see.
    seconds([one]);
    const third = camera();
    third.rotation.y = Math.PI;
    third.updateMatrixWorld();
    expect(seconds([one, third])).toEqual([[false, true], [false, false]]);
  });

  it('leave out what the frustum, the layers or the triangle count rule out, and give unlisted places back', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const behindCamera = meshAt(20);
    const small = meshAt(-10, OCCLUSION_MIN_TRIANGLES - 1);
    const hidden = meshAt(-10);
    hidden.visible = false;
    const shown = meshAt(-10);
    const list: Occludee[] = [behindCamera, small, hidden, shown].map((object) => ({ object, kind: 'single', role: 'surface' }));
    const c = camera();
    host.frame(wholes, list, [c], () => true);
    expect(host.rows.map((r) => (r as unknown as { mesh: THREE.Mesh }).mesh)).toEqual([shown]);
    // Out of the list for long enough: its place goes back.
    for (let i = 0; i < 130; i += 1) host.frame(wholes, [], [c], () => true);
    expect(host.released).toEqual([0]);
    expect(wholes.second(shown)).toBe(false);
  });

  it('are asked for nothing more while they hold too few triangles, and tested soon after their geometry was written larger where it is', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const small = Array.from({ length: 40 }, () => meshAt(-10, OCCLUSION_MIN_TRIANGLES - 1));
    const list: Occludee[] = small.map((object) => ({ object, kind: 'single', role: 'surface' }));
    let asked = 0;
    for (const m of small) Object.defineProperty(m, 'visible', { get: () => ((asked += 1), true) });
    const c = camera();
    for (let i = 0; i < 40; i += 1) host.frame(wholes, list, [c], () => true);
    expect(asked).toBe(0);
    small[23]!.geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(3 * OCCLUSION_MIN_TRIANGLES), 1));
    let frames = 0;
    while (host.rows.length === 0 && frames < 100) {
      host.frame(wholes, list, [c], () => true);
      frames += 1;
    }
    expect(frames).toBeLessThanOrEqual(32);
    expect(host.rows.map((r) => (r as unknown as { mesh: THREE.Mesh }).mesh)).toEqual([small[23]]);
  });

  it('set the indirect draw only while the second pass draws it, and draw whole when the test did not run', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const m = meshAt(-10);
    const list: Occludee[] = [{ object: m, kind: 'single', role: 'none' }];
    host.frame(wholes, list, [camera()], () => false);
    const g = m.geometry as THREE.BufferGeometry & { indirect: unknown; indirectOffset: number };
    let during: unknown = 'not drawn';
    wholes.drawSecond(m, g, () => {
      during = [g.indirect, g.indirectOffset];
    });
    expect(during).toEqual([host.args, 20]);
    expect(g.indirect, 'cleared after the draw (shadow maps draw it whole)').toBeNull();
    host.secondListed = false;
    wholes.drawSecond(m, g, () => {
      during = g.indirect;
    });
    expect(during, 'no test this frame: drawn whole').toBeNull();
  });

  it('draw first again once all of them are given up', () => {
    const host = new FakeHost();
    const wholes = new WholeOcclusion(host as unknown as InstanceOcclusion);
    const m = meshAt(-10);
    // Empty update returns the shared no-op updater and keeps second() false.
    const u1 = wholes.update(new Set(), [camera()], () => true);
    const u2 = wholes.update(new Set(), [camera()], () => true);
    expect(u1).toBe(u2);
    expect(wholes.second(m)).toBe(false);

    const c = camera();
    const list: Occludee[] = [{ object: m, kind: 'single', role: 'surface' }];
    host.frame(wholes, list, [c], () => true);
    expect(wholes.second(m)).toBe(false);

    host.rows[0]!.answer(0, 1);
    host.frame(wholes, list, [c], () => true);
    expect(wholes.second(m)).toBe(true);

    wholes.clear();
    expect(wholes.second(m)).toBe(false);
  });
});

describe('a draw\'s world box', () => {
  it('follows its place, its geometry and its geometry\'s box', () => {
    const m = meshAt(-10);
    const c = camera();
    const o: Occludee = { object: m, kind: 'single' } as unknown as Occludee;
    const view = new TestView();
    view.set(c);
    const views = [view];
    const corners = new Float64Array(6);
    const box = (): number[] | null => (wholeTestOf(o, c, views, corners) === null ? null : [...corners]);
    expect(box()).toEqual([-1, -0.5, -10.25, 1, 0.5, -9.75]);
    expect(box()).toEqual([-1, -0.5, -10.25, 1, 0.5, -9.75]);
    m.position.x = 1;
    m.updateMatrixWorld();
    expect(box()).toEqual([0, -0.5, -10.25, 2, 0.5, -9.75]);
    m.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-2, -0.5, -0.25), new THREE.Vector3(1, 0.5, 0.25));
    expect(box()).toEqual([-1, -0.5, -10.25, 2, 0.5, -9.75]);
    m.geometry = meshAt(0).geometry;
    expect(box()).toEqual([0, -0.5, -10.25, 2, 0.5, -9.75]);
  });
});
