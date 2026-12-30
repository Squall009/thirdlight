/**
 * Large arrays that grow where they lie. A plain array grows into a new one: every byte is copied and every page of
 * the new one touched for the first time, tens of milliseconds in one frame for the hundred megabytes a world's
 * copies take. A WebAssembly memory reserves its address space once and only adds pages to it, so its growth costs
 * the same however much it holds (nothing is compiled for it: the memory alone is used).
 */
import { grownArray } from '@thirdlight/shared';

/** The size of a memory's page, and the most pages one may hold (32-bit addresses). */
const PAGE_BYTES = 65_536;
const MOST_PAGES = 65_536;
/** An array smaller than this is copied as it grows: that costs less than the address space a memory takes. */
export const GROWS_IN_PLACE_BYTES = 4 * 1024 * 1024;

type Words = Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;

/** The memories arrays lie in, by the buffer each has now (it has another after it grew). */
const memories = new WeakMap<ArrayBuffer, WebAssembly.Memory>();

/**
 * An array of `length` elements with `from`'s at its start and zeros after them (`from` itself when it is that long).
 * `from` is given up: a large one's memory is the new array's, and `from` holds nothing any more.
 */
export function grownInPlace<T extends Words>(from: T, length: number): T {
  if (length === from.length) return from;
  const bytes = length * from.BYTES_PER_ELEMENT;
  if (bytes < GROWS_IN_PLACE_BYTES || length < from.length) return grownArray(from, length);
  const pages = Math.ceil(bytes / PAGE_BYTES);
  const held = memories.get(from.buffer);
  try {
    const memory = held ?? new WebAssembly.Memory({ initial: pages, maximum: MOST_PAGES });
    held?.grow(pages - held.buffer.byteLength / PAGE_BYTES);
    const next = new (from.constructor as new (buffer: ArrayBuffer, at: number, length: number) => T)(memory.buffer as ArrayBuffer, 0, length);
    if (held === undefined) next.set(from);
    memories.set(memory.buffer as ArrayBuffer, memory);
    return next;
  } catch {
    // No address space for it, or more than a memory may hold (nothing changed then): an array of its own.
    return grownArray(from, length);
  }
}
