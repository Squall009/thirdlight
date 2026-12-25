/**
 * See-through: the mask's maths on the CPU reference (the shader's steps in
 * the same order), a view's subjects (slots, the nearest kept, easing, a
 * subject never fading itself, the opt-out, other cameras), and the WGSL
 * three builds: an unarmed renderer keeps every program it had (digests
 * recorded before see-through existed), an armed one carries the mask in
 * every material kind and none in the shadow pass or colourless draws, and
 * changing subjects or settings builds nothing. The correctness cases run a
 * view's own packs and per-draw bits through the reference (two subjects, a
 * subject in front of another), and a subject drawn in a batch or merged
 * cell leaves it while it is one.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { SEE_THROUGH_DEFAULTS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, type SeeThroughSettings } from '@thirdlight/project-model';
import { SEE_THROUGH_MASK_EDGE, type SeeThroughCut, type SeeThroughFocus } from '@thirdlight/voxel';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { batchKey, batchKeyParts, batchRefusal, BATCH_KEY, createAutoBatcher } from './batching';
import { digestOf } from './material-graph';
import { SPRITE_ROW_KEY } from './sprite-rows';
import { STATIC_KEY } from './static-merge';
import { applyObjectSeeThrough, circleRect, emptyPack, mayFade, objectSeeThrough, packSubject, SEE_THROUGH_CELL_BIT, SEE_THROUGH_CUT_CELL_BIT, SEE_THROUGH_KEY, SEE_THROUGH_ROOM_DRAW_KEY, seeThroughBoxBit, seeThroughEntitiesOf, seeThroughFadeAt, seeThroughOfComponents, SeeThroughView, subjectExtent, type SeeThroughEntities, type SeeThroughScripted, type SubjectExtent, type SubjectPack } from './see-through';
import { SEE_THROUGH_CUT_EDGE, SeeThroughCellMask, type SeeThroughCellSet } from './see-through-cell-mask';
import { MERGE_PAIRWISE, mergeToFit, SEE_THROUGH_MEMBERS_KEY, type PackedBox, type SeeThroughMembers } from './see-through-occluders';
import { RenderGraph } from './render-graph';
import { graphDef, libraryScene, litScene, PLAIN_GRAPH_WGSL, PLAIN_GRAPHS, observerOf, SHADER_TYPE_MATERIALS, SHADER_TYPE_WGSL, wgslOf, wgslRenderer } from './test-wgsl';

const ON: SeeThroughSettings = { ...SEE_THROUGH_DEFAULTS, enabled: true };

/** Subjects that are plain three objects (one per id, no entity hierarchy): what the maths cases need. */
function plain(objects: Readonly<Record<string, THREE.Object3D | undefined>>): SeeThroughEntities {
  return {
    matrix: (id, out) => {
      const o = objects[id];
      if (o === undefined) return false;
      out.copy(o.matrixWorld);
      return true;
    },
    drawn: (id) => (objects[id] === undefined ? [] : [objects[id]!]),
  };
}

function perspective(eye: readonly number[], at: readonly number[]): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
  c.position.set(eye[0]!, eye[1]!, eye[2]!);
  c.lookAt(at[0]!, at[1]!, at[2]!);
  c.updateMatrixWorld(true);
  return c;
}

/** A subject standing at `feet` (x, y, z), `height` tall, 0.3 m round. */
function standing(feet: readonly number[], height: number): SubjectExtent {
  return { centre: new THREE.Vector3(feet[0]!, feet[1]! + height / 2, feet[2]!), feet: feet[1]!, height, radius: 0.3 };
}

/** The fade at a world point (its view position through `camera`). */
function fadeAtWorld(camera: THREE.Camera, packs: readonly SubjectPack[], count: number, bits: number, p: readonly number[]): number {
  const v = new THREE.Vector3(p[0]!, p[1]!, p[2]!).applyMatrix4(camera.matrixWorldInverse);
  return seeThroughFadeAt([v.x, v.y, v.z], packs, count, bits);
}

/** A point on the ray from the camera through `q`, `t` of the way (t < 1 in front of `q`, t > 1 behind). */
function onRay(camera: THREE.Camera, q: readonly number[], t: number): number[] {
  const e = camera.getWorldPosition(new THREE.Vector3());
  return [e.x + (q[0]! - e.x) * t, e.y + (q[1]! - e.y) * t, e.z + (q[2]! - e.z) * t];
}

describe('the see-through mask (CPU reference)', () => {
  const camera = perspective([0, 3, 8], [0, 0.9, 0]);
  const subject = standing([0, 0, 0], 1.8);
  const pack = emptyPack();
  packSubject(camera, subject, ON, ON.maxFade, pack);
  const at = (p: readonly number[], bits = 1): number => fadeAtWorld(camera, [pack], 1, bits, p);
  // A point over the subject's chest on its depth plane (inside the circle's solid middle).
  const chest = [0.3, 1.2, 0];

  it('fades what is between the camera and the subject, inside the circle, to the max fade', () => {
    expect(at(onRay(camera, chest, 0.5))).toBeCloseTo(ON.maxFade, 6);
    expect(at(onRay(camera, [0, 0.9, 0], 0.3))).toBeCloseTo(ON.maxFade, 6);
  });

  it('never fades what is behind the subject, or within the depth margin in front of it', () => {
    expect(at(onRay(camera, chest, 1.1))).toBe(0);
    // Just in front of the subject's middle, closer than the margin.
    const near = onRay(camera, [0, 0.9, 0], 1 - (ON.depthMargin * 0.5) / camera.position.distanceTo(subject.centre));
    expect(at(near)).toBe(0);
  });

  it('never fades anything lower than half the subject height above its feet: the floor round it stays', () => {
    // The floor between the camera and the subject, in the circle on screen.
    expect(at([0, 0, 1])).toBe(0);
    expect(at([0, subject.feet + subject.height / 2 - 0.01, 2])).toBe(0);
    expect(at([0, subject.feet + subject.height / 2 + 0.01, 2])).toBeGreaterThan(0);
  });

  it('fades only inside a soft circle round the subject', () => {
    expect(at([6, 2.5, 4])).toBe(0);
    // Across the soft edge the fade falls off between the radii.
    const r = pack.shape;
    expect(r.x).toBeLessThan(r.y);
    const mid = (r.x + r.y) / 2;
    // A pixel at half the subject's depth whose view ray meets the subject's depth plane `off` from the centre.
    const p = (off: number): number => seeThroughFadeAt([(pack.centre.x + off) * 0.5, pack.centre.y * 0.5, pack.centre.z * 0.5], [pack], 1, 1);
    expect(p(r.x * 0.9)).toBeCloseTo(ON.maxFade, 6);
    expect(p(mid)).toBeGreaterThan(0);
    expect(p(mid)).toBeLessThan(ON.maxFade);
    expect(p(r.y * 1.01)).toBe(0);
  });

  it('keeps the circle over the body at any zoom (never smaller than the subject)', () => {
    const far = perspective([0, 3, 80], [0, 0.9, 0]);
    const close = perspective([0, 1.2, 2], [0, 0.9, 0]);
    const a = emptyPack();
    const b = emptyPack();
    packSubject(far, subject, ON, 1, a);
    packSubject(close, subject, ON, 1, b);
    expect(b.shape.y).toBeGreaterThanOrEqual(0.75 * subject.height - 1e-9);
    // Far away the circle is the radius share of the view height there.
    expect(a.shape.y).toBeCloseTo(ON.radius * 2 * -a.centre.z * Math.tan(THREE.MathUtils.degToRad(25)), 6);
  });

  it('fades nothing for an object without the subject bit, and fades as the largest over the subjects', () => {
    expect(at(onRay(camera, chest, 0.5), 0)).toBe(0);
    const other = emptyPack();
    packSubject(camera, standing([3, 0, -2], 1.8), ON, 0.4, other);
    const p = onRay(camera, chest, 0.5);
    expect(fadeAtWorld(camera, [pack, other], 2, 0b11, p)).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAtWorld(camera, [pack, other], 2, 0b10, p)).toBe(0);
    expect(fadeAtWorld(camera, [other, pack], 2, 0b11, p)).toBeCloseTo(ON.maxFade, 6);
  });

  it('on stairs between storeys fades the slab above, never the one under the feet', () => {
    const cam = perspective([0, 9, 9], [0, 2.4, 0]);
    // A character half way up the stairs: feet 1.5 m up, the upper storey's slab at 3 m.
    const climbing = standing([0, 1.5, 0], 1.8);
    const p = emptyPack();
    packSubject(cam, climbing, ON, ON.maxFade, p);
    const c = [0, 2.4, 0];
    const t = (y: number): number => (9 - y) / (9 - 2.4);
    // The upper slab where the view ray to the subject crosses it.
    expect(fadeAtWorld(cam, [p], 1, 1, onRay(cam, c, t(3)))).toBeCloseTo(ON.maxFade, 6);
    // The floor the stairs start from (in front of the subject, under its feet).
    expect(fadeAtWorld(cam, [p], 1, 1, [0, 0, 1.5])).toBe(0);
    // Walking up past the slab: it is now under the feet and stays.
    const up = emptyPack();
    packSubject(cam, standing([0, 3, 0], 1.8), ON, ON.maxFade, up);
    expect(fadeAtWorld(cam, [up], 1, 1, [0, 3, 1])).toBe(0);
    expect(fadeAtWorld(cam, [up], 1, 1, onRay(cam, [0, 3.9, 0], (9 - 3) / (9 - 3.9)))).toBe(0);
    // ... and the next storey's slab (6 m) is the one that fades now.
    const next = (y: number): number[] => onRay(cam, [0, 3.9, 0], (9 - y) / (9 - 3.9));
    expect(fadeAtWorld(cam, [up], 1, 1, next(6))).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAtWorld(cam, [p], 1, 1, onRay(cam, c, t(6)))).toBeCloseTo(ON.maxFade, 6);
  });

  it('works for an orthographic camera (a side view): the near prop by the floor stays solid', () => {
    const o = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 100);
    o.position.set(0, 1, 20);
    o.lookAt(0, 1, 0);
    o.updateMatrixWorld(true);
    const p = emptyPack();
    packSubject(o, subject, ON, ON.maxFade, p);
    expect(p.centre.w).toBe(0);
    // A pillar between the camera and the subject, at chest height and at knee height.
    expect(fadeAtWorld(o, [p], 1, 1, [0, 1.3, 5])).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAtWorld(o, [p], 1, 1, [0, 0.4, 5])).toBe(0);
    expect(fadeAtWorld(o, [p], 1, 1, [0, 1.3, -5])).toBe(0);
  });

  it('a steep camera: a tall wall or prop right behind the subject never fades, high in the circle too; the same in front does', () => {
    for (const [pitch, radius] of [[52, 0.2], [70, 0.2], [52, 0.5], [70, 0.5]] as const) {
      const r = (pitch * Math.PI) / 180;
      const cam = perspective([0, 0.9 + 10.5 * Math.sin(r), 10.5 * Math.cos(r)], [0, 0.9, 0]);
      const p = emptyPack();
      packSubject(cam, subject, { ...ON, radius }, ON.maxFade, p);
      let inCircle = 0;
      for (let y = 1; y <= 9; y += 0.25) for (let x = -1.5; x <= 1.5; x += 0.25) {
        // Its back 0.4 m behind the body's middle (a wall it leans on, a kitchen's cupboards past it).
        expect(fadeAtWorld(cam, [p], 1, 1, [x, y, -0.4])).toBe(0);
        if (fadeAtWorld(cam, [p], 1, 1, [x, y, 1.2]) > 0) inCircle++;
      }
      expect(inCircle).toBeGreaterThan(20);
    }
  });

  it('a voxel world\'s chosen cells take no depth margin; a placed model at the same point does', () => {
    const cam = perspective([0, 2.5, 6], [0, 0.9, 0]);
    const wide = { ...ON, depthMargin: 1.5 };
    const p = emptyPack();
    packSubject(cam, subject, wide, wide.maxFade, p);
    // A wall just in front of the subject (its cell 0.5–1 m in front of the body's middle), nearer than the margin.
    const face = new THREE.Vector3(0.1, 1.6, 1).applyMatrix4(cam.matrixWorldInverse);
    const mask = new SeeThroughCellMask();
    const e = SEE_THROUGH_MASK_EDGE;
    mask.write(0, { origin: [-24, -12, -24], see: Uint32Array.of(24 + e * (12 + 3 + e * 25)), cut: null });
    const draw = { world: [0.1, 1.6, 1] as const, normal: [0, 0, 1] as const, cells: { mask, cutFades: [0] } };
    expect(seeThroughFadeAt([face.x, face.y, face.z], [p], 1, SEE_THROUGH_CELL_BIT, draw)).toBeGreaterThan(0.25 * wide.maxFade);
    expect(seeThroughFadeAt([face.x, face.y, face.z], [p], 1, 1)).toBe(0);
    mask.dispose();
  });

  it('has no circle for a subject behind a perspective camera', () => {
    const p = emptyPack();
    packSubject(perspective([0, 1, -5], [0, 1, -10]), subject, ON, 0.75, p);
    expect(p.shape.w).toBe(0);
  });
});

