/**
 * One map's array of the voxel material pool (albedo with height, normal or
 * ORM): slots of one square edge with their whole mip chain, each holding one
 * texture, written a mip level and a slot at a time (region-texture.ts,
 * WebGPU) and never sent whole from the CPU: three makes the array on the
 * GPU with no image, and only the slots' writes send bytes.
 *
 * The array holds as many layers as slots in use, grown (doubled, copied on
 * the GPU) up to the pool's slot count, so a world of few materials holds
 * few slots' bytes. Its GPU format is the first file's (the page's
 * transcoder picks one a device): a file decoding to another takes no slot.
 *
 * Each slot keeps its detail limit, the finest level written: levels are
 * written smallest first, so the levels from the limit down are always all
 * there, and the surface reads no finer than it (the slot sharpens as its
 * levels arrive). A slot with no level yet is not drawn from.
 */
import * as THREE from 'three';
import type { VoxelTextureMap } from '@thirdlight/project-model';

import { copyArrayLayers, uploadTextureRegion, type LevelCopyRenderer } from './region-texture';
import { formatBlock } from './voxel-slot-files';

/** Layers a pool's array is first made with (grown by doubling from there). */
const FIRST_LAYERS = 4;

export class VoxelMapPool {
  texture: THREE.CompressedArrayTexture | null = null;
  format: number | null = null;
  private type: number = THREE.UnsignedByteType;
  /** Levels a slot holds (the edge's whole chain). */
  readonly levels: number;
  /** Each slot's finest level written ({@link levels}: none). */
  private readonly limits: number[];
  /** The array's layers now. */
  private capacity = 0;
  /** Arrays made (the first and each grow). */
  made = 0;

  constructor(
    readonly map: VoxelTextureMap,
    readonly edge: number,
    readonly slots: number,
  ) {
    this.levels = Math.round(Math.log2(edge)) + 1;
    this.limits = new Array<number>(slots).fill(this.levels);
  }

  /** Bytes the array holds on the GPU (its layers, every level, whole blocks). */
  get bytes(): number {
    const block = this.format === null ? null : formatBlock(this.format);
    if (block === null) return 0;
    let n = 0;
    for (let k = 0; k < this.levels; k++) {
      const b = Math.ceil(Math.max(1, this.edge >>> k) / block.width);
      n += b * b * block.bytes;
    }
    return n * this.capacity;
  }

  /** Whether a file decoded to `format` may take a slot (the first decides the array's format). */
  accepts(format: number, type: number): boolean {
    if (formatBlock(format) === null) return false;
    if (this.format === null) {
      this.format = format;
      this.type = type;
    }
    return this.format === format;
  }

  /** The finest level slot `slot` holds ({@link levels}: none: it is not drawn from). */
  limitOf(slot: number): number {
    return this.limits[slot] ?? this.levels;
  }

  /** A slot let go: nothing is drawn from it until its next file's first level. */
  clear(slot: number): void {
    if (slot < this.limits.length) this.limits[slot] = this.levels;
  }

  /** A level's block rows and the bytes of one (a level smaller than a block is one row of one block). */
  levelRows(level: number): { readonly rows: number; readonly rowBytes: number } {
    const block = formatBlock(this.format!)!;
    const e = Math.max(1, this.edge >>> level);
    return { rows: Math.ceil(e / block.height), rowBytes: Math.ceil(e / block.width) * block.bytes };
  }

  /**
   * Writes block rows `row..row + rows − 1` of one level of a file into a slot (`data`: the whole level's blocks in
   * row order, a level smaller than a block as one block); the array is made or grown first when the slot is past its
   * layers. The slot's detail limit moves to the level only with its last row. Returns the bytes written.
   */
  writeRows(renderer: LevelCopyRenderer, slot: number, level: number, data: Uint8Array, row: number, rows: number): number {
    const block = formatBlock(this.format!)!;
    if (slot >= this.capacity) this.grow(renderer, slot + 1);
    const e = Math.max(1, this.edge >>> level);
    const { rows: total, rowBytes } = this.levelRows(level);
    const y = row * block.height;
    const box = { x: 0, y, z: slot, width: e, height: Math.min(e - y, rows * block.height), depth: 1 };
    const bytes = uploadTextureRegion(renderer, this.texture!, data.subarray(row * rowBytes, (row + rows) * rowBytes), box, 0, level, block);
    if (row + rows >= total) this.limits[slot] = Math.min(this.limits[slot]!, level);
    return bytes;
  }

  /** The array at `need` layers or more (doubled up to the slots), the old one's layers copied on the GPU. */
  private grow(renderer: LevelCopyRenderer, need: number): void {
    let n = Math.max(FIRST_LAYERS, this.capacity);
    while (n < need) n *= 2;
    n = Math.min(this.slots, Math.max(n, need));
    const next = poolArray(this.map, this.format!, this.type, this.edge, this.levels, n);
    const old = this.texture;
    if (old !== null) copyArrayLayers(renderer, old, next, this.capacity, this.edge, this.levels, formatBlock(this.format!));
    else renderer.initTexture(next);
    old?.dispose();
    this.texture = next;
    this.capacity = n;
    this.made++;
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
    this.capacity = 0;
    this.limits.fill(this.levels);
  }
}

/** A map's pool array: made on the GPU with no image (three makes it; the slots' writes fill it). */
function poolArray(map: VoxelTextureMap, format: number, type: number, edge: number, levels: number, layers: number): THREE.CompressedArrayTexture {
  const mipmaps = Array.from({ length: levels }, (_, k) => ({ data: new Uint8Array(0), width: Math.max(1, edge >>> k), height: Math.max(1, edge >>> k) }));
  const t = new THREE.CompressedArrayTexture(mipmaps as unknown as THREE.CompressedTexture['mipmaps'], edge, edge, layers, format as THREE.CompressedPixelFormat, type as THREE.TextureDataType);
  t.name = `voxel material pool ${map}`;
  t.colorSpace = map === 'albedo' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = false;
  t.flipY = false;
  // Made on the GPU without its (empty) image: three creates the texture and uploads nothing while the data is not ready.
  t.source.dataReady = false;
  t.needsUpdate = true;
  return t;
}
