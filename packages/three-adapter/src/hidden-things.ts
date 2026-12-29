/**
 * Things something stands in front of are left out of the view on the page (occlusion culling's depth pyramid path, WebGPU).
 *
 * What is tested whole (occlusion-whole.ts) and what is copied (occlusion-instances.ts) is tested in the frame it is
 * drawn in, and what is hidden still costs the page its draw: the card finds that it draws nothing. That pays for
 * what has many triangles. A town has a thousand small things of its own (a sign, a barrel, a car's windows) whose
 * draw costs all there is to them. Here the page itself leaves them out: a dispatch after the pyramid asks for all of
 * them at once, by their boxes, and its answer is read back and used in the frames after. What was hidden in two answers
 * running is not listed, not prepared and not drawn; one answer that it may be seen brings it back.
 *
 * An answer is some frames old when it is used, so the question is a harder one: hidden from everywhere the eye may be
 * until then (hidden-things-rule.ts), and, of a thing that moves, everywhere it may be. An answer the eye outran is
 * not used, nor is one of a thing that moved otherwise than it did: then all is drawn, as without this.
 *
 * Only the view's two passes leave things out: they cast their shadows as before, and every other camera sees them.
 *
 * What is no draw of its own (an effect's play, a lamp's reach) is asked for as a ball ({@link HiddenThings.ball}).
 */
