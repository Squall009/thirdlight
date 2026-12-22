import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { boxMayShow, copiesWorthCulling, depthOfViewZ, firstPassList, hiddenStampOf, lateDrawnSamePass, lateTravel, levelFor, listedCopy, secondPassList, sphereMayShow, VIEW_CUT_MOVE_M, VIEW_CUT_TURN_DEG, viewCut, type CopyStep, type SphereTest, type ViewPose } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { FAR_DEPTH_MAX_M, FAR_DEPTH_PUSH, farNdcDepthCpu } from './far-depth';
import { pyramidLayout, reducePyramid } from './occlusion-pyramid-rule';

describe('the pools of culled copies', () => {
  it('hand out ranges first fit, join freed neighbours and grow when nothing fits', () => {
    const a = new RangeAllocator(10);
    expect([a.alloc(4), a.alloc(4)]).toEqual([0, 4]);
    // Only 2 left: grows (at least doubling), the new range where the old pool ended.
    expect(a.alloc(3)).toBe(8);
    expect(a.size).toBe(20);
    a.release(0, 4);
    a.release(4, 4);
    // The two freed ranges are one again.
    expect(a.alloc(8)).toBe(0);
    expect(a.freeCopies()).toBe(20 - 8 - 3);
    // A request larger than double grows to fit it.
    expect(a.alloc(100)).toBe(11);
    expect(a.size).toBe(111);
  });
});

