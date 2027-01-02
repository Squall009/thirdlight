/**
 * What a batch draws in a shadow map: the members that map takes.
 *
 * A batch's draw in the view holds the members the view sees; any other camera draws them all (view-cull.ts). Its
 * members are spread over a whole level: drawn whole, every batch is in every face of every lamp, wherever its members
 * stand, and a crowd is skinned whole into each. So a shadow pass draws a batch through a draw of its own here: the
 * same geometry and marks, its instances the members whose spheres meet the map's box and, for the sun's moving map,
 * what the view reads of it; none of them, and the pass leaves the batch out. A pass over a part of the casters (those
 * that stand, those that move: `shadow-atlas-draw.ts`) takes the members that are of it. They are picked right before
 * the draw; three submits each pass on its own, so the list written for one pass is not the one the pass before it
 * draws.
 */
import * as THREE from 'three';

import { columnsGeometry, INSTANCE_MATRIX_FLOATS, makeInstancedMesh, writeRiders, type AttributeInstancedMesh, type ColumnsGeometry } from './attribute-instancing';
import { disposeSharingGeometry } from './dispose';
import { setCasterBoundsTest, type CasterRegionTest, type HeldState } from './shadow-casters';
import { dropMark } from './user-marks';

/** `mesh.userData[PASS_CASTERS_KEY]`: a draw's {@link CastersOfPass}. */
const PASS_CASTERS_KEY = '__tlPassCasters';

/** A draw that casts, in each shadow pass, the part of itself the pass's map takes. */
export interface CastersOfPass {
  /** What the pass draws in the draw's place, as last picked (never picked: what it would draw whole). */
  readonly mesh: THREE.Mesh;
  /** Whether a map holds every object it draws: `held` says it of each, asked again only where the draw or the `map` changed. */
  heldWhole?(map: HeldState, held: MemberTest): boolean;
  /**
   * Pick what `camera`'s map takes (and `meets` accepts; null: no more is asked of it) for the pass about to draw;
   * returns how many copies that is (0: the pass leaves the draw out). `meets` is a function of this pass's own:
   * picks that follow one another with the same one are one pass's. `takes`: the members this pass is for (null: all;
   * asked only of a draw that has {@link eachMember}).
   */
  pick(camera: THREE.Camera, meets: CasterRegionTest | null, takes?: MemberTest | null): number;
  /** Every object it draws whose sphere `meets` accepts (absent: what it draws are no objects of the scene). */
  eachMember?(meets: CasterRegionTest, see: (member: THREE.Object3D) => void): void;
  /** Its copies, for who draws them out of a buffer of others' (absent: they are no copies of 16 numbers each). */
  readonly copies?: PickedCopies;
}

/** What {@link CastersOfPass.pick} picks, not drawn from the draw's own buffer. */
export interface PickedCopies {
  /**
   * As {@link CastersOfPass.pick}, by the `planes` the map's `camera` sees between ({@link planesOf}): nothing is
   * written. `known`: those a kept map holds are none of the pass, and are not asked. {@link NOT_CHOSEN}: the draw is to
   * pick them itself.
   */
  choose(camera: THREE.Camera, planes: Float64Array, meets: CasterRegionTest | null, takes: MemberTest | null, known?: KnownSlots | null): number;
  /** Write the copies chosen last to `target`, from copy `at` on. */
  copyTo(target: Float32Array, at: number): void;
}

/** What {@link PickedCopies.choose} answers where the copies are not for others' buffer. */
export const NOT_CHOSEN = -1;

/** Whether a pass is for a batch's member, the copy `slot` of it. */
export type MemberTest = (member: THREE.Object3D, slot: number) => boolean;

/**
 * Which members of a batch a kept map is known to hold, and which it is known to lack: the one in slot `i` is in it where
 * `heldAt[first + i]` is `losses`, and not where `lackedAt[first + i]` is `gains` ({@link HeldState}).
 */
export interface KnownSlots {
  heldAt: Int32Array;
  lackedAt: Int32Array;
  first: number;
  losses: number;
  gains: number;
}

/** What a shadow map takes of the scene's casters. */
export interface CastersTaken {
  /** The casters its mask lets in (null: every caster). */
  readonly allows: ((o: THREE.Object3D) => boolean) | null;
  /** What it takes of `o`, which a batch draws member by member where `cast` does: all of it (null), the members a test says, or nothing of it. */
  of(o: THREE.Object3D, isStatic: boolean, cast: CastersOfPass | null): MemberTest | null | 'nothing';
  /** What is known of the members of the batch asked about (null, or none: nothing). */
  readonly known?: KnownSlots | null;
}

