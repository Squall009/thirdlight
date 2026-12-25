/**
 * A GPU buffer that keeps what it holds as it grows, a little a frame.
 *
 * Another size is another buffer. Sent from the page again in the frame that needed the room, that is all it holds in
 * one frame: tens of megabytes. So a larger one is begun while there is still room, what is held is copied into it on
 * the GPU a few megabytes a frame ({@link GrowingGpuBuffer.frame}), what is written meanwhile goes into both where
 * the copy has passed, and it takes the old one's place once it is whole. Only a buffer that runs out before that
 * copies the rest at once ({@link GrowingGpuBuffer.reserve}).
 */
import type { WordSink } from './block-table';
import { GPU_BUFFER_USAGE, type GpuBuffer, type GpuEncoder } from './tracer-gpu';

/** The part of a `GPUDevice` it calls. */
export interface GrowingBufferDevice {
  createBuffer(desc: { size: number; usage: number; label?: string }): GpuBuffer;
  createCommandEncoder(): GpuEncoder;
  readonly limits?: { readonly maxStorageBufferBindingSize?: number; readonly maxBufferSize?: number };
  readonly queue: { writeBuffer(b: GpuBuffer, offset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void; submit(list: unknown[]): void };
}

/** A larger buffer is this many times the old one's size. */
export const BUFFER_GROWTH = 1.5;

/** It is begun with this share of the buffer free or less. */
export const BUFFER_GROW_AT = 1 / 8;

/** The first buffer's size at least: a world's first blocks do not grow it time and again. */
const FIRST_BYTES = 1024 * 1024;

export class GrowingGpuBuffer {
  private now: GpuBuffer | null = null;
  /** The larger buffer filled beside {@link now}, and how much of it is. */
  private next: GpuBuffer | null = null;
  private copied = 0;
  /** Bytes in use from the start, and at the last {@link frame}. */
  private used = 0;
  private usedBefore = 0;
  /** Times it was replaced by a larger one. */
  grown = 0;

  /** `unit`: the bytes of one record; sizes and copies are whole ones. */
  constructor(
    private readonly device: GrowingBufferDevice,
    private readonly unit: number,
    private readonly label: string,
  ) {}

  /** The buffer as a pass binds it now (null: none yet). */
  get buffer(): GpuBuffer | null {
    return this.now;
  }

  /** Bytes on the GPU (both buffers while it grows). */
  get gpuBytes(): number {
    return (this.now?.size ?? 0) + (this.next?.size ?? 0);
  }

  /** The first `bytes` bytes are in use from here on: a buffer that does not hold them is replaced now. */
  reserve(bytes: number): void {
    this.used = Math.max(this.used, bytes);
    if (this.now !== null && this.now.size >= this.used) return;
    if (this.next !== null && this.next.size < this.used) this.drop();
    if (this.next === null) this.begin(this.used);
    this.copy(Infinity);
    this.take();
  }

  /** `count` elements of `data` from `from` on, written `offset` bytes into the buffer (within what is reserved). */
  write(offset: number, data: Uint32Array, from: number, count: number): void {
    const q = this.device.queue;
    q.writeBuffer(this.now!, offset, data, from, count);
    // What lies past the copy yet comes with it.
    if (this.next !== null && offset < this.copied) q.writeBuffer(this.next, offset, data, from, count);
  }

  /**
   * Once a frame: a larger buffer begun once little room is left, and about `bytes` copied into it, more where the
   * room would run out before the copy is done; the bytes copied.
   */
  frame(bytes: number): number {
    if (this.now === null) return 0;
    const added = this.used - this.usedBefore;
    this.usedBefore = this.used;
    const room = this.now.size - this.used;
    if (this.next === null && (room > this.now.size * BUFFER_GROW_AT || !this.begin(this.used))) return 0;
    const left = this.used - this.copied;
    const n = this.copy(Math.max(bytes, left * Math.min(1, added / Math.max(1, room))));
    if (this.copied >= this.used) this.take();
    return n;
  }

  /** A larger buffer made, for `bytes` at least; false: the device binds none larger than there is. */
  private begin(bytes: number): boolean {
    const { limits } = this.device;
    const most = Math.min(limits?.maxStorageBufferBindingSize ?? Infinity, limits?.maxBufferSize ?? Infinity);
    const whole = (n: number): number => Math.ceil(n / this.unit) * this.unit;
    const wanted = Math.min(whole(this.now === null ? FIRST_BYTES : this.now.size * BUFFER_GROWTH), Math.floor(most / this.unit) * this.unit);
    // Past what a pass can bind the device says so: what is held no longer fits.
    const size = Math.max(wanted, whole(bytes));
    if (this.now !== null && size <= this.now.size) return false;
    this.next = this.device.createBuffer({ size, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST | GPU_BUFFER_USAGE.COPY_SRC, label: this.label });
    this.copied = 0;
    return true;
  }

  /** About `bytes` more of what is in use copied into the larger buffer (a record at least); the bytes copied. */
  private copy(bytes: number): number {
    const n = Math.min(Math.min(this.used, this.now?.size ?? 0) - this.copied, Math.max(1, Math.floor(bytes / this.unit)) * this.unit);
    if (n <= 0) return 0;
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.now!, this.copied, this.next!, this.copied, n);
    this.device.queue.submit([enc.finish()]);
    this.copied += n;
    return n;
  }

  private take(): void {
    if (this.now !== null) {
      this.now.destroy();
      this.grown++;
    }
    this.now = this.next;
    this.next = null;
  }

  private drop(): void {
    this.next?.destroy();
    this.next = null;
  }

  dispose(): void {
    this.drop();
    this.now?.destroy();
    this.now = null;
  }
}

/** `buffer` as the place a table's words are kept in (`block-table.ts`), with no copy of them on the page. */
export function gpuWords(buffer: GrowingGpuBuffer): WordSink {
  return {
    reserve: (words) => buffer.reserve(words * 4),
    write: (at, from, start, count) => {
      if (count > 0) buffer.write(at * 4, from, start, count);
    },
  };
}
