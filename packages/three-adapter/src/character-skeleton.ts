/**
 * A character's one skeleton (model-parts.ts), and its bone matrices as the GPU gets them.
 *
 * three works those out from the bones' own `matrixWorld`, one object a bone, wherever each lies in memory: for a
 * crowd that is thousands a frame, and fetching them takes longer than the sums. What poses a character has where all
 * its nodes stand in one list (model-pose.ts), and the skeleton follows it: its matrices come straight from there, for
 * the shared pool (skin-palettes.ts) and for the meshes three draws by themselves, for which it calls `update`.
 *
 * While it follows a pose, a bone's own `matrixWorld` is right only where the pose was asked to write it (what hangs
 * on the bone needs it), and everywhere once `settle` was called: whoever reads the bones themselves (a ray cast at a
 * skinned mesh does, too) calls that first.
 */
import * as THREE from 'three';

import { MATRIX_FLOATS } from './skin-draw';

/** Numbers of an object's place in the world: its matrix without the last row, which is 0, 0, 0, 1. */
export const PLACE_FLOATS = 12;

/** Where a posed model's nodes stand, {@link PLACE_FLOATS} each. */
export interface PosedPlaces {
  readonly places: Float64Array;
  /** Write them to the nodes' own world matrices (once a pose). */
  settle(): void;
}

const IDENTITY = new THREE.Matrix4().elements;

/** The inverse binds without their last rows, by the first of them: the copies of a model share their file's. */
const flatInverses = new WeakMap<THREE.Matrix4, { readonly of: readonly THREE.Matrix4[]; readonly flat: Float64Array | null }[]>();

/** How far from 0, 0, 0, 1 a last row is by rounding alone. */
const ROUNDING = 1e-9;

/** `inverses` in one list (null: one has a last row of its own, which no bone's inverse bind should). */
function flatten(inverses: readonly THREE.Matrix4[]): Float64Array | null {
  const flat = new Float64Array(inverses.length * PLACE_FLOATS);
  for (let i = 0; i < inverses.length; i += 1) {
    const e = inverses[i]!.elements;
    if (Math.abs(e[3]) + Math.abs(e[7]) + Math.abs(e[11]) + Math.abs(e[15] - 1) > ROUNDING) return null;
    placeOf(e, flat, i * PLACE_FLOATS);
  }
  return flat;
}

function flatOf(inverses: readonly THREE.Matrix4[]): Float64Array | null {
  const first = inverses[0];
  if (first === undefined) return new Float64Array(0);
  let known = flatInverses.get(first);
  if (known === undefined) flatInverses.set(first, (known = []));
  let have = known.find(({ of }) => of.length === inverses.length && of.every((m, i) => m === inverses[i]));
  if (have === undefined) known.push((have = { of: [...inverses], flat: flatten(inverses) }));
  return have.flat;
}

/** A matrix's elements as a place, into `out` from `at` on. */
export function placeOf(elements: ArrayLike<number>, out: Float64Array, at: number): void {
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 3; r += 1) out[at + c * 3 + r] = elements[c * 4 + r]!;
}

/** A place into a matrix's elements (whose last row is 0, 0, 0, 1). */
export function placeTo(elements: number[], places: Float64Array, at: number): void {
  elements[0] = places[at]!;
  elements[1] = places[at + 1]!;
  elements[2] = places[at + 2]!;
  elements[4] = places[at + 3]!;
  elements[5] = places[at + 4]!;
  elements[6] = places[at + 5]!;
  elements[8] = places[at + 6]!;
  elements[9] = places[at + 7]!;
  elements[10] = places[at + 8]!;
  elements[12] = places[at + 9]!;
  elements[13] = places[at + 10]!;
  elements[14] = places[at + 11]!;
}

/** The matrices from the bones' own world matrices, as three's `Skeleton.update` works them out: world × inverse bind. */
function fromBones({ bones, boneInverses }: THREE.Skeleton, out: Float32Array, at: number): boolean {
  let changed = false;
  let to = at;
  for (let i = 0; i < bones.length; i += 1) {
    const w = (bones[i] as THREE.Bone | undefined)?.matrixWorld.elements ?? IDENTITY;
    const b = boneInverses[i]!.elements;
    const w0 = w[0]!, w1 = w[1]!, w2 = w[2]!, w3 = w[3]!, w4 = w[4]!, w5 = w[5]!, w6 = w[6]!, w7 = w[7]!;
    const w8 = w[8]!, w9 = w[9]!, w10 = w[10]!, w11 = w[11]!, w12 = w[12]!, w13 = w[13]!, w14 = w[14]!, w15 = w[15]!;
    for (let c = 0; c < MATRIX_FLOATS; c += 4, to += 4) {
      const x = b[c]!, y = b[c + 1]!, z = b[c + 2]!, k = b[c + 3]!;
      // Compared as stored (float32).
      const v0 = Math.fround(w0 * x + w4 * y + w8 * z + w12 * k);
      const v1 = Math.fround(w1 * x + w5 * y + w9 * z + w13 * k);
      const v2 = Math.fround(w2 * x + w6 * y + w10 * z + w14 * k);
      const v3 = Math.fround(w3 * x + w7 * y + w11 * z + w15 * k);
      if (out[to] === v0 && out[to + 1] === v1 && out[to + 2] === v2 && out[to + 3] === v3) continue;
      out[to] = v0;
      out[to + 1] = v1;
      out[to + 2] = v2;
      out[to + 3] = v3;
      changed = true;
    }
  }
  return changed;
}

