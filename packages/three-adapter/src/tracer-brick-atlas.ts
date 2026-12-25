/**
 * The traced models' distance samples on the GPU: one 3D texture of sample blocks side by side
 * (`brickAtlasOrigin`), in which a set's blocks keep their places while a model with it is traced.
 *
 * It grows without stopping a frame: a larger texture is filled beside the one in use, a few megabytes copied on the
 * GPU a frame, and takes its place once it holds all of it. Blocks that only it has room for are written there at once.
 */
import { DISTANCE_BRICK_SIDE } from '@thirdlight/project-model';

import { RangeAllocator } from './range-allocator';
import { GPU_TEXTURE_USAGE, type GpuEncoder, type GpuTexture } from './tracer-gpu';
import { ATLAS_AXIS_BLOCKS, brickAtlasOrigin, putSampleBlocks } from './tracer-objects';

/** The part of a `GPUDevice` it calls. */
export interface BrickAtlasDevice {
  createTexture(desc: Record<string, unknown>): GpuTexture;
  createCommandEncoder(): GpuEncoder;
  readonly queue: { writeTexture(dst: { texture: GpuTexture; origin?: readonly number[] }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, size: readonly number[]): void; submit(list: unknown[]): void };
}

/** Blocks along x and y: rows of 504 bytes, nearly all of the 512 a copy's rows are padded to. */
export const ATLAS_SIDE_BLOCKS = 56;
const LAYER_BLOCKS = ATLAS_SIDE_BLOCKS * ATLAS_SIDE_BLOCKS;
/** Texels along x and y, and the bytes of a layer of blocks. */
const SIDE = ATLAS_SIDE_BLOCKS * DISTANCE_BRICK_SIDE;
const LAYER_BYTES = SIDE * SIDE * DISTANCE_BRICK_SIDE;
/** A larger texture has this many times the layers. */
const GROWTH = 1.5;

/** A texture and the layers of blocks it holds. */
interface Layers {
  readonly texture: GpuTexture;
  readonly count: number;
}

export class GrowingBrickAtlas {
  private now: Layers | null = null;
  /** The larger texture filled beside {@link now}, and the layers it holds of it yet. */
  private next: Layers | null = null;
  private copied = 0;
  private bound: unknown = null;
  private readonly places = new RangeAllocator(LAYER_BLOCKS);
  /** A row of blocks as texels. */
  private readonly row = new Uint8Array(SIDE * DISTANCE_BRICK_SIDE * DISTANCE_BRICK_SIDE);

  constructor(private readonly device: BrickAtlasDevice) {
    this.places.limit = LAYER_BLOCKS * ATLAS_AXIS_BLOCKS;
  }

  /** The texture as a pass binds it (null: none yet). */
  get view(): unknown {
    return this.bound;
  }

  /** Bytes on the GPU (both textures while it grows). */
  get gpuBytes(): number {
    return ((this.now?.count ?? 0) + (this.next?.count ?? 0)) * LAYER_BYTES;
  }

  /** `count` blocks one after another: the first (-1: a 3D texture holds no more). */
  alloc(count: number): number {
    return this.places.alloc(count);
  }

  release(first: number, count: number): void {
    this.places.release(first, count);
  }

  /** Whether a pass that binds the texture now finds `count` blocks from `first` on in it. */
  holds(first: number, count: number): boolean {
    return this.now !== null && first + count <= this.now.count * LAYER_BLOCKS;
  }

  /** `samples`' blocks from the `from`th on, written from block `at` on: how many were (at most a row of the texture; 0: the one that has room for them is still to come). */
  write(at: number, samples: Uint8Array, from: number, count: number): number {
    const layer = Math.floor(at / LAYER_BLOCKS);
    const into: GpuTexture[] = [];
    if (this.now !== null && layer < this.now.count) into.push(this.now.texture);
    // What the copy has not passed comes with it.
    if (this.next !== null && layer < this.next.count && (into.length === 0 || layer < this.copied)) into.push(this.next.texture);
    if (into.length === 0) return 0;
    const n = Math.min(count, ATLAS_SIDE_BLOCKS - (at % ATLAS_SIDE_BLOCKS));
    const width = n * DISTANCE_BRICK_SIDE;
    putSampleBlocks(this.row, width, DISTANCE_BRICK_SIDE, [0, 0, 0], samples, from, n);
    const data = this.row.subarray(0, width * DISTANCE_BRICK_SIDE * DISTANCE_BRICK_SIDE);
    for (const texture of into) this.device.queue.writeTexture({ texture, origin: brickAtlasOrigin(at, ATLAS_SIDE_BLOCKS) }, data, { bytesPerRow: width, rowsPerImage: DISTANCE_BRICK_SIDE }, [width, DISTANCE_BRICK_SIDE, DISTANCE_BRICK_SIDE]);
    return n;
  }

  /** Once a frame: a larger texture begun once the blocks handed out do not fit, and about `bytes` copied into it (a layer at least); the bytes copied. */
  frame(bytes: number): number {
    const layers = Math.ceil(this.places.usedEnd() / LAYER_BLOCKS);
    if (this.next === null) {
      const had = this.now?.count ?? 0;
      if (layers <= had) return 0;
      this.next = this.make(Math.min(ATLAS_AXIS_BLOCKS, Math.max(layers, Math.ceil(had * GROWTH))));
      this.copied = 0;
    }
    const left = (this.now?.count ?? 0) - this.copied;
    const n = Math.min(left, Math.max(1, Math.floor(bytes / LAYER_BYTES)));
    if (n > 0) {
      const encoder = this.device.createCommandEncoder();
      const origin = [0, 0, this.copied * DISTANCE_BRICK_SIDE];
      encoder.copyTextureToTexture!({ texture: this.now!.texture, origin }, { texture: this.next.texture, origin }, [SIDE, SIDE, n * DISTANCE_BRICK_SIDE]);
      this.device.queue.submit([encoder.finish()]);
      this.copied += n;
    }
    if (n === left) this.take();
    return n * LAYER_BYTES;
  }

  private make(count: number): Layers {
    // Drawable, though nothing draws it: such a texture is cleared on the GPU, another from as many bytes of zeros written for it.
    const usage = GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.COPY_SRC | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT;
    return { count, texture: this.device.createTexture({ size: [SIDE, SIDE, count * DISTANCE_BRICK_SIDE], dimension: '3d', format: 'r8unorm', usage, label: 'tracer brick atlas' }) };
  }

  private take(): void {
    this.now?.texture.destroy();
    this.now = this.next;
    this.next = null;
    this.bound = this.now!.texture.createView();
  }

  dispose(): void {
    this.now?.texture.destroy();
    this.next?.texture.destroy();
    this.now = this.next = null;
    this.bound = null;
  }
}
