/**
 * Who cloth gives way to (spring-touch.ts): every object with an `interactor` and every picture's subjects, the same that
 * press into the interaction field (interactors.ts), but taken from the objects themselves, so they are there on WebGL 2
 * too.
 *
 * - Each is an upright capsule from its feet to its top, as wide as the body itself: its player controller's or its
 *   character body's, else what fits its meshes as they stand at rest. The interactor's radius is not it: foliage gives
 *   way before anybody reaches it, cloth only to who is there.
 * - One that is longer than it is wide (a cow) is that much longer. What has no bones is the box it draws (a cart, a
 *   crate), or as round as it is (a barrel, a ball).
 * - Somebody's hands and feet reach past that: hands to the sides, and ahead and behind as far as they swing and step at
 *   the pace they go. That is a second body, as high as hands are.
 * - A figure is where it is drawn, not where its object is: a matching motion takes it up to a step from there.
 * - They are looked at once a page frame, where their objects stand in it. One that stands where it stood, or too far off
 *   for any cloth there to give way, costs a look at its matrix.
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
/** How far over the ground a figure is drawn from where its object stands (m, in the world), into `out`. */
export type Astray = (id: string, out: THREE.Vector3) => void;
/** Whether nothing gives way to anybody at a place; `was`: who stands there was looked at in the last frame. */
export type TooFar = (at: THREE.Vector3, was: boolean) => boolean;

/** How wide somebody is for their height at least: of a figure at rest with its arms out to its sides only the depth says it, and a flat one's not even that. */
const FIGURE_WIDTH = 1 / 3;
/** The edges of what is a box are this round (m): no cloth bends sharper over them. */
const EDGE_M = 0.05;
/** Something is round when no part of it is further from its middle than this times half its width: a box's corners are 1.4 times. */
const ROUND = 1.1;
/** What is no taller than this many times its radius has no legs to walk on and no hands: a ball, a hovering thing. */
const LEGS = 3;
/** Hands hang this far from the middle of a body, as a share of its radius, but no further than this share of its height. */
const HANDS_OUT = 1.25;
const HANDS_OUT_MOST = 0.21;
/** How high they are (a share of its height): while it stands or walks, and in full run. */
const HANDS_HIGH = 0.62;
const HANDS_HIGHEST = 0.8;
/** Somebody who goes twice their height in a second runs; one who goes one does not. */
const RUNS = 2;
/** How far hands and feet reach past a body ahead and behind for each m/s it walks (s), and at most (a share of its height): somebody in full run. */
const STRIDE_S = 0.17;
const STRIDE_MOST = 0.2;
/** How soon a stride is as long as the speed says (1/s). */
const STRIDE_RATE = 10;
/** What is drawn takes the body along from this far on (m): somebody who breathes sways, and nothing near them needs to stir. */
const LEASH_M = 0.01;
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

/** What an object draws, in its own frame: the box round its meshes as they stand at rest. */
interface Drawn {
  readonly box: THREE.Box3;
  /** Whether they are a figure's (with bones). */
  figure: boolean;
  /** Whether it is round seen from above. */
  round: boolean;
}

/** How large a body is where it stands, and how it is turned (an angle about up, from +Z). */
interface Size {
  radius: number;
  height: number;
  side: number;
  along: number;
  turn: number;
  /** Whether it goes on two legs: it has hands, and feet that stride. */
  walks: boolean;
}

interface Body extends TouchBody {
  radius: number;
  height: number;
  readonly flat: { side: number; along: number; was: number; now: number };
  /** The box it went through since the last frame. */
  readonly swept: THREE.Box3;
}

