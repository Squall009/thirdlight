/**
 * The near cover's texture as the GPU holds it: what a far draw reads of a chunk is what the last cover says of it
 * (the CPU's own answers, `hides` and `levelAt`), though the texture is kept from cover to cover and has room for more
 * chunks than the cover. A cover is one write, and a new texture (every program that reads it bound anew) is made only
 * where a cover outgrows that room.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type NearCoverWire } from '@thirdlight/voxel';

import type { RegionUploadRenderer } from './region-texture';
import { FarCover } from './voxel-far-common';

const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;

/** A GPU that keeps its textures' texels (two bytes each), and counts what it is asked. */
class FakeGpu {
  readonly live = new Map<object, { readonly size: readonly [number, number, number]; readonly texels: Uint8Array }>();
  made = 0;
  writes = 0;

  readonly renderer = {
    backend: {
      device: {
        queue: {
          writeTexture: (dst: { texture: { size: [number, number, number]; texels: Uint8Array }; origin: { x: number; y: number; z: number } }, data: Uint8Array, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number; depthOrArrayLayers: number }) => {
            this.writes++;
            const [w, h] = dst.texture.size;
            for (let z = 0; z < size.depthOrArrayLayers; z++) for (let y = 0; y < size.height; y++) {
              const from = layout.bytesPerRow * (y + layout.rowsPerImage * z);
              dst.texture.texels.set(data.subarray(from, from + size.width * 2), 2 * (dst.origin.x + w * (dst.origin.y + y + h * (dst.origin.z + z))));
            }
          },
        },
      },
      get: (t: object) => ({ texture: this.live.get(t) }),
    },
    initTexture: (t: THREE.Data3DTexture) => {
      if (this.live.has(t)) return;
      const { width, height, depth } = t.image;
      this.made++;
      this.live.set(t, { size: [width, height, depth], texels: new Uint8Array(width * height * depth * 2) });
      t.addEventListener('dispose', () => this.live.delete(t));
    },
  } as unknown as RegionUploadRenderer;
}

/** A cover of `size` chunks at `min`, its chunks hidden, edge or neither and drawn at levels 0 to 2 or none in an order of its own (`salt`). */
function wire(min: readonly [number, number, number], size: readonly [number, number, number], salt: number): NearCoverWire {
  const n = size[0] * size[1] * size[2];
  const cells = Uint8Array.from({ length: n }, (_, i) => [0, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN][(i * 7 + salt * 5 + Math.floor(i / 11)) % 3]!);
  const levels = Uint8Array.from({ length: n }, (_, i) => [0, 1, 2, NEAR_LEVEL_NONE][(i * 3 + salt + Math.floor(i / 13)) % 4]!);
  return { min, size, cells, levels } as NearCoverWire;
}

/** Chunks of `c` whose texel (as the shader reads it: at its place from the cover's corner) says something else than the CPU does. */
function wrong(gpu: FakeGpu, cover: FarCover, c: NearCoverWire): number {
  const [texture] = [...gpu.live.values()];
  let n = 0;
  for (let z = 0; z < c.size[2]; z++) for (let y = 0; y < c.size[1]; y++) for (let x = 0; x < c.size[0]; x++) {
    const at = 2 * (x + texture!.size[0] * (y + texture!.size[1] * z));
    const lo = [c.min[0] + x, c.min[1] + y, c.min[2] + z].map((v) => v * CHUNK_M);
    const hidden = cover.hides(lo, lo.map((v) => v + CHUNK_M));
    const edge = c.cells[x + c.size[0] * (y + c.size[1] * z)] === NEAR_COVER_EDGE;
    const zero = cover.levelAt(lo[0]! + 1, lo[1]! + 1, lo[2]! + 1) === 0;
    if (texture!.texels[at] !== (hidden ? 255 : edge ? 128 : 0) || texture!.texels[at + 1] !== (zero ? 255 : 0)) n++;
  }
  return n;
}

describe("the near cover's texture", () => {
  it('holds each cover in one write and is kept while covers fit its room, whatever an earlier one left past them', () => {
    const gpu = new FakeGpu();
    const cover = new FarCover(grid, new FloatingOrigin({ grid }), gpu.renderer);
    const sent = [wire([160, -3, 10], [22, 12, 24], 1), wire([161, -3, 10], [24, 12, 24], 2), wire([162, -2, 11], [21, 9, 22], 3), wire([162, -3, 10], [23, 12, 24], 4)];
    for (const c of sent) {
      cover.set(c);
      expect(cover.state.covered).toBeGreaterThan(0);
      expect(wrong(gpu, cover, c)).toBe(0);
    }
    expect({ made: gpu.made, live: gpu.live.size, writes: gpu.writes }).toEqual({ made: 1, live: 1, writes: sent.length });
  });

  it('is made anew, larger, for a cover that outgrows it on any side, and the old one let go', () => {
    const gpu = new FakeGpu();
    const cover = new FarCover(grid, new FloatingOrigin({ grid }), gpu.renderer);
    for (const [i, size] of ([[4, 2, 4], [4, 2, 9], [4, 12, 4], [17, 2, 4], [17, 12, 9]] as const).entries()) {
      const c = wire([-2, 0, 5], size, i);
      cover.set(c);
      expect(wrong(gpu, cover, c)).toBe(0);
      expect(gpu.live.size).toBe(1);
    }
    // The last has the size of the largest side of each before it: it fits.
    expect(gpu.made).toBe(4);
    cover.dispose();
    expect(gpu.live.size).toBe(0);
  });
});