describe('a subject\'s extent', () => {
  it('is a character\'s controller capsule, else its meshes\' bounds, else its origin', () => {
    const o = new THREE.Object3D();
    o.position.set(2, 5, 1);
    o.updateMatrixWorld(true);
    const out: SubjectExtent = { centre: new THREE.Vector3(), feet: 0, height: 0, radius: 0 };
    subjectExtent(o.matrixWorld, [o], { controller: { capsule: { radius: 0.3, height: 1.6, offset: [0, 0.8, 0.5] } } }, out);
    expect([out.feet, out.height, out.centre.y, out.centre.z, out.radius]).toEqual([5, 1.6, 5.8, 1.5, 0.3]);
    subjectExtent(o.matrixWorld, [o], {}, out);
    expect([out.feet, out.height, out.radius]).toEqual([5, 0, 0]);
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1));
    box.position.y = 1;
    o.add(box);
    // A line (a helper) and a hidden mesh do not size it.
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -3, 0), new THREE.Vector3(0, 9, 0)]));
    const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 9, 1));
    hidden.visible = false;
    o.add(line, hidden);
    o.updateMatrixWorld(true);
    subjectExtent(o.matrixWorld, [o], {}, out);
    expect([out.feet, out.height, out.radius]).toEqual([5, 2, 0.5]);
    // A mesh it moves sizes it at once, one it puts on a few reads later.
    box.scale.y = 2;
    o.updateMatrixWorld(true);
    subjectExtent(o.matrixWorld, [o], {}, out);
    expect(out.height).toBe(4);
    const hat = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1, 0.1));
    hat.position.y = 3.5;
    o.add(hat);
    o.updateMatrixWorld(true);
    for (let i = 0; i < 20; i += 1) subjectExtent(o.matrixWorld, [o], {}, out);
    expect(out.height).toBe(5);
  });
});

/** A view over a scene of named objects, its camera target `target`. */
function viewOf(objects: Record<string, THREE.Object3D>, target: string | null, settings: Partial<SeeThroughSettings> = ON) {
  const problems: string[] = [];
  let precompiles = 0;
  const view = new SeeThroughView({ ...plain(objects), components: () => ({}), cameraTarget: () => target, requestPrecompile: () => precompiles++, onProblem: (code) => problems.push(code) }, settings);
  return { view, problems, precompiles: () => precompiles };
}

function body(x: number, z: number): THREE.Object3D {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.8, 0.6));
  m.position.y = 0.9;
  g.add(m);
  g.position.set(x, 0, z);
  g.updateMatrixWorld(true);
  return g;
}

