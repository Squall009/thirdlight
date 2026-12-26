/**
 * The palette pool: one storage buffer of bone matrices for every character
 * drawn instanced, so what many characters draw alike (their bodies, the parts
 * they wear) is drawn together with each instance skinning from its own
 * character's bones.
 *
 * - A palette is three's own numbers: what `skeleton.update()` would put into
 *   `skeleton.boneMatrices` (bone world × inverse bind, one `mat4` a bone,
 *   world space), worked out straight into the buffer. three's bind matrix
 *   inverse only undoes the mesh's world, so skinning from these in world
 *   space draws exactly what three's own skinned draw does. The skeleton's own
 *   matrices stay three's: it updates them for the meshes it draws by
 *   themselves, once a frame, and keeps the frame before's for their motion.
 * - The buffer has two halves, this frame's and last frame's (motion vectors
 *   read the other), and one frame uniform names the current half: the
 *   halves swap by that value alone, so the binding never changes and no
 *   draw is refreshed in full for it. A character not written last frame
 *   writes both halves (it shows no motion), and one no longer written keeps
 *   its last pose in both, for whoever draws it all the same.
 * - A character takes a base (its first matrix in a half) when it joins and
 *   keeps it for its life; a freed base is reused. Only matrices that changed
 *   are uploaded: a crowd that stands still costs no upload.
 * - The buffer grows by doubling up to the device's storage binding limit; a
 *   character that fits only past it is not taken, and is counted alone (it
 *   draws as a skinned mesh of its own).
 */
import { grownCapacity, residentBytes } from '@thirdlight/shared';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';

import type { N } from './effects-tsl';
import { pinBuilds } from './node-builds';
import { type PoolDeviceLimits } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { MATRIX_FLOATS, setActiveSkinFrame, SKIN_DRAW_KEY, type SkinDraw, type SkinPaletteNodes } from './skin-draw';
import { paintBaseOf } from './vertex-paint-draw';
import { WrittenSpans } from './written-spans';

const TSL: N = TSLTyped;

/** Bytes of one bone matrix. */
const MATRIX_BYTES = MATRIX_FLOATS * 4;
/** Matrices a half holds at first: a few characters' worth, grown as they come. */
const FIRST_MATRICES = 256;
/** Matrices between two written palettes that are uploaded with them: a character or two that stood still costs less than another write. */
const JOIN_MATRICES = 256;

/**
 * The most bone matrices a half may hold on a device: both halves bound whole stay within the storage binding and
 * buffer size limits (null limits: no bound known).
 */
export function paletteMatricesLimit(limits: PoolDeviceLimits | null | undefined): number {
  const bytes = Math.min(limits?.maxStorageBufferBindingSize ?? Number.POSITIVE_INFINITY, limits?.maxBufferSize ?? Number.POSITIVE_INFINITY);
  return Number.isFinite(bytes) ? Math.floor(bytes / (2 * MATRIX_BYTES)) : Number.POSITIVE_INFINITY;
}

/** What the pool holds now (diagnostics and the tests). */
export interface SkinPaletteCounts {
  /** Characters on the pool, and those that fit only past the device's limit (drawn alone). */
  readonly characters: number;
  readonly alone: number;
  /** Bone matrices a half holds, and those taken by characters. */
  readonly capacity: number;
  readonly used: number;
  /** The buffer's bytes (both halves). */
  readonly bytes: number;
  /** Characters written in the last frame, those of them written into both halves, and the floats uploaded. */
  readonly written: number;
  readonly writtenBoth: number;
  readonly uploadedFloats: number;
}

interface PoolCharacter {
  readonly skeleton: THREE.Skeleton;
  readonly base: number;
  readonly matrices: number;
  /** The frame it was last written in (-1: never). */
  written: number;
}

/** `mesh.userData[SKIN_POOL_KEY]`: the pool a character's skinned mesh may be drawn instanced from (its character is on it). */
export const SKIN_POOL_KEY = '__tlSkinPool';

