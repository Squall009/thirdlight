/**
 * The voxel material pool: one GPU array a map (albedo with height, normal,
 * ORM) of a fixed number of slots, each slot one texture set, streamed by
 * distance. The slot count comes from the tier's texture budget at the
 * level's slot size, at most the device's array layers; never from how many
 * materials the project has.
 *
 * Each frame the residency policy (voxel-material-residency.ts) reads the
 * materials the drawn chunks hold and says which sets to load into which
 * slots and which leave. A set is read from its files (voxel-map-arrays.ts
 * `slotSet`: the files' own levels, transcoded by the page's KTX2 decoder in
 * its workers), and its levels are written into its slot a mip level at a
 * time within the frame's upload bytes (region-texture.ts, WebGPU). Only
 * once every level of its three maps is written does the material table
 * point at the slot: until then, and when the pool is full, its materials
 * draw their not-resident look (`VOXEL_LAYER_NOT_RESIDENT`). A file not made
 * yet is asked again after a back-off through the same requests.
 *
 * The arrays are made on the GPU with no CPU copy (three makes the texture,
 * nothing uploads its image): only the slots' writes send bytes.
 */
import * as THREE from 'three';
import { VOXEL_LAYER_BIAS_STRIDE, VOXEL_LAYER_NOT_RESIDENT, VOXEL_NO_LAYER, VOXEL_TEXTURE_MAPS, type VoxelTextureMap } from '@thirdlight/project-model';

import { uploadTextureRegion, type RegionUploadRenderer } from './region-texture';
import type { StreamSource } from './texture-streaming';
import { formatBlock, slotSet, type DecodedLevels, type SlotSet } from './voxel-map-arrays';
import { MaterialResidency, RESIDENCY_DEFAULTS, type ResidencyOptions, type ResidencyStats, type ResidencyUse } from './voxel-material-residency';

/** What the pool reads of the page. */
export interface VoxelMaterialPoolSource {
  /** Each map's layer of a set (texture id, constant, or null: none); null: the set is not known (any more). */
  layers(set: number): Readonly<Record<VoxelTextureMap, string | null>> | null;
  /** A texture's map file (null: not made yet). */
  file(map: VoxelTextureMap, texture: string): Promise<StreamSource | null>;
  /** The transcoder (the page's KTX2 decoder when absent). */
  decode?(ktx2: Uint8Array): Promise<DecodedLevels>;
}

export interface VoxelMaterialPoolOptions extends Partial<Omit<ResidencyOptions, 'slots'>> {
  /** The slot's edge (texels, a power of two) and the pool's slots at a byte a texel (fewer for a larger format). */
  readonly slotEdge: number;
  readonly slots: number;
  readonly nearMetres: number;
}

/** The pool's counts for diagnostics: the residency's, uploads, and time drawn with a wanted set not resident. */
export interface VoxelMaterialPoolStats extends ResidencyStats {
  readonly slots: number;
  readonly slotEdge: number;
  /** Level writes in the last second, and since the pool was made (their bytes). */
  readonly uploadsPerSecond: number;
  readonly uploads: number;
  readonly uploadBytes: number;
  /** Ms with any wanted set not resident, and the sum over sets of their ms not resident (wanted). */
  readonly notResidentMs: number;
  readonly notResidentSetMs: number;
  /** Maps drawn as their constant because their file was of another GPU format or shape. */
  readonly mismatched: number;
}

interface Write {
  readonly set: number;
  readonly slot: number;
  readonly map: VoxelTextureMap;
  readonly level: number;
  readonly data: Uint8Array;
}

/** A level's bytes a texel of a GPU format (its block over its texels). */
const bytesPerTexel = (format: number): number => {
  const b = formatBlock(format);
  return b === null ? 1 : b.bytes / (b.width * b.height);
};