describe('which draws a subject may fade', () => {
  it('never rules out a sphere any of whose points the mask fades (perspective and side views, random spheres)', () => {
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const ortho = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 100);
    ortho.position.set(0, 1, 20);
    ortho.updateMatrixWorld(true);
    let ruledOut = 0;
    for (const camera of [perspective([0, 3, 8], [0, 0.9, 0]), perspective([6, 9, 6], [0, 0, 0]), pitched([0, 0.9, 0]), ortho]) {
      const pack = emptyPack();
      packSubject(camera, standing([0, 0, 0], 1.8), ON, ON.maxFade, pack);
      for (let n = 0; n < 400; n++) {
        const centre = new THREE.Vector3((rnd() - 0.5) * 12, rnd() * 6 - 1, (rnd() - 0.5) * 12);
        const r = 0.2 + rnd() * 3;
        const may = mayFade(centre.clone().applyMatrix4(camera.matrixWorldInverse), r, pack);
        if (!may) ruledOut += 1;
        // Points through the sphere, as the subject's occluder as a whole: any that fades proves the sphere may.
        for (let k = 0; k < 300 && !may; k++) {
          const d = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(r * Math.cbrt(rnd()));
          expect(fadeAtWorld(camera, [pack], 1, 1, centre.clone().add(d).toArray())).toBe(0);
        }
      }
    }
    // The test rules out a good share (it saves the mask's work there), not nothing.
    expect(ruledOut).toBeGreaterThan(400);
  });

  it('the box a pixel is tested against first holds every pixel that fades (two subjects, perspective and side views)', () => {
    let seed = 11;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const ortho = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 100);
    ortho.position.set(0, 1, 20);
    ortho.updateMatrixWorld(true);
    for (const camera of [perspective([0, 3, 8], [0, 0.9, 0]), ortho]) {
      const packs = [emptyPack(), emptyPack()];
      packSubject(camera, standing([0, 0, 0], 1.8), ON, ON.maxFade, packs[0]!);
      packSubject(camera, standing([3, 0, -2], 1.8), ON, 0.4, packs[1]!);
      const rect = new THREE.Vector4();
      const persp = circleRect(packs, 2, rect);
      expect(persp).toBe(camera === ortho ? false : true);
      let faded = 0;
      for (let n = 0; n < 20000; n++) {
        const v = new THREE.Vector3((rnd() - 0.5) * 12, rnd() * 5, (rnd() - 0.5) * 12).applyMatrix4(camera.matrixWorldInverse);
        if (seeThroughFadeAt([v.x, v.y, v.z], packs, 2, 0b11) <= 0) continue;
        faded += 1;
        const k = persp ? 1 / Math.max(-v.z, 1e-4) : 1;
        const [x, y] = [v.x * k, v.y * k];
        expect(x >= rect.x && x <= rect.z && y >= rect.y && y <= rect.w).toBe(true);
      }
      expect(faded).toBeGreaterThan(100);
    }
    // Nothing fading: an empty box.
    const none = new THREE.Vector4();
    const faded = emptyPack();
    faded.shape.w = 0;
    circleRect([faded], 1, none);
    expect(none.x).toBeGreaterThan(none.z);
  });

  it('a script turning see-through on in a page that built no mask ahead says so once; a prebuilt page does not', () => {
    const camera = perspective([0, 6, 10], [0, 1, 0]);
    for (const prebuild of [false, true]) {
      const problems: string[] = [];
      let scripted: SeeThroughScripted | null = null;
      const view = new SeeThroughView({ ...plain({ a: body(0, 0) }), components: () => ({}), cameraTarget: () => 'a', scripted: () => scripted, prebuild, onProblem: (code) => problems.push(code) });
      const r = { contextNode: { value: {}, needsUpdate: false } };
      view.update(r, camera, 0);
      scripted = { settings: { ...ON }, subjects: null };
      view.update(r, camera, 16);
      view.update(r, camera, 32);
      expect(view.diagnostics().armed).toBe(true);
      expect(problems).toEqual(prebuild ? [] : ['see_through_rebuild']);
    }
  });

  it('a draw far from every circle takes no subject; a wall in front of one takes it', () => {
    const objects: Record<string, THREE.Object3D> = { a: body(0, 0) };
    const camera = perspective([0, 6, 10], [0, 1, 0]);
    const view = new SeeThroughView({ ...plain(objects), components: () => ({}), cameraTarget: () => 'a' }, { ...ON, fadeTime: 0 });
    view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 0);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 0.2));
    wall.position.set(0, 1.5, 4);
    const far = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    far.position.set(14, 0.5, -6);
    const behind = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 0.2));
    behind.position.set(0, 1.5, -4);
    for (const m of [wall, far, behind]) m.updateMatrixWorld(true);
    expect(view.bitsFor(wall, camera)).toBe(1);
    expect(view.bitsFor(far, camera)).toBe(0);
    expect(view.bitsFor(behind, camera)).toBe(0);
    // Without the camera (or for another one) the bits stay whole: nothing narrowed on a guess.
    expect(view.bitsFor(far)).toBe(1);
    expect(view.bitsFor(far, perspective([0, 1, 1], [0, 0, 0]))).toBe(1);
    // Instanced draws keep theirs (their geometry's bounds are one copy's).
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
    inst.position.copy(far.position);
    inst.updateMatrixWorld(true);
    expect(view.bitsFor(inst, camera)).toBe(1);
  });
});

/** A follow camera `dist` metres from `at`, pitched `pitch` degrees down, looking along −z. */
function pitched(at: readonly number[], pitch = 52, dist = 9): THREE.PerspectiveCamera {
  const a = THREE.MathUtils.degToRad(pitch);
  return perspective([at[0]!, at[1]! + dist * Math.sin(a), at[2]! + dist * Math.cos(a)], at);
}

/** A character 1.8 m tall, 0.3 m round, standing at the origin. */
const HERO = { controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] } } };

/**
 * A view round the character at the origin, after one frame: the fade of a world point on a draw (default: a
 * box round the yard), its face's normal toward the camera.
 */
function occluderView(camera: THREE.Camera = pitched([0, 0.9, 0]), settings: Partial<SeeThroughSettings> = {}) {
  const hero = new THREE.Object3D();
  hero.updateMatrixWorld(true);
  const view = new SeeThroughView({ ...plain({ hero }), components: () => HERO, cameraTarget: () => 'hero' }, { ...ON, fadeTime: 0, ...settings });
  view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 0);
  const count = view.fill(camera);
  const chunk = new THREE.Mesh(new THREE.BoxGeometry(32, 12, 32));
  chunk.position.set(0, 4, 0);
  chunk.updateMatrixWorld(true);
  const fadeAt = (world: readonly number[], normal: readonly number[], draw: THREE.Object3D = chunk, bits = view.bitsFor(draw, camera)): number => {
    const v = new THREE.Vector3(world[0]!, world[1]!, world[2]!).applyMatrix4(camera.matrixWorldInverse);
    const w = view.wholeFadesFor(draw, camera);
    return seeThroughFadeAt([v.x, v.y, v.z], view.packed(), count, bits, { world: [world[0]!, world[1]!, world[2]!], normal: [normal[0]!, normal[1]!, normal[2]!], whole: [w.x, w.y, w.z, w.w], boxes: view.packedBoxes() });
  };
  return { view, camera, chunk, fadeAt, occluders: () => view.diagnostics().subjects[0]?.occluders ?? 0 };
}

describe('see-through fades only true occluders (a 52° follow camera)', () => {
  const FRONT = [0, 0, 1];

  it('a draw of many members fades only the members in front, by their own bounds', () => {
    const { view, camera, fadeAt } = occluderView();
    // Two crates in one merged draw: one in front of the hero, one beside the line of sight.
    const crates = [new THREE.Box3(new THREE.Vector3(-0.5, 0, 1), new THREE.Vector3(0.5, 3, 2)), new THREE.Box3(new THREE.Vector3(2, 0, 1), new THREE.Vector3(3, 3, 2))];
    const draw = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 1));
    draw.position.set(1.25, 1.5, 1.5);
    draw.updateMatrixWorld(true);
    draw.userData[SEE_THROUGH_MEMBERS_KEY] = { count: () => crates.length, box: (i, out) => (out.copy(crates[i]!), true) } satisfies SeeThroughMembers;
    // Seen once, its members are searched from the next frame.
    view.bitsFor(draw, camera);
    view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 16);
    view.fill(camera);
    expect(view.diagnostics().subjects[0]?.occluders).toBe(1);
    expect(fadeAt([0, 2.8, 2], FRONT, draw)).toBeGreaterThan(0);
    expect(fadeAt([2, 2.4, 1.5], [-1, 0, 0], draw)).toBe(0);
  });

  it('a subject walking in steps below the grains: a draw\'s bits follow it as a fresh view finds them', () => {
    const camera = pitched([0, 0.9, 0]);
    const settings = { ...ON, fadeTime: 0 };
    // A pillar model in front of x = 3, where the hero walks to.
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.6, 3, 0.6));
    pillar.position.set(3, 1.5, 2);
    pillar.updateMatrixWorld(true);
    const viewOf = (hero: THREE.Object3D): SeeThroughView => new SeeThroughView({ ...plain({ hero }), components: () => HERO, cameraTarget: () => 'hero' }, settings);
    const frame = (view: SeeThroughView, t: number): number => {
      view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, t);
      view.fill(camera);
      return view.bitsFor(pillar, camera);
    };
    const hero = new THREE.Object3D();
    const moving = viewOf(hero);
    let t = 0;
    expect(frame(moving, t)).toBe(0);
    for (let x = 0; x <= 3.0001; x += 0.03) {
      hero.position.x = x;
      hero.updateMatrixWorld(true);
      frame(moving, (t += 16));
    }
    const there = new THREE.Object3D();
    there.position.x = 3;
    there.updateMatrixWorld(true);
    const fresh = viewOf(there);
    expect(frame(fresh, 0)).not.toBe(0);
    expect(frame(moving, t + 16)).toBe(frame(fresh, 16));
  });

  it('a draw of many members whose members moved (its stamp changed): the boxes follow them', () => {
    const { view, camera } = occluderView();
    const crate = new THREE.Box3(new THREE.Vector3(3, 0, 1), new THREE.Vector3(4, 3, 2));
    let stamp = 0;
    const draw = new THREE.Mesh(new THREE.BoxGeometry(12, 3, 1));
    draw.position.set(0, 1.5, 1.5);
    draw.updateMatrixWorld(true);
    draw.userData[SEE_THROUGH_MEMBERS_KEY] = { count: () => 1, box: (_i, out) => (out.copy(crate), true), stamp: () => stamp } satisfies SeeThroughMembers;
    const frame = (t: number): number => {
      view.bitsFor(draw, camera);
      view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, t);
      view.fill(camera);
      return view.diagnostics().subjects[0]?.occluders ?? 0;
    };
    expect(frame(16)).toBe(0);
    // Moved in front of the hero without a new stamp: the bounds read stand (the provider says they did not change).
    crate.translate(new THREE.Vector3(-3.5, 0, 0));
    expect(frame(32)).toBe(0);
    // A new stamp searches again though the camera and the hero stand still (a script moved the instances).
    stamp += 1;
    expect(frame(48)).toBe(1);
    crate.translate(new THREE.Vector3(3.5, 0, 0));
    stamp += 1;
    expect(frame(64)).toBe(0);
  });

  it('hundreds of members of an instanced draw in front: every one fades, merged into the boxes by place, the same ones every frame', () => {
    const { view, camera, fadeAt } = occluderView();
    // A hedge of 600 small instanced bushes between the camera and the hero (6 deep, 10 across, 10 up).
    const bushes: THREE.Box3[] = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) for (let k = 0; k < 6; k++) bushes.push(new THREE.Box3(new THREE.Vector3(-0.5 + i * 0.1, j * 0.3, 1 + k * 0.1), new THREE.Vector3(-0.42 + i * 0.1, j * 0.3 + 0.25, 1.08 + k * 0.1)));
    const draw = new THREE.Mesh(new THREE.BoxGeometry(1, 3, 0.6));
    draw.position.set(0, 1.5, 1.3);
    draw.updateMatrixWorld(true);
    let stamp = 0;
    draw.userData[SEE_THROUGH_MEMBERS_KEY] = { count: () => bushes.length, box: (i, out) => (out.copy(bushes[i]!), true), stamp: () => stamp } satisfies SeeThroughMembers;
    view.bitsFor(draw, camera);
    view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 16);
    view.fill(camera);
    const found = view.diagnostics().subjects[0]!.occluders;
    expect(found).toBeGreaterThan(200);
    // A bush on the line of sight to the waist fades.
    expect(fadeAt([0.04, 1.03, 1.54], [0, 0, 0], draw)).toBeGreaterThan(0);
    // A moved stamp each frame searches the members again and finds the same occluders (the search's cost is a
    // bench's to report: a unit test's wall clock reads the host's load).
    for (let f = 0; f < 10; f++) {
      stamp += 1;
      view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 32 + f * 16);
      expect(view.diagnostics().subjects[0]!.occluders).toBe(found);
    }
    // The merge alone, over more boxes than it compares pairwise: every box is held by one of the merged ones.
    const many: PackedBox[] = bushes.map((b) => ({ min: b.min.clone(), max: b.max.clone(), nudge: 0, fade: 1 }));
    expect(many.length).toBeGreaterThan(MERGE_PAIRWISE * 10);
    mergeToFit(many, SEE_THROUGH_OCCLUDERS);
    expect(many).toHaveLength(SEE_THROUGH_OCCLUDERS);
    for (const a of bushes) expect(many.some((b) => b.min.x <= a.min.x && b.min.y <= a.min.y && b.min.z <= a.min.z && b.max.x >= a.max.x && b.max.y >= a.max.y && b.max.z >= a.max.z)).toBe(true);
  });

});

