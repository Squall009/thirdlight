/**
 * The members of a scene's batches side by side: where each is, whether the view sees it, and whether it stands.
 *
 * A batch keeps its members in arrays of its own, which suits whoever draws it. The view asks all batches of the scene
 * which of their members it sees, each lamp a frame draws which it reaches and which of those stand, and the sun's map
 * of what moves which of them the kept one has not got (`pass-draw-list.ts`). In a level whose things are drawn in
 * thousands of groups of three they went from one such array to the next, and from each member to all that tells whether
 * it stands: nearly all of that time went into finding them in memory. Here they go along one list of numbers, and touch
 * only what is another than it was.
 *
 * A batch tells when copies of it were written, or which one of them alone was, and when what its members wear or who they
 * are is another. What the view was found to see of a member holds until it went far enough for another answer
 * (`view-slack.ts`): only the batches in which that changed are put in order again. That a member stands is asked once and
 * holds while its copy stays where it is; that a kept map holds it, until that map lost something. What nobody tells is
 * found in turns: each batch is looked at anew once in {@link LOOK_FRAMES} frames.
 */
import * as THREE from 'three';

import { INSTANCE_MATRIX_FLOATS, type AttributeInstancedMesh } from './attribute-instancing';
import { lookOf, NONE_STANDS, thingLook, thingOf, type StandsSince } from './caster-looks';
import { sphereAt, type CastersOver, type KnownSlots } from './pass-casters';
import { isStaticCaster, shadowMovesWithin, type CasterRegionTest } from './shadow-casters';
import type { MemberSpheres, SideBySide } from './texture-needs';
import { dropMark } from './user-marks';
import type { CullView, ViewCullable } from './view-cull';
import { SeenSpheres, SPHERE_NUMBERS } from './view-slack';

/** The frames in which every batch is looked at anew once. */
export const LOOK_FRAMES = 32;

/** `object.userData[SIDE_BY_SIDE_KEY]`: a batch whose members are in its scene's {@link BatchMembers}: who asks those need not come by it in the scene. */
export const SIDE_BY_SIDE_KEY = '__tlSideBySide';

/** Rows there are at first, and rows a batch is given at least. */
const FIRST_ROWS = 256;
const LEAST_ROOM = 4;

/** What a batch has near a lamp: members that stand, members that do not. */
const STANDING = 1;
const MOVING = 2;

/** A batch in the list: its place among them, and its members' rows. */
interface Entry {
  readonly batch: AttributeInstancedMesh;
  readonly memberIn: (slot: number) => THREE.Object3D | undefined;
  at: number;
  room: number;
  /** Its copies were written since the last look, and whether who they are, or what they wear, may be another. */
  written: boolean;
  others: boolean;
  /** What the view sees of it, or where it is, is another than it was put in order for. */
  disordered: boolean;
}

/** Whether the `i`-th `n` numbers of `a` are the `k`-th of `b`. */
function sameNumbers(a: Float32Array, i: number, b: Float32Array, k: number, n: number): boolean {
  const ia = i * n;
  const ib = k * n;
  for (let c = 0; c < n; c += 1) if (a[ia + c] !== b[ib + c]) return false;
  return true;
}

