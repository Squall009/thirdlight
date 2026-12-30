import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { ClusterGpu } from './cluster-gpu';
import { CLUSTER_TEXTURE_WIDTH, type ClusterTextures } from './cluster-pack';
import { cpuRenderer, texel } from './region-renderer-fixture';
import { copyTextureInto, freshTexture, uploadBufferRegion, uploadTextureRegion } from './region-texture';

describe('region uploads and grows by copy', () => {
  for (const webgl of [false, true]) {
    it(`writes exactly the box's texels on ${webgl ? 'WebGL 2 (a staging image of the destination’s kind)' : 'WebGPU (packed rows)'}, 2D and 3D`, () => {
      const r = cpuRenderer(webgl, 2);
      const t3 = new THREE.Data3DTexture(null, 8, 6, 4);
      const box = { x: 2, y: 1, z: 1, width: 3, height: 2, depth: 2 };
      const data = new Uint8Array(3 * 2 * 2 * 2).map((_, i) => i + 1);
      expect(uploadTextureRegion(r, t3, data, box, 2)).toBe(24);
      for (let z = 0; z < 4; z++) for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) {
        const inside = x >= 2 && x < 5 && y >= 1 && y < 3 && z >= 1 && z < 3;
        const i = (((z - 1) * 2 + (y - 1)) * 3 + (x - 2)) * 2;
        expect(texel(r, t3, x, y, z, 2)).toEqual(inside ? [i + 1, i + 2] : [0, 0]);
      }
      const t2 = new THREE.DataTexture(null, 4, 4);
      // A longer array (the cluster rows' whole buffer) is read from its start.
      uploadTextureRegion(r, t2, new Uint8Array(32).fill(7), { x: 0, y: 0, z: 0, width: 4, height: 2, depth: 1 }, 2);
      expect(texel(r, t2, 3, 1, 0, 2)).toEqual([7, 7]);
      expect(texel(r, t2, 0, 2, 0, 2)).toEqual([0, 0]);
      if (webgl) expect(r.stagingKinds).toEqual(['3d', '2d']);
    });
  }

  it('a grow copies the kept box to the same places and nothing past it; an empty box copies nothing', () => {
    const r = cpuRenderer(false, 1);
    const old = new THREE.Data3DTexture(null, 4, 4, 4);
    uploadTextureRegion(r, old, new Uint8Array(64).map((_, i) => i + 1), { x: 0, y: 0, z: 0, width: 4, height: 4, depth: 4 }, 1);
    const next = new THREE.Data3DTexture(null, 8, 4, 4);
    copyTextureInto(r, old, next, { width: 4, height: 4, depth: 4 });
    for (let z = 0; z < 4; z++) for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) expect(texel(r, next, x, y, z, 1)).toEqual([x < 4 ? ((z * 4 + y) * 4 + x) + 1 : 0]);
    const writes = r.writes;
    copyTextureInto(r, old, new THREE.Data3DTexture(null, 2, 2, 2), { width: 0, height: 2, depth: 2 });
    expect(r.writes).toBe(writes);
    // Two layers from the second on, in a copy of their own: the others stay as they were.
    const part = new THREE.Data3DTexture(null, 4, 4, 4);
    copyTextureInto(r, old, part, { z: 1, width: 4, height: 4, depth: 2 });
    for (let z = 0; z < 4; z++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) expect(texel(r, part, x, y, z, 1)).toEqual([z === 1 || z === 2 ? ((z * 4 + y) * 4 + x) + 1 : 0]);
  });

  it('fresh textures get versions no earlier one had', () => {
    const a = freshTexture(new THREE.DataTexture(null, 1, 1));
    const b = freshTexture(new THREE.DataTexture(null, 1, 1));
    expect(b.version).toBeGreaterThan(a.version);
    expect(a.version).toBeGreaterThan(1_000_000);
  });

  it('the light clusters send only the texels written, as one range of their storage buffer', () => {
    const width = CLUSTER_TEXTURE_WIDTH;
    const data = new Uint32Array(width * 4 * 4).map((_, i) => i);
    const lists = new ClusterGpu({ data, rows: 4 } as unknown as ClusterTextures).lists;
    // The first upload sends the buffer whole; the next the texels written, one range from the start.
    expect(lists.upload(data, width * 4)).toEqual({ remade: false, bytes: data.byteLength });
    expect(lists.attribute.updateRanges).toEqual([]);
    const v = lists.attribute.version;
    data.fill(9, 0, 4);
    expect(lists.upload(data, 3)).toEqual({ remade: false, bytes: 3 * 16 });
    expect(lists.attribute.updateRanges).toEqual([{ start: 0, count: 12 }]);
    expect(lists.attribute.version).toBe(v + 1);
    // A frame not drawn keeps the widest range asked; a grown packing makes the buffer again with its new array.
    lists.upload(data, 1);
    expect(lists.attribute.updateRanges).toEqual([{ start: 0, count: 12 }]);
    const grown = new Uint32Array(data.length * 2);
    expect(lists.upload(grown, 1)).toEqual({ remade: true, bytes: grown.byteLength });
    expect(lists.attribute.array).toBe(grown);
  });

  it('writes part of a buffer into what three made of it, which stays the version it was; on WebGL 2 as a range of its next upload', () => {
    const buffer = new THREE.InterleavedBuffer(new Float32Array(16).map((_, i) => i), 4);
    const written: unknown[][] = [];
    const gpu = {};
    let made = false;
    const card = { backend: { device: { queue: { writeBuffer: (...a: unknown[]) => void written.push(a) } }, get: () => (made ? { buffer: gpu } : {}) } };
    // (One that three has not made yet is made of the whole array.)
    uploadBufferRegion(card, buffer, 4, 8);
    expect(written).toEqual([]);
    made = true;
    uploadBufferRegion(card, buffer, 4, 8);
    expect(written).toEqual([[gpu, 16, buffer.array, 4, 8]]);
    expect([buffer.version, buffer.updateRanges]).toEqual([0, []]);
    uploadBufferRegion({ backend: { isWebGLBackend: true, get: () => ({}) } }, buffer, 4, 8);
    expect([buffer.version, buffer.updateRanges]).toEqual([1, [{ start: 4, count: 8 }]]);
  });

  it('calls initTexture on WebGPU only before the texture exists on the GPU and writes exact texels across reused descriptors', () => {
    const tex = new THREE.Data3DTexture(null, 4, 2, 2);
    const gpuBytes = new Uint8Array(4 * 2 * 2);
    const handles = new Map<object, object>();
    let inits = 0;
    const r = {
      backend: {
        isWebGLBackend: false,
        device: {
          queue: {
            writeTexture: (dst: { texture: object; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number; depthOrArrayLayers: number }) => {
              const src = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
              for (let z = 0; z < size.depthOrArrayLayers; z++) for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
                gpuBytes[((dst.origin.z + z) * 2 + (dst.origin.y + y)) * 4 + (dst.origin.x + x)] = src[(z * layout.rowsPerImage + y) * layout.bytesPerRow + x]!;
              }
            },
          },
        },
        get: (obj: object) => ({ texture: handles.get(obj) }),
        copyTextureToTexture: () => undefined,
      },
      initTexture: (t: THREE.Texture) => {
        inits += 1;
        handles.set(t, {});
      },
    };
    uploadTextureRegion(r, tex, new Uint8Array([11, 12]), { x: 0, y: 0, z: 0, width: 2, height: 1, depth: 1 }, 1);
    expect(inits).toBe(1);
    uploadTextureRegion(r, tex, new Uint8Array([21, 22]), { x: 2, y: 1, z: 1, width: 2, height: 1, depth: 1 }, 1);
    expect(inits).toBe(1);
    expect(gpuBytes[0]).toBe(11);
    expect(gpuBytes[1]).toBe(12);
    expect(gpuBytes[(1 * 2 + 1) * 4 + 2]).toBe(21);
    expect(gpuBytes[(1 * 2 + 1) * 4 + 3]).toBe(22);
  });
});