describe('a view\'s subjects', () => {
  const camera = perspective([0, 6, 10], [0, 1, 0]);
  const renderer = (): { contextNode: { value: Record<string, unknown>; needsUpdate: boolean; version: number } } => {
    const n = { value: {} as Record<string, unknown>, version: 0, set needsUpdate(v: boolean) { if (v) n.version++; }, get needsUpdate() { return false; } };
    return { contextNode: n };
  };

  it('off and never on: arms nothing and does nothing', () => {
    const r = renderer();
    const { view } = viewOf({ p: body(0, 0) }, 'p', { enabled: false });
    view.update(r, camera, 0);
    expect(r.contextNode.version).toBe(0);
    expect(Object.keys(r.contextNode.value)).toEqual([]);
    expect(view.diagnostics()).toEqual({ enabled: false, armed: false, subjects: [], leftOut: 0, searchMs: 0, cellsTruncated: 0 });
  });

  it('on: arms the renderer once (programs built ahead), follows the camera target and eases its fade in and out', () => {
    const r = renderer();
    const fadeTime = 0.1;
    const { view, precompiles } = viewOf({ p: body(0, 0) }, 'p', { ...ON, fadeTime });
    view.update(r, camera, 0);
    expect(r.contextNode.version).toBe(1);
    expect(precompiles()).toBe(1);
    // Not faded in yet: no subject drawn.
    expect(view.fill(camera)).toBe(0);
    view.update(r, camera, (fadeTime / 2) * 1000);
    expect(view.diagnostics().subjects).toEqual([{ id: 'p', slot: 0, fade: 0.5, occluders: 0 }]);
    expect(view.fill(camera)).toBe(1);
    expect(view.packed()[0]!.shape.w).toBeCloseTo(0.5 * ON.maxFade, 6);
    view.update(r, camera, fadeTime * 1000);
    view.fill(camera);
    expect(view.packed()[0]!.shape.w).toBeCloseTo(ON.maxFade, 6);
    // Off at run time: it fades out and the renderer stays armed (turning it back on builds nothing).
    view.set({ enabled: false });
    view.update(r, camera, fadeTime * 2000);
    expect(view.diagnostics().subjects).toEqual([]);
    expect(view.fill(camera)).toBe(0);
    view.set({ enabled: true });
    view.update(r, camera, fadeTime * 3000);
    expect(r.contextNode.version).toBe(1);
    expect(precompiles()).toBe(1);
    view.dispose();
    expect(r.contextNode.value).toEqual({});
  });

  it('follows what the game\'s scripts set over the host\'s settings, back to them on a new run; a page pin stands over both', () => {
    const r = renderer();
    let scripted: SeeThroughScripted | null = null;
    const objects = { p: body(0, 0), q: body(2, 0) };
    const deps = { ...plain(objects), components: () => ({}), cameraTarget: () => 'p', scripted: () => scripted };
    const view = new SeeThroughView(deps, { enabled: false, radius: 0.3 });
    view.update(r, camera, 0);
    expect(view.diagnostics().armed).toBe(false);
    // A script turns it on round q (a new object each step, as the worker's view arrives: applied once).
    scripted = { settings: { ...SEE_THROUGH_DEFAULTS, enabled: true, radius: 0.5 }, subjects: ['q'] };
    view.update(r, camera, 1000);
    expect(view.settings()).toMatchObject({ enabled: true, radius: 0.5 });
    expect(view.subjects()).toEqual(['q']);
    expect(view.diagnostics().subjects.map((s) => s.id)).toEqual(['q']);
    scripted = { settings: { ...scripted.settings }, subjects: ['q'] };
    view.update(r, camera, 2000);
    expect(r.contextNode.version).toBe(1);
    // A host change while a script's stands: kept for when the script's goes (a new run).
    view.set({ radius: 0.1 });
    expect(view.settings().radius).toBe(0.5);
    scripted = null;
    view.update(r, camera, 3000);
    expect(view.settings()).toMatchObject({ enabled: false, radius: 0.1 });
    expect(view.subjects()).toBeNull();
    // ?seethrough=off: never on, whatever the script says.
    const pinned = new SeeThroughView({ ...deps, pinned: false }, { enabled: true });
    scripted = { settings: { ...SEE_THROUGH_DEFAULTS, enabled: true }, subjects: null };
    const r2 = renderer();
    pinned.update(r2, camera, 0);
    expect(pinned.settings().enabled).toBe(false);
    expect(r2.contextNode.version).toBe(0);
    view.dispose();
    pinned.dispose();
  });

  it('sees no subject from any other camera (a bake, a thumbnail)', () => {
    const r = renderer();
    const { view } = viewOf({ p: body(0, 0) }, 'p', { ...ON, fadeTime: 0 });
    view.update(r, camera, 0);
    expect(view.fill(camera)).toBe(1);
    expect(view.fill(perspective([5, 5, 5], [0, 0, 0]))).toBe(0);
  });

  it('keeps the nearest subjects when more are asked for than the arrays hold, and says so once', () => {
    const objects: Record<string, THREE.Object3D> = {};
    const ids: string[] = [];
    for (let i = 0; i < SEE_THROUGH_SUBJECTS + 2; i++) {
      objects[`s${i}`] = body(0, 8 - i * 3);
      ids.push(`s${i}`);
    }
    const r = renderer();
    const { view, problems } = viewOf(objects, null, { ...ON, fadeTime: 0 });
    view.set({ subjects: ids });
    view.update(r, camera, 0);
    view.update(r, camera, 16);
    expect(problems).toEqual(['see_through_subjects']);
    expect(view.diagnostics().leftOut).toBe(2);
    expect(view.diagnostics().subjects.map((s) => s.id).sort()).toEqual(ids.slice(0, SEE_THROUGH_SUBJECTS).sort());
    // Back under the size: reported again only after it overflows again.
    view.set({ subjects: ids.slice(0, 2) });
    view.update(r, camera, 32);
    expect(view.diagnostics().leftOut).toBe(0);
  });

  it('never fades a subject (or what is under it) for itself, yet for another subject it stands in front of; opted-out objects never', () => {
    const a = body(0, 0);
    const b = body(0, -4);
    const sword = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1, 0.1));
    a.add(sword);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2));
    const r = renderer();
    const { view } = viewOf({ a, b }, null, { ...ON, fadeTime: 0 });
    view.set({ subjects: ['a', 'b'] });
    view.update(r, camera, 0);
    const all = 0b11;
    const slotOf = (id: string): number => view.diagnostics().subjects.find((s) => s.id === id)!.slot;
    expect(view.bitsFor(wall)).toBe(all);
    expect(view.bitsFor(a.children[0]!)).toBe(all & ~(1 << slotOf('a')));
    expect(view.bitsFor(sword)).toBe(all & ~(1 << slotOf('a')));
    expect(view.bitsFor(b.children[0]!)).toBe(all & ~(1 << slotOf('b')));
    applyObjectSeeThrough(wall, false);
    expect(objectSeeThrough(wall)).toBe(false);
    expect(view.bitsFor(wall)).toBe(0);
    // The marks are this frame's: a subject dropped next frame fades again for the others.
    view.set({ subjects: ['b'] });
    view.update(r, camera, 16);
    expect(view.bitsFor(a.children[0]!)).toBe(1 << slotOf('b'));
  });
});

