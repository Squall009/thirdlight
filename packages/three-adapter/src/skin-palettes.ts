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
 * - The weights of its morph targets are kept as its bones are, each list of
 *   them (a face's) at a base of its own (batch-morphs.ts).
 * - The buffer grows by doubling up to the device's storage binding limit; a
 *   character that fits only past it is not taken, and is counted alone (it
 *   draws as a skinned mesh of its own).
 */
import { grownCapacity, residentBytes } from '@thirdlight/shared';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';

import { morphMatrices, writeMorphs, type MorphWeights } from './batch-morphs';
import { writeBones } from './character-skeleton';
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
const JOIN_MATRICES = 32;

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

/** A stretch of each half that one thing writes: a character's bones, or a list of its morph targets' weights. */
interface PoolBlock {
  readonly base: number;
  readonly matrices: number;
  /** Put what it holds now at `at`; true when that changed what was there. */
  readonly write: (floats: Float32Array, at: number) => boolean;
  /** The frame it was last written in (-1: never). */
  written: number;
  /** Both buffer halves hold identical bytes for this block. */
  bothSame: boolean;
}

interface PoolCharacter {
  readonly bones: PoolBlock;
  readonly morphs: Map<MorphWeights, PoolBlock>;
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

/** The pool's buffer while no character is on it (a binding is never empty). */
function standInBuffer(): StorageBufferAttribute {
  const b = new StorageBufferAttribute(new Float32Array(4), 4);
  b.name = PALETTES_NAME;
  return b;
}

export class SkinPalettes {
  private readonly alloc: RangeAllocator;
  private readonly characters = new Map<THREE.Skeleton, PoolCharacter>();
  /** Every character's lists of weights. */
  private readonly morphs = new Map<MorphWeights, PoolBlock>();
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
   * Take a character on, with the lists of weights its meshes morph by: its base (its first matrix in a half), kept
   * until it is let go; the same base when it is on already (its lists are then these). Null: it fits only past the
   * device's limit, and is counted alone.
   */
  attach(skeleton: THREE.Skeleton, weights: Iterable<MorphWeights> = []): number | null {
    let c = this.characters.get(skeleton);
    if (c === undefined) {
      if (this.limitsOf !== null) {
        const limits = this.limitsOf();
        if (limits !== null && limits !== undefined) {
          this.alloc.limit = paletteMatricesLimit(limits);
          this.limitsOf = null;
        }
      }
      const bones = this.block(skeleton.bones.length, (floats, at) => writeBones(skeleton, floats, at));
      if (bones === null) {
        this.refused.add(skeleton);
        return null;
      }
      this.refused.delete(skeleton);
      this.characters.set(skeleton, (c = { bones, morphs: new Map() }));
    }
    const wanted = new Set(weights);
    for (const [list, block] of c.morphs) if (!wanted.has(list)) this.dropMorphs(c, list, block);
    for (const list of wanted) {
      if (c.morphs.has(list)) continue;
      const block = this.block(morphMatrices(list.length), (floats, at) => writeMorphs(list, floats, at));
      if (block === null) continue;
      c.morphs.set(list, block);
      this.morphs.set(list, block);
    }
    return c.bones.base;
  }

  /** Room for `matrices` in each half (null: only past the device's limit). */
  private block(matrices: number, write: PoolBlock['write']): PoolBlock | null {
    const base = this.alloc.alloc(matrices);
    if (base < 0) return null;
    if (this.alloc.size > this.perHalf) this.grow(Math.min(this.alloc.limit, grownCapacity(this.perHalf, this.alloc.size, FIRST_MATRICES)));
    return { base, matrices, write, written: -1, bothSame: false };
  }

  private dropMorphs(c: PoolCharacter, list: MorphWeights, block: PoolBlock): void {
    c.morphs.delete(list);
    this.morphs.delete(list);
    this.alloc.release(block.base, block.matrices);
  }

  /** A character's base (null: not on the pool). */
  baseOf(skeleton: THREE.Skeleton): number | null {
    return this.characters.get(skeleton)?.bones.base ?? null;
  }

  /** Where the weights of a mesh's morph targets begin (null: not on the pool). */
  morphBaseOf(weights: MorphWeights): number | null {
    return this.morphs.get(weights)?.base ?? null;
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
    this.alloc.release(c.bones.base, c.bones.matrices);
    for (const [list, block] of c.morphs) this.dropMorphs(c, list, block);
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
    const { spans } = this;
    spans.count = 0;
    let written = 0;
    let writtenBoth = 0;
    for (const [skeleton, c] of this.characters) {
      const posed = wanted === undefined || wanted(skeleton);
      if (posed) written += 1;
      if (this.writeBlock(c.bones, posed)) writtenBoth += 1;
      for (const block of c.morphs.values()) this.writeBlock(block, posed);
    }
    let uploadedFloats = spans.count;
    if (this.grownSinceUpload && uploadedFloats > 0) {
      // A buffer made since the last upload goes up whole (no range).
      uploadedFloats = this.buffer.array.length;
      this.grownSinceUpload = false;
      spans.clear();
      this.buffer.needsUpdate = true;
    } else if (spans.flush(this.buffer)) uploadedFloats = this.buffer.updateRanges.reduce((n, r) => n + r.count, 0);
    this.last = { written, writtenBoth, uploadedFloats };
  }

  /** A block's part of the frame ({@link write}); true when it was written into both halves. */
  private writeBlock(block: PoolBlock, posed: boolean): boolean {
    const floats = this.buffer.array as Float32Array;
    const halfFloats = this.perHalf * MATRIX_FLOATS;
    const n = block.matrices * MATRIX_FLOATS;
    const at = this.half * halfFloats + block.base * MATRIX_FLOATS;
    const other = (1 - this.half) * halfFloats + block.base * MATRIX_FLOATS;
    const writtenLast = block.written === this.frameNo - 1;
    if (!posed) {
      if (writtenLast && !block.bothSame) {
        floats.copyWithin(at, other, other + n);
        this.spans.mark(at, n);
        block.bothSame = true;
      }
      return false;
    }
    const changed = block.write(floats, at);
    if (changed) this.spans.mark(at, n);
    block.written = this.frameNo;
    if (writtenLast) {
      if (changed) block.bothSame = false;
      return false;
    }
    floats.copyWithin(other, at, at + n);
    this.spans.mark(other, n);
    block.bothSame = true;
    return true;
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
    for (const c of this.characters.values()) used += c.bones.matrices;
    for (const block of this.morphs.values()) used += block.matrices;
    return { characters: this.characters.size, alone: this.refused.size, capacity: this.perHalf, used, bytes: this.bytes(), ...this.last };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offBytes();
    this.unpin();
    this.characters.clear();
    this.morphs.clear();
    this.refused.clear();
  }
}