describe('the compaction of a draw\'s copies over two passes', () => {
  const step = (over: Partial<CopyStep> & { visible: Uint32Array }): CopyStep => ({ n: 6, firstPass: true, fresh: false, slots: [5, 3, 0, 1, 4, 2], hiddenAt: 7, ...over });

  it('draws every copy seen in the finished frame once, keeping the drawn order (the late list drawn in the same frame)', () => {
    // Frame 7 tested slots 1, 3 and 4 hidden (5, 0 and 2 visible); this frame (8) places 1, 2 and 4 (slots 3, 0, 4) are.
    const visible = new Uint32Array([0, 7, 0, 7, 7, 0]);
    const s = step({ visible });
    const first = firstPassList(s);
    expect(first, 'the first pass: every copy but those frame 7 tested hidden, in order').toEqual([0, 2, 5]);
    const seenNow = new Set([1, 2, 4]);
    const second = secondPassList(s, (p) => seenNow.has(p), 8);
    expect(second, 'the late list: visible now, not drawn yet, in order').toEqual([1, 4]);
    // Every copy visible now is drawn, none twice.
    const drawn = [...first, ...second];
    for (const p of seenNow) expect(drawn).toContain(p);
    expect(new Set(drawn).size).toBe(drawn.length);
    // What is kept for the next frame is this frame's answer, by slot: visible, or this frame's stamp.
    expect([...visible]).toEqual([0, 8, 8, 0, 0, 8]);
  });

  it('a new draw counts every copy visible last frame; a draw only the second pass draws gets no first list', () => {
    const fresh = step({ fresh: true, visible: new Uint32Array(6).fill(7) });
    expect(firstPassList(fresh)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(secondPassList(fresh, () => true, 8), 'all were drawn first').toEqual([]);
    const late = step({ firstPass: false, visible: new Uint32Array(6) });
    expect(firstPassList(late)).toEqual([]);
    expect(secondPassList(late, (p) => p !== 3, 8)).toEqual([0, 1, 2, 4, 5]);
  });

  it('a copy hidden at F and seen at F+1 is in no list drawn at F+1 and in the first list at F+2; one not tested at F, or off the screen at F, is drawn first at F+1 whatever it held', () => {
    // One draw of four copies (slot = place), F = 5. The frame before F tested every copy visible.
    const visible = new Uint32Array(4);
    const row = { firstPass: true, box: false };
    let lastLate = 4;
    const frame = (stamp: number, seen: (p: number) => boolean | 'off', n = 4, cut = false): { first: number[]; late: number[] } => {
      const s: CopyStep = { n, firstPass: true, fresh: false, slots: [0, 1, 2, 3], visible, hiddenAt: hiddenStampOf('next', stamp, lastLate, cut) };
      const first = firstPassList(s);
      const late = secondPassList(s, seen, stamp);
      lastLate = stamp;
      return { first, late };
    };
    // F: copy 2 behind a wall.
    expect(frame(5, (p) => p !== 2)).toEqual({ first: [0, 1, 2, 3], late: [] });
    // F+1: uncovered. The first pass leaves it out; its late list names it, which this frame does not draw (`next`).
    const f1 = frame(6, () => true);
    expect(f1.first).toEqual([0, 1, 3]);
    expect(f1.late).toEqual([2]);
    expect(lateDrawnSamePass(row, 'next'), 'the second pass draws no late copy of a row tested as spheres').toBe(false);
    // F+2: drawn by the first pass.
    expect(frame(7, () => true).first).toEqual([0, 1, 2, 3]);
    // Copy 3 hidden at 8, then out of the view at 9 (not tested: n = 3), back at 10: its stamp is 8, not 9's, so it is drawn first.
    frame(8, (p) => p !== 3);
    frame(9, () => true, 3);
    expect(visible[3]).toBe(8);
    expect(frame(10, () => true).first).toEqual([0, 1, 2, 3]);
    // Copy 0 across the screen's side at 14 (hidden where it was on the screen), wholly in at 15 (a turn): no stamp was
    // kept, so it is drawn first.
    frame(14, (p) => (p === 0 ? 'off' : true));
    expect(frame(15, () => true).first).toEqual([0, 1, 2, 3]);
    // A frame without a late test before it: nothing is hidden.
    frame(16, (p) => p !== 1);
    lastLate = 0;
    expect(frame(18, () => true).first).toEqual([0, 1, 2, 3]);
  });

  it('a cut draws every tested copy first; a box row keeps its late list in the same frame; the travel grows nothing but `next`; `same` hides any copy last tested hidden', () => {
    const visible = new Uint32Array([0, 3, 3, 0]);
    const s = (hiddenAt: number): CopyStep => ({ n: 4, firstPass: true, fresh: false, slots: [0, 1, 2, 3], visible, hiddenAt });
    expect(firstPassList(s(hiddenStampOf('next', 4, 3, false))), 'the frame after the test').toEqual([0, 3]);
    expect(firstPassList(s(hiddenStampOf('next', 4, 3, true))), 'a cut').toEqual([0, 1, 2, 3]);
    expect(firstPassList(s(hiddenStampOf('same', 40, 3, true))), '`same`: today\'s rule').toEqual([0, 3]);
    expect([lateDrawnSamePass({ firstPass: true, box: true }, 'next'), lateDrawnSamePass({ firstPass: true, box: false }, 'same'), lateDrawnSamePass({ firstPass: false, box: true }, 'next')]).toEqual([true, true, false]);
    const cam = {};
    const pose = (eye: [number, number, number], forward: [number, number, number], camera: object = cam, projection: number[] = new THREE.Matrix4().elements): ViewPose => ({ camera, projection, eye, forward });
    const a = pose([0, 0, 0], [0, 0, -1]);
    expect(viewCut(null, a), 'the first frame').toBe(true);
    expect(viewCut(a, pose([0, 0, -VIEW_CUT_MOVE_M + 0.5], [0, 0, -1]))).toBe(false);
    expect(viewCut(a, pose([0, 0, -VIEW_CUT_MOVE_M - 0.5], [0, 0, -1])), 'a long move').toBe(true);
    const turn = (deg: number): [number, number, number] => [Math.sin((deg * Math.PI) / 180), 0, -Math.cos((deg * Math.PI) / 180)];
    expect([viewCut(a, pose([0, 0, 0], turn(VIEW_CUT_TURN_DEG - 1))), viewCut(a, pose([0, 0, 0], turn(VIEW_CUT_TURN_DEG + 1)))]).toEqual([false, true]);
    expect(viewCut(a, pose([0, 0, 0], [0, 0, -1], {})), 'another camera').toBe(true);
    expect(viewCut(a, pose([0, 0, 0], [0, 0, -1], cam, new THREE.Matrix4().makeScale(2, 1, 1).elements)), 'another projection').toBe(true);
    const b = pose([3, 4, 0], [0, 0, -1]);
    expect([lateTravel(a, b, 'next'), lateTravel(a, b, 'tight'), lateTravel(a, b, 'same')]).toEqual([5, 0, 0]);
  });

  it('the vertex stage reads a listed copy\'s 16 floats by its slot, as written: the paint slot in the fourth row rides along', () => {
    const base = 7;
    const pool = new Float32Array((base + 4) * 16);
    for (let slot = 0; slot < 4; slot += 1) {
      const m = new THREE.Matrix4().makeTranslation(slot, 2 * slot, 3 * slot).elements;
      pool.set(m, (base + slot) * 16);
      // 1 + the copy's paint slot (0: unpainted), as the drawn buffer carries it.
      pool[(base + slot) * 16 + 3] = slot === 1 ? 5 : 0;
    }
    // The view's order this frame: place 0 holds slot 3, place 1 slot 0, place 2 slot 1 (a moving view writes only this).
    const slots = new Uint32Array(base + 4);
    slots.set([3, 0, 1, 2], base);
    const list = [2, 0];
    const read = listedCopy(pool, slots, base, list, 0);
    expect([...read]).toEqual([...pool.subarray((base + 1) * 16, (base + 2) * 16)]);
    expect(read[3]).toBe(5);
    expect(read[12]).toBe(1);
    expect(listedCopy(pool, slots, base, list, 1)[12]).toBe(3);
  });
});

describe('a copy\'s sphere against the depth pyramid', () => {
  const W = 64;
  const H = 32;
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 100);
  camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  const kind = { near: 0.1, far: 100, perspective: true, logarithmic: false };
  /** A wall 10 m ahead over the left half of the screen, the sky elsewhere. */
  const sceneWith = (reversed: boolean): SphereTest => {
    const wall = depthOfViewZ(-10, { ...kind, reversed });
    const sky = reversed ? 0 : 1;
    const depth = new Float32Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) depth[y * W + x] = x < W / 2 ? wall : sky;
    return { view: camera.matrixWorldInverse.elements, projection: camera.projectionMatrix.elements, ...kind, reversed, layout: pyramidLayout(W, H), pyramid: reducePyramid(depth, W, H, reversed) };
  };

  for (const reversed of [false, true]) {
    it(`hides only what lies wholly behind the wall (${reversed ? 'reversed' : 'standard'} depth)`, () => {
      const t = sceneWith(reversed);
      expect(sphereMayShow(t, -3, 0, -20, 0.5), 'behind the wall').toBe(false);
      expect(sphereMayShow(t, -3, 0, -5, 0.5), 'in front of it').toBe(true);
      expect(sphereMayShow(t, 3, 0, -20, 0.5), 'beside it, under the sky').toBe(true);
      expect(sphereMayShow(t, -0.3, 0, -20, 1), 'reaching past its edge').toBe(true);
      expect(sphereMayShow(t, -3, 0, -10.5, 0.5), 'touching it').toBe(true);
      expect(sphereMayShow(t, -3, 0, -20.0, 10.5), 'reaching the eye').toBe(true);
    });

    it(`tests a box by its corners: a flat one behind the wall is hidden where its sphere is not (${reversed ? 'reversed' : 'standard'} depth)`, () => {
      const t = sceneWith(reversed);
      const flat = [-6, -0.1, -30, -1, 0.1, -20] as const;
      expect(boxMayShow(t, ...flat), 'the box behind the wall').toBe(false);
      const c = [(flat[0] + flat[3]) / 2, 0, (flat[2] + flat[5]) / 2] as const;
      expect(sphereMayShow(t, ...c, Math.hypot(2.5, 0.1, 5)), 'its sphere reaches past the wall\'s edge').toBe(true);
      expect(boxMayShow(t, -6, -0.1, -30, 1, 0.1, -20), 'past the edge, under the sky').toBe(true);
      expect(boxMayShow(t, -6, -0.1, -12, -1, 0.1, -5), 'in front of the wall').toBe(true);
      expect(boxMayShow(t, -6, -0.1, -30, -1, 0.1, 0.5), 'reaching behind the eye').toBe(true);
    });
  }

  it('hides a box wholly off the screen (the frustum\'s sides), never one the screen\'s edge cuts', () => {
    for (const reversed of [false, true]) {
      const t = sceneWith(reversed);
      // The camera looks down −z with a 60° vertical field: at 20 m the screen's half height is ~11.5 m, its half width ~23 m.
      expect(boxMayShow(t, 30, -1, -21, 40, 1, -19), 'right of the screen').toBe(false);
      expect(boxMayShow(t, -3, 15, -21, 3, 20, -19), 'above it').toBe(false);
      expect(boxMayShow(t, 20, -1, -21, 40, 1, -19), 'cut by its right edge').toBe(true);
      expect(sphereMayShow(t, 0, -30, -20, 2), 'a sphere below it').toBe(false);
    }
  });

  it('tests a far draw\'s box in the far depth mapping: kilometres past the far plane it shows under the sky and hides behind the wall', () => {
    for (const reversed of [false, true]) {
      // The far depth is the projection's own: a reversed depth buffer's camera projects reversed.
      const flipped = camera.clone() as THREE.PerspectiveCamera & { _reversedDepth: boolean };
      flipped._reversedDepth = reversed;
      flipped.updateProjectionMatrix();
      const t = { ...sceneWith(reversed), projection: flipped.projectionMatrix.elements };
      // 3 km ahead, the camera's far plane at 100 m: in the camera's own depth past its far plane, hidden by the sky.
      expect(boxMayShow(t, 1000, -5, -3010, 2000, 5, -3000), 'own depth: lost to the sky').toBe(false);
      expect(boxMayShow(t, 1000, -5, -3010, 2000, 5, -3000, true), 'far depth: under the sky').toBe(true);
      expect(boxMayShow(t, -2000, -5, -3010, -1000, 5, -3000, true), 'far depth: behind the wall').toBe(false);
      // Just behind the wall, where the far depth's push (5 %) already puts it behind: hidden; well in front: shown.
      expect(boxMayShow(t, -6, -1, -10.2, -4, 1, -10.1, true)).toBe(false);
      expect(boxMayShow(t, -6, -1, -8, -4, 1, -7, true)).toBe(true);
    }
  });

  it('reads the level whose 2 × 2 texels cover the box', () => {
    expect(levelFor(5, 5, 9, 9, 8)).toBe(0);
    // Four pixels on two level-0 texels read level 0; across a level-0 texel border (three texels) level 1.
    expect(levelFor(0, 3, 0, 0, 8)).toBe(0);
    expect(levelFor(2, 5, 0, 0, 8)).toBe(0);
    expect(levelFor(3, 6, 0, 0, 8)).toBe(1);
    expect(levelFor(3, 8, 0, 0, 8)).toBe(2);
    // 21 pixels on two texels of 16 read them, not the texels of 32 (which reach the sky over a wall behind which a
    // draw stands: culled at one render scale, not at another).
    expect(levelFor(947, 967, 216, 233, 12)).toBe(3);
    expect(levelFor(940, 967, 216, 233, 12)).toBe(4);
    expect(levelFor(0, 1000, 0, 0, 4)).toBe(3);
  });
});

