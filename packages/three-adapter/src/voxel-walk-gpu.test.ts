import { describe, expect, it } from 'vitest';
import { OCCUPANCY, WALK_COVER_WORDS, WALK_PAGE_WORDS, WALK_SEGMENT_PAGES, type WalkBlockWire, type WalkPacked } from '@thirdlight/voxel';

import { memoryDevice } from './memory-device-fixture';
import { VoxelWalkGpu } from './voxel-walk-gpu';

/** A block holding cells of its own: `value` in every word of its page, and of its cover where it has one. */
function block(x: number, z: number, value: number, cover: boolean): WalkBlockWire {
  const packed: WalkPacked = { solid: OCCUPANCY.mixed, light: OCCUPANCY.mixed, page: new Uint32Array(WALK_PAGE_WORDS).fill(value), cover: cover ? new Uint32Array(WALK_COVER_WORDS).fill(value) : null };
  return { level: 0, bx: x, by: 0, bz: z, packed };
}

describe('the occupancy walk\'s buffers', () => {
  it('hold the page\'s table and every page after each batch, sent once each however far they grow', () => {
    const d = memoryDevice();
    const walk = new VoxelWalkGpu(d.device as never);
    let seed = 11;
    const rnd = (n: number): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 12) % n;
    const here = new Map<string, WalkBlockWire>();
    let written = 0;
    let largest = 0;
    let value = 1;
    const same = (): void => {
      const b = walk.buffers()!;
      const t = walk.table;
      // The walk takes the table's size from its buffer's.
      expect(b.table.size).toBe(t.entries.byteLength);
      expect(d.words(b.table).findIndex((word, i) => word !== t.entries[i])).toBe(-1);
      const pages = d.words(b.pages);
      for (let slot = 0; slot < t.pageSlots; slot++) {
        const p = t.page(slot);
        expect(pages[slot * WALK_PAGE_WORDS], `slot ${slot}`).toBe(p.words[p.base]);
        expect(pages[(slot + 1) * WALK_PAGE_WORDS - 1], `slot ${slot}`).toBe(p.words[p.base + WALK_PAGE_WORDS - 1]);
      }
    };
    for (let batch = 0; batch < 60; batch++) {
      const wires: WalkBlockWire[] = [];
      for (let i = 0; i < 14; i++) {
        const w = block(rnd(60), rnd(60), value++, rnd(4) === 0);
        wires.push(w);
        written += WALK_PAGE_WORDS * 4 * (w.packed!.cover === null ? 1 : 3);
        here.set(`${w.bx},${w.bz}`, w);
      }
      for (const [key, w] of here) {
        if (rnd(60) !== 0) continue;
        here.delete(key);
        wires.push({ level: 0, bx: w.bx, by: 0, bz: w.bz });
      }
      const sent = d.sentBytes;
      walk.apply(wires);
      largest = Math.max(largest, d.sentBytes - sent);
      if (batch % 6 === 0) same();
      walk.frame(3 * WALK_PAGE_WORDS * 4);
    }
    same();
    expect(walk.table.pageSlots).toBeGreaterThan(2 * WALK_SEGMENT_PAGES);
    // No page went up twice: what was sent is the pages written, and the entries (16 bytes each) beside them.
    expect(d.sentBytes).toBeLessThan(written * 1.1);
    expect(largest).toBeLessThan(walk.table.pageSlots * WALK_PAGE_WORDS * 4 * 0.2);
    expect(walk.gpuBytes).toBe(walk.buffers()!.table.size + walk.buffers()!.pages.size);
    walk.dispose();
    expect(d.destroyed.length).toBe(d.made.length);
  });

  it('coalesces nearby dirty hash-table entries while keeping GPU contents identical', () => {
    const d = memoryDevice();
    const walk = new VoxelWalkGpu(d.device as never);
    // Warm up the table buffer first.
    walk.apply(Array.from({ length: 40 }, (_, i) => ({ level: 0, bx: i, by: 0, bz: 0, packed: { solid: OCCUPANCY.solid, light: OCCUPANCY.solid, page: null, cover: null } })));
    d.writes = 0;
    const writesBefore = d.writes;
    const batch: WalkBlockWire[] = Array.from({ length: 40 }, (_, i) => ({
      level: 0,
      bx: i + 100,
      by: 0,
      bz: 0,
      packed: { solid: OCCUPANCY.solid, light: OCCUPANCY.solid, page: null, cover: null },
    }));
    walk.apply(batch);
    expect(d.writes - writesBefore).toBeLessThan(batch.length);
    const b = walk.buffers()!;
    expect(d.words(b.table).findIndex((word, i) => word !== walk.table.entries[i])).toBe(-1);
    walk.dispose();
  });
});
