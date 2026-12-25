/**
 * A probe tile's baked data as a file and as a 3D texture.
 *
 * The file is a 16-bit RGBA PNG whose samples are half-float bit patterns
 * (lossless, so the probes read back exactly as baked; an 8-bit image cannot
 * hold the range of sunlit and dark probes): per probe `PROBE_TEXELS` texels,
 * `PROBE_ARTIFACT_ROW_PROBES` probes a row, probes in the order x, then y,
 * then z. A probe's first 28 values are its nine L2 spherical-harmonic RGB
 * coefficients (coefficient-major) and its validity; the next two texels
 * hold its walls (see project-model probe-grids.ts). A file of an older
 * layout (seven texels a probe, before the walls) is refused: bake again.
 *
 * The 3D texture is three.js's `LightProbeGrid` atlas with one more
 * sub-volume: RGBA half floats, nx × ny × PROBE_TEXELS (nz + 2) — a
 * sub-volume per probe texel along z, each with a padding slice at both ends
 * (a copy of its edge slice, so trilinear filtering never reads across
 * sub-volumes); texel t of a probe goes to sub-volume t. The probe lighting
 * (probe-lighting.ts) samples it.
 */
import * as THREE from 'three';
import { decodePngRgba, MAX_TEXTURE_EDGE, PROBE_ARTIFACT_ROW_PROBES, PROBE_ATLAS_PADDING, PROBE_SH_TEXELS, PROBE_TEXELS, probeArtifactSize, probeCount, type ProbeGridBox } from '@thirdlight/project-model';

import { decodePng16 } from './png16';

/** The value index of a probe's validity (the last of its light's texels). */
const VALIDITY = PROBE_SH_TEXELS * 4 - 1;

/**
 * The file's samples (half floats) from per-probe SH (27 floats each),
 * validity and walls (6 floats each: per axis the cut flag and the cut's
 * share of the edge; absent: no walls).
 */
export function packProbeTexels(sh: Float32Array, validity: Float32Array, walls?: Float32Array): { width: number; height: number; samples: Uint16Array } {
  const probes = validity.length;
  const { width, height } = probeArtifactSize(probes);
  const samples = new Uint16Array(width * height * 4);
  for (let p = 0; p < probes; p++) {
    const base = (Math.floor(p / PROBE_ARTIFACT_ROW_PROBES) * width + (p % PROBE_ARTIFACT_ROW_PROBES) * PROBE_TEXELS) * 4;
    for (let v = 0; v < 27; v++) samples[base + v] = THREE.DataUtils.toHalfFloat(sh[p * 27 + v]!);
    samples[base + VALIDITY] = THREE.DataUtils.toHalfFloat(validity[p]!);
    if (walls === undefined) continue;
    // (cut x, cut x × where, cut y, cut y × where), (cut z, cut z × where, 0, 0).
    for (let a = 0; a < 3; a++) {
      const cut = walls[p * 6 + a * 2]!;
      samples[base + PROBE_SH_TEXELS * 4 + a * 2] = THREE.DataUtils.toHalfFloat(cut);
      samples[base + PROBE_SH_TEXELS * 4 + a * 2 + 1] = THREE.DataUtils.toHalfFloat(cut * walls[p * 6 + a * 2 + 1]!);
    }
  }
  return { width, height, samples };
}

/** A tile's 3D texture data (three's atlas layout, a sub-volume per probe texel) from the file's samples. */
export function atlasFromSamples(samples: Uint16Array, resolution: readonly number[]): Uint16Array {
  const [nx, ny, nz] = resolution as [number, number, number];
  const probes = nx * ny * nz;
  const width = probeArtifactSize(probes).width;
  const padded = nz + 2 * PROBE_ATLAS_PADDING;
  const atlas = new Uint16Array(nx * ny * PROBE_TEXELS * padded * 4);
  const put = (slice: number, ix: number, iy: number, from: number): void => {
    const o = ((slice * ny + iy) * nx + ix) * 4;
    atlas[o] = samples[from]!;
    atlas[o + 1] = samples[from + 1]!;
    atlas[o + 2] = samples[from + 2]!;
    atlas[o + 3] = samples[from + 3]!;
  };
  for (let p = 0; p < probes; p++) {
    const ix = p % nx;
    const iy = Math.floor(p / nx) % ny;
    const iz = Math.floor(p / (nx * ny));
    const base = (Math.floor(p / PROBE_ARTIFACT_ROW_PROBES) * width + (p % PROBE_ARTIFACT_ROW_PROBES) * PROBE_TEXELS) * 4;
    for (let t = 0; t < PROBE_TEXELS; t++) {
      const from = base + t * 4;
      const first = t * padded;
      put(first + PROBE_ATLAS_PADDING + iz, ix, iy, from);
      if (iz === 0) put(first, ix, iy, from);
      if (iz === nz - 1) put(first + PROBE_ATLAS_PADDING + nz, ix, iy, from);
    }
  }
  return atlas;
}

/** Each probe's validity from the file's samples. */
function validityOf(samples: Uint16Array, width: number, probes: number): Float32Array {
  const validity = new Float32Array(probes);
  for (let p = 0; p < probes; p++) {
    const base = (Math.floor(p / PROBE_ARTIFACT_ROW_PROBES) * width + (p % PROBE_ARTIFACT_ROW_PROBES) * PROBE_TEXELS) * 4;
    validity[p] = THREE.DataUtils.fromHalfFloat(samples[base + VALIDITY]!);
  }
  return validity;
}

const wrongSize = (size: { width: number; height: number }): { ok: false; message: string } => ({ ok: false, message: `the probe file is not a ${size.width} × ${size.height} 16-bit RGBA image (an older layout: bake the probes again)` });

/** A tile's 3D texture data from its file, and each probe's validity. */
export function decodeProbeArtifact(bytes: Uint8Array, grid: Pick<ProbeGridBox, 'resolution'>): { ok: true; atlas: Uint16Array; validity: Float32Array } | { ok: false; message: string } {
  const decoded = decodePngRgba(bytes, { keep16: true, maxPixels: MAX_TEXTURE_EDGE * MAX_TEXTURE_EDGE });
  if (!decoded.ok) return decoded;
  const src = decoded.png.rgba16;
  const probes = probeCount(grid);
  const size = probeArtifactSize(probes);
  if (src === undefined || decoded.png.width !== size.width || decoded.png.height !== size.height) return wrongSize(size);
  return { ok: true, atlas: atlasFromSamples(src, grid.resolution), validity: validityOf(src, size.width, probes) };
}

/**
 * A tile's file as its samples (the file's layout: `PROBE_TEXELS` texels a
 * probe) and each probe's validity. The engine's own files inflate natively
 * and are read a row at a time (`png16.ts`): a streamed tile's arrival costs
 * the page little.
 */
export async function decodeProbeSamples(bytes: Uint8Array, grid: Pick<ProbeGridBox, 'resolution'>): Promise<{ ok: true; samples: Uint16Array; validity: Float32Array } | { ok: false; message: string }> {
  const probes = probeCount(grid);
  const size = probeArtifactSize(probes);
  const image = await decodePng16(bytes);
  if (!image.ok) return image;
  if (image.width !== size.width || image.height !== size.height) return wrongSize(size);
  return { ok: true, samples: image.samples, validity: validityOf(image.samples, size.width, probes) };
}
