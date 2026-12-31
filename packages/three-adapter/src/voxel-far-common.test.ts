/**
 * The near cover's texture as the GPU holds it: what a far draw reads of a chunk is what the last cover says of it
 * (the CPU's own answers, `hides` and `levelAt`), though the texture is kept from cover to cover and has room for more
 * chunks than the cover. A cover is one write, and a new texture (every program that reads it bound anew) is made only
 * where a cover outgrows that room. The parts of several views each have slices of it, and every picture reads its own.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type NearCoverWire, type ViewPartWire } from '@thirdlight/voxel';

import type { RegionUploadRenderer } from './region-texture';
import { EVERY_VIEW, seesAsView } from './view-hidden';
import { COVER_TEXEL_BYTES, FarCover } from './voxel-far-common';
import { NearParts } from './voxel-near-parts';

const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;

/** A GPU that keeps its textures' texels, and counts what it is asked. */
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
              dst.texture.texels.set(data.subarray(from, from + size.width * COVER_TEXEL_BYTES), COVER_TEXEL_BYTES * (dst.origin.x + w * (dst.origin.y + y + h * (dst.origin.z + z))));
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
      this.live.set(t, { size: [width, height, depth], texels: new Uint8Array(width * height * depth * COVER_TEXEL_BYTES) });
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

/** The numbers a program that draws picture `slot` reads of the cover: its corner (metres) and first slice, and its size. */
function read(cover: FarCover, slot: number): { at: THREE.Vector4; size: THREE.Vector3 } {
  const camera = new THREE.PerspectiveCamera();
  seesAsView(camera, slot);
  const { at, size } = cover as unknown as Record<'at' | 'size', { update(frame: { camera: THREE.Camera }): void; value: never }>;
  at.update({ camera });
  size.update({ camera });
  return { at: at.value, size: size.value };
}