import * as THREE from 'three';
import { ReadbackBuffer, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import { pageFlagOn } from '@thirdlight/shared';

import { releaseReadback, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { readbackOwner } from './frame-parts';
import { HiddenDispatch } from './hidden-things-dispatch';
import { gradeNeeded, wayFor } from './hidden-things-rule';
import { occludeeKindOf } from './occludees';
import type { DepthPyramid } from './occlusion-pyramid';
import type { Resting } from './resting';
import { DRAWN_WITHIN_KEY, vertexReachOf } from './vertex-reach';
import { keptFromOcclusion } from './view-hidden';
import type { WorldSphere } from './world-sphere';

/** The page flag that has everything in view drawn that is not tested otherwise (`?hiddenThings=off`: a diagnostic comparison). */
export const HIDDEN_THINGS_URL_PARAM = 'hiddenThings';

/** The most things asked for. */
export const THINGS = 8192;
/** Floats a thing's box takes: least corner and 1, greatest corner and 0. */
const BOX_FLOATS = 8;
/** An answer older than this (frames) is not used. */
const OLDEST = 8;
/** The reads of answers under way at a time. */
const READS = 3;
/** Things at rest that are looked at for the first time in a frame, at most. */
const NEW_AT_REST = 64;
/** Geometries are measured in a frame until so many of their points were read; the things of the others are asked for in a later one. */
const MEASURED_A_FRAME = 8192;
/** How often (frames) things not seen for long give their places back, and what is long. */
const SWEEP_FRAMES = 256;
const FORGET_FRAMES = 1200;
/** A ball that grew by more than this share at once is another. */
const GROWS = 1.2;
const NOWHERE = [0, 0, 0, 0, 0, 0, 0, 0];

/** A thing's place in the arrays, and what it was given for. */
export interface Thing {
  readonly of: HiddenThings;
  /** (-1: it is never left out.) */
  slot: number;
  material: unknown;
  materialVersion: number;
  geometry: unknown;
  /** The sphere's version its box was made from, and where that was. */
  version: number;
  x: number;
  y: number;
  z: number;
  /** Its material moves its vertices, so far as it says at each frame. */
  sways: boolean;
  /** It moved in the last frame it was asked for: its box holds where it is going. */
  moving: boolean;
}

/** A geometry's box, and the positions it was made from (`own` false: they are written again and again). */
interface OwnBox {
  positions: unknown;
  version: number;
  readonly box: THREE.Box3;
  own: boolean;
}

/** An asked question: the frame, how many things, from where, the way the eye was going from there, how far along which it was hidden is the answer. */
interface Asked {
  readonly frame: number;
  readonly count: number;
  readonly camera: THREE.Camera;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly way: THREE.Vector3;
}

const _box = new THREE.Box3();

/** By scene: who asks for its things. */
const asking = new WeakMap<THREE.Object3D, HiddenThings>();

/** Who asks for the things of `scene` (null: its frames are not drawn on the depth pyramid's path: nothing is known to be hidden). */
export function hiddenThingsOf(scene: THREE.Object3D): HiddenThings | null {
  return asking.get(scene) ?? null;
}

/** A ball of the world that is asked for like a thing. */
export interface HiddenBall {
  /** It is there from now on (its radius with all that shows of it); told in each frame it moves, at the latest every {@link FORGET_FRAMES}. */
  put(x: number, y: number, z: number, radius: number): void;
  /** Whether nothing of it is seen by `camera`, the view's (its world matrix up to date), nor will be in the next frames. */
  hidden(camera: THREE.Camera): boolean;
  /** It is asked for no more. */
  release(): void;
}

const versionOf = (m: THREE.Material | THREE.Material[]): number => (Array.isArray(m) ? m.reduce((n, x) => n + x.version, 0) : m.version);

/** Whether `m` is drawn only where it is nearer than what is there (what shows through walls is never hidden by them). */
function hiddenByDepth(m: THREE.Material | THREE.Material[]): boolean {
  if (Array.isArray(m)) return m.every(hiddenByDepth);
  const nodes = m as THREE.Material & { depthNode?: unknown; vertexNode?: unknown };
  return m.depthTest && (m.depthFunc === THREE.LessEqualDepth || m.depthFunc === THREE.LessDepth) && (nodes.depthNode ?? null) === null && (nodes.vertexNode ?? null) === null;
}

export class HiddenThings {
  /** Whether things are left out at all (a diagnostic switch). */
  on = pageFlagOn(globalThis.location?.search ?? '', HIDDEN_THINGS_URL_PARAM);
  /** Things left out of the frame being drawn, and of the last whole one. */
  private left = 0;
  leftOut = 0;
  /** Points of geometries read in this frame. */
  private measured = 0;
  private frame = 0;
  /** Slots given so far, and those given back. */
  private used = 0;
  private readonly back: number[] = [];
  private readonly things: (Pick<Thing, 'slot' | 'material'> | undefined)[] = [];
  private readonly boxes = new StorageBufferAttribute(new Float32Array(THINGS * BOX_FLOATS), 4);
  private readonly answers = new StorageBufferAttribute(new Uint32Array(THINGS), 1);
  /** By slot: from how much of the eye's way (hidden-things-rule.ts's grades) the last answer said hidden, and both of the last two did, the first frame whose question is about what is there now, and the last it was in view. */
  private readonly said = new Uint8Array(THINGS);
  private readonly sure = new Uint8Array(THINGS);
  private readonly since = new Int32Array(THINGS);
  private readonly seen = new Int32Array(THINGS);
  /** Slots a sweep took back, for the rows of those at rest to hear of. */
  private readonly taken = new Uint8Array(THINGS);
  private swept = false;
  /** The slots whose boxes were written since the last question. */
  private dirtyFrom = THINGS;
  private dirtyTo = 0;
  private readonly ownBoxes = new WeakMap<THREE.BufferGeometry, OwnBox>();
  private readonly dispatch: HiddenDispatch;
  private readonly idle: ReadbackBuffer[] = [];
  private reads = 0;
  /** The last answer's question, and the grade of it that holds for the frame being drawn (0: none). */
  private answered: Asked | null = null;
  private needs = 0;
  /** The question of the frame being drawn (null: none), and a dispatch that runs for the first time. */
  private asking: Asked | null = null;
  private fresh: N | null = null;
  /** The frames from a question to its answer, lately at most. */
  private delay = 2;
  /** The eye in the last frame, and how it went in each of the last ones. */
  private eye: { camera: THREE.Camera; x: number; y: number; z: number } | null = null;
  private readonly ways = [0, 1, 2, 3].map(() => new THREE.Vector3());
  private failed = false;
  private disposed = false;

  constructor(private readonly renderer: WebGPURenderer) {
    this.boxes.name = 'tl-hidden-boxes';
    this.answers.name = 'tl-hidden-answers';
    this.dispatch = new HiddenDispatch(renderer, this.boxes, this.answers);
  }

  /** A picture of `scene` seen by `camera` is about to be listed: how much of the last answer it takes. */
  begin(scene: THREE.Object3D, camera: THREE.Camera): void {
    asking.set(scene, this);
    this.frame += 1;
    this.left = this.measured = 0;
    const e = camera.matrixWorld.elements;
    const [x, y, z] = [e[12]!, e[13]!, e[14]!];
    const was = this.eye?.camera === camera ? this.eye : null;
    const went = this.ways[this.frame % this.ways.length]!;
    if (was === null) went.set(0, 0, 0);
    else went.set(x - was.x, y - was.y, z - was.z);
    this.eye = { camera, x, y, z };
    // (Where the eye looks does not matter: what is hidden from a place is hidden however one turns there. Two views in turns are never answered.)
    this.needs = was === null ? 0 : this.neededAt(camera);
    if (this.frame % SWEEP_FRAMES === 0) this.sweep();
  }

  /** The grade of the last answer that holds for `camera` where it is now (0: none). */
  private neededAt(camera: THREE.Camera): number {
    const a = this.answered;
    if (!this.on || a === null || a.camera !== camera || this.frame - a.frame > OLDEST) return 0;
    const e = camera.matrixWorld.elements;
    return gradeNeeded([e[12]! - a.x, e[13]! - a.y, e[14]! - a.z], a.way.toArray());
  }

  /** Where the eye is likely to be until an answer to a question asked now is used: on as it went in the last frames, as fast as in the fastest of them. */
  private wayAhead(): THREE.Vector3 {
    const way = new THREE.Vector3();
    let fastest = 0;
    for (const w of this.ways) {
      way.add(w);
      fastest = Math.max(fastest, w.length());
    }
    return way.setLength(wayFor(fastest, this.delay + 2));
  }

  /** A ball to ask for, wherever it is put (without a place while all are given: it is never hidden). */
  ball(): HiddenBall {
    const held: Pick<Thing, 'slot' | 'material'> = { slot: -1, material: null };
    const at = { x: Number.NaN, y: 0, z: 0, r: 0, put: 0 };
    return {
      put: (x, y, z, r) => {
        if (this.disposed) return;
        if (held.slot < 0) {
          const slot = this.newSlot(held);
          if (slot < 0) return;
          held.slot = slot;
          at.x = Number.NaN;
        }
        const { slot } = held;
        this.seen[slot] = this.frame;
        if (at.x === x && at.y === y && at.z === z && at.r === r) return;
        const [dx, dy, dz] = [x - at.x, y - at.y, z - at.z];
        // (One frame's way at most is foreseen: what jumped, or is new, is somewhere else than any answer says.)
        const goes = this.frame - at.put <= 1 && Math.hypot(dx, dy, dz) <= Math.max(1, r) && r <= at.r * GROWS;
        if (!goes) {
          this.since[slot] = this.frame + 1;
          this.said[slot] = this.sure[slot] = 0;
        }
        const n = goes ? this.delay + 2 : 0;
        this.write(slot, x - r + Math.min(0, dx * n || 0), y - r + Math.min(0, dy * n || 0), z - r + Math.min(0, dz * n || 0), x + r + Math.max(0, dx * n || 0), y + r + Math.max(0, dy * n || 0), z + r + Math.max(0, dz * n || 0));
        Object.assign(at, { x, y, z, r, put: this.frame });
      },
      hidden: (camera) => held.slot >= 0 && !this.disposed && this.isSure(held.slot, this.neededAt(camera)),
      release: () => {
        if (held.slot >= 0) this.giveBack(held.slot);
      },
    };
  }

  /** Whether what is at `slot` was hidden, in two answers running, from as much of the way as `needs` says. */
  private isSure(slot: number, needs: number): boolean {
    return needs > 0 && this.sure[slot]! >= needs;
  }

  /** Whether `o`, in the view by its `sphere`, is to be left out of it. */
  hides(o: THREE.Object3D, sphere: WorldSphere): boolean {
    if (!this.on) return false;
    const m = o as THREE.Mesh;
    let t = sphere.thing;
    if (t === null || t.of !== this) t = sphere.thing = this.thing();
    const { material, geometry } = m;
    if (t.material !== material || t.geometry !== geometry || t.materialVersion !== versionOf(material)) this.look(t, m, sphere);
    const { slot } = t;
    if (slot < 0) return false;
    if (t.version !== sphere.version || t.moving || t.sways) this.place(t, m, sphere);
    this.seen[slot] = this.frame;
    if (!this.isSure(slot, this.needs) || !hiddenByDepth(material) || keptFromOcclusion(m)) return false;
    this.left += 1;
    return true;
  }

  /** The same of those at rest that are in view (`marks` 1): those to be left out are none of them (0). None is touched but once. */
  hidesResting(resting: Resting): void {
    if (!this.on) return;
    if (resting.askedBy !== this) {
      resting.askedBy = this;
      resting.slots.fill(0);
    }
    const { count, marks, slots, objects } = resting;
    if (this.swept) {
      this.swept = false;
      for (let row = 0; row < count; row += 1) if (slots[row]! > 0 && this.taken[slots[row]! - 1] === 1) slots[row] = 0;
      this.taken.fill(0);
    }
    const { seen, needs, frame } = this;
    let fresh = 0;
    let left = 0;
    for (let row = 0; row < count; row += 1) {
      if (marks[row] === 0) continue;
      const slot = slots[row]! - 1;
      if (slot < 0) {
        if (slot === -1 && fresh < NEW_AT_REST) {
          fresh += 1;
          slots[row] = this.atRest(objects[row]!);
        }
        continue;
      }
      seen[slot] = frame;
      if (!this.isSure(slot, needs) || keptFromOcclusion(objects[row]!)) continue;
      marks[row] = 0;
      left += 1;
    }
    this.left += left;
  }

  /** After the pyramid was laid out: the dispatches of this frame's question (none: nothing is asked), to run behind the pyramid's. */
  ask(pyramid: DepthPyramid, camera: THREE.Camera): readonly N[] {
    this.asking = null;
    this.leftOut = this.left;
    if (!this.on || this.failed || this.disposed || this.used === 0 || this.reads >= READS) return [];
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera !== true || (camera as THREE.ArrayCamera).isArrayCamera === true) return [];
    const way = this.wayAhead();
    try {
      const d = this.dispatch.node(pyramid, camera as THREE.PerspectiveCamera, this.used, way);
      if (d === null) return [];
      this.send();
      const { x, y, z } = this.eye!;
      this.asking = { frame: this.frame, count: this.used, camera, x, y, z, way };
      if (!d.fresh) return [d.node];
      this.fresh = d.node;
    } catch (e) {
      this.fail(e);
    }
    return [];
  }

  /** Once the pyramid's dispatches are under way: the question's answer is asked back. */
  asked(): void {
    const { asking, fresh } = this;
    this.asking = null;
    this.fresh = null;
    if (asking === null) return;
    try {
      if (fresh !== null) void this.renderer.compute(fresh);
    } catch (e) {
      this.fail(e);
      return;
    }
    const target = this.idle.pop() ?? new ReadbackBuffer(THINGS * 4);
    this.reads += 1;
    void readbackOwner('occlusion', () => this.renderer.getArrayBufferAsync(this.answers as never, target as never, 0, asking.count * 4))
      .then(() => {
        if (target.buffer !== null && !this.disposed) this.answer(asking, new Uint32Array(target.buffer, 0, asking.count));
      })
      .catch(() => undefined)
      .finally(() => {
        this.reads -= 1;
        try {
          target.release();
          if (this.disposed) releaseReadback(target);
          else this.idle.push(target);
        } catch {
          // The renderer was disposed while the read was under way: nothing is left to free.
        }
      });
  }

  /** An answer came: `hidden` says of each slot from how much of the way it is (0: it may be seen). */
  answer(q: Asked, hidden: ArrayLike<number>): void {
    if (this.answered !== null && q.frame <= this.answered.frame) return;
    const { said, sure, since } = this;
    // (Of an answer that did not follow the last one closely, or was asked for another view, nothing is running.)
    const follows = this.answered?.camera === q.camera && q.frame - this.answered.frame <= OLDEST;
    for (let i = 0; i < q.count; i += 1) {
      const now = since[i]! > q.frame ? 0 : hidden[i]!;
      sure[i] = follows ? Math.min(said[i]!, now) : 0;
      said[i] = now;
    }
    this.answered = q;
    this.delay = Math.min(OLDEST, Math.max(this.frame - q.frame, this.delay * 0.95));
  }

  /** What it takes, for diagnostics: the things asked for, and those left out of the last frame. */
  diagnostics(): { readonly asked: number; readonly leftOut: number } {
    return { asked: this.used - this.back.length, leftOut: this.leftOut };
  }

  /** Bytes the card holds for it. */
  bytes(): number {
    return THINGS * (BOX_FLOATS + 1) * 4;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dispatch.dispose();
    releaseStorage(this.renderer, [this.boxes, this.answers]);
    for (const b of this.idle) releaseReadback(b);
    this.idle.length = 0;
    this.things.length = 0;
  }

  private fail(e: unknown): void {
    this.failed = true;
    this.asking = null;
    this.fresh = null;
    this.answered = null;
    console.warn(`[thirdlight] leaving hidden things out is off: ${String(e)}`);
  }

  private thing(): Thing {
    return { of: this, slot: -1, material: null, materialVersion: -1, geometry: null, version: -1, x: 0, y: 0, z: 0, sways: false, moving: false };
  }

  /** `m` is new, or wears or is something else: whether it may be left out, and its place. */
  private look(t: Thing, m: THREE.Mesh, sphere: WorldSphere): void {
    t.material = m.material;
    t.materialVersion = versionOf(m.material);
    t.geometry = m.geometry;
    const kind = occludeeKindOf(m);
    const may = kind !== null && kind !== 'instanced' && kind !== 'terrain' && (m.geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry !== true && m.userData[DRAWN_WITHIN_KEY] === undefined && hiddenByDepth(m.material);
    if (!may) {
      if (t.slot >= 0) this.giveBack(t.slot);
      return;
    }
    const later = this.measured >= MEASURED_A_FRAME && !this.ownBoxes.has(m.geometry);
    if (later && t.slot >= 0) this.giveBack(t.slot);
    if (t.slot < 0) {
      const slot = later ? -1 : this.newSlot(t);
      if (slot < 0) {
        // (No place now: asked for again.)
        t.material = null;
        return;
      }
      t.slot = slot;
    }
    t.sways = (Array.isArray(m.material) ? m.material : [m.material]).some((x) => ((x as { positionNode?: unknown }).positionNode ?? null) !== null);
    t.version = -1;
    this.place(t, m, sphere);
  }

  /** A free place, for `t` from now on (-1: there is none). */
  private newSlot(t: Pick<Thing, 'slot' | 'material'>): number {
    const slot = this.back.pop() ?? (this.used < THINGS ? this.used++ : -1);
    if (slot >= 0) this.things[slot] = t;
    return slot;
  }

  /** The place of one at rest, as its row notes it (its slot + 1; -1: it is never left out; 0: ask again). */
  private atRest(m: THREE.Mesh): number {
    const sphere = (m as THREE.Mesh & { tlSphere?: WorldSphere }).tlSphere;
    if (sphere === undefined) return -1;
    const { left } = this;
    this.hides(m, sphere);
    this.left = left;
    const t = sphere.thing!;
    if (t.slot < 0) return t.material === null ? 0 : -1;
    if (!t.moving && !t.sways) return t.slot + 1;
    if (!t.sways) this.place(t, m, sphere);
    return t.sways ? -1 : t.slot + 1;
  }

  /** Where `t` is now, and, if it moves, where it is until the answer is used. */
  private place(t: Thing, m: THREE.Mesh, s: WorldSphere): void {
    const { slot } = t;
    const reach = t.sways ? vertexReachOf(m) : 0;
    const known = t.version >= 0;
    const moved = known && t.version !== s.version;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (moved) {
      // One that was out of view, or jumped, is somewhere else than any answer says.
      dx = s.x - t.x;
      dy = s.y - t.y;
      dz = s.z - t.z;
      if (this.seen[slot] !== this.frame - 1 || Math.hypot(dx, dy, dz) > Math.max(1, s.radius) || !t.moving) this.since[slot] = this.frame;
      const frames = this.delay + 2;
      dx *= frames;
      dy *= frames;
      dz *= frames;
    } else if (!known) this.since[slot] = this.frame;
    if (this.since[slot] === this.frame) this.said[slot] = this.sure[slot] = 0;
    t.moving = moved;
    t.version = s.version;
    t.x = s.x;
    t.y = s.y;
    t.z = s.z;
    const own = moved ? null : this.boxOf(m.geometry);
    if (own !== null) _box.copy(own).applyMatrix4(m.matrixWorld);
    else {
      _box.min.set(s.x - s.radius, s.y - s.radius, s.z - s.radius);
      _box.max.set(s.x + s.radius, s.y + s.radius, s.z + s.radius);
    }
    const { min, max } = _box;
    // (One whose vertices go anywhere is nowhere to be asked for.)
    const r = reach ?? Number.NaN;
    this.write(slot, min.x + Math.min(0, dx) - r, min.y + Math.min(0, dy) - r, min.z + Math.min(0, dz) - r, max.x + Math.max(0, dx) + r, max.y + Math.max(0, dy) + r, max.z + Math.max(0, dz) + r);
  }

  /** The box of `slot` from now on (not all finite: there is none). */
  private write(slot: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const there = Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1);
    (this.boxes.array as Float32Array).set(there ? [x0, y0, z0, 1, x1, y1, z1, 0] : NOWHERE, slot * BOX_FLOATS);
    if (!there) this.said[slot] = this.sure[slot] = 0;
    this.dirty(slot);
  }

  /** `g`'s own box (null: none, or its positions are written again and again: its sphere, which its owner keeps, is all that is known). */
  private boxOf(g: THREE.BufferGeometry): THREE.Box3 | null {
    const p = g.getAttribute('position') as (THREE.BufferAttribute & { data?: { version: number } }) | undefined;
    if (p === undefined) return null;
    const version = p.data?.version ?? p.version;
    let b = this.ownBoxes.get(g);
    if (b === undefined) this.measured += p.count;
    if (b === undefined) this.ownBoxes.set(g, (b = { positions: p, version, box: new THREE.Box3().setFromBufferAttribute(p as THREE.BufferAttribute), own: true }));
    else if (b.positions !== p || b.version !== version) b.own = false;
    return b.own && !b.box.isEmpty() ? b.box : null;
  }

  private dirty(slot: number): void {
    this.dirtyFrom = Math.min(this.dirtyFrom, slot);
    this.dirtyTo = Math.max(this.dirtyTo, slot + 1);
  }

  /** The boxes written since the last question go to the card. */
  private send(): void {
    if (this.dirtyTo <= this.dirtyFrom) return;
    this.boxes.clearUpdateRanges();
    this.boxes.addUpdateRange(this.dirtyFrom * BOX_FLOATS, (this.dirtyTo - this.dirtyFrom) * BOX_FLOATS);
    this.boxes.needsUpdate = true;
    this.dirtyFrom = THINGS;
    this.dirtyTo = 0;
  }

  private giveBack(slot: number): void {
    const t = this.things[slot];
    if (t !== undefined) t.slot = -1;
    this.things[slot] = undefined;
    this.back.push(slot);
    this.said[slot] = this.sure[slot] = 0;
    (this.boxes.array as Float32Array)[slot * BOX_FLOATS + 3] = 0;
    this.dirty(slot);
  }

  /** Things not in view for long give their places back (seen again, they are new). */
  private sweep(): void {
    for (let slot = 0; slot < this.used; slot += 1) {
      const t = this.things[slot];
      if (t === undefined || this.frame - this.seen[slot]! < FORGET_FRAMES) continue;
      t.material = null;
      this.taken[slot] = 1;
      this.swept = true;
      this.giveBack(slot);
    }
  }
}