/**
 * The bind matrix of a skinned geometry's batch: the first one met (a part is prepared once a part and rig, so its
 * wearers share it; a model's meshes share their file's). A member bound otherwise is drawn alone. A painted copy is
 * drawn with its model's geometry, so it is asked and noted by that.
 */
const groupBinds = new WeakMap<THREE.BufferGeometry, THREE.Matrix4>();

/** The bind matrix a batch of `geometry` draws with (null: none noted yet). */
export function groupBindOf(geometry: THREE.BufferGeometry): THREE.Matrix4 | null {
  return groupBinds.get(paintBaseOf(geometry)) ?? null;
}

/** Note `mesh`'s bind as its geometry's batch bind when none is yet. */
export function noteGroupBind(mesh: THREE.SkinnedMesh): void {
  const geometry = paintBaseOf(mesh.geometry);
  if (!groupBinds.has(geometry)) groupBinds.set(geometry, mesh.bindMatrix.clone());
}

/** The pool buffer's name (a GPU capture's label). */
const PALETTES_NAME = 'tl-skin-palettes';

const IDENTITY = new THREE.Matrix4().elements;

/**
 * `skeleton`'s bone matrices into `floats` from `at` on, as three's `Skeleton.update` works them out (a bone's world ×
 * its inverse bind); whether any differs from what is there.
 */
function writePalette(skeleton: THREE.Skeleton, floats: Float32Array, at: number): boolean {
  const { bones, boneInverses } = skeleton;
  let changed = false;
  let to = at;
  for (let i = 0; i < bones.length; i += 1) {
    const w = (bones[i] as THREE.Bone | undefined)?.matrixWorld.elements ?? IDENTITY;
    const b = boneInverses[i]!.elements;
    // Read once a bone: a crowd is thousands of these products a frame.
    const w0 = w[0]!, w1 = w[1]!, w2 = w[2]!, w3 = w[3]!, w4 = w[4]!, w5 = w[5]!, w6 = w[6]!, w7 = w[7]!;
    const w8 = w[8]!, w9 = w[9]!, w10 = w[10]!, w11 = w[11]!, w12 = w[12]!, w13 = w[13]!, w14 = w[14]!, w15 = w[15]!;
    for (let c = 0; c < MATRIX_FLOATS; c += 4, to += 4) {
      const x = b[c]!, y = b[c + 1]!, z = b[c + 2]!, k = b[c + 3]!;
      // Compared as stored (float32).
      const v0 = Math.fround(w0 * x + w4 * y + w8 * z + w12 * k);
      const v1 = Math.fround(w1 * x + w5 * y + w9 * z + w13 * k);
      const v2 = Math.fround(w2 * x + w6 * y + w10 * z + w14 * k);
      const v3 = Math.fround(w3 * x + w7 * y + w11 * z + w15 * k);
      if (floats[to] === v0 && floats[to + 1] === v1 && floats[to + 2] === v2 && floats[to + 3] === v3) continue;
      floats[to] = v0;
      floats[to + 1] = v1;
      floats[to + 2] = v2;
      floats[to + 3] = v3;
      changed = true;
    }
  }
  return changed;
}

/** The pool's buffer while no character is on it (a binding is never empty). */
function standInBuffer(): StorageBufferAttribute {
  const b = new StorageBufferAttribute(new Float32Array(4), 4);
  b.name = PALETTES_NAME;
  return b;
}

export class SkinPalettes {
  private readonly alloc: RangeAllocator;
  private readonly characters = new Map<THREE.Skeleton, PoolCharacter>();
  /** Characters refused past the limit (drawn alone). */
  private readonly refused = new Set<THREE.Skeleton>();
  /** Matrices a half holds (0: no buffer yet). */
  private perHalf = 0;
  private buffer: StorageBufferAttribute;
  /** The half this frame writes (0 or 1). */
  private half = 0;
  private frameNo = 0;
  /** What was written since the last upload. */
  private readonly spans = new WrittenSpans(JOIN_MATRICES * MATRIX_FLOATS);
  /** Whether the buffer was made since its last upload (it goes up whole). */
  private grownSinceUpload = false;
  private last = { written: 0, writtenBoth: 0, uploadedFloats: 0 };
  private readonly offBytes: () => void;
  private readonly unpin: () => void;
  private disposed = false;
  readonly nodes: SkinPaletteNodes;

