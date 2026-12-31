/**
 * The noise a gas's density is broken up with (fog-march.ts), as a texture: a tile of Perlin's gradient noise, the
 * field three's `mx_noise_float` gives, {@link FOG_NOISE_TILE} noise lengths a side and repeating after that. A shader
 * that works the noise out hashes the eight corners round every point, half of all a step through a haze costs, and
 * a haze over a street is a hundred million steps a frame; from here each is one filtered read.
 *
 * - **How near it comes**: {@link FOG_NOISE_TEXELS} texels a noise length, read with the sampler's filter between
 *   them: within a fiftieth of the noise's range anywhere, less than a byte of the haze's colour.
 * - **Repeating**: the corners' directions wrap round the tile, so its sides fit. A tile is far wider than the gas's
 *   patches: sixteen of them side by side before the first comes again.
 */
import * as THREE from 'three/webgpu';

import { freshTexture } from './region-texture';

/** Noise lengths a side of the tile, and its texels in each. */
export const FOG_NOISE_TILE = 16;
export const FOG_NOISE_TEXELS = 8;
/** The tile's texels a side. */
export const FOG_NOISE_SIDE = FOG_NOISE_TILE * FOG_NOISE_TEXELS;

/** What brings gradient noise with these directions to −1 … 1 (MaterialX's factor). */
const SCALE = 0.982;

const rotated = (v: number, by: number): number => (v << by) | (v >>> (32 - by));

/** A lattice corner's hash (Bob Jenkins' final mix over its three coordinates, as MaterialX takes it). */
function cornerHash(x: number, y: number, z: number): number {
  const seed = (0xdeadbeef + (3 << 2) + 13) | 0;
  let a = (seed + x) | 0;
  let b = (seed + y) | 0;
  let c = (seed + z) | 0;
  c = ((c ^ b) - rotated(b, 14)) | 0;
  a = ((a ^ c) - rotated(c, 11)) | 0;
  b = ((b ^ a) - rotated(a, 25)) | 0;
  c = ((c ^ b) - rotated(b, 16)) | 0;
  a = ((a ^ c) - rotated(c, 4)) | 0;
  b = ((b ^ a) - rotated(a, 14)) | 0;
  return ((c ^ b) - rotated(b, 24)) | 0;
}

/** The directions of the tile's corners (x, y, z each; x fastest, then y, then z): two of the axes each, either way along them. */
function cornerDirections(): Int8Array {
  const n = FOG_NOISE_TILE;
  const out = new Int8Array(n * n * n * 3);
  for (let z = 0, at = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++, at += 3) {
        const h = cornerHash(x, y, z) & 15;
        out[at + (h < 8 ? 0 : 1)]! += h & 1 ? -1 : 1;
        out[at + (h < 4 ? 1 : h === 12 || h === 14 ? 0 : 2)]! += h & 2 ? -1 : 1;
      }
  return out;
}

/** The tile: a byte a texel, 0 … 255 for the noise's −1 … 1 (x fastest, then y, then z), read at the texels' middles. */
export function fogNoiseTile(): Uint8Array {
  const n = FOG_NOISE_TILE;
  const side = FOG_NOISE_SIDE;
  const directions = cornerDirections();
  const into = Float64Array.from({ length: FOG_NOISE_TEXELS }, (_, k) => (k + 0.5) / FOG_NOISE_TEXELS);
  const fades = into.map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  const out = new Uint8Array(side * side * side);
  // Along a row of texels each corner of the lattice gives a line in x: what its y and z sides give, and its slope.
  const base = new Float64Array(n + 1);
  const slope = new Float64Array(n + 1);
  for (let z = 0; z < side; z++) {
    const [cz, kz] = [Math.floor(z / FOG_NOISE_TEXELS), z % FOG_NOISE_TEXELS];
    for (let y = 0; y < side; y++) {
      const [cy, ky] = [Math.floor(y / FOG_NOISE_TEXELS), y % FOG_NOISE_TEXELS];
      base.fill(0);
      slope.fill(0);
      for (let c = 0; c < 4; c++) {
        const [jy, jz] = [c & 1, c >> 1];
        const w = (jy === 1 ? fades[ky]! : 1 - fades[ky]!) * (jz === 1 ? fades[kz]! : 1 - fades[kz]!);
        const row = 3 * n * (((cy + jy) % n) + n * ((cz + jz) % n));
        const [dy, dz] = [into[ky]! - jy, into[kz]! - jz];
        for (let x = 0; x <= n; x++) {
          const at = row + 3 * (x % n);
          base[x]! += w * (directions[at + 1]! * dy + directions[at + 2]! * dz);
          slope[x]! += w * directions[at]!;
        }
      }
      let at = side * (y + side * z);
      for (let x = 0; x < n; x++) {
        for (let k = 0; k < FOG_NOISE_TEXELS; k++) {
          const t = into[k]!;
          const near = base[x]! + slope[x]! * t;
          const v = near + (base[x + 1]! + slope[x + 1]! * (t - 1) - near) * fades[k]!;
          out[at++] = Math.min(255, Math.max(0, Math.round((v * SCALE * 0.5 + 0.5) * 255)));
        }
      }
    }
  }
  return out;
}

let tile: Uint8Array<ArrayBuffer> | null = null;

/** The tile as a texture (one byte a texel, filtered, repeating on every axis); its bytes are worked out once a page. */
export function fogNoiseTexture(): THREE.Data3DTexture {
  tile ??= fogNoiseTile() as Uint8Array<ArrayBuffer>;
  const t = new THREE.Data3DTexture(tile, FOG_NOISE_SIDE, FOG_NOISE_SIDE, FOG_NOISE_SIDE);
  t.format = THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.name = 'fog noise';
  return freshTexture(t);
}
