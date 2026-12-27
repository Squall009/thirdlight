/**
 * See-through's cell mask on the GPU: a change is sent as the box of cells (and the slices holding the rows of cut
 * columns it touched), never as the whole texture, and what the GPU holds after each change equals the mask's own bytes. The renderer
 * keeps its textures as CPU byte arrays and does what three's WebGPU backend does with the calls: `initTexture` sends
 * the whole image once, `writeTexture` writes packed rows into a box.
 */
import { describe, expect, it } from 'vitest';
import type * as THREE from 'three/webgpu';
import { SEE_THROUGH_SUBJECTS } from '@thirdlight/project-model';
import { SEE_THROUGH_MASK_EDGE, VOXEL_SIZE_M, type SeeThroughCut } from '@thirdlight/voxel';

import { SEE_THROUGH_CUT_EDGE, SeeThroughCellMask, type SeeThroughCellSet } from './see-through-cell-mask';

const E = SEE_THROUGH_MASK_EDGE;
const C = SEE_THROUGH_CUT_EDGE;

/** A renderer whose GPU textures are byte arrays (one byte a texel, as both mask textures are). */
function gpu() {
  const held = new Map<object, { bytes: Uint8Array; width: number; height: number }>();
  const dims = (t: THREE.Texture): { width: number; height: number } => t.image as unknown as { width: number; height: number };
  return {
    held,
    renderer: {
      backend: {
        device: {
          queue: {
            writeTexture: (dst: { texture: object; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, s: { width: number; height: number; depthOrArrayLayers: number }) => {
              const t = held.get(dst.texture)!;
              const src = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
              for (let z = 0; z < s.depthOrArrayLayers; z++) for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
                t.bytes[dst.origin.x + x + t.width * (dst.origin.y + y + t.height * (dst.origin.z + z))] = src[x + layout.bytesPerRow * (y + layout.rowsPerImage * z)]!;
              }
            },
          },
        },
        get: (texture: object) => ({ texture: [...held.keys()].find((k) => (k as { of?: object }).of === texture) }),
        copyTextureToTexture: () => undefined,
      },
      initTexture: (texture: THREE.Texture) => {
        if ([...held.keys()].some((k) => (k as { of?: object }).of === texture)) return;
        const { width, height } = dims(texture);
        held.set({ of: texture }, { bytes: Uint8Array.from((texture.image as { data: Uint8Array }).data), width, height });
      },
    },
    bytesOf: (texture: THREE.Texture): Uint8Array => [...held.entries()].find(([k]) => (k as { of?: object }).of === texture)![1].bytes,
  };
}

const at = (x: number, y: number, z: number): number => x + E * (y + E * z);
const cells = (list: number[], cut: SeeThroughCut | null = null): SeeThroughCellSet => ({ origin: [0, 0, 0], see: Uint32Array.from(list.sort((a, b) => a - b)), cut });
const columns = (x0: number, w: number, d: number): SeeThroughCut => ({ x: x0, z: 0, width: w, depth: d, head: 3, columns: new Uint8Array(w * d).fill(1), count: w * d });

describe('see-through\'s cell mask on the GPU', () => {
  it('sends a change as the box of cells and rows of columns it touched; the GPU then holds the mask\'s own bytes', () => {
    const g = gpu();
    const mask = new SeeThroughCellMask();
    const whole = (mask.texture.image.data as Uint8Array).length;
    expect(whole).toBeGreaterThanOrEqual(E * E * E * SEE_THROUGH_SUBJECTS + C * C * SEE_THROUGH_SUBJECTS);
    // A wall run of 4 × 3 × 1 cells in slot 1, a room's 10 × 6 columns cut (its six rows of columns lie in one slice).
    mask.write(1, cells([at(10, 20, 5), at(13, 22, 5), at(11, 21, 5)], columns(-4, 10, 6)));
    mask.upload(g.renderer);
    expect(mask.bytesUploaded).toBe(4 * 3 * 1 + E * E);
    expect(g.bytesOf(mask.texture)).toEqual(mask.texture.image.data);
    // The subject moved: the old cells cleared and the new ones set, the box round both; nothing else sent.
    const before = mask.bytesUploaded;
    mask.write(1, cells([at(12, 20, 6), at(14, 20, 6)], columns(-4, 10, 6)));
    mask.upload(g.renderer);
    expect(mask.bytesUploaded - before).toBe(5 * 3 * 2 + E * E);
    expect(g.bytesOf(mask.texture)).toEqual(mask.texture.image.data);
    // The slot let go: its cells' box and the cut's rows cleared; then nothing changed, nothing sent. Every change
    // together is a few hundredths of the whole textures.
    const after = mask.bytesUploaded;
    mask.write(1, null);
    mask.upload(g.renderer);
    expect(g.bytesOf(mask.texture).every((v) => v === 0)).toBe(true);
    mask.upload(g.renderer);
    expect(mask.bytesUploaded - after).toBe(3 + E * E);
    expect(mask.bytesUploaded).toBeLessThan(whole / 50);
  });

  it('grows by whole slots: what the slots hold stays, the programs read the larger texture, each slot counts its own changes', () => {
    const g = gpu();
    const mask = new SeeThroughCellMask();
    const first = mask.texture;
    mask.write(1, cells([at(10, 20, 5)], columns(-4, 10, 6)));
    const point = [10.5, 20.5, 5.5].map((v) => v * VOXEL_SIZE_M) as [number, number, number];
    const held = mask.sampleAt(1, point, [0, 0, 1]);
    expect(held[0]).toBeGreaterThan(0);
    const [near, far] = [mask.version(0, SEE_THROUGH_SUBJECTS), mask.version(SEE_THROUGH_SUBJECTS, SEE_THROUGH_SUBJECTS)];
    mask.grow(SEE_THROUGH_SUBJECTS);
    expect([mask.texture === first, mask.revision]).toEqual([true, 0]);
    mask.grow(2 * SEE_THROUGH_SUBJECTS);
    expect([mask.texture === first, mask.revision]).toEqual([false, 1]);
    expect(mask.texture.image.depth).toBe(2 * first.image.depth);
    expect(mask.sampleAt(1, point, [0, 0, 1])).toEqual(held);
    // A slot of the second half takes cells of its own.
    mask.write(SEE_THROUGH_SUBJECTS + 1, cells([at(11, 20, 5)]));
    expect(mask.counts(SEE_THROUGH_SUBJECTS + 1).see).toBe(1);
    expect(mask.sampleAt(1, point, [0, 0, 1])).toEqual(held);
    expect([mask.version(0, SEE_THROUGH_SUBJECTS), mask.version(SEE_THROUGH_SUBJECTS, SEE_THROUGH_SUBJECTS)]).toEqual([near, far + 1]);
    mask.upload(g.renderer);
    expect(g.bytesOf(mask.texture)).toEqual(mask.texture.image.data);
  });
});