export class BatchMembers implements ViewCullable, SideBySide {
  /** By the place of a batch among them: what is drawn of it, whether it casts now and is static, its first row and how many it has. */
  private readonly entries: Entry[] = [];
  private readonly meshes: THREE.Mesh[] = [];
  private readonly casts: boolean[] = [];
  private readonly statics: boolean[] = [];
  private readonly from: number[] = [];
  private readonly counts: number[] = [];
  private readonly byMesh = new Map<THREE.Object3D, Entry>();
  private readonly written: Entry[] = [];
  private readonly disordered: Entry[] = [];
  /** By row: the member, the thing it is of, its sphere, its copy as it was written last (what turns where it is keeps its sphere). */
  private readonly members: (THREE.Object3D | undefined)[] = [];
  private readonly things: (THREE.Object3D | undefined)[] = [];
  private spheres = new Float32Array(FIRST_ROWS * SPHERE_NUMBERS).fill(Number.NaN);
  private copies = new Float32Array(FIRST_ROWS * INSTANCE_MATRIX_FLOATS);
  /** The batch each row is of, and what the view sees of the rows. */
  private readonly batchOf: (Entry | undefined)[] = [];
  private readonly inView = new SeenSpheres();
  private view: CullView | null = null;
  /** Whether it is known to stand, until something is told of it; else the frame it was asked in last, and the answer. */
  private known = new Uint8Array(FIRST_ROWS);
  private asked = new Int32Array(FIRST_ROWS);
  private stood = new Uint8Array(FIRST_ROWS);
  /** What it looks like where it stands ({@link lookOf}), and as a thing ({@link thingLook}; 0 of one marked static). */
  private looks = new Int32Array(FIRST_ROWS);
  private thingLooks = new Int32Array(FIRST_ROWS);
  /** What a kept map had lost when it was found to hold it, or in its first row all of its batch ({@link eachOver}; 0: none was). */
  private heldAt = new Int32Array(FIRST_ROWS);
  /** What had come to a kept map when it was found not to hold it (0: it was not). */
  private lackedAt = new Int32Array(FIRST_ROWS);
  /** What {@link eachOver} found of the batch it hands on. */
  private readonly slots: KnownSlots = { heldAt: this.heldAt, lackedAt: this.lackedAt, first: 0, losses: 0, gains: 0 };
  private readonly seenCasting = new Set<THREE.Object3D>();
  private end = 0;
  private frame = 0;
  private standsSince: StandsSince = NONE_STANDS;
  /** What draws an object now, asked of who puts the batches together (null: nobody says, their members are gone through). */
  drawOf: ((o: THREE.Object3D) => THREE.Object3D | null) | null = null;

  /** The batches in the list. */
  get size(): number {
    return this.entries.length;
  }

  /** `batch` (in the scene from now on, for as long as it is there) draws in each slot the object `memberIn` says. */
  add(batch: AttributeInstancedMesh, memberIn: Entry['memberIn']): void {
    const entry: Entry = { batch, memberIn, at: this.entries.length, room: 0, written: true, others: true, disordered: false };
    this.entries.push(entry);
    this.meshes.push(batch.mesh);
    this.casts.push(false);
    this.statics.push(false);
    this.from.push(0);
    this.counts.push(0);
    this.byMesh.set(batch.mesh, entry);
    this.written.push(entry);
    batch.mesh.userData[SIDE_BY_SIDE_KEY] = true;
    const mark = batch.markChanged.bind(batch);
    batch.markChanged = (bounds) => {
      mark(bounds);
      this.tell(entry);
    };
    const shift = batch.shift.bind(batch);
    batch.shift = (slot) => {
      if (!shift(slot)) return false;
      // (One of a batch that is to be looked at whole is looked at with it.)
      if (!entry.written && entry.at >= 0) this.place(this.from[entry.at]! + slot, batch, slot);
      return true;
    };
    const dispose = batch.dispose.bind(batch);
    batch.dispose = () => {
      this.remove(batch.mesh);
      dispose();
    };
    inList.set(batch.mesh, this);
  }

  private remove(mesh: THREE.Object3D): void {
    const entry = this.byMesh.get(mesh);
    if (entry === undefined) return;
    this.byMesh.delete(mesh);
    inList.delete(mesh);
    dropMark(mesh.userData, SIDE_BY_SIDE_KEY);
    const { at } = entry;
    this.leave(this.from[at]!, this.from[at]! + this.counts[at]!);
    const last = this.entries.length - 1;
    if (at !== last) {
      const moved = this.entries[last]!;
      this.entries[at] = moved;
      moved.at = at;
      this.meshes[at] = this.meshes[last]!;
      this.casts[at] = this.casts[last]!;
      this.statics[at] = this.statics[last]!;
      this.from[at] = this.from[last]!;
      this.counts[at] = this.counts[last]!;
    }
    this.entries.pop();
    this.meshes.pop();
    this.casts.pop();
    this.statics.pop();
    this.from.pop();
    this.counts.pop();
    entry.at = -1;
  }

  /** One of the members of the `b`-th batch, and in `into` where the spheres of all of them are, as they were taken over last (undefined: it has none). */
  spheresOf(b: number, into: MemberSpheres): THREE.Object3D | undefined {
    into.spheres = this.spheres;
    into.from = this.from[b]!;
    into.count = this.counts[b]!;
    return into.count === 0 ? undefined : this.members[into.from];
  }

  /** The members of the batch drawn by `mesh` are others, or wear something else, or it casts otherwise. */
  others(mesh: THREE.Object3D): void {
    const entry = this.byMesh.get(mesh);
    if (entry === undefined) return;
    entry.others = true;
    this.tell(entry);
  }