describe('the far draws\' depth', () => {
  it('is the camera\'s own depth of the pushed distance up to the split, then rises with the distance\'s logarithm and stays under the far plane\'s', () => {
    const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 1000);
    camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    const p = camera.projectionMatrix.elements;
    const own = (z: number): number => depthOfViewZ(z, { near: 0.1, far: 1000, perspective: true, reversed: false, logarithmic: false });
    expect(farNdcDepthCpu(-100, p, 1000)).toBeCloseTo(own(-100 * FAR_DEPTH_PUSH), 6);
    let last = 0;
    for (const x of [10, 400, 600, 2000, 10_000, 60_000]) {
      const d = farNdcDepthCpu(-x, p, 1000);
      expect(d).toBeGreaterThan(last);
      expect(d).toBeLessThan(1);
      last = d;
    }
    expect(farNdcDepthCpu(-200_000, p, 1000)).toBe(farNdcDepthCpu(-FAR_DEPTH_MAX_M / FAR_DEPTH_PUSH, p, 1000));
  });
});

describe('instanced draws worth culling', () => {
  it('counts every copy against the floor, a draw of one copy included', () => {
    // One dense copy (a kit copy alone in its room's draw): tested; one light copy: not.
    expect(copiesWorthCulling(2352, 1, false)).toBe(true);
    expect(copiesWorthCulling(12, 1, false)).toBe(false);
    // Many light copies together over the floor; under it, or see-through, not.
    expect(copiesWorthCulling(12, 200, false)).toBe(true);
    expect(copiesWorthCulling(12, 100, false)).toBe(false);
    expect(copiesWorthCulling(2352, 4, true)).toBe(false);
  });
});
