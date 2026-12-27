/**
 * Who cloth gives way to (spring-touch.ts): every object with an `interactor` and every picture's subjects, the same that
 * press into the interaction field (interactors.ts), but taken from the objects themselves, so they are there on WebGL 2
 * too.
 *
 * - Each is an upright capsule from its feet to its top, as wide as the body itself: its player controller's or its
 *   character body's, else what fits its meshes as they stand at rest. The interactor's radius is not it: foliage gives
 *   way before anybody reaches it, cloth only to who is there.
 * - One that is longer than it is wide (a cow, a cart) is a row of them.
 * - They are looked at once a page frame, where their objects stand in it. One that stands where it stood costs a look at
 *   its matrix.
 *
 * What a body disturbs is told as boxes (`stirred`): where one went since the last frame, came to be, or was before it left.
 */
import { characterBodyOf, controllerCapsuleOf, controllerCapsuleOffsetZ, INTERACTOR_DEFAULTS, type InteractorComponent } from '@thirdlight/project-model';
import * as THREE from 'three';

import { relativeTo } from './character-parts';
import { INTERACTOR_JUMP_M, type InteractorDeps } from './interactors';
import type { TouchBody } from './spring-touch';

/** Where a picture's scene has the objects that press. */
export type ClothBodyDeps = Pick<InteractorDeps, 'matrix' | 'drawn' | 'components' | 'interactors' | 'written'>;

/** A row's bodies stand this far apart, in their radii: its sides are as good as straight. */
const ROW_STEP = 1;
/** How wide somebody is for their height at least: of a figure at rest with its arms out to its sides only the depth says it, and a flat one's not even that. */
const FIGURE_WIDTH = 1 / 3;
/** Leaning less than this (the upward part of its own upright) an object stands as it was made. */
const UPRIGHT = 0.9;
/** Frames between two looks at how large what an object draws is: a model comes, a hat is put on. */
const MEASURE_FRAMES = 60;

/** The size components give: a capsule in the object's frame, `length` along its z axis. */
interface Given {
  readonly centre: THREE.Vector3;
  readonly radius: number;
  readonly height: number;
  readonly length: number;
}

interface Body extends TouchBody {
  radius: number;
  height: number;
  /** The box it went through since the last frame. */
  readonly swept: THREE.Box3;
}

interface Presser {
  readonly id: string;
  components: unknown;
  given: Given | null;
  /** Else: the box round its meshes at rest, in its own frame, and whether they are a figure's (with bones). */
  readonly box: THREE.Box3;
  figure: boolean;
  /** Frames until its meshes are looked at again. */
  due: number;
  /** Its object's matrix when its bodies were last placed. */
  readonly at: THREE.Matrix4;
  bodies: Body[];
  moving: boolean;
  frame: number;
}

const _m = new THREE.Matrix4();
const _back = new THREE.Matrix4();
const _box = new THREE.Box3();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _size = new THREE.Vector3();
const _along = new THREE.Vector3();
const _up = new THREE.Vector3();

/** What an object's components say of its size (null: nothing). */
function givenBy(components: unknown): Given | null {
  const c = components as { controller?: unknown; characterBody?: unknown } | undefined;
  if (c?.controller !== undefined) {
    const { radius, height, offset } = controllerCapsuleOf(c.controller);
    return { centre: new THREE.Vector3(offset[0], offset[1], controllerCapsuleOffsetZ(c.controller)), radius, height, length: 2 * radius };
  }
  if (c?.characterBody === undefined) return null;
  const { radius, height, length, offset } = characterBodyOf(c.characterBody);
  return { centre: new THREE.Vector3(...offset), radius, height, length };
}

/**
 * The box round the visible meshes under `drawn` as they stand at rest, in the frame of the object that stands at `m`;
 * whether any of them has bones. (Not from the meshes' own world matrices: a figure nobody sees is not posed.)
 */
function measure(m: THREE.Matrix4, drawn: readonly THREE.Object3D[], out: THREE.Box3): boolean {
  out.makeEmpty();
  let figure = false;
  _back.copy(m).invert();
  for (const node of drawn) {
    node.traverseVisible((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.isMesh !== true || mesh.geometry === undefined) return;
      const skinned = mesh.isSkinnedMesh === true;
      let box = skinned ? mesh.boundingBox : null;
      if (box === null) {
        if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
        box = mesh.geometry.boundingBox;
      }
      if (box === null || box.isEmpty()) return;
      figure ||= skinned;
      out.union(_box.copy(box).applyMatrix4(relativeTo(mesh, node).premultiply(node.matrixWorld).premultiply(_back)));
    });
  }
  return figure;
}

export class ClothBodies {
  private readonly pressers = new Map<string, Presser>();
  private readonly boxes: THREE.Box3[] = [];
  private stirs = 0;
  private frame = 0;

  /** Where the bodies of this page frame are: the objects with an interactor `d` has, and `subjects`. */
  look(d: ClothBodyDeps, subjects: Iterable<string>): void {
    this.frame += 1;
    this.stirs = 0;
    for (const id of subjects) this.one(id, d);
    for (const id of d.interactors()) this.one(id, d);
    for (const [id, p] of this.pressers) {
      if (p.frame === this.frame) continue;
      for (const b of p.bodies) this.stir(b.swept);
      this.pressers.delete(id);
    }
  }

  /** Nothing gives way to them any more. */
  clear(): void {
    this.pressers.clear();
    this.stirs = 0;
  }

  /** The places where a body went, came or left in this frame. */
  stirred(fn: (box: THREE.Box3) => void): void {
    for (let i = 0; i < this.stirs; i += 1) fn(this.boxes[i]!);
  }