/** The same from the pose's list: `from`, where in it each bone stands. */
function fromPlaces(places: Float64Array, from: Int32Array, inverses: Float64Array, out: Float32Array, at: number): boolean {
  let changed = false;
  let to = at;
  let b = 0;
  for (let i = 0; i < from.length; i += 1) {
    const w = from[i]!;
    const w0 = places[w]!, w1 = places[w + 1]!, w2 = places[w + 2]!, w3 = places[w + 3]!, w4 = places[w + 4]!, w5 = places[w + 5]!;
    const w6 = places[w + 6]!, w7 = places[w + 7]!, w8 = places[w + 8]!, w9 = places[w + 9]!, w10 = places[w + 10]!, w11 = places[w + 11]!;
    for (let c = 0; c < 4; c += 1, b += 3, to += 4) {
      const x = inverses[b]!, y = inverses[b + 1]!, z = inverses[b + 2]!;
      const last = c === 3 ? 1 : 0;
      const v0 = Math.fround(w0 * x + w3 * y + w6 * z + w9 * last);
      const v1 = Math.fround(w1 * x + w4 * y + w7 * z + w10 * last);
      const v2 = Math.fround(w2 * x + w5 * y + w8 * z + w11 * last);
      if (out[to] === v0 && out[to + 1] === v1 && out[to + 2] === v2 && out[to + 3] === last) continue;
      out[to] = v0;
      out[to + 1] = v1;
      out[to + 2] = v2;
      out[to + 3] = last;
      changed = true;
    }
  }
  return changed;
}

/** `skeleton`'s bone matrices into `out` from `at` on ({@link MATRIX_FLOATS} a bone), as three's `Skeleton.update` has them; whether any differs from what is there. */
export function writeBones(skeleton: THREE.Skeleton, out: Float32Array, at: number): boolean {
  return skeleton instanceof CharacterSkeleton ? skeleton.write(out, at) : fromBones(skeleton, out, at);
}

/** Figures of up to so many bones (or twice as many, and so on) are drawn by the same programs: a program names how long the list of matrices it reads is. */
const BONES_HELD = 128;

export class CharacterSkeleton extends THREE.Skeleton {
  /** The inverse binds in one list, shared by a model's copies (null: they cannot be, and it follows no pose). */
  private readonly inverses: Float64Array | null;
  /** What places its bones, and where in its list each is (null: they are read themselves). */
  private followed: { readonly by: PosedPlaces; readonly from: Int32Array } | null = null;

  constructor(bones: THREE.Bone[], boneInverses: THREE.Matrix4[]) {
    super(bones, boneInverses);
    this.inverses = flatOf(this.boneInverses);
  }

  /** three makes room for as many matrices as there are bones. */
  override init(): void {
    super.init();
    this.boneMatrices = new Float32Array(Math.max(1, Math.ceil(this.bones.length / BONES_HELD)) * BONES_HELD * MATRIX_FLOATS);
  }

  /**
   * Take the bones from `by` from now on, whose list has each at `placeOf(bone)` (null: from the bones themselves
   * again); false, and nothing changes, when it cannot: `by` has a bone nowhere (-1), or the binds are not to be had in one list.
   */
  follow(by: PosedPlaces | null, placeOf?: (bone: THREE.Object3D) => number): boolean {
    if (by === null || placeOf === undefined) {
      this.followed = null;
      return true;
    }
    const from = Int32Array.from(this.bones, placeOf);
    if (this.inverses === null || from.includes(-1)) return false;
    this.followed = { by, from };
    return true;
  }

  /** From here to the next pose the bones' own world matrices are right. */
  settle(): void {
    this.followed?.by.settle();
  }

  /** Where its bones stand while it follows a pose (null: read them themselves): the list, and where in it each is. */
  get posedAt(): { readonly places: Float64Array; readonly from: Int32Array } | null {
    const { followed } = this;
    return followed === null ? null : { places: followed.by.places, from: followed.from };
  }

  /** Its bone matrices into `out` ({@link writeBones}). */
  write(out: Float32Array, at: number): boolean {
    return this.followed === null || this.inverses === null ? fromBones(this, out, at) : fromPlaces(this.followed.by.places, this.followed.from, this.inverses, out, at);
  }

  /** three asks for this once a frame, for the meshes it draws by themselves. */
  override update(): void {
    if (this.followed === null) {
      super.update();
      return;
    }
    this.write(this.boneMatrices!, 0);
    if (this.boneTexture !== null) this.boneTexture.needsUpdate = true;
  }
}