/** What a map that goes over one that is kept asks of the scene's casters: what the kept one holds casts nothing in it. */
export interface CastersOver {
  /** The kept map: what it was found to hold it holds until it lost something. */
  readonly holding: HeldState | null;
  /** Whether it holds all of a caster. */
  readonly holdsWhole: (o: THREE.Object3D) => boolean;
  /** Whether it holds some members of a batch and others not; and whether it holds one of them. */
  readonly byMember: boolean;
  readonly holdsMember: (member: THREE.Object3D) => boolean;
  /** Whether this map is read within a sphere, and whether it takes a caster that the kept one does not hold. */
  readonly meetsView: CasterRegionTest;
  /** (`lacked`: the kept map is known not to hold it.) */
  readonly walked: (o: THREE.Object3D, lacked?: boolean) => boolean;
  /** What is known of the members of the batch that is seen now (null: nothing), for who draws it. */
  known: KnownSlots | null;
}

const PLANES = 6;
const _projection = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _planes = new Float64Array(PLANES * 4);
const _sphere = new THREE.Sphere();

/** The planes `camera` sees between (inward), as three takes them for its own test of a draw (one array, used again). */
export function planesOf(camera: THREE.Camera): Float64Array {
  _projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _frustum.setFromProjectionMatrix(_projection, camera.coordinateSystem, camera.reversedDepth);
  for (let i = 0; i < PLANES; i += 1) {
    const { normal, constant } = _frustum.planes[i]!;
    _planes[i * 4] = normal.x;
    _planes[i * 4 + 1] = normal.y;
    _planes[i * 4 + 2] = normal.z;
    _planes[i * 4 + 3] = constant;
  }
  return _planes;
}

/** The sphere as three's (one object, used again). */
export function sphereAt(x: number, y: number, z: number, r: number): THREE.Sphere {
  _sphere.center.set(x, y, z);
  _sphere.radius = r;
  return _sphere;
}

/** Whether a sphere lies wholly outside one of `planes`. */
export function sphereOutside(planes: Float64Array, x: number, y: number, z: number, r: number): boolean {
  const nr = -r;
  if (planes[0]! * x + planes[1]! * y + planes[2]! * z + planes[3]! < nr) return true;
  if (planes[4]! * x + planes[5]! * y + planes[6]! * z + planes[7]! < nr) return true;
  if (planes[8]! * x + planes[9]! * y + planes[10]! * z + planes[11]! < nr) return true;
  if (planes[12]! * x + planes[13]! * y + planes[14]! * z + planes[15]! < nr) return true;
  if (planes[16]! * x + planes[17]! * y + planes[18]! * z + planes[19]! < nr) return true;
  if (planes[20]! * x + planes[21]! * y + planes[22]! * z + planes[23]! < nr) return true;
  return false;
}

export class PassCasters implements CastersOfPass, PickedCopies {
  /** What the pass draws in the batch's place (in no scene: the passes hand it to three themselves). */
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  private readonly own: ColumnsGeometry;
  /** The slots picked for the pass at hand, and those the buffer holds (`held` of them, as the slots stood at `heldVersion`). */
  private readonly picked: Uint32Array;
  private readonly slots: Uint32Array;
  private chosen = 0;
  private held = 0;
  private heldVersion = -1;
  /** As the slots stood when it was asked last whether a map holds them all, and what of that map said yes, or no ({@link heldWhole}). */
  private askedAt = -1;
  private wholeSince = -1;
  private partOf = -1;

  /** `batch` draws `source`, in each slot the object `memberIn` says; its draw's marks (its light layers, its pool) are this one's. */
  constructor(
    private readonly batch: AttributeInstancedMesh,
    source: THREE.BufferGeometry,
    private readonly memberIn: (slot: number) => THREE.Object3D | undefined,
  ) {
    this.own = columnsGeometry(source, batch.capacity, batch);
    this.picked = new Uint32Array(batch.capacity);
    this.slots = new Uint32Array(batch.capacity);
    const mesh = makeInstancedMesh(this.own.geometry, batch.mesh.material as THREE.Material, batch.paletteBases !== null);
    mesh.name = `${batch.mesh.name}:casters`;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    mesh.userData = batch.mesh.userData;
    this.mesh = mesh;
    setPassCasters(batch.mesh, this);
    setCasterBoundsTest(batch.mesh, (meets) => this.anyMeets(meets));
  }

  get copies(): PickedCopies {
    return this;
  }

