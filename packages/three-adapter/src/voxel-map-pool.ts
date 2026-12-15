/**
 * One map's array of the voxel material pool (albedo with height, normal or
 * ORM): slots of one square edge with their whole mip chain, each holding one
 * texture, written a mip level and a slot at a time (region-texture.ts,
 * WebGPU) and never sent whole from the CPU: three makes the array on the
 * GPU with no image, and only the slots' writes send bytes.
 *
 * The array holds as many layers as slots in use, grown (doubled) up to the
 * pool's slot count, so a world of few materials holds few slots' bytes. A
 * grow never lands on one frame: the larger array is made when three
 * quarters of the layers are in use, and the old one's layers are copied
 * into it on the GPU {@link VOXEL_POOL_GROW_LAYERS_A_FRAME} at a time while
 * the old array still draws; the new one is drawn from when the copy is
 * whole. Meanwhile a write into a layer already copied goes into both, and a
 * slot past the old layers waits for the swap. Both arrays count in the
 * pool's bytes while they are held. Where the textures named are known
 * before anything is read (Play, exports) the array is made once at the count
 * they need and never grown ahead. Its GPU format is the first file's (the
 * page's transcoder picks one a device): a file decoding to another takes no
 * slot.
 *
 * Each slot keeps its detail limit, the finest level written: levels are
 * written smallest first, so the levels from the limit down are always all
 * there, and the surface reads no finer than it (the slot sharpens as its
 * levels arrive). A slot with no level yet is not drawn from.
 */
import * as THREE from 'three';
import type { VoxelArrayId } from './voxel-surface-sets';

import { copyArrayLayers, initTextureGuarded, uploadTextureRegion, type LevelCopyRenderer } from './region-texture';
import { formatBlock } from './voxel-slot-files';

/** Layers a pool's array is first made with where the textures named are not known (grown by doubling from there). */
const FIRST_LAYERS = 4;
/**
 * Layers of the old array copied into the new one a frame while it grows (every level of each): at 2048² BC7 about
 * 45 MiB of GPU copy a frame, so a grow of a full low-tier pool spreads over a few frames instead of one.
 */
export const VOXEL_POOL_GROW_LAYERS_A_FRAME = 8;
/** The share of the array's layers in use at which a larger one is made and filled ahead. */
const GROW_AHEAD_AT = 0.75;

/** What a frame's {@link VoxelMapPool.step} did to the array. */
export type PoolStep = 'idle' | 'copied' | 'swapped';

