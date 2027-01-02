/**
 * The voxel surface's material table and crack maps on the GPU, as one read-only storage buffer the surface's programs
 * read by index.
 *
 * A fragment stage samples only sixteen textures on the low tier's GPUs (`texture-units.ts`), and a lit voxel program
 * holds the light path's, the shadows', the screen-space histories' and the light volume's besides its own. The
 * table's texels are read by index only (a material's entries, never filtered), and the crack maps by the four texels
 * round a pixel, each of which shows or not by the face's own strength (no sampler's filter could weigh that): neither
 * needs a sampler, so both live in a storage buffer, which takes no texture unit.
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
const { float, floor, fract, int, mix, select, storage, uint, uintBitsToFloat } = TSL;

/** Entries (16 bytes) a crack layer takes. */
const CRACK_LAYER_ENTRIES = (CRACK_TEXELS * CRACK_TEXELS) / 16;

function tableOf(words: Uint32Array): THREE.StorageBufferAttribute {
  const table = new THREE.StorageBufferAttribute(words, 4);
  table.name = 'tl-voxel-materials';
  return table;
}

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
  private bufferVersionCount = 0;

  /** `entries`: the table's texels. */
  constructor(entries: number) {
    this.entries = entries;
    this.data = new Float32Array(entries * 4);
    this.words = this.buffer([]);
    this.attribute = tableOf(this.words);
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

  /** Monotonic counter bumped only when the GPU storage buffer object itself is replaced. */
  get bufferVersion(): number {
    return this.bufferVersionCount;
  }

  /** Texel `index` (an int node) of the table: its four floats. */
  look(index: N): N {
    return uintBitsToFloat(this.node.element(index));
  }

  /**
   * How much of the crack layer `layer` (an int node) round `uv` (its tile's 0 … 1, repeating) holds at least `from`
   * (0 … 1, over 0): of its four texels there, the nearer ones more, 0 … 1. A line drawn where about half do runs
   * smooth where the texels themselves are steps.
   */
  crackShown(uv: N, layer: N, from: N): N {
    const n = CRACK_TEXELS;
    const at = fract(uv).mul(n).sub(0.5).toVar();
    const x = int(floor(at.x)).toVar(), y = int(floor(at.y)).toVar();
    // The table names layers the buffer holds (the surface clamps them as it writes them).
    const start = int(this.entries).add(layer.mul(CRACK_LAYER_ENTRIES)).toVar();
    const shown = (dx: number, dy: number): N => {
      // The side is a power of two: a texel past an edge is the one across.
      const texel = y.add(int(dy)).bitAnd(int(n - 1)).mul(n).add(x.add(int(dx)).bitAnd(int(n - 1))).toVar();
      const entry = this.node.element(start.add(texel.shiftRight(int(4)))).toVar();
      const c = texel.shiftRight(int(2)).bitAnd(int(3));
      const word = select(c.equal(0), entry.x, select(c.equal(1), entry.y, select(c.equal(2), entry.z, entry.w)));
      return select(float(word.shiftRight(uint(texel.bitAnd(int(3)).mul(8))).bitAnd(uint(255))).div(255).greaterThanEqual(from), float(1), float(0));
    };
    const u = at.x.sub(floor(at.x)).toVar();
    return mix(mix(shown(0, 0), shown(1, 0), u), mix(shown(0, 1), shown(1, 1), u), at.y.sub(floor(at.y)));
  }

  /**
   * The kits' crack layers ({@link CRACK_TEXELS}² bytes each) after the engine's: a new buffer (its programs bind it
   * at their next draw), the table's floats carried over.
   */
  setCracks(layers: readonly Uint8Array[]): void {
    const old = this.attribute;
    this.words = this.buffer(layers);
    this.attribute = tableOf(this.words);
    (this.node as unknown as { value: THREE.StorageBufferAttribute }).value = this.attribute;
    old.dispose();
    this.versionCount += 1;
    this.bufferVersionCount += 1;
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
