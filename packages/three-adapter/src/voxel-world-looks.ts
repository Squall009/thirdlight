/**
 * The looks every voxel world on a page draws with: the material table built
 * from the project's material records, and the material pool (voxel-material-pool.ts)
 * the records' texture sets stream into by distance: its slots no larger than
 * the quality level's texel density over a tile nor than the largest file
 * bound, their count from the level's memory at that size.
 *
 * Kept apart from the page's world draws (voxel-world-draws.ts) because it
 * holds nothing of a world: a record changed rewrites every world's table and
 * nothing else (looks are shader data, so no chunk is derived, meshed or
 * uploaded again), and the pool's arrays and slot values go to every world's
 * surface together. Play, the Scene view and the voxel world page draw
 * through this one path: each hands over a texture's map file. A quality
 * change keeps the pool's arrays or fills larger ones beside them
 * (voxel-material-switch.ts): the surfaces always draw an array.
 *
 * Where several pictures show the worlds (a split screen's), the pool's
 * slots go to what lies near any of their eyes.
 */
import { DEFAULT_LIGHTING_TIER, levelVoxels, memoryBudgetBytes, voxelPoolSlotEdge, type LightingTier, type QualityLevelConfig, type VoxelMaterialFaces, type VoxelTextureMap } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';
import { CONSTRUCTION_TILE_METRES, TERRAIN_TILE_METRES } from '@thirdlight/voxel';

import * as THREE from 'three';