  /** Every batch in which the view sees another member than it did, or fewer, or whose copies were written, is put in order for `view`; true when there was one. */
  cull(view: CullView): boolean {
    this.takeWritten();
    if (view !== this.view) {
      this.view = view;
      for (const e of this.entries) this.disorder(e);
    }
    this.inView.look(view, this.turned);
    let some = false;
    const disordered = this.disordered;
    const seen = this.inView.seen;
    const from = this.from;
    for (let i = 0, len = disordered.length; i < len; i += 1) {
      const e = disordered[i]!;
      e.disordered = false;
      if (e.at >= 0 && e.batch.arrange(view, seen, from[e.at]!)) some = true;
    }
    disordered.length = 0;
    view.settled = view.stamp;
    return some;
  }

  private readonly turned = (i: number): void => this.disorder(this.batchOf[i]!);

  private disorder(e: Entry): void {
    // (The first view puts all of them in order.)
    if (e.disordered || this.view === null) return;
    e.disordered = true;
    this.disordered.push(e);
  }

  /** A frame's lamps are about to ask. `standsSince`: which members stand though they are not marked static. */
  look(standsSince: StandsSince): void {
    this.frame += 1;
    this.standsSince = standsSince;
    this.casting();
    for (let b = this.frame % LOOK_FRAMES; b < this.entries.length; b += LOOK_FRAMES) this.lookAnew(b);
  }

  /** Renders of shadow maps are about to ask: the batches that cast are those that do now. */
  casting(): void {
    this.takeWritten();
    const { meshes, casts } = this;
    for (let b = 0; b < meshes.length; b += 1) casts[b] = meshes[b]!.visible && meshes[b]!.castShadow;
  }

  /** Each batch that casts with a member that `meets` accepts (null: any). */
  eachCasting(meets: CasterRegionTest | null, see: (mesh: THREE.Object3D) => void): void {
    const { meshes, casts, from, counts, members } = this;
    for (let b = 0; b < meshes.length; b += 1) {
      if (!casts[b]!) continue;
      for (let i = from[b]!, to = i + counts[b]!; i < to; i += 1) {
        if (members[i] === undefined || (meets !== null && !meets(this.sphereOf(i)))) continue;
        see(meshes[b]!);
        break;
      }
    }
  }

  /** Each batch that casts and has one of `these` among its members, or is one of them, static as a whole (one caster to both maps can be taken as that as well). */
  eachCastingOf(these: ReadonlySet<THREE.Object3D>, see: (mesh: THREE.Object3D) => void): void {
    const { meshes, casts, statics, from, counts, members, byMesh, drawOf } = this;
    if (drawOf === null) {
      for (let b = 0; b < meshes.length; b += 1) {
        if (!casts[b]!) continue;
        let has = statics[b]! && these.has(meshes[b]!);
        for (let i = from[b]!, to = i + counts[b]!; i < to && !has; i += 1) has = members[i] !== undefined && these.has(members[i]!);
        if (has) see(meshes[b]!);
      }
      return;
    }
    // (A few of thousands are asked for: each is found by who draws it.)
    const seen = this.seenCasting;
    seen.clear();
    for (const o of these) {
      const own = byMesh.get(o);
      const mesh = own === undefined ? drawOf(o) : statics[own.at]! ? o : null;
      const entry = mesh === null ? undefined : byMesh.get(mesh);
      if (entry === undefined || !casts[entry.at]! || seen.has(mesh!)) continue;
      seen.add(mesh!);
      see(mesh!);
    }
    seen.clear();
  }

  /** Each batch of which a map that goes over a kept one draws something: a member, where it is read, that the kept one has not got. */
  eachOver(over: CastersOver, see: (mesh: THREE.Object3D) => void): void {
    const { meshes, casts, statics, from, counts, heldAt } = this;
    const { losses, gains } = over.holding!;
    const { slots } = this;
    slots.heldAt = heldAt;
    slots.lackedAt = this.lackedAt;
    slots.losses = losses;
    slots.gains = gains;
    const byMember = over.byMember;
    for (let b = 0, len = meshes.length; b < len; b += 1) {
      if (!casts[b]! || counts[b] === 0) continue;
      const mesh = meshes[b]!;
      const first = from[b]!;
      // (One caster to both maps.)
      if (statics[b]! || !byMember) {
        if (heldAt[first] === losses) continue;
        if (over.holdsWhole(mesh)) heldAt[first] = losses;
        else if (over.walked(mesh)) see(mesh);
        continue;
      }
      if (!this.lacksSome(over, first, first + counts[b]!, losses, gains)) continue;
      slots.first = first;
      over.known = slots;
      see(mesh);
      over.known = null;
    }
  }

