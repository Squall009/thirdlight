/** The models' distance samples on the GPU: whatever comes, goes and grows, a model said to be held is there, sample by sample, in the texture that is bound. */
import { mulberry32 } from '@thirdlight/shared';
import { DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { memoryDevice, type MemoryDevice } from './memory-device-fixture';
import { ATLAS_SIDE_BLOCKS, GrowingBrickAtlas } from './tracer-brick-atlas';
import { brickAtlasOrigin } from './tracer-objects';

const S = DISTANCE_BRICK_SIDE;
/** Bytes copied into a larger texture in a frame: one layer of blocks of it at least. */
const COPY = 1;

interface Held {
  readonly samples: Uint8Array;
  readonly first: number;
  readonly blocks: number;
  written: number;
}

/** `blocks` sample blocks, every sample a value of its own. */
const samplesOf = (blocks: number, seed: number): Uint8Array => Uint8Array.from({ length: blocks * DISTANCE_BRICK_SAMPLES }, (_, i) => (i * 7 + (i >> 8) * 31 + seed * 13) & 255);

function take(atlas: GrowingBrickAtlas, blocks: number, seed: number): Held {
  return { samples: samplesOf(blocks, seed), first: atlas.alloc(blocks), blocks, written: 0 };
}

/** Its blocks written, as many as there is room for. */
function put(atlas: GrowingBrickAtlas, h: Held): void {
  while (h.written < h.blocks) {
    const n = atlas.write(h.first + h.written, h.samples, h.written, h.blocks - h.written);
    if (n === 0) return;
    h.written += n;
  }
}

const isThere = (atlas: GrowingBrickAtlas, h: Held): boolean => h.written === h.blocks && atlas.holds(h.first, h.blocks);

/** Samples of a held set that the bound texture has other values for (of a large set, those of every seventh block and the last). */
function wrong(d: MemoryDevice, atlas: GrowingBrickAtlas, h: Held): number {
  const { data, size } = d.texels(atlas.view);
  let n = 0;
  for (let b = 0; b < h.blocks; b = b < h.blocks - 1 && h.blocks > 200 ? Math.min(h.blocks - 1, b + 7) : b + 1) {
    const [x0, y0, z0] = brickAtlasOrigin(h.first + b, ATLAS_SIDE_BLOCKS);
    for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i += 1) {
      const at = ((z0 + Math.floor(i / (S * S))) * size[1] + y0 + (Math.floor(i / S) % S)) * size[0] + x0 + (i % S);
      if (data[at] !== h.samples[b * DISTANCE_BRICK_SAMPLES + i]) n += 1;
    }
  }
  return n;
}

describe('the traced models\' brick atlas', () => {
  it('a set is written over a few rows of blocks and found there', () => {
    const d = memoryDevice();
    const atlas = new GrowingBrickAtlas(d.device);
    const sets = [take(atlas, 3, 1), take(atlas, 130, 2), take(atlas, 1, 3)];
    // No texture yet: nothing is written, nothing is there.
    put(atlas, sets[0]!);
    expect([atlas.view, sets[0]!.written, atlas.gpuBytes]).toEqual([null, 0, 0]);
    atlas.frame(COPY);
    for (const h of sets) put(atlas, h);
    for (const h of sets) expect([isThere(atlas, h), wrong(d, atlas, h)]).toEqual([true, 0]);
    // Nothing more to do while all fits.
    expect(atlas.frame(COPY)).toBe(0);
    expect(d.textures).toHaveLength(1);
  });

  it('a larger texture is filled beside the bound one, a layer a frame, and takes its place whole', () => {
    const d = memoryDevice();
    const atlas = new GrowingBrickAtlas(d.device);
    const layer = ATLAS_SIDE_BLOCKS ** 2;
    const old = [take(atlas, layer, 1), take(atlas, layer, 2), take(atlas, layer - 200, 3)];
    atlas.frame(COPY);
    for (const h of old) put(atlas, h);
    const bound = atlas.view;
    // One that fits in no layer there is, and one that still does.
    const late = take(atlas, layer, 4);
    const fits = take(atlas, 200, 5);
    let frames = 0;
    while (!isThere(atlas, late) && frames < 20) {
      atlas.frame(COPY);
      frames += 1;
      // Written as soon as anything has room for it: in the middle of the copy, too.
      put(atlas, late);
      if (frames === 2) put(atlas, fits);
      // What was held is held in every frame.
      for (const h of old) expect(isThere(atlas, h)).toBe(true);
      if (atlas.view === bound) expect(isThere(atlas, late)).toBe(false);
    }
    // Three layers were copied, each in a frame of its own.
    expect(frames).toBe(3);
    expect(d.copiedTexels).toBe(3 * layer * DISTANCE_BRICK_SAMPLES);
    for (const h of [...old, late, fits]) expect([isThere(atlas, h), wrong(d, atlas, h)]).toEqual([true, 0]);
    expect(d.destroyedTextures).toEqual([bound]);
    atlas.dispose();
    expect(d.destroyedTextures).toHaveLength(d.textures.length);
  });

  it('sets that come and go take each other\'s room, and none is said to be there with another\'s samples', () => {
    const r = mulberry32(3);
    const d = memoryDevice();
    const atlas = new GrowingBrickAtlas(d.device);
    let held: Held[] = [];
    let seed = 0;
    for (let frame = 0; frame < 60; frame += 1) {
      if (frame % 3 === 0) for (let n = 0; n < 3; n += 1) held.push(take(atlas, 1 + Math.floor(r() * 900), (seed += 1)));
      if (frame % 4 === 1) {
        const [gone] = held.splice(Math.floor(r() * held.length), 1);
        atlas.release(gone!.first, gone!.blocks);
      }
      if (frame > 40) held = held.filter((h) => r() < 0.8 || (atlas.release(h.first, h.blocks), false));
      atlas.frame(COPY);
      // One set a frame gets its samples.
      const next = held.find((h) => h.written < h.blocks);
      if (next !== undefined) put(atlas, next);
      if (frame % 6 === 5) for (const h of held) if (isThere(atlas, h)) expect(wrong(d, atlas, h)).toBe(0);
    }
    expect(d.textures.length).toBeGreaterThan(1);
    expect(d.textures.length).toBeLessThan(6);
  });
});