import type { PageMemory } from './page-memory-machine';
import type { LevelCopyRenderer } from './region-texture';
import { pageGrantMs } from './voxel-batch-stage';
import { voxelStandInLook } from './voxel-chunk-view';
import { voxelLooksKey, voxelRecordFaces, voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
import { decodeKtx2Rgba } from './ktx2';
import { VoxelMaterialMeans } from './voxel-material-means';
import { VOXEL_POOL_MAX_LAYERS, VOXEL_POOL_NEAR_METRES, VOXEL_QUARTER_LEVELS } from './voxel-material-levels';
import { VoxelMaterialPool, type VoxelMaterialPoolStats } from './voxel-material-pool';
import { MaterialPoolSwitch, poolSlotsAt, type PoolTarget } from './voxel-material-switch';
import type { ResidencyUse } from './voxel-material-residency';
import type { PictureSight, SightView } from './voxel-material-sight';
import { SLOT_FILE_WORDS, type DecodedLevels, type VoxelMapFile } from './voxel-slot-files';
import type { VoxelMaterialLook, VoxelSurface } from './voxel-surface';

/**
 * The page's say over the pool: the quality level drawn (null: none known: the low tier's) and the page's machine
 * figure its memory scales by (absent: the floor). Read every frame.
 */
export interface VoxelTextureResidency {
  level(): QualityLevelConfig | null;
  memory?(): PageMemory | null;
}

/** Bytes of levels the pool wrote a frame before its writes took a frame slice: the low tier's in a 30 Hz frame. */
export const VOXEL_POOL_UPLOAD_BYTES = 4 * 1024 * 1024;
/**
 * Bytes the pool's level writes may send a millisecond of their `voxelMaterialUpload` slice, by tier: one constant a
 * tier, never measured on the page (a page's own reading would follow the host's load). Low's gives
 * {@link VOXEL_POOL_UPLOAD_BYTES} at 30 Hz; tuned from the play-start bench reading.
 */
export const VOXEL_POOL_UPLOAD_BYTES_PER_MS: Readonly<Record<LightingTier, number>> = Object.freeze({ low: VOXEL_POOL_UPLOAD_BYTES / 2, medium: (VOXEL_POOL_UPLOAD_BYTES * 3) / 4, high: VOXEL_POOL_UPLOAD_BYTES });

/** Bytes of levels the pool writes in this frame at a tier and frame interval (at least one band whatever this gives). */
export function voxelPoolUploadBytes(tier: LightingTier, intervalMs: number | null): number {
  return Math.floor(pageGrantMs('voxelMaterialUpload', intervalMs) * VOXEL_POOL_UPLOAD_BYTES_PER_MS[tier]);
}
/** Ms between the light volume's bounce colours given again while means still arrive (each relights every brick). */
export const VOXEL_MEANS_GIVE_MS = 1000;

const _placedAt = new THREE.Vector3();

/**
 * A structure grid's drawn surface where its world draws it (its chunks lie in the grid's own frame): turned and placed
 * by the grid's root, so its materials count by their distance from the eye like the world's own (turned as it is, no box
 * of its cells says where one lies).
 */
export function placedUse(u: ResidencyUse, root: { readonly position: THREE.Vector3; readonly quaternion: THREE.Quaternion }): ResidencyUse {
  _placedAt.set(u.x, u.y, u.z).applyQuaternion(root.quaternion).add(root.position);
  return { x: _placedAt.x, y: _placedAt.y, z: _placedAt.z, radius: u.radius, materials: u.materials, from: u.from };
}

/** What is drawn with the looks, and from where it is seen. */
export interface LooksUses {
  readonly eye: readonly number[];
  readonly beside?: readonly (readonly number[])[];
  readonly uses: readonly ResidencyUse[];
  /** How sharp the pictures show it (absent, null: nothing says). */
  readonly sight?: PictureSight | null;
  /** Per-picture perspective frustum sight views (absent, null: fall back to global sight). */
  readonly sightViews?: readonly SightView[] | null;
}

/** What the looks read of the page's draws. */
export interface WorldLooksHost {
  readonly opts: {
    /** A texture's map file (absent: no texture sets drawn: every surface its flat colours). */
    mapFile?(map: VoxelTextureMap, texture: string): Promise<VoxelMapFile>;
    /**
     * A file's edge known before it is read (Play: the build's map rows). Given, the pool's slots are sized from the
     * named files' edges before anything is written and never made again in the session's pool once a level is.
     */
    mapEdge?(map: VoxelTextureMap, texture: string): number | null;
    /** The transcoder (the page's KTX2 decoder when absent). */
    decode?(ktx2: Uint8Array): Promise<DecodedLevels>;
    /** The transcoder to plain RGBA the means read (the page's when absent). */
    decodeRgba?(ktx2: Uint8Array): Promise<DecodedLevels>;
    readonly residency?: VoxelTextureResidency;
  };
  /** The surfaces of the worlds drawn (a structure grid's is its world's: not listed). */
  surfaces(): Iterable<VoxelSurface>;
  /** The page's renderer (null: none yet: nothing is written). */
  renderer(): LevelCopyRenderer | null;
  /** The device's array layers (absent: {@link VOXEL_POOL_MAX_LAYERS}): the most slots either albedo class holds. */
  maxLayers?(): number;
  /** The eye (the streaming focus, world metres; those of further pictures beside it) and the drawn surfaces' places and materials (null: nothing drawn yet). */
  uses(): LooksUses | null;
  /** The textures' means changed (the light volume's bounce colours follow them). */
  meansGiven(): void;
  /** A Problems line (a texture refused a slot, once each; a full pool, once, with its count). */
  problem?(code: string, message: string): void;
  /** Something drawn changed (a view drawing on demand draws a frame). */
  applied(): void;
}

/** The pool's counts as the page reports them: `bytes` counts a pool filling for a quality change (`transientBytes`) too. */
export interface WorldLooksStats extends VoxelMaterialPoolStats {
  readonly transientBytes: number;
  /** Pools filled beside the drawn one for a quality change, and of them those replacing arrays past a level's memory. */
  readonly fills: number;
  readonly shrinks: number;
}

export class WorldLooks {
  /** The material table's looks by id (ids without a record: their stand-in). */
  look: (material: number) => VoxelMaterialLook = voxelStandInLook;
  private looksKey = '';
  /** The drawn pool across quality levels, and one filling for a level's larger slots. */
  private readonly switch = new MaterialPoolSwitch((t) => this.makePool(t));
  private faces: ReadonlyMap<number, VoxelMaterialFaces> = new Map();
  private hasLastEye = false;
  private readonly lastEyeVec: [number, number, number] = [0, 0, 0];
  private readonly velocityScratch: [number, number, number] = [0, 0, 0];
  private lastAt = 0;
  /** The textures' means, kept across pools for the session. */
  private means: VoxelMaterialMeans | null = null;
  private meansAt = -Infinity;
  /** Refusals and the full pool already named in Problems. */
  private readonly told = new Set<string>();
  /** What several eyes see, its entries kept for the next frame. */
  private readonly shown: { -readonly [K in keyof ResidencyUse]: ResidencyUse[K] }[] = [];

  constructor(private readonly host: WorldLooksHost) {}

  /** What is drawn, each surface as far from the first eye as it is from the one nearest to it. */
  private uses(): LooksUses | null {
    const at = this.host.uses();
    if (at === null || at.beside === undefined || at.beside.length === 0) return at;
    const { eye, uses, sight } = at;
    const eyes = [eye, ...at.beside];
    uses.forEach((u, i) => {
      const away = (e: readonly number[]): number => (u.x - e[0]!) ** 2 + (u.y - e[1]!) ** 2 + (u.z - e[2]!) ** 2;
      const near = eyes.reduce((a, b) => (away(b) < away(a) ? b : a));
      const s = (this.shown[i] ??= { x: 0, y: 0, z: 0, radius: 0, materials: u.materials });
      s.x = u.x + eye[0]! - near[0]!;
      s.y = u.y + eye[1]! - near[1]!;
      s.z = u.z + eye[2]! - near[2]!;
      s.radius = u.radius;
      s.materials = u.materials;
      s.boxes = u.boxes;
      s.from = u.from;
    });
    this.shown.length = uses.length;
    return { eye, uses: this.shown, ...(sight !== undefined ? { sight } : {}) };
  }

  /** The worlds' tables from these records: every surface's table rewritten. False: the looks read the same, nothing changed. */
  setLooks(materials: readonly VoxelLookRecord[]): boolean {
    const key = voxelLooksKey(materials);
    if (key === this.looksKey) return false;
    this.looksKey = key;
    this.look = voxelRecordLooks(materials);
    for (const s of this.host.surfaces()) s.setLooks(this.look);
    return true;
  }

  /** The pool drawn (null: no map files, or not made yet). */
  get pool(): VoxelMaterialPool | null {
    return this.switch.pool;
  }

  /** Whether a pool fills beside the drawn one for a quality change. */
  get filling(): boolean {
    return this.switch.fill !== null;
  }

  /** Pools made (the first, a remake of one not drawn from yet, and each filled for a quality change). */
  get pools(): number {
    return this.switch.pools;
  }

  /** The records' texture sets drawn from now on (the pool keeps its slots: a texture still named stays resident). */
  load(materials: readonly VoxelLookRecord[]): void {
    this.faces = voxelRecordFaces(materials);
    this.switch.pool?.setFaces(this.faces, this.tileOf);
    this.switch.fill?.setFaces(this.faces, this.tileOf);
  }

  /** The largest tile (metres) the surfaces lay a material's textures in: as built, or as ground. */
  private readonly tileOf = (material: number): number => {
    const { constructionTileMetres: built, terrainTileMetres: ground } = this.look(material);
    return Math.max(built ?? CONSTRUCTION_TILE_METRES, ground ?? TERRAIN_TILE_METRES);
  };

  /** A pool made at a quality level's target, given the records' sets. */
  private makePool(t: PoolTarget): VoxelMaterialPool {
    const file = this.host.opts.mapFile!;
    const decode = this.host.opts.decode;
    const mapEdge = this.host.opts.mapEdge;
    const rgba = this.host.opts.decodeRgba ?? (decodeKtx2Rgba as unknown as (b: Uint8Array) => Promise<DecodedLevels>);
    this.means ??= new VoxelMaterialMeans({ file: (map, texture) => file(map, texture), decodeRgba: rgba });
    const pool = new VoxelMaterialPool({ file: (map, texture) => file(map, texture), ...(decode !== undefined ? { decode } : {}) }, { slotEdge: t.slotEdge, slotsAt: poolSlotsAt(t), budgetBytes: t.budget, maxLayers: t.layers, nearMetres: VOXEL_POOL_NEAR_METRES, ...(mapEdge !== undefined ? { edgeOf: mapEdge, remakeAfterWrite: false } : {}), outOfMemory: () => void this.host.opts.residency?.memory?.()?.stop('out-of-memory') }, this.means);
    pool.setFaces(this.faces, this.tileOf);
    return pool;
  }

  /** The texel density the pool is made at (the level's; none known: the low tier's). */
  get density(): number {
    return levelVoxels(this.host.opts.residency?.level() ?? {}).texelDensity;
  }

  /**
   * One frame: the pool aimed at the level's slot size and memory (kept, capped, or a larger one filled beside it:
   * voxel-material-switch.ts), its residency updated from the drawn uses, its levels written; every surface given its
   * arrays and values when they changed, and all of them when a filled pool took over.
   */
  frame(now: number): void {
    if (this.host.opts.mapFile === undefined || this.faces.size === 0) return;
    const level = this.host.opts.residency?.level() ?? {};
    this.switch.aim({ slotEdge: voxelPoolSlotEdge(levelVoxels(level).texelDensity), budget: memoryBudgetBytes(level, 'voxelMaterials', this.host.opts.residency?.memory?.()?.machine()), layers: this.host.maxLayers?.() ?? VOXEL_POOL_MAX_LAYERS });
    const at = this.uses();
    // The values go to the surfaces from the pool's first frame, drawn or not: a textured material draws its mean (or
    // the neutral grey) before any array exists, never white.
    if (at === null) return this.flush();
    const dt = (now - this.lastAt) / 1000;
    const velocity = this.velocityScratch;
    if (!this.hasLastEye || dt <= 0) {
      velocity[0] = 0;
      velocity[1] = 0;
      velocity[2] = 0;
    } else {
      velocity[0] = (at.eye[0]! - this.lastEyeVec[0]) / dt;
      velocity[1] = (at.eye[1]! - this.lastEyeVec[1]) / dt;
      velocity[2] = (at.eye[2]! - this.lastEyeVec[2]) / dt;
    }
    this.hasLastEye = true;
    this.lastEyeVec[0] = at.eye[0]!;
    this.lastEyeVec[1] = at.eye[1]!;
    this.lastEyeVec[2] = at.eye[2]!;
    this.lastAt = now;
    const uploadBytes = voxelPoolUploadBytes(this.host.opts.residency?.level()?.lighting ?? DEFAULT_LIGHTING_TIER, frameArbiter.intervalMs);
    const t0 = performance.now();
    const filled = this.switch.frame(this.host.renderer(), at.eye, velocity, at.uses, now, uploadBytes, at.sight ?? null, at.sightViews ?? null);
    frameArbiter.took('voxelMaterialUpload', performance.now() - t0);
    if (filled) {
      // The filled pool took over: every surface given its arrays and every value at once (the old arrays are gone).
      this.pool!.takeDirty();
      this.pool!.changed = false;
      for (const s of this.host.surfaces()) this.give(s);
      this.host.applied();
    }
    const pool = this.pool!;
    if (pool.meansChanged && (pool.means.waiting === 0 || now - this.meansAt >= VOXEL_MEANS_GIVE_MS)) {
      pool.meansChanged = false;
      this.meansAt = now;
      this.host.meansGiven();
    }
    this.tell(pool);
    this.flush();
  }

  /** The materials whose values changed since the last flush written into every surface's table, in one give a frame. */
  private flush(): void {
    const p = this.pool;
    if (p === null || !p.changed) return;
    p.changed = false;
    const dirty = p.takeDirty();
    for (const s of this.host.surfaces()) this.give(s, dirty);
    this.host.applied();
  }

  /** New refusals named, and a full pool once (a page's Problems; never a failure: those draw their mean colours). */
  private tell(pool: VoxelMaterialPool): void {
    const problem = this.host.problem;
    if (problem === undefined) return;
    for (const r of pool.refused()) {
      const key = `${r.map}\u0000${r.texture}`;
      // A texture with no file listed is named where it was left out (Play's start, the backend's set check), not here.
      if (this.told.has(key) || r.reason === 'missing') continue;
      this.told.add(key);
      problem('voxel_map_refused', `voxel ${r.map} texture "${r.texture}" draws its mean colour: ${SLOT_FILE_WORDS[r.reason]}`);
    }
    const s = pool.stats;
    if (s.overflow > 0 && !this.told.has('full')) {
      this.told.add('full');
      problem('voxel_pool_full', `the voxel material pool is full: ${s.overflow} near texture${s.overflow === 1 ? '' : 's'} past its ${s.quarterPlanned} quarter slots of ${s.slotEdge >> VOXEL_QUARTER_LEVELS}² draw${s.overflow === 1 ? 's' : ''} its mean colour (the quality level's voxelMaterials memory, or the device's array layers)`);
    }
  }

  /** By voxel id, its sides' means as the light volume bounces them (null: no pool). */
  bounceMeans(): ReturnType<VoxelMaterialPool['bounceMeans']> | null {
    return this.pool?.bounceMeans() ?? null;
  }

  /**
   * Whether the near materials' textures are settled (the scene's ready waits for it): true with no map files or no
   * record with a set; false until the pool is made and has looked at a frame's near textures, then the pool's flag
   * (each near texture resident at its finest level, or on its named or counted fallback with its mean known).
   */
  ready(): boolean {
    if (this.host.opts.mapFile === undefined || this.faces.size === 0) return true;
    return this.pool?.ready() ?? false;
  }

  /** The pool's counts (null: none), its bytes with a filling pool's. */
  stats(): WorldLooksStats | null {
    const p = this.pool;
    if (p === null) return null;
    const sw = this.switch;
    return { ...p.stats, bytes: sw.bytes, transientBytes: sw.transientBytes, fills: sw.fills, shrinks: sw.shrinks };
  }

  /**
   * A surface draws the pool's arrays and the values of `materials` now (null or absent: every id). The values are
   * written arrays or not: a material whose texture has no slot draws its colour × its texture's mean.
   */
  give(surface: VoxelSurface, materials: readonly number[] | null = null): void {
    const p = this.pool;
    const arrays = p === null ? null : p.textures;
    surface.setTextures(arrays === null || Object.keys(arrays).length === 0 ? null : arrays, (m) => p?.values(m) ?? null, materials);
  }

  /** The page's draws went: the pool's arrays are released (a frame after it makes a new pool). */
  dispose(): void {
    this.switch.dispose();
  }
}
