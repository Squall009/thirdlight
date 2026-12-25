/**
 * Words kept in one float texture, four to a texel, of which only what changed is written: a table's place on the GPU
 * where a shader must read it as a texture (the probe lighting's, which lit programs of both renderers share).
 *
 * It grows by whole lines to the next power of two: the texels there are copied into the larger texture on the GPU.
 */
import * as THREE from 'three/webgpu';
import { grownArray } from '@thirdlight/shared';

import type { WordSink } from './block-table';
import { copyTextureInto, freshTexture, uploadTextureRegion, type RegionTextureRenderer } from './region-texture';

/** Numbers of a texel, and its bytes. */
const TEXEL = 4;
const TEXEL_BYTES = 16;
/** Changed runs closer than this (texels) are written as one: a write is a call into the GPU process, whatever it holds. */
const NEAR = 256;

function sheetTexture(width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(null, width, height, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  // Made on the GPU without data: what is written goes there by itself.
  tex.source.dataReady = false;
  return freshTexture(tex);
}

export class TexelSheet implements WordSink {
  texture: THREE.DataTexture;
  /** The words, and the same as floats. */
  words: Uint32Array<ArrayBuffer>;
  floats: Float32Array<ArrayBuffer>;
  /** Runs of texels written since the last flush: first, and one past the last. */
  private runs: { from: number; to: number }[] = [];
  private onGpu = false;

  /** `line`: texels a line; `least`: lines it has at first. */
  constructor(
    private readonly line: number,
    least: number,
  ) {
    this.words = new Uint32Array(line * least * TEXEL);
    this.floats = new Float32Array(this.words.buffer);
    this.texture = sheetTexture(line, least);
  }

  reserve(words: number): void {
    if (words <= this.words.length) return;
    const lines = 2 ** Math.ceil(Math.log2(words / TEXEL / this.line));
    this.words = grownArray(this.words, lines * this.line * TEXEL);
    this.floats = new Float32Array(this.words.buffer);
  }

  write(at: number, from: Uint32Array, start: number, count: number): void {
    if (count <= 0) return;
    this.words.set(start === 0 && count === from.length ? from : from.subarray(start, start + count), at);
    this.runs.push({ from: Math.floor(at / TEXEL), to: Math.ceil((at + count) / TEXEL) });
  }

  /** The GPU has none of the words (another renderer): all of them go there with the next {@link flush}. */
  anew(): void {
    this.onGpu = false;
    this.runs = [{ from: 0, to: this.words.length / TEXEL }];
  }

  /** What changed goes to the GPU; the texture it was in before, where it is another one now (its draws are yet to take the new one). */
  flush(renderer: RegionTextureRenderer): THREE.DataTexture | null {
    const { line } = this;
    const lines = this.words.length / TEXEL / line;
    let was: THREE.DataTexture | null = null;
    if (this.texture.image.height < lines) {
      was = this.texture;
      this.texture = sheetTexture(line, lines);
      if (this.onGpu) copyTextureInto(renderer, was, this.texture, { width: line, height: was.image.height, depth: 1 });
    }
    if (this.runs.length > 0) this.onGpu = true;
    const runs = this.runs.sort((a, b) => a.from - b.from);
    this.runs = [];
    for (let k = 0; k < runs.length; ) {
      const { from } = runs[k]!;
      let { to } = runs[k]!;
      for (k += 1; k < runs.length && runs[k]!.from <= to + NEAR; k += 1) to = Math.max(to, runs[k]!.to);
      this.send(renderer, from, to);
    }
    return was;
  }

  /** Texels `from` to `to`: the rest of the first line, the whole lines, the start of the last one. */
  private send(renderer: RegionTextureRenderer, from: number, to: number): void {
    const { line } = this;
    for (let at = from; at < to; ) {
      const x = at % line;
      const height = x > 0 || to - at < line ? 1 : Math.floor((to - at) / line);
      const width = height > 1 ? line : Math.min(line - x, to - at);
      uploadTextureRegion(renderer, this.texture, this.floats.subarray(at * TEXEL, (at + width * height) * TEXEL), { x, y: Math.floor(at / line), z: 0, width, height, depth: 1 }, TEXEL_BYTES);
      at += width * height;
    }
  }

  /** Its bytes on the GPU. */
  get bytes(): number {
    return this.words.byteLength;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
