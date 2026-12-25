import * as THREE from 'three/webgpu';

import type { RegionTextureRenderer, TexelBox } from './region-texture';

/**
 * A renderer whose textures are CPU byte arrays: what three's two backends do with these calls (WebGPU's
 * `writeTexture` of packed rows into a box; WebGL 2's `texSubImage` of a staging image's data at a place; a box copy
 * between textures), so a test reads the texels a store's uploads and grows leave behind.
 */
export interface CpuRenderer extends RegionTextureRenderer {
  /** A texture's texels as they stand, tightly packed. */
  texels(t: THREE.Texture): Uint8Array;
  /** Uploads made, command buffers sent, and the kinds of staging image used. */
  writes: number;
  submits: number;
  stagingKinds: string[];
  /** The texels each copy between textures held, in order. */
  copied: number[];
}

/** `bytesPerTexel`: of every texture, or of each. */
export function cpuRenderer(webgl: boolean, bytesPerTexel: number | ((t: THREE.Texture) => number)): CpuRenderer {
  const bytesOf = (t: THREE.Texture): number => (typeof bytesPerTexel === 'number' ? bytesPerTexel : bytesPerTexel(t));
  const store = new Map<THREE.Texture, Uint8Array>();
  const size = (t: THREE.Texture): [number, number, number] => {
    const im = t.image as { width: number; height: number; depth?: number };
    return [im.width, im.height, im.depth ?? 1];
  };
  const of = (t: THREE.Texture): Uint8Array => {
    let a = store.get(t);
    if (a === undefined) {
      const [w, h, d] = size(t);
      store.set(t, (a = new Uint8Array(w * h * d * bytesOf(t))));
    }
    return a;
  };
  const writeBox = (dst: THREE.Texture, src: Uint8Array, box: TexelBox): void => {
    const [w, h] = size(dst);
    const d = of(dst);
    const bytes = bytesOf(dst);
    const row = box.width * bytes;
    for (let z = 0; z < box.depth; z++) for (let y = 0; y < box.height; y++) {
      const from = (z * box.height + y) * row;
      d.set(src.subarray(from, from + row), (((box.z + z) * h + box.y + y) * w + box.x) * bytes);
    }
  };
  const gpuOf = new Map<object, THREE.Texture>();
  const r = {
    writes: 0,
    submits: 0,
    stagingKinds: [] as string[],
    copied: [] as number[],
    texels: of,
    backend: {
      isWebGLBackend: webgl,
      device: webgl
        ? undefined
        : {
            createCommandEncoder: () => {
              const copies: Array<() => void> = [];
              return {
                copyTextureToTexture: (src: { texture: object; origin: { x: number; y: number; z: number } }, dst: { texture: object; origin: { x: number; y: number; z: number } }, s: { width: number; height: number; depthOrArrayLayers: number }) => {
                  const o = src.origin;
                  copies.push(() => r.copyTextureToTexture(gpuOf.get(src.texture)!, gpuOf.get(dst.texture)!, new THREE.Box3(new THREE.Vector3(o.x, o.y, o.z), new THREE.Vector3(o.x + s.width, o.y + s.height, o.z + s.depthOrArrayLayers)), new THREE.Vector3(dst.origin.x, dst.origin.y, dst.origin.z)));
                },
                finish: () => copies,
              };
            },
            queue: {
              submit: (buffers: Array<Array<() => void>>) => {
                r.submits++;
                for (const b of buffers) for (const c of b) c();
              },
              writeTexture: (dst: { texture: object; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, s: { width: number; height: number; depthOrArrayLayers: number }) => {
                if (layout.bytesPerRow !== s.width * bytesOf(gpuOf.get(dst.texture)!) || layout.rowsPerImage !== s.height) throw new Error('a store uploads tightly packed rows');
                r.writes++;
                writeBox(gpuOf.get(dst.texture)!, new Uint8Array(data.buffer, data.byteOffset, data.byteLength), { ...dst.origin, width: s.width, height: s.height, depth: s.depthOrArrayLayers });
              },
            },
          },
      get: (t: object) => {
        const handle = { tex: t };
        gpuOf.set(handle, t as THREE.Texture);
        return { texture: handle };
      },
      copyTextureToTexture: (src: THREE.Texture, dst: THREE.Texture, _region: null, at: THREE.Vector3) => {
        r.writes++;
        r.stagingKinds.push((src as { isData3DTexture?: boolean }).isData3DTexture === true ? '3d' : '2d');
        const im = src.image as { data: ArrayBufferView; width: number; height: number; depth?: number };
        writeBox(dst, new Uint8Array(im.data.buffer, im.data.byteOffset, im.data.byteLength), { x: at.x, y: at.y, z: at.z, width: im.width, height: im.height, depth: im.depth ?? 1 });
      },
    },
    initTexture: (t: THREE.Texture) => void of(t),
    copyTextureToTexture: (src: THREE.Texture, dst: THREE.Texture, box: THREE.Box3 | null, at: THREE.Vector3 | null) => {
      const [w, h] = size(src);
      const s = of(src);
      const b = box!;
      const o = at!;
      const n = b.getSize(new THREE.Vector3());
      r.copied.push(n.x * n.y * n.z);
      const [dw, dh] = size(dst);
      const d = of(dst);
      const bytes = bytesOf(dst);
      for (let z = b.min.z; z < b.max.z; z++) for (let y = b.min.y; y < b.max.y; y++) {
        const from = ((z * h + y) * w + b.min.x) * bytes;
        d.set(s.subarray(from, from + n.x * bytes), (((o.z + z - b.min.z) * dh + o.y + y - b.min.y) * dw + o.x) * bytes);
      }
    },
  };
  return r as unknown as CpuRenderer;
}

/** The bytes of one texel. */
export const texel = (r: CpuRenderer, t: THREE.Texture, x: number, y: number, z: number, bpt: number): number[] => {
  const im = t.image as { width: number; height: number };
  const at = ((z * im.height + y) * im.width + x) * bpt;
  return Array.from(r.texels(t).subarray(at, at + bpt));
};
