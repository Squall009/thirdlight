/**
 * The voxel world page's materials: the project's material records (read
 * through the command route with the kits), the voxel materials among them
 * in a picker (only materials with a voxel use: a mesh-only, decal or graph
 * material cannot be put in voxels), and the surface's material table built
 * from them. Shift-click adds the picked material; with no voxel material in
 * the project the brush adds voxel id 2 (its stand-in look), as before
 * material records.
 *
 * The records' surface texture sets draw from the voxel material pool, as
 * in Play and the Scene view (one path: `WorldLooks`): each texture's map
 * file read from the backend's map route (what a build ships), streamed into
 * slots by distance from the camera's target, sized by the page's quality
 * level (`setQuality`); a material with no slot draws its colour times its
 * texture's mean.
 *
 * The page has no change feed: it reads the records again when the window
 * gets the focus back (a material edited in the editor meanwhile) and on
 * the hook's `readMaterials`; a change rewrites the table only (and gives
 * the pool the sets named).
 */
import { isVoxelMaterial } from '@thirdlight/project-model/voxel-materials';
import type { MaterialDef, VoxelTextureMap } from '@thirdlight/project-model';
import { resolveMaterialInstancesLike, setKtx2DecoderBase, voxelLooksKey, voxelQualityLevelAt, voxelRecordLooks, voxelTexelDensityAt, MAP_FILE_UNLISTED, VOXEL_POOL_MAX_LAYERS, wholeFileSource, WorldLooks, type LevelCopyRenderer, type MaterialDefLike, type ResidencyUse, type VoxelMapFile, type VoxelLookRecord, type VoxelMaterialLook, type VoxelSurface, type FarLooks } from '@thirdlight/three-adapter';

/** The voxel id the brush adds when the project has no voxel material. */
const STAND_IN_MATERIAL = 2;

/** A picker entry: a voxel material's id, name and use. */
export interface PickerMaterial {
  readonly id: number;
  readonly materialId: string;
  readonly name: string;
  readonly use: string;
}

/** The voxel materials of a record list (instances resolved), by voxel id. */
export function voxelPickerMaterials(materials: readonly MaterialDef[]): PickerMaterial[] {
  const resolved = resolveMaterialInstancesLike(materials as unknown as MaterialDefLike[]) as unknown as MaterialDef[];
  return resolved
    .filter((m) => isVoxelMaterial(m))
    .map((m) => ({ id: m.voxel!.id, materialId: m.materialId, name: m.name, use: m.voxel!.use! }))
    .sort((a, b) => a.id - b.id);
}

/** A texture's map file: the backend's per-material map route (the route the editor's views use, what a build ships). */
export type PageMapFile = (map: VoxelTextureMap, texture: string) => Promise<VoxelMapFile>;

/** The backend's map files; KTX2 transcodes with three's Basis files next to the page. */
export function backendMapFiles(api: string, headers: Readonly<Record<string, string>>): PageMapFile {
  setKtx2DecoderBase('./decoders/');
  return async (map, texture) => {
    const res = await fetch(`${api}/content/textures/voxel-map`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ texture, map }) });
    // Refused by the backend (not a texture of the project, not a voxel map: named by its set check): drawn flat,
    // never asked again; any other failure: asked again after a back-off.
    if (res.status >= 400 && res.status < 500) return MAP_FILE_UNLISTED;
    if (!res.ok) return null;
    return wholeFileSource(new Uint8Array(await res.arrayBuffer()));
  };
}

/** What the page's pool reads of its view: the renderer, and the camera's target and the drawn surfaces (null: none yet). */
export interface PagePoolView {
  renderer(): LevelCopyRenderer | null;
  uses(): { readonly eye: readonly number[]; readonly uses: readonly ResidencyUse[] } | null;
  /** The device's array layers. */
  maxLayers(): number;
}

/** The page's pool view over its renderer, the camera's target (world metres) and its chunk view's drawn surfaces. */
export function pagePoolView(renderer: unknown, eye: () => readonly number[], uses: () => Iterable<ResidencyUse>): PagePoolView {
  return {
    renderer: () => renderer as LevelCopyRenderer,
    maxLayers: () => (renderer as { backend?: { device?: { limits?: { maxTextureArrayLayers?: number } } } }).backend?.device?.limits?.maxTextureArrayLayers ?? VOXEL_POOL_MAX_LAYERS,
    uses: () => ({ eye: eye(), uses: [...uses()] }),
  };
}

export class PageMaterials {
  private records: readonly MaterialDef[] = [];
  /** {@link look} made once for the records now (the far bricks read it a material at a time). */
  private lookNow: ((material: number) => VoxelMaterialLook) | null = null;
  private key = '';
  private surface: VoxelSurface | null = null;
  private list: PickerMaterial[] = [];
  private picked: number | null = null;
  readonly select = document.createElement('select');
  private quality: string;
  /** The pool's looks (null: the page draws no texture sets: `?patterns=1`). */
  readonly looks: WorldLooks | null;
  /** The view the pool reads (none until the page's chunk view is made: nothing streams before). */
  view: PagePoolView | null = null;