  heldWhole(map: HeldState, held: MemberTest): boolean {
    const { slotsVersion } = this.batch;
    const known = this.askedAt === slotsVersion;
    if (known && this.wholeSince === map.losses) return true;
    if (known && this.partOf === map.gains) return false;
    this.askedAt = slotsVersion;
    this.wholeSince = this.partOf = -1;
    for (let i = 0; i < this.batch.count; i += 1) {
      const member = this.memberIn(i);
      if (member === undefined || held(member, i)) continue;
      this.partOf = map.gains;
      return false;
    }
    this.wholeSince = map.losses;
    return true;
  }

  /**
   * Draw the members `camera`'s map takes (and `meets` and `takes` accept; null: no more is asked of them) in the pass
   * about to draw. Returns how many.
   */
  pick(camera: THREE.Camera, meets: CasterRegionTest | null, takes: MemberTest | null = null): number {
    const n = this.choose(camera, planesOf(camera), meets, takes);
    this.own.geometry.instanceCount = n;
    this.mesh.material = this.batch.mesh.material as THREE.Material;
    // The same members as the last pass drew, or fewer of them from the first on: the buffer holds them already.
    if (!this.holdsChosen()) this.write(n);
    return n;
  }

  choose(_camera: THREE.Camera, planes: Float64Array, meets: CasterRegionTest | null, takes: MemberTest | null, known: KnownSlots | null = null): number {
    const { batch, picked } = this;
    const count = batch.count;
    if (count === 0) {
      this.chosen = 0;
      return 0;
    }
    const spheres = batch.slotSpheres();
    const heldAt = known !== null ? known.heldAt : null;
    const first = known !== null ? known.first : 0;
    const losses = known !== null ? known.losses : 0;
    const p0 = planes[0]!, p1 = planes[1]!, p2 = planes[2]!, p3 = planes[3]!;
    const p4 = planes[4]!, p5 = planes[5]!, p6 = planes[6]!, p7 = planes[7]!;
    const p8 = planes[8]!, p9 = planes[9]!, p10 = planes[10]!, p11 = planes[11]!;
    const p12 = planes[12]!, p13 = planes[13]!, p14 = planes[14]!, p15 = planes[15]!;
    const p16 = planes[16]!, p17 = planes[17]!, p18 = planes[18]!, p19 = planes[19]!;
    const p20 = planes[20]!, p21 = planes[21]!, p22 = planes[22]!, p23 = planes[23]!;
    let n = 0;
    if (meets === null && takes === null) {
      if (heldAt === null) {
        for (let i = 0; i < count; i += 1) {
          const base = i * 4;
          const x = spheres[base]!, y = spheres[base + 1]!, z = spheres[base + 2]!, nr = -spheres[base + 3]!;
          if (
            p0 * x + p1 * y + p2 * z + p3 < nr ||
            p4 * x + p5 * y + p6 * z + p7 < nr ||
            p8 * x + p9 * y + p10 * z + p11 < nr ||
            p12 * x + p13 * y + p14 * z + p15 < nr ||
            p16 * x + p17 * y + p18 * z + p19 < nr ||
            p20 * x + p21 * y + p22 * z + p23 < nr
          ) continue;
          picked[n] = i;
          n += 1;
        }
      } else {
        for (let i = 0; i < count; i += 1) {
          if (heldAt[first + i] === losses) continue;
          const base = i * 4;
          const x = spheres[base]!, y = spheres[base + 1]!, z = spheres[base + 2]!, nr = -spheres[base + 3]!;
          if (
            p0 * x + p1 * y + p2 * z + p3 < nr ||
            p4 * x + p5 * y + p6 * z + p7 < nr ||
            p8 * x + p9 * y + p10 * z + p11 < nr ||
            p12 * x + p13 * y + p14 * z + p15 < nr ||
            p16 * x + p17 * y + p18 * z + p19 < nr ||
            p20 * x + p21 * y + p22 * z + p23 < nr
          ) continue;
          picked[n] = i;
          n += 1;
        }
      }
      this.chosen = n;
      return n;
    }
    for (let i = 0; i < count; i += 1) {
      if (heldAt !== null && heldAt[first + i] === losses) continue;
      const base = i * 4;
      const x = spheres[base]!, y = spheres[base + 1]!, z = spheres[base + 2]!, r = spheres[base + 3]!;
      const nr = -r;
      if (
        p0 * x + p1 * y + p2 * z + p3 < nr ||
        p4 * x + p5 * y + p6 * z + p7 < nr ||
        p8 * x + p9 * y + p10 * z + p11 < nr ||
        p12 * x + p13 * y + p14 * z + p15 < nr ||
        p16 * x + p17 * y + p18 * z + p19 < nr ||
        p20 * x + p21 * y + p22 * z + p23 < nr
      ) continue;
      if (meets !== null && !meets(sphereAt(x, y, z, r))) continue;
      if (takes !== null) {
        const member = this.memberIn(i);
        if (member === undefined || !takes(member, i)) continue;
      }
      picked[n] = i;
      n += 1;
    }
    this.chosen = n;
    return n;
  }

