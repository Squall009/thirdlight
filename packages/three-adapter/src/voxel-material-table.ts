/**
 * The voxel surface's material table and crack maps on the GPU, as one read-only storage buffer the surface's programs
 * read by index.
 *
 * A fragment stage samples only sixteen textures on the low tier's GPUs (`texture-units.ts`), and a lit voxel program
 * holds the light path's, the shadows', the screen-space histories' and the light volume's besides its own. The
 * table's texels are read by index only (a material's entries, never filtered) and the crack maps nearest-sampled
 * (a crack is a hard line): neither needs a sampler, so both live in a storage buffer, which takes no texture unit.
 *
 * Layout, in 16-byte entries (`vec4<u32>`): the table's texels first, as the floats' bits (read back as floats), then
 * the crack layers (the engine's, then each kit's own), {@link CRACK_TEXELS}² bytes a layer, four to a word, row by
 * row. The table's floats are kept on the CPU apart from the buffer, so a new crack list (a new buffer) leaves the
 * table's writers' array as it was; an edit of the table sends the table's words alone (the crack layers, 256 KiB
 * each, go up once with their buffer).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { CRACK_TEXELS, engineCrackTexels } from './voxel-crack-texture';

const TSL: N = TSLTyped;
const { clamp, float, floor, fract, int, select, storage, uint, uintBitsToFloat } = TSL;

/** Entries (16 bytes) a crack layer takes. */
const CRACK_LAYER_ENTRIES = (CRACK_TEXELS * CRACK_TEXELS) / 16;

export class VoxelMaterialTable {
  /** The table's texels, four floats each, as the surface writes them (uploaded with {@link upload}). */
  readonly data: Float32Array;
  private readonly entries: number;
  private words: Uint32Array;
  private attribute: THREE.StorageBufferAttribute;
  private readonly node: N;
  /** Crack layers the buffer holds (the engine's included). */
  private layers = 1;
  private versionCount = 0;

  /** `entries`: the table's texels. */
  constructor(entries: number) {
    this.entries = entries;
    this.data = new Float32Array(entries * 4);
    this.words = this.buffer([]);
    this.attribute = new THREE.StorageBufferAttribute(this.words, 4);
    this.node = storage(this.attribute, 'uvec4', this.words.length / 4).toReadOnly();
  }

  /** Bytes the buffer holds on the GPU. */
  get bytes(): number {
    return this.words.byteLength;
  }

  /** Crack layers held (the engine's included). */
  get crackLayers(): number {
    return this.layers;
  }

  /** Monotonic counter bumped whenever the buffer is replaced or uploaded. */
  get version(): number {
    return this.versionCount;
  }

  /** Texel `index` (an int node) of the table: its four floats. */
  look(index: N): N {
    return uintBitsToFloat(this.node.element(index));
  }

  /** The crack layer `layer` (an int node) at `uv` (its tile's 0 … 1, repeating), nearest: 0 … 1. */
  crack(uv: N, layer: N): N {
    const n = CRACK_TEXELS;
    const x = clamp(int(floor(fract(uv.x).mul(n))), int(0), int(n - 1));
    const y = clamp(int(floor(fract(uv.y).mul(n))), int(0), int(n - 1));
    const at = y.mul(n).add(x).toVar();
    // The table names layers the buffer holds (the surface clamps them as it writes them).
    const entry = this.node.element(int(this.entries).add(layer.mul(CRACK_LAYER_ENTRIES)).add(at.shiftRight(int(4)))).toVar();
    const c = at.shiftRight(int(2)).bitAnd(int(3));
    const word = select(c.equal(0), entry.x, select(c.equal(1), entry.y, select(c.equal(2), entry.z, entry.w)));
    return float(word.shiftRight(uint(at.bitAnd(int(3)).mul(8))).bitAnd(uint(255))).div(255);
  }

  /**
   * The kits' crack layers ({@link CRACK_TEXELS}² bytes each) after the engine's: a new buffer (its programs bind it
   * at their next draw), the table's floats carried over.
   */
  setCracks(layers: readonly Uint8Array[]): void {
    const old = this.attribute;
    this.words = this.buffer(layers);
    this.attribute = new THREE.StorageBufferAttribute(this.words, 4);
    (this.node as unknown as { value: THREE.StorageBufferAttribute }).value = this.attribute;
    old.dispose();
    this.versionCount += 1;
  }

  /**
   * The table's floats to the GPU at the next draw: their range alone, never the crack layers after them; or only the
   * entry ranges given ([first, end) in entries), added to those already waiting for the draw.
   */
  upload(ranges?: readonly (readonly [number, number])[]): void {
    const all = new Uint32Array(this.data.buffer, this.data.byteOffset, this.data.length);
    if (ranges === undefined) {
      this.words.set(all);
      this.attribute.clearUpdateRanges();
      this.attribute.addUpdateRange(0, this.data.length);
    } else {
      for (const [a, b] of ranges) {
        this.words.set(all.subarray(a * 4, b * 4), a * 4);
        this.attribute.addUpdateRange(a * 4, (b - a) * 4);
      }
    }
    this.attribute.needsUpdate = true;
    this.versionCount += 1;
  }

  dispose(): void {
    this.attribute.dispose();
  }

  /** A buffer of the table's floats and the engine's crack layer then `layers`. */
  private buffer(layers: readonly Uint8Array[]): Uint32Array {
    const all = [engineCrackTexels(), ...layers];
    this.layers = all.length;
    const words = new Uint32Array(this.entries * 4 + all.length * CRACK_LAYER_ENTRIES * 4);
    words.set(new Uint32Array(this.data.buffer, this.data.byteOffset, this.data.length));
    const bytes = new Uint8Array(words.buffer, this.entries * 16);
    const n = CRACK_TEXELS * CRACK_TEXELS;
    // Little-endian words (WebGPU's): byte k of a word is texel 4w + k, as the read takes it apart.
    all.forEach((l, k) => bytes.set(l.subarray(0, n), k * n));
    return words;
  }
}