/** Chunks of `c`, picture `slot`'s cover, whose texel (as the shader reads it: at its place from the cover's corner) says something else than the CPU does. */
function wrong(gpu: FakeGpu, cover: FarCover, c: NearCoverWire, slot = 0): number {
  const [texture] = [...gpu.live.values()];
  const own = read(cover, slot);
  expect([own.at.x, own.at.y, own.at.z]).toEqual(c.min.map((v) => v * CHUNK_M));
  expect(own.size.toArray()).toEqual(c.size);
  let n = 0;
  for (let z = 0; z < c.size[2]; z++) for (let y = 0; y < c.size[1]; y++) for (let x = 0; x < c.size[0]; x++) {
    const at = COVER_TEXEL_BYTES * (x + texture!.size[0] * (y + texture!.size[1] * (z + own.at.w)));
    const lo = [c.min[0] + x, c.min[1] + y, c.min[2] + z].map((v) => v * CHUNK_M);
    const hidden = (cover.hides(lo, lo.map((v) => v + CHUNK_M)) & (1 << slot)) !== 0;
    const edge = c.cells[x + c.size[0] * (y + c.size[1] * z)] === NEAR_COVER_EDGE;
    const zero = cover.levelIn(slot, lo[0]! + 1, lo[1]! + 1, lo[2]! + 1) === 0;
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

  describe("of several views' parts", () => {
    const part = (view: string, nearCover?: NearCoverWire): ViewPartWire => ({ view, at: [0, 0], reach: 100, ...(nearCover !== undefined ? { nearCover } : {}) });
    const seated = (gpu: FakeGpu, names: readonly string[]): { cover: FarCover; tell(parts: readonly ViewPartWire[]): void } => {
      const parts = new NearParts();
      parts.seat(names.map((name, slot) => ({ slot, name })) as never);
      const cover = new FarCover(grid, new FloatingOrigin({ grid }), gpu.renderer, parts);
      return { cover, tell: (told) => (parts.tell(told), cover.setParts(told)) };
    };

    it('has each picture read its own, whichever changes or grows; one that did not change is not written again', () => {
      const gpu = new FakeGpu();
      const { cover, tell } = seated(gpu, ['main', 'player-2']);
      const [a, b, c, d] = [wire([0, 0, 0], [10, 4, 9], 1), wire([200, -2, 7], [12, 6, 10], 2), wire([201, -2, 7], [11, 6, 12], 3), wire([0, 0, 1], [10, 4, 30], 4)];
      tell([part('main', a), part('player-2', b)]);
      expect([wrong(gpu, cover, a), wrong(gpu, cover, b, 1), cover.sent, cover.whole]).toEqual([0, 0, true, true]);
      const { writes, made } = gpu;
      tell([part('main'), part('player-2', c)]);
      expect([wrong(gpu, cover, a), wrong(gpu, cover, c, 1), gpu.writes - writes, gpu.made - made]).toEqual([0, 0, 1, 0]);
      const { revision } = cover;
      // One outgrows its slices: both are laid out again, in a larger texture that every draw binds.
      tell([part('main', d), part('player-2')]);
      expect([wrong(gpu, cover, d), wrong(gpu, cover, c, 1), gpu.live.size, cover.revision > revision]).toEqual([0, 0, 1, true]);
      // The first's view goes: what is left is read from where it lies.
      tell([part('player-2')]);
      expect(wrong(gpu, cover, c, 1)).toBe(0);
    });

    it('hides a far node from the pictures whose near ground covers it, and from all only where it does in every one', () => {
      const all = (min: readonly [number, number, number]): NearCoverWire => ({ min, size: [2, 1, 2], cells: new Uint8Array(4).fill(NEAR_COVER_HIDDEN), levels: new Uint8Array(4) }) as NearCoverWire;
      const { cover, tell } = seated(new FakeGpu(), ['main', 'player-2']);
      const box = (cx: number): [number[], number[]] => [[cx * CHUNK_M, 0, 0], [(cx + 1) * CHUNK_M, CHUNK_M, CHUNK_M]];
      tell([part('main', all([0, 0, 0])), part('player-2', all([1, 0, 0]))]);
      expect([0, 1, 2, 3].map((cx) => cover.hides(...box(cx)))).toEqual([0b1101, EVERY_VIEW, 0b1110, 0]);
      // How far a picture's near ground reaches, and the level it shows a chunk at, are its own too.
      expect(cover.reachFrom(0, 0, 0, 1)!).toBeGreaterThan(cover.reachFrom(0, 0, 0)!);
      const at = [2.5 * CHUNK_M, 1, 1] as const;
      expect([cover.levelIn(0, ...at), cover.levelIn(1, ...at), cover.levelAt(...at)]).toEqual([null, 0, 0]);
    });

    it('hides nothing from a picture whose cover is still to come, or whose view has no part: the far field draws there', () => {
      const { cover, tell } = seated(new FakeGpu(), ['main', 'player-2', 'player-3']);
      const a = wire([0, 0, 0], [3, 3, 3], 1);
      tell([part('main', a), part('player-2')]);
      expect([cover.sent, cover.whole, cover.everywhere]).toEqual([true, false, false]);
      for (const slot of [1, 2]) {
        expect(read(cover, slot).size.toArray()).toEqual([0, 0, 0]);
        expect([cover.reachFrom(0, 0, 0, slot), cover.levelIn(slot, 1, 1, 1)]).toEqual([null, null]);
      }
      expect(cover.hides([0, 0, 0], [CHUNK_M, CHUNK_M, CHUNK_M]) & 0b110).toBe(0);
      // The last of the second's comes; the third has no part yet; then it has.
      tell([part('main'), part('player-2', a)]);
      expect([cover.whole, cover.everywhere]).toEqual([true, false]);
      tell([part('main'), part('player-2'), part('player-3', a)]);
      expect([cover.whole, cover.everywhere]).toEqual([true, true]);
    });
  });
});
