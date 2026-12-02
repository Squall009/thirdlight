/**
 * An OpenEXR image's first channel as floats, rows top first: three's own
 * EXR decoder (every compression it reads), kept out of the renderer's entry
 * so only the backend's heightmap reader loads it. three hands back rows in
 * texture order (bottom first); they are turned to the file's order here.
 */
import { FloatType, RedFormat } from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';

export interface ExrChannel {
  readonly width: number;
  readonly height: number;
  /** width × height samples of the image's red (or luminance) channel, top row first. */
  readonly samples: Float32Array;
}

/** Decodes `bytes` (a whole .exr file); throws with three's reason when it cannot. */
export function decodeExrChannel(bytes: Uint8Array): ExrChannel {
  const loader = new EXRLoader();
  loader.setDataType(FloatType);
  loader.setOutputFormat(RedFormat);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const out = loader.parse(buffer) as { width: number; height: number; data: Float32Array };
  const { width, height, data } = out;
  const samples = new Float32Array(width * height);
  for (let y = 0; y < height; y++) samples.set(data.subarray((height - 1 - y) * width, (height - y) * width), y * width);
  return { width, height, samples };
}