  /** Where the device's limits are read, until they are known (a renderer made after the pool). */
  private limitsOf: (() => PoolDeviceLimits | null | undefined) | null;

  /**
   * `limits`: the device's (the renderer's `backend.device.limits`), or where to read them when the first character
   * comes (no renderer yet); absent: no bound known.
   */
  constructor(limits?: PoolDeviceLimits | null | (() => PoolDeviceLimits | null | undefined)) {
    this.limitsOf = typeof limits === 'function' ? limits : null;
    const limit = paletteMatricesLimit(typeof limits === 'function' ? null : limits);
    this.alloc = new RangeAllocator(Math.min(FIRST_MATRICES, Math.max(1, limit)));
    this.alloc.limit = limit;
    // A stand-in until the first character comes (a binding is never empty).
    this.buffer = standInBuffer();
    this.nodes = { palettes: TSL.storage(this.buffer, 'vec4', 1).toReadOnly(), frame: TSL.uniform(0, 'uint') };
    this.offBytes = residentBytes.register('sceneObjects', () => this.bytes());
    // A batch comes and goes with who is in view; its programs (one a material shape) stay for whoever comes next.
    this.unpin = pinBuilds((o) => ((o as THREE.Object3D | null)?.userData?.[SKIN_DRAW_KEY] as SkinDraw | undefined)?.pool === this);
  }

  /**
   * Take a character on: its base (its first matrix in a half), kept until it is let go; the same base when it is
   * on already. Null: it fits only past the device's limit, and is counted alone.
   */
  attach(skeleton: THREE.Skeleton): number | null {
    const have = this.characters.get(skeleton);
    if (have !== undefined) return have.base;
    if (this.limitsOf !== null) {
      const limits = this.limitsOf();
      if (limits !== null && limits !== undefined) {
        this.alloc.limit = paletteMatricesLimit(limits);
        this.limitsOf = null;
      }
    }
    const matrices = skeleton.bones.length;
    const base = this.alloc.alloc(matrices);
    if (base < 0) {
      this.refused.add(skeleton);
      return null;
    }
    this.refused.delete(skeleton);
    this.characters.set(skeleton, { skeleton, base, matrices, written: -1 });
    if (this.alloc.size > this.perHalf) this.grow(Math.min(this.alloc.limit, grownCapacity(this.perHalf, this.alloc.size, FIRST_MATRICES)));
    return base;
  }

  /** A character's base (null: not on the pool). */
  baseOf(skeleton: THREE.Skeleton): number | null {
    return this.characters.get(skeleton)?.base ?? null;
  }

  /** Whether a character was refused past the device's limit (it draws alone). */
  isAlone(skeleton: THREE.Skeleton): boolean {
    return this.refused.has(skeleton);
  }

  /** Let a character go: its base is free for the next to come. */
  detach(skeleton: THREE.Skeleton): void {
    this.refused.delete(skeleton);
    const c = this.characters.get(skeleton);
    if (c === undefined) return;
    this.characters.delete(skeleton);
    this.alloc.release(c.base, c.matrices);
    // The last one gone (a scene unloaded): the buffer goes with it (its bytes read 0), made again for the next to come.
    if (this.characters.size === 0 && this.perHalf > 0) this.empty();
  }

  /** Back to the stand-in buffer (no character on the pool). */
  private empty(): void {
    this.perHalf = 0;
    this.buffer = standInBuffer();
    this.nodes.palettes.value = this.buffer;
    this.nodes.frame.value = this.half;
    setActiveSkinFrame(this.frameValue);
    this.grownSinceUpload = false;
  }