  /** Whether the kept map lacks a member in one of the rows `from` to `to` that lies where the map over it is read. All of them are looked at: who draws the batch asks no more of those it holds. */
  private lacksSome(over: CastersOver, from: number, to: number, losses: number, gains: number): boolean {
    const { members, heldAt, lackedAt, spheres } = this;
    let some = false;
    for (let i = from, p = from << 2; i < to; i += 1, p += 4) {
      if (heldAt[i] === losses || !over.meetsView(sphereAt(spheres[p]!, spheres[p + 1]!, spheres[p + 2]!, spheres[p + 3]!))) continue;
      const o = members[i];
      if (o === undefined) continue;
      if (lackedAt[i] !== gains) {
        if (over.holdsMember(o)) {
          heldAt[i] = losses;
          continue;
        }
        lackedAt[i] = gains;
      }
      some = true;
    }
    return some;
  }

  private sphereOf(i: number): THREE.Sphere {
    const { spheres } = this;
    const p = i * SPHERE_NUMBERS;
    return sphereAt(spheres[p]!, spheres[p + 1]!, spheres[p + 2]!, spheres[p + 3]!);
  }

  /**
   * The batches that can cast into `region`: those all of whose members in it stand go to `standing`, those of which
   * none does to `moving`, the others to `mixed`. Returns the sum of what stands there ({@link lookOf}).
   */
  near(region: THREE.Sphere, standing: THREE.Object3D[], moving: THREE.Object3D[], mixed: THREE.Object3D[]): number {
    const { meshes, casts, statics, from, counts, looks, batchOf, end } = this;
    const { x, y, z } = region.center;
    const { radius } = region;
    let sum = 0;
    // (Along all rows at once: a lamp reaches few of the batches, and most have a row or three.)
    for (let i = this.nextIn(x, y, z, radius, 0, end); i < end; ) {
      const b = batchOf[i]!.at;
      const to = from[b]! + counts[b]!;
      if (casts[b]!) {
        let has = 0;
        for (; i < to; i = this.nextIn(x, y, z, radius, i + 1, to)) {
          // (All of it is in the static map: it is one caster, and what changes of it is reported.)
          if (statics[b]!) {
            has = STANDING;
            sum = (sum + lookOf(meshes[b]!, 0)) | 0;
            break;
          }
          if (this.stands(i)) {
            has |= STANDING;
            sum = (sum + looks[i]!) | 0;
          } else has |= MOVING;
        }
        (has === STANDING ? standing : has === MOVING ? moving : mixed).push(meshes[b]!);
      }
      i = this.nextIn(x, y, z, radius, to, end);
    }
    return sum;
  }

  /** Each member in `region` that stands though it is not marked static: the thing it is of, that as one number ({@link thingLook}), the member and what draws it. */
  eachUnmarked(region: THREE.Sphere, see: (thing: THREE.Object3D, as: number, o: THREE.Object3D, draw: THREE.Object3D) => void): void {
    const { meshes, casts, statics, from, counts, thingLooks, things, members, batchOf, end } = this;
    const { x, y, z } = region.center;
    const { radius } = region;
    for (let i = this.nextIn(x, y, z, radius, 0, end); i < end; ) {
      const b = batchOf[i]!.at;
      const to = from[b]! + counts[b]!;
      if (casts[b]! && !statics[b]!) {
        const draw = meshes[b]!;
        for (; i < to; i = this.nextIn(x, y, z, radius, i + 1, to)) {
          if (this.stands(i) && things[i] !== undefined) see(things[i]!, thingLooks[i]!, members[i]!, draw);
        }
      }
      i = this.nextIn(x, y, z, radius, to, end);
    }
  }

  /** Whether the member in `slot` of the batch `mesh` draws stands, as {@link near} has it (null: that batch is not here). */
  standsIn(mesh: THREE.Object3D, slot: number): boolean | null {
    const entry = this.byMesh.get(mesh);
    if (entry === undefined || slot >= this.counts[entry.at]!) return null;
    return this.stands(this.from[entry.at]! + slot);
  }