describe('a view\'s fades end to end (its packs and per-draw bits through the CPU reference)', () => {
  const r = (): { contextNode: { value: Record<string, unknown>; needsUpdate: boolean } } => ({ contextNode: { value: {}, needsUpdate: false } });
  /** The fade `view` gives the pixel of drawable `o` at world point `p`. */
  const fadeOf = (view: SeeThroughView, camera: THREE.Camera, o: THREE.Object3D, p: readonly number[]): number => fadeAtWorld(camera, view.packed(), view.fill(camera), view.bitsFor(o), p);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(10, 4, 0.2));

  it('two subjects in one view: what is in front of each fades round each, and nothing between their circles', () => {
    const camera = perspective([0, 5, 12], [0, 1, -2]);
    const objects = { a: body(-4, 0), b: body(4, -4) };
    const { view } = viewOf(objects, null, { ...ON, fadeTime: 0 });
    view.set({ subjects: ['a', 'b'] });
    view.update(r(), camera, 0);
    expect(fadeOf(view, camera, wall, onRay(camera, [-4, 1.2, 0], 0.5))).toBeCloseTo(ON.maxFade, 6);
    expect(fadeOf(view, camera, wall, onRay(camera, [4, 1.2, -4], 0.5))).toBeCloseTo(ON.maxFade, 6);
    expect(fadeOf(view, camera, wall, onRay(camera, [0, 1.2, -2], 0.5))).toBe(0);
    // Behind either: solid.
    expect(fadeOf(view, camera, wall, onRay(camera, [-4, 1.2, 0], 1.1))).toBe(0);
    expect(fadeOf(view, camera, wall, onRay(camera, [4, 1.2, -4], 1.1))).toBe(0);
  });

  it('a subject in front of another fades for the one behind, never for itself; the one behind stays solid', () => {
    const camera = perspective([0, 4, 12], [0, 1, -3]);
    const objects = { a: body(0, 2), b: body(0, -3) };
    const { view } = viewOf(objects, null, { ...ON, fadeTime: 0 });
    view.set({ subjects: ['a', 'b'] });
    view.update(r(), camera, 0);
    const aMesh = objects.a.children[0]!;
    const bMesh = objects.b.children[0]!;
    // A's chest covers B on screen: it thins for B.
    expect(fadeOf(view, camera, aMesh, [0, 1.2, 2])).toBeCloseTo(ON.maxFade, 6);
    expect(fadeOf(view, camera, bMesh, [0, 1.2, -3])).toBe(0);
    // A alone as the subject: A never fades.
    view.set({ subjects: ['a'] });
    view.update(r(), camera, 16);
    expect(fadeOf(view, camera, aMesh, [0, 1.2, 2])).toBe(0);
  });
});

describe('a subject drawn in a batch or a merged cell', () => {
  const r = { contextNode: { value: {} as Record<string, unknown>, needsUpdate: false } };
  const camera = perspective([0, 6, 12], [0, 1, 0]);
  const drawnAlone = (m: THREE.Object3D): boolean => m.layers.mask === 1;

  /** One frame as the adapter runs it: subjects marked, batches grouped, the view followed. */
  const frame = (view: SeeThroughView, b: ReturnType<typeof createAutoBatcher>, t: number): void => {
    view.beforeBatch(camera);
    b.update(camera);
    view.update(r, camera, t);
  };

  it('leaves its batch while it is a subject (so it never fades itself) and goes back after', () => {
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry(0.6, 1.8, 0.6);
    const mat = new THREE.MeshStandardMaterial();
    const boxes: Record<string, THREE.Mesh> = {};
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(i * 2 - 5, 0.9, 0);
      m.userData[BATCH_KEY] = true;
      scene.add(m);
      boxes[`s${i}`] = m;
    }
    const b = createAutoBatcher(scene);
    for (const m of Object.values(boxes)) b.listed(m);
    const view = new SeeThroughView({ ...plain(boxes), components: () => ({}), cameraTarget: () => 's0', regroup: (o) => b.touch(o) }, { ...ON, fadeTime: 0 });
    frame(view, b, 0);
    const s0 = boxes['s0']!;
    expect(batchRefusal(s0)).toBe('see-through subject');
    expect(drawnAlone(s0)).toBe(true);
    expect(Object.values(boxes).filter(drawnAlone)).toEqual([s0]);
    expect(view.bitsFor(s0)).toBe(0);
    const batch = b.drawOf(boxes['s1']!)!;
    expect(view.bitsFor(batch)).toBe(1);
    // Off: it fades out, its slot frees, then it rejoins its batch.
    view.set({ enabled: false });
    frame(view, b, 16);
    frame(view, b, 32);
    expect(batchRefusal(s0)).toBeNull();
    expect(drawnAlone(s0)).toBe(false);
    expect(b.drawOf(s0)).toBe(batch);
    view.dispose();
    b.dispose();
  });

  it('a sprite goes to a batch of its own instead, which is never faded for it', () => {
    const scene = new THREE.Scene();
    const [quad, page] = [new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial()];
    const sprites: Record<string, THREE.Mesh> = {};
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(quad, page);
      m.position.set(i * 2 - 2, 0.9, 0);
      m.userData[BATCH_KEY] = true;
      m.userData[SPRITE_ROW_KEY] = i;
      scene.add(m);
      sprites[`s${i}`] = m;
    }
    const b = createAutoBatcher(scene);
    for (const m of Object.values(sprites)) b.listed(m);
    const drawOf = (m: THREE.Mesh): THREE.Object3D | null => b.drawOf(m);
    const view = new SeeThroughView({ ...plain(sprites), components: () => ({}), cameraTarget: () => 's0', regroup: (o) => b.touch(o), drawOf }, { ...ON, fadeTime: 0 });
    frame(view, b, 0);
    const [own, shared] = [drawOf(sprites['s0']!)!, drawOf(sprites['s1']!)!];
    expect(Object.values(sprites).filter(drawnAlone)).toEqual([]);
    expect(own).not.toBe(shared);
    expect(drawOf(sprites['s2']!)).toBe(shared);
    expect([view.bitsFor(own), view.bitsFor(shared)]).toEqual([0, 1]);
    // Off: it shares again, and nothing is left of the batch it had.
    view.set({ enabled: false });
    frame(view, b, 16);
    frame(view, b, 32);
    expect(drawOf(sprites['s0']!)).toBe(shared);
    expect(own.parent).toBeNull();
    view.dispose();
    b.dispose();
  });

  it('only the subjects that hold a slot leave their batches: more named than slots keep the farthest batched', () => {
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry(0.6, 1.8, 0.6);
    const mat = new THREE.MeshStandardMaterial();
    const boxes: Record<string, THREE.Mesh> = {};
    const n = SEE_THROUGH_SUBJECTS + 3;
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(0, 0.9, 8 - i * 3);
      m.userData[BATCH_KEY] = true;
      m.updateMatrixWorld(true);
      scene.add(m);
      boxes[`s${i}`] = m;
    }
    const b = createAutoBatcher(scene);
    for (const m of Object.values(boxes)) b.listed(m);
    const view = new SeeThroughView({ ...plain(boxes), components: () => ({}), cameraTarget: () => null, regroup: (o) => b.touch(o) }, { ...ON, fadeTime: 0 });
    view.set({ subjects: Object.keys(boxes) });
    frame(view, b, 0);
    const alone = Object.keys(boxes).filter((id) => batchRefusal(boxes[id]!) === 'see-through subject');
    expect(alone.sort()).toEqual(Object.keys(boxes).slice(0, SEE_THROUGH_SUBJECTS).sort());
    expect(view.diagnostics().subjects.map((x) => x.id).sort()).toEqual(alone.sort());
    view.dispose();
    b.dispose();
  });

  it('leaves its merged cell while it is a subject; a mesh loaded under it later follows; dispose gives it back', () => {
    const scene = new THREE.Scene();
    const mat = new THREE.MeshLambertMaterial();
    const props: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1 + i * 0.1, 1), mat);
      m.position.set(i * 2, 0.5, 0);
      m.userData[BATCH_KEY] = true;
      m.userData[STATIC_KEY] = 'scene-a';
      m.updateMatrixWorld(true);
      scene.add(m);
      props.push(m);
    }
    const b = createAutoBatcher(scene);
    for (const m of props) b.listed(m);
    b.update(camera);
    expect(props.filter(drawnAlone)).toEqual([]);
    const subject = props[0]!;
    const view = new SeeThroughView({ ...plain({ p: subject }), components: () => ({}), cameraTarget: () => 'p', regroup: (o) => b.touch(o) }, { ...ON, fadeTime: 0 });
    frame(view, b, 0);
    expect(props.filter(drawnAlone)).toEqual([subject]);
    expect(view.bitsFor(subject)).toBe(0);
    const cell = b.drawOf(props[1]!)!;
    expect(cell).not.toBeNull();
    expect(view.bitsFor(cell)).toBe(1);
    // A part attached under the subject later (a model that finished loading) is marked too.
    const part = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), mat);
    part.userData[BATCH_KEY] = true;
    subject.add(part);
    frame(view, b, 16);
    expect(batchRefusal(part)).toBe('see-through subject');
    view.dispose();
    expect(batchRefusal(subject)).toBeNull();
    expect(batchRefusal(part)).toBeNull();
    b.dispose();
  });
});

