/**
 * The looks every voxel world on a page draws with: the material table built
 * from the project's material records, and the surface texture arrays made
 * of the records' texture sets, loaded by the host and capped at the level
 * the quality level's texel density keeps.
 *
 * Kept apart from the page's world draws (voxel-world-draws.ts) because it
 * holds nothing of a world: a record changed rewrites every world's table and
 * nothing else (looks are shader data, so no chunk is derived, meshed or
 * uploaded again), and the arrays go to every world's surface together.
 */
import type * as THREE from 'three';
import { levelVoxels, textureSlotSetKey, voxelArrayTopLevel, VOXEL_TEXTURE_MAPS, type QualityLevelConfig, type TextureSlotSet, type VoxelSurfaceTextures, type VoxelTextureMap } from '@thirdlight/project-model';
import { isStreamedTexture } from './texture-streaming';
import { voxelFlatLayersOf, voxelLayersWithHeights } from './voxel-map-arrays';
import { voxelStandInLook } from './voxel-chunk-view';
import { voxelLooksKey, voxelRecordLooks, voxelRecordTextures, type VoxelLookRecord } from './voxel-material-looks';
import type { VoxelMaterialLook, VoxelSurface, VoxelSurfaceTextureArrays } from './voxel-surface';

/** The page's say over the voxel texture arrays' resident levels. */
export interface VoxelTextureResidency {
  /** The quality level drawn (null: none known, the arrays uncapped): read every frame, a change applies at once. */
  level(): QualityLevelConfig | null;
  /** Cap a streamed texture at a level (`TextureStreamer.limit`); a texture that does not stream ignores it. */
  limit(texture: THREE.Texture, level: number): void;
}

/**
 * Caps each voxel texture array at the largest level `texelsPerMetre` keeps (Infinity: uncapped) through `limit`;
 * the caps by map. Every host drawing voxel arrays caps them this way.
 */
export function capVoxelArrays(arrays: VoxelSurfaceTextureArrays, texelsPerMetre: number, limit: (texture: THREE.Texture, level: number) => void): Partial<Record<VoxelTextureMap, number>> {
  const tops: Partial<Record<VoxelTextureMap, number>> = {};
  for (const map of VOXEL_TEXTURE_MAPS) {
    const t = arrays[map];
    if (t === undefined) continue;
    // The authored size: a streamed texture's file, else what was uploaded.
    const edge = isStreamedTexture(t) && t.stream !== null ? t.stream.layout.width : ((t.image as { width?: number } | null)?.width ?? 0);
    tops[map] = Number.isFinite(texelsPerMetre) ? voxelArrayTopLevel(edge, texelsPerMetre) : 0;
    limit(t, tops[map]);
  }
  return tops;
}

/** The texel density a view's quick first arrays are made at: a 4 m tile's 64² levels, within every file's head part. */
export const VOXEL_QUICK_TEXEL_DENSITY = 16;

/** The texture arrays drawn, the layers with them, and the key of the sets they were made of. */
export interface VoxelDrawnArrays {
  readonly key: string;
  readonly textures: VoxelSurfaceTextureArrays;
  readonly layers: VoxelSurfaceTextures['layers'];
  readonly count: number;
  /** The albedo slot list's ids (a layer's texture; the albedos with no height read mid height). */
  readonly albedoIds: readonly string[];
}

/** What the looks read of the page's draws. */
export interface WorldLooksHost {
  /**
   * The page's options: a map's texture array from its slot list at a texel density (absent: none loaded), its
   * release, the residency.
   */
  readonly opts: {
    textures?(map: VoxelTextureMap, set: TextureSlotSet, texelsPerMetre: number): Promise<THREE.Texture | null>;
    release?(texture: THREE.Texture): void;
    /** The first arrays drawn from the smallest levels first ({@link VOXEL_QUICK_TEXEL_DENSITY}), the level's following. */
    readonly texturesQuickFirst?: boolean;
    readonly residency?: VoxelTextureResidency;
  };
  /** The surfaces of the worlds drawn (a structure grid's is its world's: not listed). */
  surfaces(): Iterable<VoxelSurface>;
  /** The page's draws went (a load arriving after is released). */
  disposed(): boolean;
  /** New arrays were given to the surfaces (the light volume's bounce colours follow them). */
  arraysGiven(): void;
  /** Something drawn changed (a view drawing on demand draws a frame). */
  applied(): void;
}

export class WorldLooks {
  /** The material table's looks by id (ids without a record: their stand-in). */
  look: (material: number) => VoxelMaterialLook = voxelStandInLook;
  private looksKey = '';
  arrays: VoxelDrawnArrays | null = null;
  /** The key of the sets asked for last (a load that finds another key asked meanwhile is dropped). */
  private arraysWanted = '';
  /** The records the arrays were asked for last (an array made at one density is made again at another). */
  private arraysOf: readonly VoxelLookRecord[] = [];
  /** Records given that the next frame's `cap` loads the arrays of. */
  private loadDue = false;
  /** Texture array loads finished, failed, and the ms the last took (diagnostics). */
  textureLoads = 0;
  textureFailures = 0;
  textureLoadMs = 0;
  /** First arrays drawn from the smallest levels before the level's (diagnostics and tests). */
  quickDraws = 0;
  /** The density the arrays were last capped at and their caps by map. */
  density: number | null = null;
  tops: Partial<Record<VoxelTextureMap, number>> = {};

  constructor(private readonly host: WorldLooksHost) {}