  /** Whether its buffer begins with the copies chosen last, as they are now. */
  private holdsChosen(): boolean {
    const { chosen, picked, slots } = this;
    if (chosen > this.held || this.batch.slotsVersion !== this.heldVersion) return false;
    for (let i = 0; i < chosen; i += 1) if (slots[i] !== picked[i]) return false;
    return true;
  }

  copyTo(target: Float32Array, at: number): void {
    const { batch, picked, chosen: n } = this;
    const src = batch.array;
    if (INSTANCE_MATRIX_FLOATS === 16) {
      for (let i = 0; i < n; i += 1) {
        const from = picked[i]! * 16;
        const to = (at + i) * 16;
        target[to] = src[from]!;
        target[to + 1] = src[from + 1]!;
        target[to + 2] = src[from + 2]!;
        target[to + 3] = src[from + 3]!;
        target[to + 4] = src[from + 4]!;
        target[to + 5] = src[from + 5]!;
        target[to + 6] = src[from + 6]!;
        target[to + 7] = src[from + 7]!;
        target[to + 8] = src[from + 8]!;
        target[to + 9] = src[from + 9]!;
        target[to + 10] = src[from + 10]!;
        target[to + 11] = src[from + 11]!;
        target[to + 12] = src[from + 12]!;
        target[to + 13] = src[from + 13]!;
        target[to + 14] = src[from + 14]!;
        target[to + 15] = src[from + 15]!;
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        const from = picked[i]! * INSTANCE_MATRIX_FLOATS;
        const to = (at + i) * INSTANCE_MATRIX_FLOATS;
        for (let k = 0; k < INSTANCE_MATRIX_FLOATS; k += 1) target[to + k] = src[from + k]!;
      }
    }
    writeRiders(target, at, n, batch, picked);
  }

  private write(n: number): void {
    const { batch, picked, slots } = this;
    const { drawn, buffer } = this.own;
    this.copyTo(drawn, 0);
    for (let i = 0; i < n; i += 1) slots[i] = picked[i]!;
    this.held = n;
    this.heldVersion = batch.slotsVersion;
    if (n === 0) return;
    // A list no pass drew is written over whole.
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, n * INSTANCE_MATRIX_FLOATS);
    buffer.needsUpdate = true;
  }

  eachMember(meets: CasterRegionTest, see: (member: THREE.Object3D) => void): void {
    const spheres = this.batch.slotSpheres();
    for (let i = 0; i < this.batch.count; i += 1) {
      if (!meets(sphereAt(spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!, spheres[i * 4 + 3]!))) continue;
      const member = this.memberIn(i);
      if (member !== undefined) see(member);
    }
  }

  private anyMeets(meets: CasterRegionTest): boolean {
    const spheres = this.batch.slotSpheres();
    for (let i = 0; i < this.batch.count; i += 1) if (meets(sphereAt(spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!, spheres[i * 4 + 3]!))) return true;
    return false;
  }

  dispose(): void {
    if (passCastersOf(this.batch.mesh) !== this) return;
    setPassCasters(this.batch.mesh, null);
    setCasterBoundsTest(this.batch.mesh, null);
    (this.mesh as unknown as { dispose?: () => void }).dispose?.();
    disposeSharingGeometry(this.own.geometry, this.own.columns);
  }
}

/** Have `batch` (it casts, and draws `source`, in each slot the object `memberIn` says) drawn member by member in the shadow maps, for as long as it is there. */
export function castByPass(batch: AttributeInstancedMesh, source: THREE.BufferGeometry, memberIn: (slot: number) => THREE.Object3D | undefined): PassCasters {
  const casters = new PassCasters(batch, source, memberIn);
  const dispose = batch.dispose.bind(batch);
  batch.dispose = () => {
    casters.dispose();
    dispose();
  };
  return casters;
}

/** Shadow passes draw what `casters` picks in `o`'s place (null: they draw `o` as any pass does). */
export function setPassCasters(o: THREE.Object3D, casters: CastersOfPass | null): void {
  if (casters === null) dropMark(o.userData, PASS_CASTERS_KEY);
  else o.userData[PASS_CASTERS_KEY] = casters;
}

/** `o`'s casters, when a shadow pass draws a part of it (null: it draws there as it does anywhere). */
export function passCastersOf(o: THREE.Object3D): CastersOfPass | null {
  return (o.userData[PASS_CASTERS_KEY] as CastersOfPass | undefined) ?? null;
}
