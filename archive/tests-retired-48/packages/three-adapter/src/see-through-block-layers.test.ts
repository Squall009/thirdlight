/**
 * Archived in 48.2 (block layers removed): cases moved out of see-through.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { SEE_THROUGH_DEFAULTS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, type SeeThroughSettings } from '@thirdlight/project-model';
import { createAttributeInstancedMesh } from './attribute-instancing';
import { batchKey, batchKeyParts, batchRefusal, BATCH_KEY, createAutoBatcher } from './batching';
import { digestOf } from './material-graph';
import { STATIC_KEY } from './static-merge';
import { applyObjectSeeThrough, circleRect, emptyPack, mayFade, objectSeeThrough, packSubject, SEE_THROUGH_CUT_BIT, SEE_THROUGH_KEY, SEE_THROUGH_ROOM_DRAW_KEY, seeThroughBoxBit, seeThroughEntitiesOf, seeThroughFadeAt, seeThroughOfComponents, SeeThroughView, subjectExtent, type SeeThroughEntities, type SeeThroughScripted, type SubjectExtent, type SubjectPack } from './see-through';
import { CellMemo, MERGE_PAIRWISE, mergeToFit, SEE_THROUGH_MEMBERS_KEY, SEE_THROUGH_PIECES_KEY, type OccluderLayer, type PackedBox, type SeeThroughMembers } from './see-through-occluders';
import { RenderGraph } from './render-graph';
import { graphDef, libraryScene, litScene, PLAIN_GRAPH_WGSL, PLAIN_GRAPHS, observerOf, SHADER_TYPE_MATERIALS, SHADER_TYPE_WGSL, wgslOf, wgslRenderer } from './test-wgsl';

describe('see-through.test.ts: block layers (retired)', () => {
  it('never fades a wall 0.3 m or 1 m behind the subject (its face or its top), where the old depth plane faded both', () => {
    for (const gap of [0.3, 1]) {
      // A wall along x, 3 m tall, its front face `gap` metres behind the hero's centre.
      const { fadeAt, occluders } = occluderView([blocks([0, 0, -gap - 1], [[-4, 0, 0, 4, 3, 1]])]);
      expect(occluders()).toBe(0);
      for (const p of faceZ(-gap, [-0.6, 0, 0.6], 3)) expect(fadeAt(p, FRONT)).toBe(0);
      for (const x of [-0.6, 0, 0.6]) expect(fadeAt([x, 3, -gap - 0.5], UP)).toBe(0);
      // The same pixels as a whole-draw occluder (a placed wall model) stay solid too: the depth along the ray guards them.
      const wall = new THREE.Mesh(new THREE.BoxGeometry(8, 3, 1));
      wall.position.set(0, 1.5, -gap - 0.5);
      wall.updateMatrixWorld(true);
      for (const p of faceZ(-gap, [-0.6, 0, 0.6], 3)) expect(fadeAt(p, FRONT, wall, 1)).toBe(0);
    }
  });
  it('never fades a side wall in front of the subject but beside it', () => {
    // A wall running toward the camera 1 m to the hero's right, from his middle to 3 m in front.
    const { fadeAt, occluders } = occluderView([blocks([0, 0, 0], [[1, 0, 0, 2, 3, 3]])]);
    expect(occluders()).toBe(0);
    for (const z of [0.5, 1.5, 2.5]) for (const y of [1, 1.6, 2.4]) expect(fadeAt([1, y, z], [-1, 0, 0])).toBe(0);
  });
  it('fades a wall in front over the waist with the default margin, as a whole piece', () => {
    // A wall along x half a metre in front of the hero's body, 3 m tall.
    const { fadeAt, occluders } = occluderView([blocks([0, 0, 0.8], [[-4, 0, 0, 4, 3, 1]])]);
    expect(occluders()).toBe(1);
    // Its front face where the view ray to the hero's waist crosses it, and its top.
    expect(fadeAt([0, 2.6, 1.8], FRONT)).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAt([0.4, 3, 1.3], UP)).toBeCloseTo(ON.maxFade, 6);
    // The whole run fades, past where any ray crossed it (as far as the circle reaches).
    expect(fadeAt([0.8, 2.3, 1.8], FRONT)).toBeGreaterThan(0);
    // The floor in front of it never does.
    expect(fadeAt([0, 0, 2.2], UP)).toBe(0);
  });
  it('an L-shaped piece fades its arm in front and keeps its arm behind', () => {
    // A run in front (x −3 … 3) and an arm from its right end back past the hero (z −3 … 1.8).
    const { fadeAt, occluders } = occluderView([blocks([0, 0, 0], [[-3, 0, 1, 3, 3, 2], [2, 0, -3, 3, 3, 1]])]);
    expect(occluders()).toBe(1);
    expect(fadeAt([0, 2.8, 2], FRONT)).toBeCloseTo(ON.maxFade, 6);
    // The arm's inner face (toward −x), beside and behind the hero.
    for (const z of [-2.5, -1.5, -0.5, 0.5]) for (const y of [1, 1.8, 2.6]) expect(fadeAt([2, y, z], [-1, 0, 0])).toBe(0);
  });
  it('under a camera straight above, fades the slab over the subject and nothing beside or under it', () => {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
    camera.up.set(0, 0, -1);
    camera.position.set(0, 10, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    // A slab 3 m up over the hero, a low wall 1 m to his side, the floor under him.
    const { fadeAt, occluders } = occluderView([blocks([0, 0, 0], [[-4, 3, -4, 4, 4, 4], [1, 0, -3, 2, 1, 3], [-6, -1, -6, 6, 0, 6]])], camera);
    expect(occluders()).toBe(1);
    expect(fadeAt([0.2, 4, 0.1], UP)).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAt([1.5, 1, 0], UP)).toBe(0);
    expect(fadeAt([0.5, 0, 0.5], UP)).toBe(0);
  });
  it('never fades the floor round the subject, on any storey', () => {
    // The hero on the ground; a wall in front of him; the floor under both.
    const { fadeAt } = occluderView([blocks([0, 0, 0], [[-6, -1, -6, 6, 0, 6], [-4, 0, 1, 4, 3, 2]])]);
    expect(fadeAt([0, 2.5, 2], FRONT)).toBeGreaterThan(0);
    for (const z of [-1, 0.5, 2.5, 4]) expect(fadeAt([0, 0, z], UP)).toBe(0);
  });
  it('the padding widens what counts as in front: a pillar beside the line of sight joins with more padding', () => {
    const pillar = blocks([0, 0, 0], [[1, 0, 0, 2, 3, 1]]);
    const face = [1, 2, 0.6];
    const narrow = occluderView([pillar]);
    expect(narrow.occluders()).toBe(0);
    expect(narrow.fadeAt(face, [-1, 0, 0])).toBe(0);
    const wide = occluderView([pillar], undefined, { padding: 1 });
    expect(wide.occluders()).toBe(1);
    expect(wide.fadeAt(face, [-1, 0, 0])).toBeGreaterThan(0);
  });
  it('more occluders than the boxes hold are merged, never dropped: every one still fades', () => {
    const camera = pitched([0, 0.9, 0]);
    const eye = camera.position;
    // A lone quarter-metre block on each ray to the hero (at his three heights and five places across), each a different way along.
    const cells: number[][] = [];
    const points: number[][] = [];
    let i = 0;
    for (const h of [0.9, 1.35, 1.8])
      for (const s of [-0.6, -0.3, 0, 0.3, 0.6]) {
        const f = 0.15 + 0.05 * i++;
        const p = [eye.x + (s - eye.x) * f, eye.y + (h - eye.y) * f, eye.z + (0 - eye.z) * f];
        const c = p.map((v) => Math.floor(v / 0.25));
        if (cells.some((d) => Math.abs(d[0]! - c[0]!) + Math.abs(d[1]! - c[1]!) + Math.abs(d[2]! - c[2]!) <= 1)) continue;
        cells.push(c);
        points.push(p);
      }
    const { fadeAt, occluders } = occluderView([blocks([0, 0, 0], cells.map((c) => [c[0]!, c[1]!, c[2]!, c[0]! + 1, c[1]! + 1, c[2]! + 1]), 0.25)]);
    expect(occluders()).toBe(cells.length);
    expect(cells.length).toBeGreaterThan(SEE_THROUGH_OCCLUDERS);
    // Points inside each block (no nudge: a point in its middle, not on a face).
    for (const p of points) expect(fadeAt(p, [0, 0, 0])).toBeGreaterThan(0);
    // Merging joins the pair that adds the least: the boxes hold every one of the boxes merged.
    const boxes: PackedBox[] = cells.map((c) => ({ min: new THREE.Vector3(c[0], c[1], c[2]), max: new THREE.Vector3(c[0]! + 1, c[1]! + 1, c[2]! + 1), nudge: 0.25, fade: 1 }));
    const all = boxes.map((b) => ({ min: b.min.clone(), max: b.max.clone() }));
    mergeToFit(boxes, SEE_THROUGH_OCCLUDERS);
    expect(boxes).toHaveLength(SEE_THROUGH_OCCLUDERS);
    for (const a of all) expect(boxes.some((b) => b.min.x <= a.min.x && b.min.y <= a.min.y && b.min.z <= a.min.z && b.max.x >= a.max.x && b.max.y >= a.max.y && b.max.z >= a.max.z)).toBe(true);
  });
  it('a layer far from its origin (cells past ±4096 across, ±1024 up) finds its walls, and no cell answers for another', () => {
    // The hero 6,000 cells from the layer's origin across x and z: a wall in front of him, at cells far out of the memo's packed range.
    const { fadeAt, occluders } = occluderView([blocks([-6000, -2000, -5999.2], [[5996, 2000, 6000, 6004, 2003, 6001]], 1, { min: [5900, 1900, 5900], max: [6100, 2100, 6100] })]);
    expect(occluders()).toBe(1);
    expect(fadeAt([0, 2.6, 1.8], FRONT)).toBeCloseTo(ON.maxFade, 6);
    // Cells a packed key in 2^13 per axis would give one number: each read for itself.
    const filled = new Set(['0,0,4096', '5000,1500,0']);
    const memo = new CellMemo({ min: [-9000, -2000, -9000], max: [9000, 2000, 9000], edgeCount: 0, get: (x, y, z) => (filled.has(`${x},${y},${z}`) ? { block: 'wall' } : null), edgeIndexAt: () => -1 });
    expect(memo.solid(0, 0, 4096)).toBe(true);
    expect(memo.solid(1, 0, -4096)).toBe(false);
    expect(memo.solid(5000, 1500, 0)).toBe(true);
    expect(memo.solid(5000 - 8192, 1500, 0)).toBe(false);
    expect(memo.solid(0, 1500 - 2048, 0)).toBe(false);
  });
  it('the CPU reference and the per-draw test agree: a draw\'s bits never leave out a pixel the view\'s boxes fade', () => {
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const camera = pitched([0, 0.9, 0]);
    // A room's front wall, a pillar and a slab overhead, in front of the hero.
    const { view, fadeAt } = occluderView([blocks([0, 0, 0], [[-4, 0, 1, 4, 2, 2], [-1, 2, 2, 0, 4, 3], [-3, 4, -1, 3, 5, 4]])], camera, { padding: 0.6 });
    expect(view.diagnostics().subjects[0]!.occluders).toBeGreaterThan(1);
    let all = 0;
    for (let j = 0; j < SEE_THROUGH_OCCLUDERS; j++) all |= seeThroughBoxBit(0, j);
    let ruledOut = 0;
    let faded = 0;
    for (let n = 0; n < 300; n++) {
      const draw = new THREE.Mesh(new THREE.SphereGeometry(0.2 + rnd() * 2));
      draw.position.set((rnd() - 0.5) * 10, rnd() * 6, (rnd() - 0.5) * 10);
      draw.userData[SEE_THROUGH_PIECES_KEY] = true;
      draw.updateMatrixWorld(true);
      const bits = view.bitsFor(draw, camera);
      if ((bits & all) !== all) ruledOut += 1;
      const r = (draw.geometry as THREE.SphereGeometry).parameters.radius;
      for (let k = 0; k < 40; k++) {
        const d = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
        const p = draw.position.clone().addScaledVector(d, r * Math.cbrt(rnd()));
        const nrm = [[1, 0, 0], [0, 1, 0], [0, 0, 1]][Math.floor(rnd() * 3)]!;
        const full = fadeAt(p.toArray(), nrm, draw, all);
        if (full > 0) faded += 1;
        expect(fadeAt(p.toArray(), nrm, draw)).toBe(full);
      }
    }
    // The test rules out a good share of the boxes (it saves the mask's work there), and the points cover fading ones.
    expect(ruledOut).toBeGreaterThan(100);
    expect(faded).toBeGreaterThan(20);
  });
});