  /** The bodies that were in `box` in this frame, less those of the objects `but` names, into `out`. */
  within(box: THREE.Box3, but: (id: string) => boolean, out: TouchBody[]): void {
    for (const p of this.pressers.values()) {
      let asked = false;
      for (const b of p.bodies) {
        if (!b.swept.intersectsBox(box)) continue;
        if (!asked && but(p.id)) break;
        asked = true;
        out.push(b);
      }
    }
  }

  private stir(box: THREE.Box3): void {
    while (this.boxes.length <= this.stirs) this.boxes.push(new THREE.Box3());
    this.boxes[this.stirs]!.copy(box);
    this.stirs += 1;
  }

  private one(id: string, d: ClothBodyDeps): void {
    const have = this.pressers.get(id);
    if (have?.frame === this.frame || !d.matrix(id, _m)) return;
    const components = d.components(id);
    const own = (components as { interactor?: InteractorComponent } | undefined)?.interactor;
    if ((d.written?.(id)?.strength ?? own?.strength ?? INTERACTOR_DEFAULTS.strength) <= 0) return;
    const p = have ?? { id, components: undefined, given: null, box: new THREE.Box3(), figure: false, due: 0, at: new THREE.Matrix4(), bodies: [], moving: false, frame: 0 };
    if (have === undefined) this.pressers.set(id, p);
    p.frame = this.frame;
    let moved = have === undefined || !_m.equals(p.at);
    if (p.components !== components) {
      p.components = components;
      p.given = givenBy(components);
      p.due = 0;
      moved = true;
    }
    // What moves may be another size by now, and what has none yet may have got its model.
    if (p.given === null && (moved || p.bodies.length === 0) && (p.due -= 1) <= 0) {
      p.due = MEASURE_FRAMES;
      p.figure = measure(_m, d.drawn(id), p.box);
      moved = true;
    }
    if (moved || p.moving) this.place(p, moved);
  }

  /** An object's bodies where its matrix `_m` has it; `moved` false: it came to stand there the frame before. */
  private place(p: Presser, moved: boolean): void {
    p.moving = moved;
    if (!moved) {
      for (const b of p.bodies) {
        b.from.copy(b.to);
        sweep(b);
      }
      return;
    }
    p.at.copy(_m);
    const { radius, height, reach } = this.sized(p);
    const n = radius > 0 && height > 0 ? 1 + Math.ceil(reach / (ROW_STEP * radius)) : 0;
    for (const b of p.bodies.splice(n)) this.stir(b.swept);
    for (let i = 0; i < n; i += 1) {
      const t = n === 1 ? 0 : i / (n - 1) - 0.5;
      const x = _p.x + _along.x * reach * t, y = _p.y - height / 2, z = _p.z + _along.z * reach * t;
      let b = p.bodies[i];
      const walked = b !== undefined && Math.hypot(x - b.to.x, z - b.to.z) <= INTERACTOR_JUMP_M;
      if (b === undefined) p.bodies.push((b = { id: p.id, from: new THREE.Vector3(), to: new THREE.Vector3(), radius, height, swept: new THREE.Box3() }));
      else if (!walked) this.stir(b.swept);
      b.from.copy(b.to);
      b.to.set(x, y, z);
      if (!walked) b.from.copy(b.to);
      b.radius = radius;
      b.height = height;
      this.stir(sweep(b));
    }
  }

  /** An object's size where `_m` has it: how wide and tall it is, its middle in `_p`, and how much longer than wide, along `_along`. */
  private sized(p: Presser): { radius: number; height: number; reach: number } {
    _m.decompose(_p, _q, _s);
    const { given } = p;
    if (given !== null) {
      const wide = Math.max(Math.abs(_s.x), Math.abs(_s.z));
      _p.copy(given.centre).applyMatrix4(_m);
      level(_along.set(0, 0, 1));
      return { radius: given.radius * wide, height: given.height * Math.abs(_s.y), reach: (given.length - 2 * given.radius) * wide };
    }
    if (p.box.isEmpty()) return { radius: 0, height: 0, reach: 0 };
    const upright = _up.set(0, 1, 0).applyQuaternion(_q).y > UPRIGHT;
    // One that lies or leans is as large as the box round it as it does.
    if (upright) p.box.getSize(_size).multiply(_s);
    else _box.copy(p.box).applyMatrix4(_m).getSize(_size);
    _size.set(Math.abs(_size.x), Math.abs(_size.y), Math.abs(_size.z));
    p.box.getCenter(_p).applyMatrix4(_m);
    const { x, y, z } = _size;
    // A figure's arms are out to its sides at rest, and not when it walks.
    if (p.figure && upright && x >= z) return { radius: Math.min(x, Math.max(z, y * FIGURE_WIDTH)) / 2, height: y, reach: 0 };
    _along.set(x > z ? 1 : 0, 0, x > z ? 0 : 1);
    if (upright) level(_along);
    return { radius: Math.min(x, z) / 2, height: y, reach: Math.abs(x - z) };
  }
}

/** A way in an object's own frame (its turn in `_q`) as it runs over the ground. */
function level(way: THREE.Vector3): void {
  way.applyQuaternion(_q).setY(0);
  if (way.lengthSq() > 0) way.normalize();
}

/** The box a body went through since the last frame. */
function sweep({ from, to, radius: r, height, swept }: Body): THREE.Box3 {
  swept.min.set(Math.min(from.x, to.x) - r, Math.min(from.y, to.y), Math.min(from.z, to.z) - r);
  swept.max.set(Math.max(from.x, to.x) + r, Math.max(from.y, to.y) + height, Math.max(from.z, to.z) + r);
  return swept;
}
