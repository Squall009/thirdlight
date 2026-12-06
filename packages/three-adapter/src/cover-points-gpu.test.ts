/**
 * A cover rule's point atlas holds what its sets need: it starts at one block, doubles when a set does not fit,
 * and is packed down when sets go (counts; the points read back at their new blocks).
 */
import { describe, expect, it } from 'vitest';
import { COVER_POINT_FLOATS, type CoverPointSet } from '@thirdlight/project-model';

import { COVER_POINT_BLOCK, COVER_POINT_ROW, CoverPointAtlas } from './cover-points-gpu';

/** A set of `count` points whose floats are `tag` + their index (only the data and count are read here). */
function set(count: number, tag: number): CoverPointSet {
  const data = new Float32Array(count * COVER_POINT_FLOATS);
  for (let i = 0; i < data.length; i += 1) data[i] = tag + i;
  return { count, data, low: 0, high: 1 } as unknown as CoverPointSet;
}

/** The points chunk entry `e` holds, read from the atlas's texture in block order. */
function readBack(atlas: CoverPointAtlas, e: { slots: number[]; set: CoverPointSet | null }): Float32Array {
  const per = COVER_POINT_BLOCK * COVER_POINT_FLOATS;
  const tex = atlas.texture.image.data as Float32Array;
  const out = new Float32Array(e.slots.length * per);
  e.slots.forEach((slot, k) => out.set(tex.subarray(slot * per, (slot + 1) * per), k * per));
  return out.subarray(0, (e.set?.count ?? 0) * COVER_POINT_FLOATS);
}

function textureHolds(atlas: CoverPointAtlas): number {
  const img = atlas.texture.image as { width: number; height: number; data: Float32Array };
  expect(img.width * img.height * COVER_POINT_FLOATS).toBe(img.data.length);
  expect(img.width).toBeLessThanOrEqual(COVER_POINT_ROW);
  return img.width * img.height;
}

describe('cover point atlas sized by its points', () => {
  it('starts at one block; an atlas of N points holds less than 2N plus a block', () => {
    const empty = new CoverPointAtlas();
    expect(empty.capacity).toBe(1);
    expect(textureHolds(empty)).toBe(COVER_POINT_BLOCK);
    for (const n of [1, 100, 256, 257, 1000, 5000, 16_384, 16_385, 70_000]) {
      const atlas = new CoverPointAtlas();
      atlas.store(atlas.entry(0, 0, 0), set(n, 0));
      const places = atlas.capacity * COVER_POINT_BLOCK;
      expect(places).toBeGreaterThanOrEqual(n);
      expect(places).toBeLessThan(2 * n + COVER_POINT_BLOCK);
      expect(textureHolds(atlas)).toBe(places);
    }
  });

  it('many chunk sets: blocks held less than twice the blocks used plus one (a set rounds up to whole blocks)', () => {
    const atlas = new CoverPointAtlas();
    let grew = 0;
    for (let k = 0; k < 40; k += 1) if (atlas.store(atlas.entry(k, 0, 0), set(300 + k * 37, k * 1e5))) grew += 1;
    expect(atlas.capacity).toBeLessThan(2 * atlas.used + 1);
    expect(grew).toBeLessThanOrEqual(Math.ceil(Math.log2(atlas.capacity)));
  });

  it('packs down when its sets fill a quarter or less, the points kept', () => {
    const atlas = new CoverPointAtlas();
    for (let k = 0; k < 32; k += 1) atlas.store(atlas.entry(k, 0, 0), set(1000, k * 1e5));
    const full = atlas.capacity;
    expect(full).toBe(128);
    const kept = [3, 17, 30];
    const texture = atlas.texture;
    for (let k = 0; k < 32; k += 1) if (!kept.includes(k)) atlas.drop(k, 0);
    // Packed to 32 blocks when 8 sets (32 blocks) were left; 3 sets × 4 blocks = 12 now, over a quarter of 32.
    expect(atlas.used).toBe(12);
    expect(atlas.capacity).toBe(32);
    expect(atlas.capacity).toBeLessThanOrEqual(4 * atlas.used);
    expect(atlas.texture).not.toBe(texture);
    expect(textureHolds(atlas)).toBe(32 * COVER_POINT_BLOCK);
    for (const k of kept) {
      const e = atlas.entries.get(`${k},0`)!;
      expect([...readBack(atlas, e)]).toEqual([...set(1000, k * 1e5).data]);
      // Each block names its set and the first of its points there.
      e.slots.forEach((slot, i) => {
        expect(atlas.owners[slot]).toBe(e);
        expect(atlas.firsts[slot]).toBe(i * COVER_POINT_BLOCK);
      });
    }
    // Every set gone: one block again; forgotten sets pack it the same way.
    for (const k of kept) atlas.drop(k, 0);
    expect(atlas.capacity).toBe(1);
    const old = new CoverPointAtlas();
    for (let k = 0; k < 8; k += 1) old.store(old.entry(k, 0, 0), set(512, k));
    old.forget(10_000);
    expect(old.entries.size).toBe(0);
    expect(old.capacity).toBe(1);
  });
});
