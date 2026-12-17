/**
 * The palette pool: one storage buffer of bone matrices for every character
 * drawn instanced, so the parts many characters wear can be drawn together
 * with each instance skinning from its own wearer's bones.
 *
 * - A palette is three's own numbers: the character's `skeleton.boneMatrices`
 *   (bone world × inverse bind, one `mat4` a bone, world space) copied after
 *   one `skeleton.update()` a character a frame. three's bind matrix inverse
 *   only undoes the mesh's world, so skinning from these in world space draws
 *   exactly what three's own skinned draw does.
 * - The buffer has two halves, this frame's and last frame's (motion vectors
 *   read the other), and one frame uniform names the current half: the
 *   halves swap by that value alone, so the binding never changes and no
 *   draw is refreshed in full for it. A character not written last frame
 *   writes both halves (it shows no motion).
 * - A character takes a base (its first matrix in a half) when it joins and
 *   keeps it for its life; a freed base is reused. One update range a frame
 *   covers what was written.
 * - The buffer grows by doubling up to the device's storage binding limit; a
 *   character that fits only past it is not taken, and is counted alone (it
 *   draws as a skinned mesh of its own).
 */
import { grownCapacity, residentBytes } from '@thirdlight/shared';
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';

import type { N } from './effects-tsl';
import { RangeAllocator, type PoolDeviceLimits } from './occlusion-instances-rule';

const TSL: N = TSLTyped;

/** Floats in one bone matrix (a `mat4`). */
const MATRIX_FLOATS = 16;
/** Bytes of one bone matrix. */
const MATRIX_BYTES = MATRIX_FLOATS * 4;
/** Matrices a half holds at first: a few characters' worth, grown as they come. */
const FIRST_MATRICES = 256;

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

/** The pool's nodes, for a skinned draw's program. */
export interface SkinPaletteNodes {
  /** The buffer as `vec4`s: matrix `m` of a half is elements `4m` to `4m + 3` (columns). */
  readonly palettes: N;
  /** The frame uniform: the matrices a half holds × 2 + the current half (0 or 1). */
  readonly frame: N;
}

/**
 * Bone `joint` of the character at `base`, this frame's (`previous` false) or last frame's, as a `mat4` (TSL; the
 * vertex stage of a skinned instanced draw). `base` and `joint` are `uint` nodes.
 */
export function paletteMatrix(nodes: SkinPaletteNodes, base: N, joint: N, previous: boolean): N {
  const half = nodes.frame.bitAnd(1);
  const perHalf = nodes.frame.shiftRight(1);
  const which = previous ? TSL.uint(1).sub(half) : half;
  const at = which.mul(perHalf).add(base).add(joint).mul(4).toVar();
  const col = (k: number): N => nodes.palettes.element(at.add(k));
  return TSL.mat4(col(0), col(1), col(2), col(3));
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
  /** Whether the buffer was made since its last upload (it goes up whole). */
  private grownSinceUpload = false;
  private last = { written: 0, writtenBoth: 0, uploadedFloats: 0 };
  private readonly offBytes: () => void;
  private disposed = false;
  readonly nodes: SkinPaletteNodes;

  /** `limits`: the device's (the renderer's `backend.device.limits`); absent: no bound known. */
  constructor(limits?: PoolDeviceLimits | null) {
    const limit = paletteMatricesLimit(limits);
    this.alloc = new RangeAllocator(Math.min(FIRST_MATRICES, Math.max(1, limit)));
    this.alloc.limit = limit;
    // A stand-in until the first character comes (a binding is never empty).
    this.buffer = new StorageBufferAttribute(new Float32Array(4), 4);
    this.buffer.name = 'tl-skin-palettes';
    this.nodes = { palettes: TSL.storage(this.buffer, 'vec4', 1).toReadOnly(), frame: TSL.uniform(0, 'uint') };
    this.offBytes = residentBytes.register('sceneObjects', () => this.bytes());
  }

  /**
   * Take a character on: its base (its first matrix in a half), kept until it is let go; the same base when it is
   * on already. Null: it fits only past the device's limit, and is counted alone.
   */
  attach(skeleton: THREE.Skeleton): number | null {
    const have = this.characters.get(skeleton);
    if (have !== undefined) return have.base;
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
  }

  /**
   * The frame's palettes, after the animators and world matrices: the halves swap, and each character (those
   * `wanted` says, default all) is updated once and copied into this frame's half (both halves when it was not
   * written last frame). One update range covers what was written.
   */
  write(wanted?: (skeleton: THREE.Skeleton) => boolean): void {
    if (this.disposed) return;
    this.frameNo += 1;
    this.half = 1 - this.half;
    this.nodes.frame.value = this.perHalf * 2 + this.half;
    const floats = this.buffer.array as Float32Array;
    const halfFloats = this.perHalf * MATRIX_FLOATS;
    let lo = Number.POSITIVE_INFINITY;
    let hi = 0;
    let written = 0;
    let writtenBoth = 0;
    for (const c of this.characters.values()) {
      if (wanted !== undefined && !wanted(c.skeleton)) continue;
      c.skeleton.update();
      const src = c.skeleton.boneMatrices;
      // A skeleton made without its matrices (three makes them in its constructor) has nothing to copy.
      if (src === null) continue;
      const n = c.matrices * MATRIX_FLOATS;
      const view = src.length === n ? src : src.subarray(0, n);
      const at = this.half * halfFloats + c.base * MATRIX_FLOATS;
      floats.set(view, at);
      lo = Math.min(lo, at);
      hi = Math.max(hi, at + n);
      if (c.written !== this.frameNo - 1) {
        const other = (1 - this.half) * halfFloats + c.base * MATRIX_FLOATS;
        floats.set(view, other);
        lo = Math.min(lo, other);
        hi = Math.max(hi, other + n);
        writtenBoth += 1;
      }
      c.written = this.frameNo;
      written += 1;
    }
    let uploadedFloats = 0;
    if (written > 0) {
      this.buffer.clearUpdateRanges();
      if (this.grownSinceUpload) {
        // A buffer made since the last upload goes up whole (no range).
        uploadedFloats = floats.length;
        this.grownSinceUpload = false;
      } else {
        this.buffer.addUpdateRange(lo, hi - lo);
        uploadedFloats = hi - lo;
      }
      this.buffer.needsUpdate = true;
    }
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
    this.buffer.name = 'tl-skin-palettes';
    this.nodes.palettes.value = this.buffer;
    this.nodes.frame.value = this.perHalf * 2 + this.half;
    this.grownSinceUpload = true;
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
    this.characters.clear();
    this.refused.clear();
  }
}
