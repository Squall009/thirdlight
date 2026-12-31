/** The textures a graph's samplers read: a copy of the asset's own as the sampler asks for it, and one texel for an asset still on its way. */
import * as THREE from 'three';

import type { SamplerLike } from './material-graph-types';

/** A copy of `base` as `sampler` reads it (colour space, wrapping, filter); the image is shared. */
export function samplerCopy(base: THREE.Texture, sampler: SamplerLike): THREE.Texture {
  const t = base.clone();
  t.colorSpace = sampler.colorSpace === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  const wrap = sampler.wrap === 'clamp' ? THREE.ClampToEdgeWrapping : sampler.wrap === 'mirror' ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
  t.wrapS = wrap;
  t.wrapT = wrap;
  t.flipY = false;
  t.channel = 0;
  // Linear keeps the texture's own filtering (mipmaps when it has them).
  if (sampler.filter === 'nearest') {
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.NearestFilter;
  }
  t.needsUpdate = true;
  return t;
}

/**
 * One texel that reads `absent` (RGBA, 0–1) through `sampler`, with what a shader is written from
 * (`graph-share.ts` `textureTraits`) as a loaded texture most likely has it: a colour image with its mip levels.
 */
export function absentTexel(sampler: SamplerLike, absent: readonly number[]): THREE.Texture {
  const c = new THREE.Color(absent[0]!, absent[1]!, absent[2]!);
  // The sampler decodes what it reads.
  if (sampler.colorSpace === 'srgb') c.convertLinearToSRGB();
  const t = new THREE.DataTexture(new Uint8Array([c.r, c.g, c.b, absent[3]!].map((x) => Math.round(x * 255))), 1, 1);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

const PLAIN: SamplerLike = { colorSpace: 'linear', wrap: 'repeat', filter: 'linear' };
const WHITE = absentTexel(PLAIN, [1, 1, 1, 1]);
const FLAT = absentTexel(PLAIN, [0.5, 0.5, 1, 1]);

/**
 * What a material's texture property reads while its texture is on its way, copied for the material: the surface looks
 * as it does without the texture, and the material has the program it keeps. Its textures come one by one, and each
 * step without a stand-in would be a program of its own, for a few frames.
 */
export const comingTexel = (property: string): THREE.Texture => (property === 'normalMap' ? FLAT : WHITE);