  constructor(
    private readonly read: () => Promise<readonly MaterialDef[]>,
    private readonly base: (material: number) => VoxelMaterialLook,
    /** A texture's map file (null: no texture sets: the page draws flat colours). */
    mapFile: PageMapFile | null,
    quality: string,
  ) {
    this.quality = voxelTexelDensityAt(quality).level;
    this.looks =
      mapFile === null
        ? null
        : new WorldLooks({
            opts: { mapFile, residency: { level: () => voxelQualityLevelAt(this.quality) } },
            surfaces: () => (this.surface === null ? [] : [this.surface]),
            renderer: () => this.view?.renderer() ?? null,
            maxLayers: () => this.view?.maxLayers() ?? VOXEL_POOL_MAX_LAYERS,
            uses: () => this.view?.uses() ?? null,
            // The page has no light volume to bounce the means.
            meansGiven: () => undefined,
            applied: () => undefined,
          });
    this.select.setAttribute('aria-label', 'voxel material');
    this.select.style.cssText = 'position:fixed;left:8px;bottom:8px;font:12px system-ui,sans-serif;max-width:40vw';
    this.select.addEventListener('change', () => (this.picked = Number(this.select.value)));
    addEventListener('focus', () => void this.readAgain());
  }

  /** The first records (before the surface is made). */
  take(records: readonly MaterialDef[]): void {
    this.records = records;
    this.lookNow = null;
    this.key = voxelLooksKey(records);
    this.looks?.load(records as unknown as readonly VoxelLookRecord[]);
    this.fill();
  }

  /** The surface's looks: the records' over the page's base looks. */
  look(): (material: number) => VoxelMaterialLook {
    return voxelRecordLooks(this.records, this.base);
  }

  /** The far bricks' provisional colours' looks: the surface's as of now, and the pool's texture means read so far. */
  farLooks(): FarLooks {
    return { look: (m) => (this.lookNow ??= this.look())(m), means: () => this.looks?.bounceMeans() ?? null };
  }

  attach(surface: VoxelSurface): void {
    this.surface = surface;
  }

  /** One frame of the pool (its residency from the drawn surfaces, its levels written). */
  frame(now: number): void {
    this.looks?.frame(now);
  }

  /** What the page's diagnostics report of its textures: the quality level, its density, the pool's counts and flag. */
  get textures(): { quality: string; texelDensity: number; pool: ReturnType<WorldLooks['stats']>; ready: boolean } {
    return { quality: this.quality, texelDensity: voxelTexelDensityAt(this.quality).texelDensity, pool: this.looks?.stats() ?? null, ready: this.looks?.ready() ?? true };
  }

  /** The hook's material and texture calls. */
  hooks(): Record<string, unknown> {
    return {
      pickMaterial: (id: number) => this.pick(id),
      readMaterials: () => this.readAgain(),
      /** The engine quality level the pool is sized by (made again at a new density or memory). */
      setQuality: (id: string) => {
        this.quality = voxelTexelDensityAt(id).level;
        return { level: this.quality, texelDensity: voxelTexelDensityAt(this.quality).texelDensity };
      },
    };
  }

  /** The records read again: the picker follows; the table is rewritten only when a look may have changed. */
  async readAgain(): Promise<boolean> {
    const records = await this.read().catch(() => null);
    if (records === null) return false;
    this.records = records;
    this.fill();
    this.looks?.load(records as unknown as readonly VoxelLookRecord[]);
    const key = voxelLooksKey(records);
    if (key === this.key) return false;
    this.key = key;
    this.lookNow = null;
    this.surface?.setLooks(this.look());
    return true;
  }

  /** The voxel id shift-click adds. */
  get material(): number {
    return this.picked ?? STAND_IN_MATERIAL;
  }

  /** Picks a voxel material by id (false: not one the picker lists). */
  pick(id: number): boolean {
    if (!this.list.some((m) => m.id === id)) return false;
    this.picked = id;
    this.select.value = String(id);
    return true;
  }

  get entries(): readonly PickerMaterial[] {
    return this.list;
  }

  private fill(): void {
    this.list = voxelPickerMaterials(this.records);
    if (this.picked !== null && !this.list.some((m) => m.id === this.picked)) this.picked = null;
    this.picked ??= this.list[0]?.id ?? null;
    this.select.replaceChildren(
      ...(this.list.length === 0
        ? [new Option(`no voxel materials (adds stand-in ${STAND_IN_MATERIAL})`, String(STAND_IN_MATERIAL))]
        : this.list.map((m) => new Option(`${m.name} · ${m.id} · ${m.use}`, String(m.id)))),
    );
    this.select.disabled = this.list.length === 0;
    if (this.picked !== null) this.select.value = String(this.picked);
  }
}