  /** The next row from `i` on, before `to`, whose sphere meets the sphere at `(x, y, z)` with `radius` (`to`: none does; one nobody is in never does). */
  private nextIn(x: number, y: number, z: number, radius: number, i: number, to: number): number {
    const { spheres } = this;
    for (let p = i << 2, endP = to << 2; p < endP; p += 4) {
      const dx = spheres[p]! - x;
      const dy = spheres[p + 1]! - y;
      const dz = spheres[p + 2]! - z;
      const r = spheres[p + 3]! + radius;
      if (dx * dx + dy * dy + dz * dz <= r * r) return p >> 2;
    }
    return to;
  }

  private stands(i: number): boolean {
    if (this.known[i] === 1) return true;
    if (this.asked[i] === this.frame) return this.stood[i] === 1;
    this.asked[i] = this.frame;
    const does = this.ask(i);
    this.stood[i] = does ? 1 : 0;
    return does;
  }

  /** Whether the member of row `i` stands, and as what. It is known from now on, unless that hangs on where it is seen from. */
  private ask(i: number): boolean {
    const o = this.members[i]!;
    const isStatic = isStaticCaster(o);
    const since = isStatic ? 0 : this.standsSince(o);
    if (!isStatic && since === 0) return false;
    this.looks[i] = lookOf(o, since);
    this.things[i] = isStatic ? undefined : thingOf(o);
    this.thingLooks[i] = isStatic ? 0 : thingLook(o, this.things[i]!, since);
    this.known[i] = isStatic || shadowMovesWithin(o) === 0 ? 1 : 0;
    return true;
  }

  /** What was told since the last time is taken over. */
  private takeWritten(): void {
    for (const e of this.written) if (e.at >= 0) this.take(e);
    this.written.length = 0;
  }

  private tell(e: Entry): void {
    if (e.written || e.at < 0) return;
    e.written = true;
    this.written.push(e);
  }

  /** Where the members of `e` are now, and who they are. */
  private take(e: Entry): void {
    const { batch, memberIn, at, others } = e;
    const n = batch.count;
    e.written = e.others = false;
    if (n > e.room) this.moveTo(e, n);
    this.disorder(e);
    const { members, lackedAt, batchOf } = this;
    const first = this.from[at]!;
    for (let k = 0; k < n; k += 1) {
      const i = first + k;
      const o = memberIn(k);
      const other = members[i] !== o;
      if (!this.place(i, batch, k, others || other)) continue;
      batchOf[i] = e;
      // (That a kept map has not got it holds wherever it goes.)
      if (other) lackedAt[i] = 0;
      members[i] = o;
    }
    this.leave(first + n, first + this.counts[at]!);
    this.counts[at] = n;
    if (others) this.statics[at] = isStaticCaster(batch.mesh);
  }

  /** Row `i` is copy `k` of `batch` where that is now; true where it was not (or `anew`): nothing that was found of it holds. */
  private place(i: number, batch: AttributeInstancedMesh, k: number, anew = false): boolean {
    const { spheres, copies } = this;
    const { array } = batch;
    const now = batch.slotSpheres();
    if (!anew && sameNumbers(copies, i, array, k, INSTANCE_MATRIX_FLOATS) && sameNumbers(spheres, i, now, k, SPHERE_NUMBERS)) return false;
    for (let c = 0; c < INSTANCE_MATRIX_FLOATS; c += 1) copies[i * INSTANCE_MATRIX_FLOATS + c] = array[k * INSTANCE_MATRIX_FLOATS + c]!;
    for (let c = 0; c < SPHERE_NUMBERS; c += 1) spheres[i * SPHERE_NUMBERS + c] = now[k * SPHERE_NUMBERS + c]!;
    this.inView.put(i, now[k * SPHERE_NUMBERS]!, now[k * SPHERE_NUMBERS + 1]!, now[k * SPHERE_NUMBERS + 2]!, now[k * SPHERE_NUMBERS + 3]!);
    this.known[i] = this.heldAt[i] = 0;
    this.asked[i] = -1;
    return true;
  }

  /** Nobody is in the rows `from` to `to` any more. */
  private leave(from: number, to: number): void {
    for (let i = from; i < to; i += 1) {
      this.members[i] = this.things[i] = this.batchOf[i] = undefined;
      this.spheres.fill(Number.NaN, i * SPHERE_NUMBERS, (i + 1) * SPHERE_NUMBERS);
      this.inView.empty(i);
    }
  }