  /** The worlds' tables from these records: every surface's table rewritten. False: the looks read the same, nothing changed. */
  setLooks(materials: readonly VoxelLookRecord[]): boolean {
    const key = voxelLooksKey(materials);
    if (key === this.looksKey) return false;
    this.looksKey = key;
    this.look = voxelRecordLooks(materials);
    for (const s of this.host.surfaces()) s.setLooks(this.look);
    return true;
  }

  /**
   * The arrays of the records' surface sets, loaded and drawn when they arrive (the same sets: nothing loaded). With a
   * residency the load starts at the next frame's `cap`: the level's density is read there, as the page's draws may
   * be made before the page knows its level.
   */
  load(materials: readonly VoxelLookRecord[]): void {
    this.arraysOf = materials;
    if (this.host.opts.residency === undefined) this.request(materials);
    else this.loadDue = true;
  }

  private request(materials: readonly VoxelLookRecord[]): void {
    const opts = this.host.opts;
    const made = opts.textures === undefined ? null : voxelRecordTextures(materials);
    const density = this.levelDensity();
    const key = made === null ? '' : JSON.stringify([VOXEL_TEXTURE_MAPS.map((m) => (made.sets[m] === undefined ? '' : textureSlotSetKey(made.sets[m]))), [...made.layers], density]);
    if (key === this.arraysWanted) return;
    this.arraysWanted = key;
    if (made === null) {
      this.draw(null);
      return;
    }
    const t0 = performance.now();
    const loadAt = (d: number) => Promise.all(VOXEL_TEXTURE_MAPS.map(async (map) => [map, made.sets[map] === undefined ? null : await opts.textures!(map, made.sets[map], d)] as const));
    // A view's first arrays: the smallest levels first (their heads only, quick to read), drawn until the level's arrive.
    if (opts.texturesQuickFirst === true && this.arrays === null && density > VOXEL_QUICK_TEXEL_DENSITY) {
      void loadAt(VOXEL_QUICK_TEXEL_DENSITY).then((loaded) => {
        const arrays: VoxelSurfaceTextureArrays = Object.fromEntries(loaded.filter(([, t]) => t !== null));
        if (this.host.disposed() || this.arraysWanted !== key || this.arrays !== null) {
          for (const [, t] of loaded) if (t !== null) this.host.opts.release?.(t);
          return;
        }
        this.quickDraws++;
        this.draw({ key: `${key}:quick`, textures: arrays, layers: made.layers, count: made.sets.albedo.layers.length, albedoIds: made.sets.albedo.layers });
      }, () => undefined);
    }
    void loadAt(density)
      .then((loaded) => {
        const arrays: VoxelSurfaceTextureArrays = Object.fromEntries(loaded.filter(([, t]) => t !== null));
        if (this.host.disposed() || this.arraysWanted !== key) {
          for (const [, t] of loaded) if (t !== null) this.host.opts.release?.(t);
          return;
        }
        this.textureLoads++;
        this.textureLoadMs = performance.now() - t0;
        this.draw({ key, textures: arrays, layers: made.layers, count: made.sets.albedo.layers.length, albedoIds: made.sets.albedo.layers });
      })
      .catch(() => {
        // A failed array leaves the surfaces on their flat colours (the host reports the failure where it loads).
        if (this.arraysWanted === key) this.textureFailures++;
      });
  }

  /** Every world draws these arrays (null: none) from now on; the arrays they replace are released. */
  private draw(next: VoxelDrawnArrays | null): void {
    const old = this.arrays;
    this.arrays = next;
    for (const s of this.host.surfaces()) this.give(s);
    this.host.arraysGiven();
    if (old !== null) for (const t of Object.values(old.textures)) if (t !== undefined && !Object.values(next?.textures ?? {}).includes(t)) this.host.opts.release?.(t);
    this.density = null;
    this.cap();
    this.host.applied();
  }

  /** The quality level's texel density (Infinity: no level known, every level kept). */
  private levelDensity(): number {
    const level = this.host.opts.residency?.level() ?? null;
    return level === null ? Infinity : levelVoxels(level).texelDensity;
  }

  /**
   * Each array capped at the level the quality level's texel density keeps (nothing when unchanged). An array made
   * at a density (not streamed) is made again at the new one.
   */
  cap(): void {
    const r = this.host.opts.residency;
    if (this.loadDue) {
      this.loadDue = false;
      this.request(this.arraysOf);
    }
    if (r === undefined || this.arrays === null) return;
    const density = this.levelDensity();
    if (density === this.density) return;
    this.density = density;
    this.tops = capVoxelArrays(this.arrays.textures, density, r.limit);
    if (Object.values(this.arrays.textures).some((t) => t !== undefined && !isStreamedTexture(t))) this.request(this.arraysOf);
  }

  /** The arrays' flat layers by why (diagnostics; empty: every layer drawn). */
  flatCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of Object.values(this.arrays?.textures ?? {})) if (t !== undefined) for (const f of voxelFlatLayersOf(t)) out[f.reason] = (out[f.reason] ?? 0) + 1;
    return out;
  }

  /** A surface draws the arrays now (none: its flat colours). */
  give(surface: VoxelSurface): void {
    const a = this.arrays;
    surface.setTextures(a === null ? null : a.textures, voxelLayersWithHeights((m) => a?.layers.get(m) ?? null, a?.albedoIds ?? [], a?.textures.albedo));
  }

  /** The page's draws went: the arrays are released. */
  dispose(): void {
    if (this.arrays !== null) for (const t of Object.values(this.arrays.textures)) if (t !== undefined) this.host.opts.release?.(t);
    this.arrays = null;
  }
}