describe('subjects in the engine\'s entity hierarchy (the render graph)', () => {
  const r = { contextNode: { value: {} as Record<string, unknown>, needsUpdate: false } };
  const camera = perspective([0, 6, 10], [0, 1, 0]);

  /** A prefab-shaped hero (a controller root drawing nothing, its model a child entity holding a sword entity), a crate prefab root with a child model, and a wall. */
  function world() {
    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => false);
    const place = (id: string, parent: string | null, p: readonly number[]): void => {
      graph.addEntity(id, parent);
      graph.world.setLocal(id, p, [0, 0, 0, 1], [1, 1, 1]);
    };
    // The capsule (1.8 m, the default) is centred on the root: its feet on the floor.
    place('hero', null, [0, 0.9, 0]);
    place('hero-model', 'hero', [0, 0, 0]);
    place('sword', 'hero-model', [0.4, 0.2, 0]);
    place('crate', null, [3, 0, 0]);
    place('crate-model', 'crate', [0, 0.6, 0]);
    place('wall', null, [0, 1.5, 4]);
    const mesh = (id: string, w: number, h: number, d: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial());
      graph.nodeFor(id)!.add(m);
      return m;
    };
    const meshes = { model: mesh('hero-model', 0.6, 1.8, 0.6), sword: mesh('sword', 0.1, 1, 0.1), crate: mesh('crate-model', 1.2, 1.2, 1.2), wall: mesh('wall', 8, 3, 0.2) };
    graph.update();
    const components: Record<string, unknown> = { hero: { controller: {} } };
    const view = (target: string): SeeThroughView => new SeeThroughView({ ...seeThroughEntitiesOf(graph), components: (id) => components[id] ?? {}, cameraTarget: () => target }, { ...ON, fadeTime: 0 });
    return { graph, meshes, view };
  }

  it('a controller root whose model is a child entity is a subject, sized by its capsule; its model and the item its model holds never fade for it', () => {
    const { graph, meshes, view } = world();
    expect(graph.node('hero')).toBeUndefined();
    const v = view('hero');
    v.beforeBatch(camera);
    v.update(r, camera, 0);
    expect(v.diagnostics().subjects).toEqual([{ id: 'hero', slot: 0, fade: 1, occluders: 0 }]);
    expect(v.bitsFor(meshes.model, camera)).toBe(0);
    expect(v.bitsFor(meshes.sword, camera)).toBe(0);
    expect(v.bitsFor(meshes.wall, camera)).toBe(1);
    // The wall in front of its chest fades; at its knees it stays (the capsule's half height, 0.9 m).
    const count = v.fill(camera);
    const fadeAt = (o: THREE.Object3D, p: readonly number[]): number => fadeAtWorld(camera, v.packed(), count, v.bitsFor(o, camera), p);
    expect(fadeAt(meshes.wall, onRay(camera, [0, 1.4, 0], 0.6))).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAt(meshes.wall, [0, 0.5, 4])).toBe(0);
  });

  it('a prefab root without a controller (the editor preview\'s pick) is sized by what its child entities draw', () => {
    const { meshes, view } = world();
    const v = view('crate');
    v.beforeBatch(camera);
    v.update(r, camera, 0);
    expect(v.diagnostics().subjects).toEqual([{ id: 'crate', slot: 0, fade: 1, occluders: 0 }]);
    expect(v.bitsFor(meshes.crate, camera)).toBe(0);
    // Its circle centres on the child's box (1.2 m: the half-height plane at 0.6 m).
    const count = v.fill(camera);
    expect(fadeAtWorld(camera, v.packed(), count, 1, onRay(camera, [3, 0.9, 0], 0.6))).toBeCloseTo(ON.maxFade, 6);
    // In front of it just under and just over that plane.
    expect(fadeAtWorld(camera, v.packed(), count, 1, [3, 0.55, 1])).toBe(0);
    expect(fadeAtWorld(camera, v.packed(), count, 1, [3, 0.65, 1])).toBeGreaterThan(0);
  });

  it('a child entity given to another parent leaves its old one\'s subject', () => {
    const { graph, meshes, view } = world();
    graph.addEntity('sword', 'crate');
    graph.update();
    const v = view('hero');
    v.beforeBatch(camera);
    v.update(r, camera, 0);
    expect(graph.subtreeNodes('hero').map((n) => n.entityId)).toEqual(['hero-model']);
    expect(v.bitsFor(meshes.sword)).toBe(1);
    graph.removeEntity('hero-model');
    expect(graph.subtreeNodes('hero')).toEqual([]);
  });
});

describe('the per-object opt-out', () => {
  it('is read from the entity\'s components and keeps batches apart', () => {
    expect(seeThroughOfComponents({ model: {} })).toBe(true);
    expect(seeThroughOfComponents({ model: { seeThrough: false } })).toBe(false);
    const geo = new THREE.BoxGeometry();
    const mat = new THREE.MeshStandardMaterial();
    const a = new THREE.Mesh(geo, mat);
    const b = new THREE.Mesh(geo, mat);
    a.userData[BATCH_KEY] = true;
    b.userData[BATCH_KEY] = true;
    b.userData[SEE_THROUGH_KEY] = false;
    expect(batchKey(batchKeyParts(a)!, null, 16)).not.toBe(batchKey(batchKeyParts(b)!, null, 16));
  });
});

/** A renderer armed by a view (its context holds the view; a build reads it). */
function armed(view?: SeeThroughView): { renderer: ReturnType<typeof wgslRenderer>; view: SeeThroughView } {
  const renderer = wgslRenderer();
  const v = view ?? new SeeThroughView({ ...plain({}), components: () => ({}), cameraTarget: () => null }, ON);
  v.update(renderer, new THREE.PerspectiveCamera(), 0);
  return { renderer, view: v };
}

const fragmentOf = (wgsl: string): string => wgsl.slice(wgsl.indexOf('@fragment'));