interface Presser {
  readonly id: string;
  components: unknown;
  given: Given | null;
  /** Else: what it draws. */
  readonly drawn: Drawn;
  /** Frames until its meshes are looked at again. */
  due: number;
  /** Its object's matrix when its bodies were last placed, and how far from there it is drawn. */
  readonly at: THREE.Matrix4;
  readonly astray: THREE.Vector3;
  /** The body itself, and its hands and feet; the box they went through since the last frame (empty: it has no size). */
  body: Body | null;
  limbs: Body | null;
  readonly swept: THREE.Box3;
  /** How fast it goes over the ground (m/s), as its stride has it. */
  readonly pace: THREE.Vector2;
  moving: boolean;
  frame: number;
}

const _m = new THREE.Matrix4();
const _back = new THREE.Matrix4();
const _box = new THREE.Box3();
const _sphere = new THREE.Sphere();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _size = new THREE.Vector3();
const _way = new THREE.Vector3();
const _pace = new THREE.Vector2();
const _astray = new THREE.Vector3();
const _is: Size = { radius: 0, height: 0, side: 0, along: 0, turn: 0, walks: false };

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

/** What the visible meshes under `nodes` are together as they stand at rest, in the frame of the object that stands at `m`. (Not from the meshes' own world matrices: a figure nobody sees is not posed.) */
function measure(m: THREE.Matrix4, nodes: readonly THREE.Object3D[], out: Drawn): void {
  out.box.makeEmpty();
  out.figure = false;
  _back.copy(m).invert();
  const parts: { readonly geometry: THREE.BufferGeometry; readonly at: THREE.Matrix4 }[] = [];
  for (const node of nodes) {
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
      out.figure ||= skinned;
      const at = relativeTo(mesh, node).premultiply(node.matrixWorld).premultiply(_back);
      out.box.union(_box.copy(box).applyMatrix4(at));
      parts.push({ geometry: mesh.geometry, at: at.clone() });
    });
  }
  out.round = !out.figure && !out.box.isEmpty() && isRound(out.box, parts);
}

/** Whether what these meshes draw together, `box` round it, has no corners seen from above. */
function isRound(box: THREE.Box3, parts: readonly { readonly geometry: THREE.BufferGeometry; readonly at: THREE.Matrix4 }[]): boolean {
  box.getCenter(_p);
  box.getSize(_size).multiplyScalar(0.5);
  const half = Math.max(_size.x, _size.z);
  if (Math.min(_size.x, _size.z) * ROUND < half) return false;
  return parts.every(({ geometry, at }) => {
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    const { center, radius } = _sphere.copy(geometry.boundingSphere!).applyMatrix4(at);
    const tall = _box.copy(geometry.boundingBox!).applyMatrix4(at).getSize(_s).y / 2;
    // Its furthest corner is at its top or its foot, or it is as wide in its middle as it is anywhere.
    const reach = Math.max(Math.sqrt(Math.max(0, radius * radius - tall * tall)), Math.max(_s.x, _s.z) / 2);
    return Math.hypot(center.x - _p.x, center.z - _p.z) + reach <= half * ROUND;
  });
}

export class ClothBodies {
  private readonly pressers = new Map<string, Presser>();
  private readonly boxes: THREE.Box3[] = [];
  private stirs = 0;
  private frame = 0;
  private seconds = 0;