export class VoxelMaterialPool {
  /** The arrays (absent until the first set is laid out: their formats come from it). */
  textures: Partial<Record<VoxelTextureMap, THREE.CompressedArrayTexture>> = {};
  private residency: MaterialResidency;
  private slotCount: number;
  private readonly bias: number[] = [];
  private formats: Partial<Record<VoxelTextureMap, number>> = {};
  private writes: Write[] = [];
  /** Writes left of each loading slot. */
  private readonly left = new Map<number, number>();
  /** A load's ask number by slot: a set evicted while loading drops its late result. */
  private readonly asked = new Map<number, number>();
  private ask = 0;
  private uploads = 0;
  private uploadBytes = 0;
  private readonly recent: number[] = [];
  private notResidentMs = 0;
  private notResidentSetMs = 0;
  private mismatched = 0;
  private lastNow: number | null = null;
  private lastNowSeen = 0;
  /** Set when the table must be written again (a set became resident or left). */
  changed = false;

  constructor(
    private readonly source: VoxelMaterialPoolSource,
    private readonly opts: VoxelMaterialPoolOptions,
  ) {
    this.slotCount = opts.slots;
    this.residency = this.makeResidency(opts.slots);
  }

  private makeResidency(slots: number): MaterialResidency {
    const o = this.opts;
    return new MaterialResidency({ ...RESIDENCY_DEFAULTS, ...o, slots });
  }

  /** The table's layer value of a set (−1: none, −2: not resident, else its slot and scale bias). */
  layerValue(set: number): number {
    if (set < 0) return VOXEL_NO_LAYER;
    const slot = this.residency.residentSlot(set);
    return slot === null ? VOXEL_LAYER_NOT_RESIDENT : slot + VOXEL_LAYER_BIAS_STRIDE * (this.bias[slot] ?? 0);
  }

  get stats(): VoxelMaterialPoolStats {
    const now = this.lastNowSeen;
    while (this.recent.length > 0 && this.recent[0]! < now - 1000) this.recent.shift();
    return { ...this.residency.stats, slots: this.slotCount, slotEdge: this.opts.slotEdge, uploadsPerSecond: this.recent.length, uploads: this.uploads, uploadBytes: this.uploadBytes, notResidentMs: this.notResidentMs, notResidentSetMs: this.notResidentSetMs, mismatched: this.mismatched };
  }

  /**
   * One frame: the residency updated from the drawn uses (eye and velocity in the uses' metres), loads started, and
   * up to `uploadBytes` of levels written (at least one write). `now` is the page's clock (ms).
   */
  frame(renderer: RegionUploadRenderer | null, eye: readonly number[], velocity: readonly number[], uses: Iterable<ResidencyUse>, setsOf: (material: number) => readonly number[], now: number, uploadBytes: number): void {
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.lastNowSeen = now;
    const misses = this.residency.stats.misses;
    if (misses > 0) this.notResidentMs += dt;
    this.notResidentSetMs += dt * misses;
    const plan = this.residency.update(eye, velocity, uses, setsOf, now);
    for (const e of plan.evicted) this.drop(e.slot);
    if (plan.evicted.length > 0) this.changed = true;
    for (const l of plan.load) this.start(l.set, l.slot);
    if (renderer !== null) this.upload(renderer, uploadBytes, now);
  }

  /** A slot let go: its pending writes dropped, a late result for it ignored. */
  private drop(slot: number): void {
    this.asked.delete(slot);
    this.left.delete(slot);
    this.writes = this.writes.filter((w) => w.slot !== slot);
  }

  private start(set: number, slot: number): void {
    const ask = ++this.ask;
    this.asked.set(slot, ask);
    const layers = this.source.layers(set);
    const failed = (): void => {
      if (this.asked.get(slot) !== ask) return;
      this.asked.delete(slot);
      this.residency.failed(set, slot, this.lastNowSeen);
    };
    if (layers === null) {
      failed();
      return;
    }
    void slotSet({ layers, file: (m, t) => this.source.file(m, t), slotEdge: this.opts.slotEdge, formats: this.formats, ...(this.source.decode !== undefined ? { decode: this.source.decode } : {}) }).then(
      (laid) => {
        if (this.asked.get(slot) !== ask) return;
        if (laid === null) failed();
        else this.queue(set, slot, laid);
      },
      failed,
    );
  }

