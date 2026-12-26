/** Model files with pictures inside, made in memory for the import tests. */
import { glbBytes, readGlb } from '@thirdlight/shared';

import { encodeRgbaPng } from './image-thumbnail';

/** A `size`² PNG, two colours in 8 px checks. */
export function checker(size: number, a: [number, number, number], b: [number, number, number]): Uint8Array {
  return encodeRgbaPng(checkerRgba(size, a, b), size, size);
}

/** A `size`² image's RGBA, two colours in 8 px checks. */
export function checkerRgba(size: number, a: [number, number, number], b: [number, number, number]): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = ((x >> 3) + (y >> 3)) % 2 === 0 ? a : b;
      rgba.set([c[0], c[1], c[2], 255], (y * size + x) * 4);
    }
  }
  return rgba;
}

/**
 * A quad GLB whose material samples `images` (base colour, normal, metal/roughness
 * in that order; a missing one is not sampled); `tag` makes files with the same images differ.
 * A WebP image is a texture's EXT_texture_webp source; `names` renames the images.
 */
export function quadGlb(images: { base?: Uint8Array; normal?: Uint8Array; orm?: Uint8Array }, tag: string, names: { base?: string; normal?: string; orm?: string } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const views: Record<string, unknown>[] = [];
  let offset = 0;
  const view = (data: Uint8Array, target?: number): number => {
    const pad = (4 - (data.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...(target !== undefined ? { target } : {}) });
    parts.push(data, new Uint8Array(pad));
    offset += data.length + pad;
    return views.length - 1;
  };
  const f32 = (v: number[]): Uint8Array => new Uint8Array(new Float32Array(v).buffer);
  const vPos = view(f32([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 34962);
  const vNrm = view(f32([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 34962);
  const vUv = view(f32([0, 0, 1, 0, 1, 1, 0, 1]), 34962);
  const vIdx = view(new Uint8Array(new Uint16Array([0, 2, 1, 0, 3, 2]).buffer), 34963);
  const jsonImages: Record<string, unknown>[] = [];
  const textures: Record<string, unknown>[] = [];
  let usesWebp = false;
  const slot = (bytes: Uint8Array | undefined, name: string): { index: number } | undefined => {
    if (bytes === undefined) return undefined;
    const isWebp = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    jsonImages.push({ name, bufferView: view(bytes), mimeType: isWebp ? 'image/webp' : 'image/png' });
    if (isWebp) usesWebp = true;
    textures.push(isWebp ? { sampler: 0, extensions: { EXT_texture_webp: { source: jsonImages.length - 1 } } } : { source: jsonImages.length - 1, sampler: 0 });
    return { index: textures.length - 1 };
  };
  const base = slot(images.base, names.base ?? 'albedo');
  const normal = slot(images.normal, names.normal ?? 'normal');
  const orm = slot(images.orm, names.orm ?? 'orm');
  const total = parts.reduce((n, p) => n + p.length, 0);
  const bin = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    bin.set(p, at);
    at += p.length;
  }
  const json = {
    asset: { version: '2.0', extras: { tag } },
    ...(usesWebp ? { extensionsUsed: ['EXT_texture_webp'], extensionsRequired: ['EXT_texture_webp'] } : {}),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'quad', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [
      {
        name: 'surface',
        pbrMetallicRoughness: { ...(base !== undefined ? { baseColorTexture: base } : {}), ...(orm !== undefined ? { metallicRoughnessTexture: orm } : {}), metallicFactor: 0, roughnessFactor: 0.8 },
        ...(normal !== undefined ? { normalTexture: normal } : {}),
        ...(orm !== undefined ? { occlusionTexture: orm } : {}),
      },
    ],
    images: jsonImages,
    samplers: [{ magFilter: 9729, minFilter: 9987 }],
    textures,
    accessors: [
      { bufferView: vPos, componentType: 5126, count: 4, type: 'VEC3', min: [-1, 0, -1], max: [1, 0, 1] },
      { bufferView: vNrm, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: vUv, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: vIdx, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

/** A pack: the same quad once a piece (`images`, `tag`: as `quadGlb`'s). */
export function packGlb(pieces: readonly string[], images: Parameters<typeof quadGlb>[0] = {}, tag = 'rocks'): Uint8Array {
  const parts = readGlb(quadGlb(images, tag));
  if (typeof parts === 'string') throw new Error(parts);
  return glbBytes(JSON.stringify({ ...parts.json, scenes: [{ nodes: pieces.map((_, i) => i) }], nodes: pieces.map((name) => ({ name, mesh: 0 })) }), parts.bin);
}