  /** Where the bodies of this page frame, `seconds` after the last, are: the objects with an interactor `d` has, and `subjects`, but for those `far` off. */
  look(d: ClothBodyDeps, subjects: Iterable<string>, seconds: number, far: TooFar, astray?: Astray): void {
    this.frame += 1;
    this.seconds = seconds;
    this.stirs = 0;
    for (const id of subjects) this.one(id, d, far, astray);
    for (const id of d.interactors()) this.one(id, d, far, astray);
    for (const [id, p] of this.pressers) {
      if (p.frame === this.frame) continue;
      this.stir(p.swept);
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
    for (const { id, body, limbs, swept } of this.pressers.values()) {
      if (!swept.intersectsBox(box) || but(id)) continue;
      if (body?.swept.intersectsBox(box) === true) out.push(body);
      if (limbs?.swept.intersectsBox(box) === true) out.push(limbs);
    }
  }

  private stir(box: THREE.Box3): void {
    if (box.isEmpty()) return;
    while (this.boxes.length <= this.stirs) this.boxes.push(new THREE.Box3());
    this.boxes[this.stirs]!.copy(box);
    this.stirs += 1;
  }

  private one(id: string, d: ClothBodyDeps, far: TooFar, astray: Astray | undefined): void {
    const have = this.pressers.get(id);
    if (have?.frame === this.frame || !d.matrix(id, _m) || far(_p.setFromMatrixPosition(_m), have !== undefined)) return;
    const components = d.components(id);
    const own = (components as { interactor?: InteractorComponent } | undefined)?.interactor;
    if ((d.written?.(id)?.strength ?? own?.strength ?? INTERACTOR_DEFAULTS.strength) <= 0) return;
    const p: Presser = have ?? { id, components: undefined, given: null, drawn: { box: new THREE.Box3(), figure: false, round: false }, due: 0, at: new THREE.Matrix4(), astray: new THREE.Vector3(), body: null, limbs: null, swept: new THREE.Box3(), pace: new THREE.Vector2(), moving: false, frame: 0 };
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
    if (p.given === null && (moved || p.body === null) && (p.due -= 1) <= 0) {
      p.due = MEASURE_FRAMES;
      measure(_m, d.drawn(id), p.drawn);
      moved = true;
    }
    if (astray !== undefined) {
      astray(id, _astray);
      const off = _astray.distanceTo(p.astray);
      if (off > LEASH_M) {
        p.astray.lerp(_astray, 1 - LEASH_M / off);
        moved = true;
      }
    }
    if (moved || p.moving) this.place(p, moved);
  }

  /** An object's bodies where its matrix `_m` has it; `moved` false: it came to stand there the frame before, or its last stride has not ended yet. */
  private place(p: Presser, moved: boolean): void {
    p.moving = moved;
    p.at.copy(_m);
    sized(p);
    const there = _is.radius > 0 && _is.height > 0;
    const x = _p.x + p.astray.x, y = _p.y - _is.height / 2, z = _p.z + p.astray.z;
    const walked = there && p.body !== null && Math.hypot(x - p.body.to.x, z - p.body.to.z) <= INTERACTOR_JUMP_M;
    // Where it was, and is no more.
    if (!walked) this.stir(p.swept);
    if (!there) {
      p.body = p.limbs = null;
      p.swept.makeEmpty();
      return;
    }
    if (!walked) p.pace.set(0, 0);
    else if (this.seconds > 0) p.pace.lerp(_pace.set(x - p.body!.to.x, z - p.body!.to.z).divideScalar(this.seconds), 1 - Math.exp(-STRIDE_RATE * this.seconds));
    p.body = move(p.body, p.id, x, y, z, walked);
    p.swept.copy(p.body.swept);
    if (_is.walks) {
      // (It goes on until its last stride has come to its end.)
      if (reachOut(p.pace)) p.moving = true;
      p.limbs = move(p.limbs, p.id, x, y, z, walked);
      p.swept.union(p.limbs.swept);
    } else p.limbs = null;
    if (p.moving) this.stir(p.swept);
  }
}

/** From how large a body is, `_is`, to how far its hands and feet reach at its pace; whether they stride. */
function reachOut(way: THREE.Vector2): boolean {
  const { radius, height } = _is;
  const pace = way.length();
  _is.radius = Math.max(radius, Math.min(radius * HANDS_OUT, height * HANDS_OUT_MOST));
  _is.height = height * Math.max(HANDS_HIGH, HANDS_HIGHEST * Math.min(1, pace / (height * RUNS)));
  _is.along = Math.max(0, radius + Math.min(height * STRIDE_MOST, pace * STRIDE_S) - _is.radius);
  if (_is.along === 0) return false;
  _is.turn = Math.atan2(way.x, way.y);
  return true;
}

/** `have`, or a new body, as `_is` has it, its feet now at (x, y, z); `walked`: it went there from where it was. */
function move(have: Body | null, id: string, x: number, y: number, z: number, walked: boolean): Body {
  const b: Body = have ?? { id, from: new THREE.Vector3(), to: new THREE.Vector3(), radius: 0, height: 0, flat: { side: 0, along: 0, was: 0, now: 0 }, swept: new THREE.Box3() };
  b.from.copy(b.to);
  b.to.set(x, y, z);
  b.radius = _is.radius;
  b.height = _is.height;
  const { flat } = b;
  flat.side = _is.side;
  flat.along = _is.along;
  // Turned half about it is the same: it turned the shorter way.
  flat.was = flat.now + Math.PI * Math.round((_is.turn - flat.now) / Math.PI);
  flat.now = _is.turn;
  if (have === null || !walked) {
    b.from.copy(b.to);
    flat.was = flat.now;
  }
  sweep(b);
  return b;
}

/** How large an object is where `_m` has it, into `_is`; its middle into `_p`. */
function sized({ given, drawn }: Presser): void {
  _m.decompose(_p, _q, _s);
  _is.side = _is.along = 0;
  _is.walks = false;
  _way.set(0, 0, 1).applyQuaternion(_q);
  _is.turn = Math.atan2(_way.x, _way.z);
  if (given !== null) {
    const wide = Math.max(Math.abs(_s.x), Math.abs(_s.z));
    _p.copy(given.centre).applyMatrix4(_m);
    _is.radius = given.radius * wide;
    _is.height = given.height * Math.abs(_s.y);
    _is.along = (given.length / 2 - given.radius) * wide;
    _is.walks = _is.along <= 0 && _is.height > LEGS * _is.radius;
    return;
  }
  _is.radius = _is.height = 0;
  if (drawn.box.isEmpty()) return;
  drawn.box.getSize(_size).multiply(_s);
  _size.set(Math.abs(_size.x), Math.abs(_size.y), Math.abs(_size.z));
  drawn.box.getCenter(_p).applyMatrix4(_m);
  const upright = _way.set(0, 1, 0).applyQuaternion(_q).y > UPRIGHT;
  const ball = drawn.round && Math.max(_size.x, _size.y, _size.z) < ROUND * Math.min(_size.x, _size.y, _size.z);
  // One that lies or leans is as large as the box round it as it does.
  if (!upright && !ball) {
    _box.copy(drawn.box).applyMatrix4(_m).getSize(_size);
    _is.turn = 0;
  }
  const { x, y, z } = _size;
  _is.height = y;
  if (drawn.figure && upright && x >= z) {
    // A figure's arms are out to its sides at rest, and not when it walks.
    _is.radius = Math.min(x, Math.max(z, y * FIGURE_WIDTH)) / 2;
    _is.walks = y > LEGS * _is.radius;
    return;
  }
  _is.radius = drawn.figure || ball || (drawn.round && upright) ? Math.min(x, z) / 2 : Math.min(EDGE_M, x / 2, z / 2);
  if (ball) return;
  _is.side = x / 2 - _is.radius;
  _is.along = z / 2 - _is.radius;
}

/** The box a body went through since the last frame. */
function sweep({ from, to, radius: r, height, flat: { side, along, was, now }, swept }: Body): void {
  const turned = was !== now, far = Math.hypot(side, along);
  const cos = Math.abs(Math.cos(now)), sin = Math.abs(Math.sin(now));
  const x = r + (turned ? far : side * cos + along * sin), z = r + (turned ? far : side * sin + along * cos);
  swept.min.set(Math.min(from.x, to.x) - x, Math.min(from.y, to.y), Math.min(from.z, to.z) - z);
  swept.max.set(Math.max(from.x, to.x) + x, Math.max(from.y, to.y) + height, Math.max(from.z, to.z) + z);
}