  /** A laid-out set's levels queued for its slot; the arrays made first when this is the first set. */
  private queue(set: number, slot: number, laid: SlotSet): void {
    if (this.textures.albedo === undefined && !this.make(laid)) {
      this.residency.failed(set, slot, this.lastNowSeen);
      return;
    }
    this.mismatched += laid.mismatched;
    this.bias[slot] = laid.bias;
    let n = 0;
    for (const map of VOXEL_TEXTURE_MAPS) {
      const m = laid.maps[map];
      if (m === undefined || this.textures[map] === undefined) continue;
      m.levels.forEach((data, level) => {
        this.writes.push({ set, slot, map, level, data });
        n++;
      });
    }
    this.left.set(slot, n);
  }

  /**
   * The arrays made for the first set's formats (false: a format larger than a byte a texel leaves fewer slots: the
   * pool is made again at that count and the set asked again).
   */
  private make(laid: SlotSet): boolean {
    const albedo = laid.maps.albedo;
    if (albedo === undefined) return false;
    const widest = Math.max(...Object.values(laid.maps).map((m) => bytesPerTexel(m.format)));
    const slots = Math.max(2, Math.floor(this.opts.slots / Math.max(1, widest)));
    if (slots !== this.slotCount) {
      this.slotCount = slots;
      this.residency = this.makeResidency(slots);
      this.asked.clear();
      this.left.clear();
      this.writes = [];
      return false;
    }
    for (const map of VOXEL_TEXTURE_MAPS) {
      const m = laid.maps[map];
      if (m === undefined) continue;
      this.formats[map] = m.format;
      this.textures[map] = poolArray(map, m, this.opts.slotEdge, slots);
    }
    return true;
  }

  private upload(renderer: RegionUploadRenderer, budget: number, now: number): void {
    let spent = 0;
    while (this.writes.length > 0 && (spent === 0 || spent + this.writes[0]!.data.byteLength <= budget)) {
      const w = this.writes.shift()!;
      const tex = this.textures[w.map]!;
      const edge = Math.max(1, this.opts.slotEdge >>> w.level);
      spent += uploadTextureRegion(renderer, tex, w.data, { x: 0, y: 0, z: w.slot, width: edge, height: edge, depth: 1 }, 0, w.level, formatBlock(tex.format)!);
      this.uploads++;
      this.recent.push(now);
      const left = (this.left.get(w.slot) ?? 1) - 1;
      this.left.set(w.slot, left);
      if (left === 0) {
        this.left.delete(w.slot);
        this.asked.delete(w.slot);
        if (this.residency.loaded(w.set, w.slot)) this.changed = true;
      }
    }
    this.uploadBytes += spent;
  }

  /** The arrays let go (the page's draws went, or the slot size changed). */
  dispose(): void {
    for (const t of Object.values(this.textures)) t?.dispose();
    this.textures = {};
    this.residency.clear();
    this.writes = [];
    this.left.clear();
    this.asked.clear();
  }
}

/** A map's pool array: made on the GPU with no image (three makes it; the slots' writes fill it). */
function poolArray(map: VoxelTextureMap, m: { readonly format: number; readonly type: number }, edge: number, slots: number): THREE.CompressedArrayTexture {
  const levels = Math.round(Math.log2(edge)) + 1;
  const mipmaps = Array.from({ length: levels }, (_, k) => ({ data: new Uint8Array(0), width: Math.max(1, edge >>> k), height: Math.max(1, edge >>> k) }));
  const t = new THREE.CompressedArrayTexture(mipmaps as unknown as THREE.CompressedTexture['mipmaps'], edge, edge, slots, m.format as THREE.CompressedPixelFormat, m.type as THREE.TextureDataType);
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