  /**
   * The frame's palettes, after the animators and world matrices: the halves swap, and each character (those
   * `wanted` says, default all) is worked out into this frame's half (and copied into the other when it was not
   * written last frame; the first frame it is left out, last frame's half is copied into this one). What changed is
   * uploaded.
   */
  write(wanted?: (skeleton: THREE.Skeleton) => boolean): void {
    if (this.disposed) return;
    this.frameNo += 1;
    this.half = 1 - this.half;
    this.nodes.frame.value = this.perHalf * 2 + this.half;
    setActiveSkinFrame(this.frameValue);
    const floats = this.buffer.array as Float32Array;
    const halfFloats = this.perHalf * MATRIX_FLOATS;
    const { spans } = this;
    spans.count = 0;
    let written = 0;
    let writtenBoth = 0;
    for (const c of this.characters.values()) {
      const n = c.matrices * MATRIX_FLOATS;
      const at = this.half * halfFloats + c.base * MATRIX_FLOATS;
      const other = (1 - this.half) * halfFloats + c.base * MATRIX_FLOATS;
      const writtenLast = c.written === this.frameNo - 1;
      if (wanted !== undefined && !wanted(c.skeleton)) {
        if (writtenLast) {
          floats.copyWithin(at, other, other + n);
          spans.mark(at, n);
        }
        continue;
      }
      if (writePalette(c.skeleton, floats, at)) spans.mark(at, n);
      if (!writtenLast) {
        floats.copyWithin(other, at, at + n);
        spans.mark(other, n);
        writtenBoth += 1;
      }
      c.written = this.frameNo;
      written += 1;
    }
    let uploadedFloats = spans.count;
    if (this.grownSinceUpload && uploadedFloats > 0) {
      // A buffer made since the last upload goes up whole (no range).
      uploadedFloats = floats.length;
      this.grownSinceUpload = false;
      spans.clear();
      this.buffer.needsUpdate = true;
    } else if (spans.flush(this.buffer)) uploadedFloats = this.buffer.updateRanges.reduce((n, r) => n + r.count, 0);
    this.last = { written, writtenBoth, uploadedFloats };
  }

  /** The buffer for `perHalf` matrices a half, each half's matrices kept at their bases. */
  private grow(perHalf: number): void {
    const next = new Float32Array(perHalf * 2 * MATRIX_FLOATS);
    if (this.perHalf > 0) {
      const old = this.buffer.array as Float32Array;
      const oldHalf = this.perHalf * MATRIX_FLOATS;
      next.set(old.subarray(0, oldHalf), 0);
      next.set(old.subarray(oldHalf, 2 * oldHalf), perHalf * MATRIX_FLOATS);
    }
    this.perHalf = perHalf;
    this.buffer = new StorageBufferAttribute(next, 4);
    this.buffer.name = PALETTES_NAME;
    this.nodes.palettes.value = this.buffer;
    this.nodes.frame.value = this.perHalf * 2 + this.half;
    setActiveSkinFrame(this.frameValue);
    this.grownSinceUpload = true;
  }

  /** The frame uniform's value now: the matrices a half holds × 2 + the current half. */
  get frameValue(): number {
    return this.perHalf * 2 + this.half;
  }

  /** The buffer the draws read now. */
  get attribute(): StorageBufferAttribute {
    return this.buffer;
  }

  /** The buffer's bytes (both halves; 0 before the first character). */
  bytes(): number {
    return this.perHalf * 2 * MATRIX_BYTES;
  }

  counts(): SkinPaletteCounts {
    let used = 0;
    for (const c of this.characters.values()) used += c.matrices;
    return { characters: this.characters.size, alone: this.refused.size, capacity: this.perHalf, used, bytes: this.bytes(), ...this.last };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offBytes();
    this.unpin();
    this.characters.clear();
    this.refused.clear();
  }
}
