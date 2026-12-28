/**
 * The relief patches of the surfaces near the eye on the GPU: one buffer of pages, each surface's patches in as many as
 * they take. A page lies wherever there was room, so surfaces come and go without moving one another's.
 */
import { RELIEF_PATCH_WORDS } from '@thirdlight/voxel';
import { StorageBufferAttribute } from 'three/webgpu';

import { liveRenderers, releaseStorage } from './dispose';

/** Patches a page holds. */
export const RELIEF_PAGE_PATCHES = 256;
/** Pages of the store (4 MB): the patches of about 130,000 square metres of walls and floors. */
export const RELIEF_PAGES = 2048;

/** Where a surface's patches lie: its pages in order, all full but the last. */
export interface ReliefLease {
  readonly pages: readonly number[];
  readonly patches: number;
}

export class ReliefPatchStore {
  readonly buffer = new StorageBufferAttribute(new Uint32Array(RELIEF_PAGES * RELIEF_PAGE_PATCHES * RELIEF_PATCH_WORDS), RELIEF_PATCH_WORDS);
  private readonly free = Array.from({ length: RELIEF_PAGES }, (_, i) => RELIEF_PAGES - 1 - i);

  /** Room for `patches` (their words) and their way to the GPU; null: there is none. */
  take(patches: Uint32Array): ReliefLease | null {
    const words = RELIEF_PAGE_PATCHES * RELIEF_PATCH_WORDS;
    const n = Math.ceil(patches.length / words);
    if (n > this.free.length) return null;
    const pages = this.free.splice(this.free.length - n, n).reverse();
    const all = this.buffer.array as Uint32Array;
    pages.forEach((page, k) => {
      const part = patches.subarray(k * words, (k + 1) * words);
      all.set(part, page * words);
      const last = this.buffer.updateRanges[this.buffer.updateRanges.length - 1];
      // Pages that follow one another go up as one.
      if (last !== undefined && last.start + last.count === page * words) last.count += part.length;
      else this.buffer.addUpdateRange(page * words, part.length);
    });
    if (n > 0) this.buffer.needsUpdate = true;
    return { pages, patches: patches.length / RELIEF_PATCH_WORDS };
  }

  give(lease: ReliefLease): void {
    for (let k = lease.pages.length - 1; k >= 0; k--) this.free.push(lease.pages[k]!);
  }

  /** Pages in use (diagnostics). */
  get used(): number {
    return RELIEF_PAGES - this.free.length;
  }

  dispose(): void {
    for (const r of liveRenderers()) releaseStorage(r, [this.buffer]);
  }
}