describe('the see-through programs', () => {
  it('an unarmed renderer builds every material kind as before see-through existed', async () => {
    // The step is on three's prototypes from here on (as in any page with a view that armed).
    armed();
    const defs = [...SHADER_TYPE_MATERIALS, ...Object.entries(PLAIN_GRAPHS).map(([id, g]) => graphDef(`graph-${id}`, g))];
    const { scene, meshes } = await libraryScene(defs);
    const renderer = wgslRenderer();
    const now: Record<string, string> = {};
    for (const [id, m] of Object.entries(meshes)) now[id] = digestOf(wgslOf(renderer, scene, m));
    expect(now).toEqual({ ...SHADER_TYPE_WGSL, ...Object.fromEntries(Object.entries(PLAIN_GRAPH_WGSL).map(([k, v]) => [`graph-${k}`, v])) });
  });

  it('an armed renderer builds the mask into every material kind, beside the material\'s own mask', async () => {
    const defs = [...SHADER_TYPE_MATERIALS, ...Object.entries(PLAIN_GRAPHS).map(([id, g]) => graphDef(`graph-${id}`, g))];
    const { scene, meshes } = await libraryScene(defs);
    const geo = new THREE.SphereGeometry(1, 8, 6);
    const extra: Record<string, THREE.Mesh> = {
      classicStandard: new THREE.Mesh(geo, new THREE.MeshStandardMaterial()),
      classicLambert: new THREE.Mesh(geo, new THREE.MeshLambertMaterial()),
      classicBasic: new THREE.Mesh(geo, new THREE.MeshBasicMaterial()),
    };
    // Instanced copies (the engine's batches and instance sets draw through instance columns).
    const inst = createAttributeInstancedMesh(geo, new THREE.MeshStandardMaterial(), 16);
    inst.count = 2;
    inst.markChanged();
    extra['instanced'] = inst.mesh;
    // A skinned mesh (its bones bound).
    const skinGeo = new THREE.BoxGeometry(1, 2, 1);
    const count = skinGeo.getAttribute('position').count;
    skinGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    skinGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4));
    const skinned = new THREE.SkinnedMesh(skinGeo, new THREE.MeshStandardMaterial());
    const bone = new THREE.Bone();
    skinned.add(bone);
    skinned.bind(new THREE.Skeleton([bone]));
    extra['skinned'] = skinned;
    // A material with a mask of its own (a terrain's holes, a cut-away fade).
    const own = new MeshStandardNodeMaterial();
    (own as unknown as { maskNode: unknown }).maskNode = TSL.uv().x.greaterThan(0.5);
    extra['ownMask'] = new THREE.Mesh(geo, own as unknown as THREE.Material);
    for (const m of Object.values(extra)) scene.add(m);
    const { renderer } = armed();
    const plain = wgslRenderer();
    // Skinning asks the device how large a uniform buffer may be (no device here).
    for (const r of [renderer, plain]) (r as unknown as { backend: { capabilities: { getUniformBufferLimit(): number } } }).backend.capabilities.getUniformBufferLimit = () => 65536;
    for (const [id, m] of Object.entries({ ...meshes, ...extra })) {
      const withMask = fragmentOf(wgslOf(renderer, scene, m));
      expect(withMask, id).toContain('discard');
      expect(withMask, id).toContain('seeThroughFade');
      expect(withMask, id).not.toBe(fragmentOf(wgslOf(plain, scene, m)));
    }
    // The material's own mask stays (two discards: its own and see-through's).
    expect(fragmentOf(wgslOf(renderer, scene, extra['ownMask']!)).match(/discard/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('builds the CPU reference\'s own steps (one set of steps, two sets of operations): each slot\'s circle unrolled once', async () => {
    const { scene, meshes } = await libraryScene(SHADER_TYPE_MATERIALS.slice(0, 1));
    const { renderer } = armed();
    const count = (r: ReturnType<typeof wgslRenderer>): number => fragmentOf(wgslOf(r, scene, meshes['standard']!)).match(/smoothstep\(/g)?.length ?? 0;
    expect(count(renderer) - count(wgslRenderer())).toBe(SEE_THROUGH_SUBJECTS);
  });

  it('a still draw of a classic material is refreshed in the frames its subject bits change, and only then', () => {
    const scene = litScene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshLambertMaterial());
    mesh.position.set(0, 1.4, 4);
    mesh.updateMatrixWorld(true);
    scene.add(mesh);
    const objects: Record<string, THREE.Object3D> = { a: body(0, 0) };
    const camera = perspective([0, 6, 10], [0, 1, 0]);
    const view = new SeeThroughView({ ...plain(objects), components: () => ({}), cameraTarget: () => 'a', prebuild: true }, { ...ON, enabled: false, fadeTime: 0 });
    const { renderer } = armed(view);
    // Three's own answer for a still draw of a material without nodes after its first frame: nothing to refresh.
    const proto = Object.getPrototypeOf(observerOf(wgslRenderer(), scene, mesh)) as { needsRefresh: unknown };
    const real = proto.needsRefresh;
    proto.needsRefresh = (): number => 0;
    const observer = observerOf(renderer, scene, mesh);
    const draw = { object: mesh, camera };
    const refresh = (): number => observer.needsRefresh(draw, {});
    try {
      view.update(renderer, camera, 0);
      expect(refresh()).toBe(2);
      expect(refresh()).toBe(0);
      // A subject arrives: its bits change once.
      view.set({ enabled: true });
      view.update(renderer, camera, 16);
      expect(view.bitsFor(mesh, camera)).toBe(1);
      expect(refresh()).toBe(2);
      view.update(renderer, camera, 32);
      expect(refresh()).toBe(0);
      view.set({ enabled: false });
      view.update(renderer, camera, 48);
      expect(refresh()).toBe(2);
      expect(refresh()).toBe(0);
    } finally {
      proto.needsRefresh = real;
    }
  });

  it('builds no mask into the shadow pass, colourless draws or draws over everything', () => {
    const { renderer } = armed();
    const scene = litScene();
    const geo = new THREE.BoxGeometry();
    const shadowPass = new NodeMaterial();
    (shadowPass as unknown as { isShadowPassMaterial: boolean }).isShadowPassMaterial = true;
    const colourless = new THREE.MeshBasicMaterial({ colorWrite: false });
    const overlay = new THREE.MeshBasicMaterial({ depthTest: false });
    for (const m of [shadowPass as unknown as THREE.Material, colourless, overlay]) {
      const mesh = new THREE.Mesh(geo, m);
      scene.add(mesh);
      expect(wgslOf(renderer, scene, mesh)).not.toContain('seeThroughFade');
    }
  });

  it('subjects and settings are uniforms: changing them builds the same program', async () => {
    const objects: Record<string, THREE.Object3D> = { a: body(0, 0), b: body(2, -3) };
    const camera = perspective([0, 6, 10], [0, 1, 0]);
    const view = new SeeThroughView({ ...plain(objects), components: () => ({}), cameraTarget: () => 'a' }, ON);
    const { renderer } = armed(view);
    const { scene, meshes } = await libraryScene(SHADER_TYPE_MATERIALS.slice(0, 1));
    const m = meshes['standard']!;
    // The first build also builds the boxes' shader function and numbers the uniforms from there; every build after is the same.
    wgslOf(renderer, scene, m);
    const before = wgslOf(renderer, scene, m);
    view.set({ subjects: ['a', 'b'], radius: 0.5, softness: 0.1, maxFade: 0.5, depthMargin: 1 });
    view.update(renderer, camera, 100);
    expect(wgslOf(renderer, scene, m)).toBe(before);
  });

  it('a prebuilding view arms at its first frame while off, so turning it on later builds no program again', async () => {
    const objects: Record<string, THREE.Object3D> = { a: body(0, 0) };
    const camera = perspective([0, 6, 10], [0, 1, 0]);
    const deps = { ...plain(objects), components: () => ({}), cameraTarget: () => 'a', prebuild: true };
    const view = new SeeThroughView(deps);
    const renderer = wgslRenderer();
    view.update(renderer, camera, 0);
    expect(view.diagnostics()).toMatchObject({ enabled: false, armed: true, subjects: [] });
    const { scene, meshes } = await libraryScene(SHADER_TYPE_MATERIALS.slice(0, 1));
    const m = meshes['standard']!;
    // As above: the first build also builds the boxes' function.
    wgslOf(renderer, scene, m);
    const off = wgslOf(renderer, scene, m);
    expect(fragmentOf(off)).toContain('seeThroughFade');
    // Off, nothing fades: no draw takes a subject's bit (the programs skip the mask).
    expect(view.bitsFor(m)).toBe(0);
    const ctx = (renderer as unknown as { contextNode: { version: number } }).contextNode;
    const version = ctx.version;
    view.set({ enabled: true });
    view.update(renderer, camera, 100);
    expect(ctx.version).toBe(version);
    expect(wgslOf(renderer, scene, m)).toBe(off);
    expect(view.bitsFor(m)).not.toBe(0);
    // A page pinned off never arms, prebuilt or not.
    const pinned = new SeeThroughView({ ...deps, pinned: false });
    pinned.update(wgslRenderer(), camera, 0);
    expect(pinned.diagnostics().armed).toBe(false);
  });
});

describe("a voxel world's cells: see-through and cut-away of the cells its world chose", () => {
  const UP = [0, 1, 0];
  // The box the world's cells are given in round the hero (feet 0 at the origin: see-through-cells.ts's corner).
  const ORIGIN = [-24, -12, -24] as const;
  const E = SEE_THROUGH_MASK_EDGE;
  const idx = (x: number, y: number, z: number): number => x - ORIGIN[0] + E * (y - ORIGIN[1] + E * (z - ORIGIN[2]));
  const cellList = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): number[] => {
    const out: number[] = [];
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(idx(x, y, z));
    return out;
  };
  const set = (see: number[], cut: SeeThroughCut | null = null): SeeThroughCellSet => ({ origin: ORIGIN, see: Uint32Array.from(see.sort((a, b) => a - b)), cut });
  /** Cut-away's columns x0…x1, z0…z1 (world cells, inclusive) from cell `head` up, as the world answers them. */
  const columns = (x0: number, x1: number, z0: number, z1: number, head: number): SeeThroughCut => {
    const width = x1 - x0 + 1;
    const depth = z1 - z0 + 1;
    return { x: x0, z: z0, width, depth, head, columns: new Uint8Array(width * depth).fill(1), count: width * depth };
  };
  // Room A's roof over the hero is the slab at 3–3.5 m (cells y 6); the next house's roof at x 6.2 m (cell 12) is not chosen.
  const ROOF_A = cellList(-2, 1, 6, 6, -2, 1);
  const ROOM_B_ROOF = [6.2, 3.5, 0];
  /** A view round the hero over one chunk draw of the world (a room draw), its world answering `cells` for slot 0, after two frames. */
  function cellView(cells: SeeThroughCellSet | null, opts: { cut?: boolean; camera?: THREE.Camera; settings?: Partial<SeeThroughSettings> } = {}) {
    const hero = new THREE.Object3D();
    hero.updateMatrixWorld(true);
    const asked: (SeeThroughFocus | null)[][] = [];
    const rooms = { focus: (f: readonly (SeeThroughFocus | null)[]) => void asked.push([...f]), room: () => null, cells: (k: number) => (k === 0 ? cells : null) };
    const camera = opts.camera ?? perspective([0, 10, 4], [0, 1, 0]);
    const view = new SeeThroughView({ ...plain({ hero }), components: () => HERO, cameraTarget: () => 'hero', rooms: () => rooms, ...(opts.cut !== undefined ? { pinnedCut: opts.cut } : {}) }, { ...ON, fadeTime: 0, radius: 0.6, ...opts.settings });
    view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 0);
    view.update({ contextNode: { value: {}, needsUpdate: false } }, camera, 16);
    const count = view.fill(camera);
    const chunk = new THREE.Mesh(new THREE.BoxGeometry(16, 8, 16));
    chunk.position.set(2, 2, 0);
    chunk.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    chunk.updateMatrixWorld(true);
    const fadeAt = (world: readonly number[], normal: readonly number[], draw: THREE.Object3D = chunk): number => {
      const bits = view.bitsFor(draw, camera);
      const v = new THREE.Vector3(world[0]!, world[1]!, world[2]!).applyMatrix4(camera.matrixWorldInverse);
      const w = view.wholeFadesFor(draw, camera);
      return seeThroughFadeAt([v.x, v.y, v.z], view.packed(), count, bits, { world: [world[0]!, world[1]!, world[2]!], normal: [normal[0]!, normal[1]!, normal[2]!], whole: [w.x, w.y, w.z, w.w], boxes: view.packedBoxes(), cells: view.packedCells() });
    };
    return { view, camera, chunk, fadeAt, asked };
  }

  it('asks the world for the subject\'s cells: where its body stands, the eye, the circle\'s size and cut-away', () => {
    const { asked, camera } = cellView(null, { cut: true });
    const f = asked.at(-1)![0]!;
    expect(f.centre).toEqual([0, 0.9, 0]);
    expect(f.eye).toEqual(camera.position.toArray());
    expect(f.circle).toBeGreaterThan(1);
    expect(f.cut).toBe(true);
    expect(cellView(null).asked.at(-1)![0]!.cut).toBe(false);
  });

  it('see-through: the world\'s draw thins only in its chosen cells, faded over a cell at their edge; never as a whole, never under half the subject\'s height', () => {
    // A floor cell chosen by mistake still never fades: the steps' half-height rule stands.
    const { fadeAt, chunk, view, camera } = cellView(set([...ROOF_A, idx(1, -1, 1)]));
    expect(fadeAt([0.3, 3.5, 0.4], UP)).toBeCloseTo(ON.maxFade, 6);
    expect(fadeAt(ROOM_B_ROOF, UP)).toBe(0);
    // At the edge of the chosen run (x 1 m: chosen cells end) the fade is half, a cell further on none: no hard squares.
    const edge = fadeAt([1, 3.5, 0.75], UP);
    expect(edge).toBeGreaterThan(0.2 * ON.maxFade);
    expect(edge).toBeLessThan(0.8 * ON.maxFade);
    expect(fadeAt([1.6, 3.5, 0.75], UP)).toBe(0);
    expect(view.bitsFor(chunk, camera) & 1).toBe(0);
    expect(view.bitsFor(chunk, camera) & SEE_THROUGH_CELL_BIT).not.toBe(0);
    expect(fadeAt([0.75, 0, 0.75], UP)).toBe(0);
  });

  it('cut-away: the cut columns are left out wherever they are on screen, to any height; the cells below the head, the floor and the next house stay', () => {
    // A small circle: the cut does not need it. The room's columns and its east wall (x 2–2.5 m) from the head (1.8 m: cell 3) up.
    const cut = columns(-4, 4, -4, 3, 3);
    const { fadeAt, view } = cellView(set([], cut), { cut: true, settings: { radius: 0.05 } });
    expect(view.packedCells().cutFades[0]).toBe(1);
    expect(fadeAt([0.3, 3.5, 0.4], UP)).toBe(1);
    expect(fadeAt([1.9, 3.5, 1.4], UP)).toBe(1);
    expect(fadeAt([2.5, 2.2, 0.2], [1, 0, 0])).toBe(1);
    expect(fadeAt([2.5, 1.2, 0.2], [1, 0, 0])).toBe(0);
    expect(fadeAt([0.5, 0, 0.5], UP)).toBe(0);
    expect(fadeAt(ROOM_B_ROOF, UP)).toBe(0);
    // A storey far over the subject (40 m up, past any box round it) is cut as the first one over its head.
    expect(fadeAt([0.3, 40.2, 0.4], UP)).toBe(1);
    // Cut-away off: the same cells are not cut.
    expect(cellView(set([], cut), { settings: { radius: 0.05 } }).fadeAt([0.3, 3.5, 0.4], UP)).toBe(0);
  });

  it('cut-away cuts placed models in the cut columns from the head up (a lamp, a bed upstairs), as the room\'s own draws; below the head and outside they stay', () => {
    const cut = columns(-4, 4, -4, 3, 3);
    const { fadeAt, view, camera } = cellView(set([], cut), { cut: true, settings: { radius: 0.05 } });
    const model = (x: number, y: number, z: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4));
      m.position.set(x, y, z);
      m.updateMatrixWorld(true);
      return m;
    };
    // A lamp on the storey above (its floor at 3.5 m): cut on every face, as the floor it stands on.
    const lamp = model(1, 3.8, -1);
    expect(view.bitsFor(lamp, camera) & SEE_THROUGH_CUT_CELL_BIT).not.toBe(0);
    expect(fadeAt([1, 4, -1], UP, lamp)).toBe(1);
    expect(fadeAt([1.2, 3.8, -1], [1, 0, 0], lamp)).toBe(1);
    // A chair on the subject's own floor, under the head: drawn.
    const chair = model(1, 0.3, -1);
    expect(fadeAt([1, 0.5, -1], UP, chair)).toBe(0);
    // A model past the room's columns (the next house): no cut bit, drawn.
    const next = model(6.2, 3.8, 0);
    expect(view.bitsFor(next, camera) & SEE_THROUGH_CUT_CELL_BIT).toBe(0);
    expect(fadeAt([6.2, 4, 0], UP, next)).toBe(0);
    // Cut-away off: the lamp stays.
    const off = cellView(set([], cut), { settings: { radius: 0.05 } });
    expect(off.fadeAt([1, 4, -1], UP, model(1, 3.8, -1))).toBe(0);
  });

  it('an answer the world\'s read bound stopped is said in the diagnostics (the cut still taken whole)', () => {
    const cut = columns(-4, 4, -4, 3, 3);
    const { view, fadeAt } = cellView({ ...set(ROOF_A, cut), truncated: true }, { cut: true, settings: { radius: 0.05 } });
    const d = view.diagnostics();
    expect(d.cellsTruncated).toBe(1);
    expect(d.subjects[0]!.cells).toMatchObject({ truncated: true, cut: cut.count });
    expect(fadeAt([0.3, 3.5, 0.4], UP)).toBe(1);
    expect(cellView(set(ROOF_A, cut), { cut: true }).view.diagnostics().cellsTruncated).toBe(0);
  });

  it('a room wider than the column band is held a texel to several columns: cut whole, never short of its own columns', () => {
    // 300 columns across (150 m): two columns a texel.
    const wide = columns(-150, 149, -150, 149, 3);
    expect(wide.width).toBeGreaterThan(SEE_THROUGH_CUT_EDGE);
    const { fadeAt } = cellView(set([], wide), { cut: true, settings: { radius: 0.05 } });
    for (const x of [-74.9, -40, 0.3, 40, 74.6]) expect(fadeAt([x, 3.5, 70.3], UP)).toBe(1);
    expect(fadeAt([75.6, 3.5, 0.3], UP)).toBe(0);
  });

  it('with no cells (outdoors, not known yet) the world\'s draw takes no cell bit; a draw far from the cells\' box takes none, one with no bounds of its own does', () => {
    const none = cellView(null, { cut: true });
    expect(none.view.bitsFor(none.chunk, none.camera) & SEE_THROUGH_CELL_BIT).toBe(0);
    expect(none.fadeAt([0.3, 3.5, 0.4], UP)).toBe(0);
    const { view, camera } = cellView(set(ROOF_A));
    const far = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    far.position.set(40, 1, 40);
    far.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    far.updateMatrixWorld(true);
    expect(view.bitsFor(far, camera) & SEE_THROUGH_CELL_BIT).toBe(0);
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
    inst.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    inst.updateMatrixWorld(true);
    expect(view.bitsFor(inst, camera) & SEE_THROUGH_CELL_BIT).not.toBe(0);
    // In the cells' box but out of a small circle: no thinning bit (its pixels read nothing); while the slot cuts, the cut bit.
    const aside = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    aside.position.set(8, 1, -8);
    aside.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    aside.updateMatrixWorld(true);
    const small = cellView(set(ROOF_A, columns(-20, 20, -20, 20, 3)), { settings: { radius: 0.05 } });
    expect(small.view.bitsFor(aside, small.camera) & (SEE_THROUGH_CELL_BIT | SEE_THROUGH_CUT_CELL_BIT)).toBe(0);
    const cutting = cellView(set(ROOF_A, columns(-20, 20, -20, 20, 3)), { cut: true, settings: { radius: 0.05 } });
    expect(cutting.view.bitsFor(aside, cutting.camera) & SEE_THROUGH_CUT_CELL_BIT).not.toBe(0);
    expect(cutting.view.bitsFor(aside, cutting.camera) & SEE_THROUGH_CELL_BIT).toBe(0);
    // A draw outside the cut's columns takes no cut bit.
    const narrow = cellView(set(ROOF_A, columns(-4, 4, -4, 3, 3)), { cut: true, settings: { radius: 0.05 } });
    expect(narrow.view.bitsFor(aside, narrow.camera) & SEE_THROUGH_CUT_CELL_BIT).toBe(0);
  });
});