  /** What nobody may have told of the batch at `b`. */
  private lookAnew(b: number): void {
    const isStatic = isStaticCaster(this.meshes[b]!);
    const turned = isStatic !== this.statics[b];
    this.statics[b] = isStatic;
    for (let i = this.from[b]!, to = i + this.counts[b]!; i < to; i += 1) {
      this.known[i] = 0;
      if (turned) this.heldAt[i] = this.lackedAt[i] = 0;
    }
  }

  /** `e` gets room for `n` members, after all others. */
  private moveTo(e: Entry, n: number): void {
    const room = Math.max(LEAST_ROOM, e.room === 0 ? n : 2 * n);
    if (this.end + room > this.known.length) this.makeRoom(room);
    this.inView.reach(this.end + room);
    const { at } = e;
    const first = this.from[at]!;
    for (let k = 0; k < this.counts[at]!; k += 1) this.copyRow(first + k, this.end + k);
    this.from[at] = this.end;
    e.room = room;
    this.end += room;
  }

  /** The rows of all batches come one after another again, and there is room for `more`. */
  private makeRoom(more: number): void {
    let used = more;
    for (const e of this.entries) used += e.room;
    if (2 * used > this.known.length) this.grow(2 * used);
    const order = [...this.entries].sort((a, b) => this.from[a.at]! - this.from[b.at]!);
    let end = 0;
    for (const e of order) {
      const first = this.from[e.at]!;
      if (first !== end) for (let k = 0; k < this.counts[e.at]!; k += 1) this.copyRow(first + k, end + k);
      this.from[e.at] = end;
      end += e.room;
    }
    this.end = end;
  }

  private copyRow(from: number, to: number): void {
    const { spheres, copies, members, things, batchOf, inView, known, asked, stood, looks, thingLooks, heldAt, lackedAt } = this;
    spheres.copyWithin(to * SPHERE_NUMBERS, from * SPHERE_NUMBERS, (from + 1) * SPHERE_NUMBERS);
    copies.copyWithin(to * INSTANCE_MATRIX_FLOATS, from * INSTANCE_MATRIX_FLOATS, (from + 1) * INSTANCE_MATRIX_FLOATS);
    members[to] = members[from];
    things[to] = things[from];
    batchOf[to] = batchOf[from];
    members[from] = things[from] = batchOf[from] = undefined;
    spheres.fill(Number.NaN, from * SPHERE_NUMBERS, (from + 1) * SPHERE_NUMBERS);
    inView.move(from, to);
    known[to] = known[from]!;
    asked[to] = asked[from]!;
    stood[to] = stood[from]!;
    looks[to] = looks[from]!;
    thingLooks[to] = thingLooks[from]!;
    heldAt[to] = heldAt[from]!;
    lackedAt[to] = lackedAt[from]!;
  }

  private grow(rows: number): void {
    const { spheres, copies, known, asked, stood, looks, thingLooks, heldAt, lackedAt } = this;
    (this.spheres = new Float32Array(rows * SPHERE_NUMBERS).fill(Number.NaN)).set(spheres);
    (this.copies = new Float32Array(rows * INSTANCE_MATRIX_FLOATS)).set(copies);
    (this.known = new Uint8Array(rows)).set(known);
    (this.asked = new Int32Array(rows)).set(asked);
    (this.stood = new Uint8Array(rows)).set(stood);
    (this.looks = new Int32Array(rows)).set(looks);
    (this.thingLooks = new Int32Array(rows)).set(thingLooks);
    (this.heldAt = new Int32Array(rows)).set(heldAt);
    (this.lackedAt = new Int32Array(rows)).set(lackedAt);
  }
}

const lists = new WeakMap<THREE.Object3D, BatchMembers>();
/** The list a batch is in, by its mesh. */
const inList = new WeakMap<THREE.Object3D, BatchMembers>();

/** The members of the batches of `scene`. */
export function batchMembersOf(scene: THREE.Object3D): BatchMembers {
  let list = lists.get(scene);
  if (list === undefined) lists.set(scene, (list = new BatchMembers()));
  return list;
}

/** The members of the batch drawn by `mesh` are others, or wear something else, or it casts otherwise. */
export function membersAreOthers(mesh: THREE.Object3D): void {
  inList.get(mesh)?.others(mesh);
}