export interface VoxelMapPoolOptions {
  /** Layers the array is made with (the textures named, where known; default {@link FIRST_LAYERS}). */
  readonly firstLayers?: number;
  /** Whether the array is grown ahead at three quarters in use (false: only when a slot passes it). Default true. */
  readonly growAhead?: boolean;
  /** The device could not allocate an array this pool made (a WebGPU out-of-memory error, heard a frame or so later). */
  readonly refused?: () => void;
}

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
  /** The larger array being filled from the old one, its layers and how many are copied (null: no grow). */
  private growing: { readonly next: THREE.CompressedArrayTexture; readonly layers: number; copied: number; allocated: boolean } | null = null;
  /** The most layers the array may hold since the device refused a larger one (null: none refused). */
  private refusedAbove: number | null = null;
  /** Arrays made (the first and each grow). */
  made = 0;
  /** Layers the array is made with (raised while none is made, where the textures named are known). */
  firstLayers: number;
  private readonly growAhead: boolean;
  private readonly refused: (() => void) | undefined;
  /** Arrays the device refused (a refused grow is dropped and the array grows no further). */
  refusals = 0;

  constructor(
    /** The array it is (a map's full slots, or the albedo's quarter slots): its texture's name and colour space. */
    readonly map: VoxelArrayId,
    readonly edge: number,
    /** The most layers the array may grow to (raised in place when a quality level gives more memory at the same edge). */
    public slots: number,
    opts: VoxelMapPoolOptions = {},
  ) {
    this.levels = Math.round(Math.log2(edge)) + 1;
    this.limits = new Array<number>(slots).fill(this.levels);
    this.firstLayers = opts.firstLayers ?? FIRST_LAYERS;
    this.growAhead = opts.growAhead ?? true;
    this.refused = opts.refused;
  }

  /** Bytes the arrays hold on the GPU (their layers, every level, whole blocks): the old and the new while a grow fills. */
  get bytes(): number {
    return this.bytesAt(this.capacity + (this.growing?.layers ?? 0));
  }

  /** Bytes one slot reserves (its whole chain; 0 until the format is known). */
  get slotBytes(): number {
    return this.bytesAt(1);
  }

  private bytesAt(layers: number): number {
    const block = this.format === null ? null : formatBlock(this.format);
    if (block === null) return 0;
    let n = 0;
    for (let k = 0; k < this.levels; k++) {
      const b = Math.ceil(Math.max(1, this.edge >>> k) / block.width);
      n += b * b * block.bytes;
    }
    return n * layers;
  }

  /** The array's layers now (0: not made). */
  get layers(): number {
    return this.capacity;
  }

  /** Whether a slot can be written now: the array is not made yet (the write makes it) or holds the slot's layer. */
  writable(slot: number): boolean {
    return this.texture === null || slot < this.capacity;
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

  /** More slots at the same edge: the array grows to them as they fill (every layer and level written kept). */
  raiseSlots(slots: number): void {
    if (slots <= this.slots || (this.refusedAbove !== null && slots > this.refusedAbove)) return;
    this.slots = slots;
    while (this.limits.length < slots) this.limits.push(this.levels);
  }

  /**
   * The most layers the array may grow to now: a slot class's planned count (its memory beside the other class's),
   * never fewer than the layers it holds or is growing to (arrays drawn are not shrunk here).
   */
  setCeiling(slots: number): void {
    this.slots = Math.min(this.refusedAbove ?? Infinity, Math.max(1, slots, this.capacity, this.growing?.layers ?? 0));
    while (this.limits.length < this.slots) this.limits.push(this.levels);
  }

  /** The most layers the array holds since the device refused a larger one (null: none refused). */
  get layerLimit(): number | null {
    return this.refusedAbove;
  }

  /** The layers the array holds or is growing to (what it reserves once the grow is whole). */
  get reserved(): number {
    return Math.max(this.capacity, this.growing?.layers ?? 0);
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
    if (this.texture === null) this.make(renderer, Math.min(this.slots, Math.max(this.firstLayers, slot + 1)));
    if (slot >= this.capacity) throw new RangeError(`voxel ${this.map} pool: slot ${slot} is past the array's ${this.capacity} layers`);
    const e = Math.max(1, this.edge >>> level);
    const { rows: total, rowBytes } = this.levelRows(level);
    const y = row * block.height;
    const box = { x: 0, y, z: slot, width: e, height: Math.min(e - y, rows * block.height), depth: 1 };
    const part = data.subarray(row * rowBytes, (row + rows) * rowBytes);
    let bytes = uploadTextureRegion(renderer, this.texture!, part, box, 0, level, block);
    // A layer the grow has copied already is written into the new array too (the copy will not come back for it).
    if (this.growing !== null && slot < this.growing.copied) bytes += uploadTextureRegion(renderer, this.growing.next, part, box, 0, level, block);
    if (row + rows >= total) this.limits[slot] = Math.min(this.limits[slot]!, level);
    return bytes;
  }

  /**
   * One frame of the array's growth, `highest` the highest slot held or loading: a larger array begun when that
   * reaches three quarters of the layers (or passes them, where not grown ahead), the next layers of a grow under way
   * copied, the new array taken when the copy is whole ('swapped': the surfaces are to be given it).
   */
  step(renderer: LevelCopyRenderer, highest: number): PoolStep {
    if (this.texture === null || this.format === null) return 'idle';
    if (this.growing === null) {
      const inUse = highest + 1;
      const past = inUse > this.capacity || (this.growAhead && inUse >= this.capacity * GROW_AHEAD_AT);
      if (!past || this.capacity >= this.slots) return 'idle';
      let n = Math.max(FIRST_LAYERS, this.capacity);
      while (n < inUse || n <= this.capacity) n *= 2;
      const next = poolArray(this.map, this.format, this.type, this.edge, this.levels, Math.min(this.slots, n));
      const g = { next, layers: Math.min(this.slots, n), copied: 0, allocated: false };
      this.growing = g;
      initTextureGuarded(renderer, next, () => this.refuse(next), () => void (g.allocated = true));
    }
    const g = this.growing!;
    const count = Math.min(VOXEL_POOL_GROW_LAYERS_A_FRAME, this.capacity - g.copied);
    if (count > 0) copyArrayLayers(renderer, this.texture, g.next, count, this.edge, this.levels, formatBlock(this.format), g.copied);
    g.copied += count;
    // Swapped only once the device has answered for the new array's memory (the old one draws until then).
    if (g.copied < this.capacity || !g.allocated) return 'copied';
    this.texture.dispose();
    this.texture = g.next;
    this.capacity = g.layers;
    this.growing = null;
    this.made++;
    return 'swapped';
  }

  /**
   * The device refused an array: a grow under way is dropped (the old array keeps drawing: a grow is swapped in only
   * once its memory is answered for) and the array grows no further than it holds; the page hears it (its memory scale stops at the floor). A refused first array stays: its
   * pool is replaced by the floor's in the background when it holds more than the floor.
   */
  private refuse(t: THREE.CompressedArrayTexture): void {
    this.refusals++;
    if (this.growing?.next === t) {
      t.dispose();
      this.growing = null;
    }
    this.refusedAbove = Math.max(1, this.capacity);
    this.slots = Math.min(this.slots, this.refusedAbove);
    this.refused?.();
  }

  /** The first array, made on the GPU with `layers` layers. */
  private make(renderer: LevelCopyRenderer, layers: number): void {
    const t = poolArray(this.map, this.format!, this.type, this.edge, this.levels, layers);
    this.texture = t;
    initTextureGuarded(renderer, t, () => this.refuse(t));
    this.capacity = layers;
    this.made++;
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
    this.growing?.next.dispose();
    this.growing = null;
    this.capacity = 0;
    this.limits.fill(this.levels);
  }
}

/** A map's pool array: made on the GPU with no image (three makes it; the slots' writes fill it). */
function poolArray(map: VoxelArrayId, format: number, type: number, edge: number, levels: number, layers: number): THREE.CompressedArrayTexture {
  const mipmaps = Array.from({ length: levels }, (_, k) => ({ data: new Uint8Array(0), width: Math.max(1, edge >>> k), height: Math.max(1, edge >>> k) }));
  const t = new THREE.CompressedArrayTexture(mipmaps as unknown as THREE.CompressedTexture['mipmaps'], edge, edge, layers, format as THREE.CompressedPixelFormat, type as THREE.TextureDataType);
  t.name = `voxel material pool ${map}`;
  t.colorSpace = map === 'albedo' || map === 'quarter' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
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
