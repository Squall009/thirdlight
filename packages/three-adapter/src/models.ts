/**
 * Scene realization of `model` entities (the delivered rendering,
 * delivery.md; presentation.md).
 *
 * The `models` block is the adapter's injected attach surface: the
 * wrapper-read-and-digest-verified bytes (via `resolveBytes`), the resolved
 * model-asset rows and the committed per-`modelAnimation`-entity mappings.
 * This module builds on the shared GLB realization path (`visual.ts`: the
 * `createVisualResourceStore` resource owner, the cancellable
 * `prepareVisualResource` loads, the `ModelInstance` handles, the ownership
 * ledger) and the `AnimationRoleController`:
 *
 *   - every `model` entity gets its prepared `ModelInstance` root attached
 *     as a CHILD of the entity's existing holder Object3D; the
 *     runtime's interpolated transform moves the holder (the adapter's
 *     transform sync), the model's internal node transforms are
 *     holder-relative;
 *   - per-instance material independence: each attached instance
 *     draws with CLONED material instances, released by the instance
 *     disposal path (the shared `PreparedVisualResource` is never touched).
 *     The placements of a realization share one clone per
 *     resource material (counted; marked shared, so a per-instance look —
 *     a look override — copies it first), so equal pieces can
 *     be drawn instanced;
 *   - one `AnimationRoleController` per `modelAnimation` entity with a
 *     prepared instance — independent mixers/actions, no shared
 *     clock; the view provider returns the committed `playerMotion` for
 *     the player's own animated model and the constant neutral motion for
 *     every non-player animated entity (delivery.md /
 *     presentation.md rule 7);
 *   - one host-driven update per rendered frame: the adapter
 *     `renderFrame` advances every live controller once with the real
 *     frame delta clamped to `[0, 0.25]` (no fast-forward, no second
 *     loop);
 *   - refcounted resources: a parsed file is held in the resource manager
 *     by the entities that show it (and the scenes being prepared), freed
 *     when the last holder went and the step's scene changes settled; the
 *     LAST live `ModelInstance` of a freed file releases the shared
 *     `LoadedGlb` exactly once;
 *   - stale-load cancellation: disposal cancels every in-flight
 *     prepare; a late completion after cancellation is discarded and
 *     released (never applied, never counted as a success).
 *
 * The module never fetches, never holds a token/URL, never re-validates
 * the (runtime-validated) scene, and never throws across the module edge
 * (result objects only). Its two closed-set codes are
 * `models_config_invalid` (fail-fast block validation) and
 * `models_asset_unresolved` (a `model` entity whose `assetId` resolves to
 * no `assets` row — the defensive residual: a plain group + one bounded
 * diagnostic, the run proceeds).
 */
import * as THREE from 'three';
import { assetVersionKey, createResourceManager, type LoadedResource, type ResourceManager } from '@thirdlight/runtime';
import { residentBytes } from '@thirdlight/shared';
import { instanceDensityOf, type InstanceBounds, type InstanceDensity, type ModelLodSettings, type ModelOccluderMode, isDigest } from '@thirdlight/project-model';
import {
  adapterError,
  type AdapterError,
} from './errors';
import {
  trackRoleController,
  untrackRoleController,
  type AssetVersionDescriptor,
  type CreateInstanceOptions,
  type GlbLoaderPort,
  type ModelInstance,
  type PreparedVisualResource,
  type VisualResourceHandle,
  type VisualResourceStore,
  createVisualResourceStore,
  isVersionNumber,
} from './visual';
import { buildGpuCopySet, setImpostorLevels, type CopyBandEnd, type GpuCopySetHandle, type GpuCopySetOptions } from './copies-gpu';
import type { SetCasterCounts } from './set-static-cast';
import type { StaticShadowRevision } from './shadow-casters';
import { ModelShares } from './copy-share';
import type { WarmDraw } from './program-warmer';
import type { SetImpostors } from './scatter-host';
import { INSTANCE_CHUNK_METERS, type BuiltInstanceSet, type InstanceSetPaint, type InstanceSetStats } from './instancing';
import { SetBuffers } from './set-buffers';
import { applyModelPaint, instancePaintDigests, instanceSetPaint, modelPaintDigests } from './vertex-paint-models';
import { relayout, type MeshPaintPreview } from './vertex-paint-preview';
import { ModelFailures } from './model-failures';
import { PaintPreviews, type SetPaint } from './model-paint-previews';
import { InstanceSetResidency, type InstanceResidencyCounters } from './instance-set-residency';
import { InstanceSetAttachQueue } from './instance-set-attach-queue';
import type { InstancePaint, PartSlot, VertexPaintMesh } from '@thirdlight/project-model';
import { createCharacterParts, type CharacterPartsCounters } from './character-parts';
import { rigSkeletonOf } from './model-parts';
import { PooledCharacters, type PooledCharacterCounts } from './pooled-characters';
import type { SkinPalettes } from './skin-palettes';
import type { LodTuning } from './lod-switch';
import type { MaterialLibrary, MaterialOverridesLike } from './material-library';
import { releaseEmissiveLooks, SHARED_MATERIAL_KEY } from './node-materials';
import { textureHolds } from './texture-holds';
import type { EyeList } from './view-eyes';
import {
  createAnimationRoleController,
  type AnimationRoleController,
  type AnimationRoleView,
  type AnimationRolesInput,
} from './animation';

/** The committed role mapping of one `modelAnimation` entity
 * (presentation.md — the adapter-local structural copy of
 * `ModelAnimationRoles`: exactly the `idle`/`run`/`airborne` bindings the
 * controller's stage 3 / stage 5–6 re-check validates). */
export type ModelAnimationRoles = AnimationRolesInput;

/** One resolved model-asset row of the `models` block (delivery.md
 * The manifest `assets` row facts, additive; the wrapper has
 * already read the bytes and re-hashed them against `sourceDigest`). */
export interface SceneAdapterModelAsset {
  readonly assetId: string;
  readonly version: number;
  /** 64 lowercase hex (the manifest row's digest). */
  readonly sourceDigest: string;
  /** COLOR_0 multiplies the albedo (`tint`) or is trim data moved off it (`trim`); absent = shader data. */
  readonly vertexColors?: 'tint' | 'trim';
  /** The asset's default material mapping. */
  readonly materials?: Readonly<Record<string, string>>;
  /** An animation-only file whose clips play on this model asset's rig. */
  readonly clipsFor?: string;
  /** A part worn on this model asset's rig (bound to its bones by name). */
  readonly partFor?: string;
  /** The file's images extracted into texture assets (image index → texture assetId). */
  readonly textures?: Readonly<Record<string, string>>;
  /** The model's LOD group settings (switch points, cull size; absent: the defaults). */
  readonly lod?: ModelLodSettings;
  /** What of it counts as an occluder (absent: auto; project-model `model-occluders.ts`). */
  readonly occluder?: ModelOccluderMode;
  /** The row names a distance-field file (bricks and surfels: placed static, the lighting knows its shape). */
  readonly bricks?: boolean;
  /**
   * The model's row names stamp materials (`voxelStamp`): its static objects in a voxel world are that world's prop
   * cells too, and their model is drawn only to the world's detail reach (stamped-draw-cut.ts).
   */
  readonly stamped?: boolean;
  /** The box of the model's vertices in its own space as its import recorded it (absent: imported before boxes were). */
  readonly bounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
}

/** One committed `modelAnimation` entity mapping. */
export interface SceneAdapterModelAnimation {
  /** An entity carrying `components.modelAnimation`. */
  readonly entityId: string;
  readonly roles: ModelAnimationRoles;
  /** The (assetId, version) the mapping is owned by. */
  readonly version: number;
}

/** The adapter's injected model surface (delivery.md;
 * `SceneAdapterOptions.models`). */
export interface SceneAdapterModels {
  /** The resolved model assets for this snapshot (manifest `assets` rows,
   *  kind "model", ascending assetId then version — the manifest order). */
  readonly assets: readonly SceneAdapterModelAsset[];
  /** One entry per `modelAnimation` entity (manifest `media.animation`,
   *  ascending entityId). Empty ⇒ no selectors. */
  readonly animation: readonly SceneAdapterModelAnimation[];
  /** Resolves one (assetId, version) to the wrapper-verified bytes.
   *  Must resolve only manifest-declared rows; anything else rejects.
   *  Synchronous in effect after the wrapper's read phase (no second
   *  fetch); the Promise shape matches AssetByteSource. */
  readonly resolveBytes: (assetId: string, version: number) => Promise<ArrayBuffer>;
  /**
   * Resolves an instance-set buffer (SHA-256 digest) to the
   * wrapper-verified bytes (`count × 40`). Absent: instance sets stay empty.
   */
  readonly resolveBuffer?: (digest: string) => Promise<ArrayBuffer>;
  /** Resolves a model row's distance-field file (bricks and surfels; the row says `bricks`). Absent: none is read. */
  readonly resolveBricks?: (assetId: string, version: number) => Promise<Uint8Array>;
  /** The idle/run/airborne blend time (the project's `animation_crossfade_s`; absent: 0.2 s). */
  readonly crossfadeSeconds?: number;
  /** The project's instance-set chunk size (m, `instance_chunk_m`; absent: INSTANCE_CHUNK_METERS). */
  readonly instanceChunkSize?: number;
  /**
   * A model row `assets` does not hold, from rows the page has read since
   * (a build whose catalog is read as scenes load): undefined when not read.
   */
  readonly rowOf?: (assetId: string) => SceneAdapterModelAsset | undefined;
  /** The same, reading what it takes to find the row (undefined: not a model of this build). */
  readonly findRow?: (assetId: string) => Promise<SceneAdapterModelAsset | undefined>;
  /**
   * Rows can change while the scene is drawn (an editing host: a reimport
   * publishes a new version): `rowOf` is asked first every time, so an entity
   * realized again after a reimport shows the new version.
   */
  readonly liveRows?: boolean;
  /** An instance set was built with this many chunks (the editor's Inspector shows it). */
  readonly onInstanceSetBuilt?: (entityId: string, chunks: number) => void;
  /**
   * A texture asset's decoded texture (streamed when it streams), for the
   * images a model's file had extracted. Absent: those draw their stand-ins.
   */
  readonly loadTexture?: (assetId: string) => Promise<THREE.Texture | null>;
}

/** The bounded `models` diagnostics block (delivery.md —
 * counters only: no paths, tokens, asset IDs or byte lengths). */
export interface SceneAdapterModelsDiagnostics {
  /** Prepared resources (ready + pending + failed). */
  readonly assets: number;
  /** Live `ModelInstance`s (attached, not disposed). */
  readonly instances: number;
  /** In-flight prepares. */
  readonly pending: number;
  /** Live role controllers. */
  readonly animations: number;
  /** Hard-failed prepares (delivery.md). */
  readonly failed: number;
}

/** The settle result (delivery.md: the wrapper posts
 * `tl.ready`/`tl.error` when the prepares have settled). */
export type ModelsSettledResult =
  | {
      readonly ok: true;
      readonly assets: number;
      readonly instances: number;
      readonly animations: number;
      /** `model` entities whose `assetId` resolved to no `assets` row
       * (each carried one bounded `models_asset_unresolved` diagnostic;
       * the run proceeds). */
      readonly unresolved: number;
    }
  | {
      readonly ok: false;
      /** The first hard-failure code (the closed adapter set; the wrapper
       * maps it to the `"assets"` phase + `tl.error`). */
      readonly code: string;
      readonly message: string;
    };

/** One attached model instance and everything the adapter added around it
 * (the cloned materials + the role controller). */
interface AttachedModel {
  readonly entityId: string;
  readonly instance: ModelInstance;
  /** The cloned per-instance materials (released by `disposeAttached`). */
  readonly clonedMaterials: THREE.Material[];
  /** The live role controller, or `null` (absent `modelAnimation`, or the
   *  stage 5–6 re-check failed — the model renders statically). */
  controller: AnimationRoleController | null;
  /** `true` once the stage 5–6 re-check failed (one bounded diagnostic;
   *  the code is recorded in `diagnosticCode`). */
  roleUnresolved: boolean;
  diagnosticCode: string | null;
  disposed: boolean;
  /** Restores the file's materials. */
  undoMaterials?: (() => void) | null;
  /** Puts the model's own geometries back on its painted meshes and frees the paint (null: none painted). */
  undoPaint: (() => void) | null;
}

/** The context the adapter hands the realization (all owned by the
 * adapter; the module stores no global state). */
export interface ModelsRealizationContext {
  /** The snapshot's scene `schemaVersion` (the adapter reads it from the
   * runtime-validated snapshot — the fail-fast check). */
  readonly schemaVersion: number;
  /** The models block (already structurally present). */
  readonly models: SceneAdapterModels;
  /** The injected loader port (the wrapper-built `createGltfLoaderPort`
   * from the `./gltf-loader` subpath — the root stays loader-free).
   *  Absent ⇒ the fail-fast `models_config_invalid`. */
  readonly loader: GlbLoaderPort | undefined;
  /** The snapshot's `model` entities: `entityId` → `assetId`
   * (`components.model.asset.assetId`). */
  readonly modelEntities: ReadonlyMap<string, string>;
  /** The snapshot's `modelAnimation` entities: `entityId` →
   * `{ assetId, version }` (`components.modelAnimation`). */
  readonly modelAnimationEntities: ReadonlyMap<string, { readonly assetId: string; readonly version: number }>;
  /** The snapshot's instance-set entities (`components.instances`). */
  readonly instanceEntities?: ReadonlyMap<string, InstanceSetRef>;
  /** The vertex paint of `model` entities (`components.vertexPaint.meshes`). */
  readonly modelPaint?: ReadonlyMap<string, readonly VertexPaintMesh[]>;
  /** False: models and instance copies are drawn without their vertex paint (`?paint=off`, a diagnostic comparison). */
  readonly vertexPaint?: boolean;
  /** `model` entities that show one piece of their file: `entityId` → piece name. */
  readonly modelPieces?: ReadonlyMap<string, string>;
  /** `model` entities with LOD switch points of their own (their component's `lod`, over the model's). */
  readonly modelLods?: ReadonlyMap<string, ModelLodSettings>;
  /** The slots of objects wearing parts (`components.parts.slots`). */
  readonly modelParts?: ReadonlyMap<string, Readonly<Record<string, PartSlot>>>;
  /** Project materials, and an entity's own material mapping. */
  readonly materialLibrary?: MaterialLibrary | null;
  readonly entityMaterials?: (entityId: string) => Readonly<Record<string, string>> | null;
  /** An entity's values for its graph materials' public parameters (`materialParams`). */
  readonly entityMaterialParams?: (entityId: string) => MaterialOverridesLike | null;
  /** More entities may arrive later (a scene catalog). */
  readonly allowAbsent?: boolean;
  /** Where the parsed files are held (the page's resource manager); absent: a manager of the realization's own. */
  readonly resources?: ResourceManager;
  /** A model instance (or an instance set) is attached to its entity (lightmaps and shadow flags go on here). */
  readonly onAttached?: (entityId: string, root: THREE.Object3D) => void;
  /** A placed model is taken away (its instance is let go next). */
  readonly onDetached?: (entityId: string) => void;
  /** The palette pool models with bones are drawn instanced from (absent: their skinned meshes draw alone). */
  readonly skinPalettes?: SkinPalettes | null;
  /** The batch a mesh is drawn through now (null: alone; absent: no batching), and whether one is in the scene now (absent: each is). */
  readonly drawOf?: (mesh: THREE.Mesh) => THREE.Object3D | null;
  readonly draws?: (mesh: THREE.Mesh) => boolean;
  /** An attached model's meshes now draw other paint (stored or a brush's preview): batches and merged cells group them again. */
  readonly onRepainted?: (entityId: string, root: THREE.Object3D) => void;
  /** The entity holders (the adapter's `objects` map entries); `null` when
   * the entity has no holder (defensive: the entity is skipped). */
  readonly holderFor: (entityId: string) => THREE.Object3D | null;
  /** The committed view accessor for one entity (the adapter builds it
   * from `runtime.getGameView()`: the player's own animated model gets the
   * committed `playerMotion`, every non-player animated entity gets the
   * constant neutral motion — delivery.md). `null` when the
   * runtime has no committed view (pre-commit: the controller idles). */
  readonly viewFor: (entityId: string) => AnimationRoleView | null;
  /** The project's LOD bias and hysteresis, read by every instance set's per-copy picks (absent: the defaults). */
  readonly lodTuning?: LodTuning;
  /** Copies of an instance set written in place moved (world spheres x, y, z, r: where they were and are). */
  readonly copiesMoved?: (spheres: readonly number[]) => void;
  /** Where an instance set's copies end by their size now (its scene's voxel world's draw distances; null: no end). */
  readonly instanceEnd?: (entityId: string) => CopyBandEnd | null;
  /** What an instance set's end depends on: a number that changes whenever `instanceEnd` may answer otherwise (absent: asked every cull). */
  readonly instanceEndStamp?: (entityId: string) => number;
  /** Monotonic version covering all instance-set draw ends (absent: recomputed every focus). */
  readonly instanceEndVersion?: () => number;
  /** True when the host reports entity holder moves via {@link ModelsRealization.notifyMoved}. */
  readonly tracksMoves?: boolean;
  /** Whether an entity or one above it is moved by a component of its own (absent: none is). */
  readonly movesByItself?: (entityId: string) => boolean;
  /** The scene's static shadow casters' revision: instance sets cast into the cached static map unless they move (absent or null: as their marks say). */
  readonly staticShadows?: StaticShadowRevision | null;
  /** The page's impostors, for sets with `impostorSize` (absent: those sets keep their meshes). */
  readonly impostors?: SetImpostors;
  /**
   * The page's time between frames (build-pacer.ts): `turn` when a load's next step may run, `between` a step done
   * there (false: no frames are drawn, do it now). Absent: a model that arrives is put together and attached at once.
   */
  readonly arrivals?: { turn(): Promise<void>; between(run: () => void): boolean };
  /** Defer post-startup instance-set attachments to `drainPendingSets` so bulk arrivals spread across frames. */
  readonly budgetedSetAttach?: boolean;
  /**
   * A model's shared draws enter (true) or leave (false) the scene: instance sets of one model with nothing of their
   * own draw through them (`copy-share.ts`; absent: every set draws its own).
   */
  readonly placeShared?: (root: THREE.Object3D, shown: boolean) => void;
  /** What a model's shared draws show changed (a set came, went or moved). */
  readonly sharedChanged?: (root: THREE.Object3D) => void;
  /** A set's own mesh leaves three's walks while its model's shared draws draw for it (true), or comes back. */
  readonly parkShared?: (mesh: THREE.Object3D, on: boolean) => void;
  /** Build a model's shared draws' programs ahead of their first draw. */
  readonly warmShared?: (d: WarmDraw) => void;
}

/** The live realization state (owned and disposed by the adapter). */
export interface ModelsRealization {
  /** Advance every live role controller by `deltaSeconds` (already
   * clamped to `[0, 0.25]` by the caller). Returns `true` on success. */
  update(deltaSeconds: number): boolean;
  /** The counters block (the `diagnostics` `models` field). */
  counters(): SceneAdapterModelsDiagnostics;
  /** Resolves when every prepare has settled (all ready, or the first hard
   *  failure, or the adapter disposed). Never rejects. */
  settled(): Promise<ModelsSettledResult>;
  /**
   * Realize the model / instance-set entities of a loaded
   * scene (their holders exist). Assets load on first use.
   */
  addEntities(entities: {
    readonly models: ReadonlyMap<string, string>;
    readonly pieces?: ReadonlyMap<string, string>;
    readonly lods?: ReadonlyMap<string, ModelLodSettings>;
    readonly parts?: ReadonlyMap<string, Readonly<Record<string, PartSlot>>>;
    readonly animations: ReadonlyMap<string, { readonly assetId: string; readonly version: number }>;
    readonly instances: ReadonlyMap<string, InstanceSetRef>;
    readonly paints?: ReadonlyMap<string, readonly VertexPaintMesh[]>;
  }): void;
  /**
   * Release the models of unloaded entities; an asset no
   * entity uses any more is disposed (its GPU data freed).
   */
  removeEntities(entityIds: ReadonlySet<string>): void;
  /**
   * Prepare model assets and instance-set buffers ahead of the
   * entities that will use them (a scene about to load): they are read,
   * parsed and kept until `release` (entities attached meanwhile keep them
   * on). `ready` resolves once each has loaded or failed; never rejects.
   */
  hold?(assetIds: Iterable<string>, bufferDigests: Iterable<string>): { readonly ready: Promise<void>; release(): void };
  /**
   * The parts an object wears from now on (null: none): a part that is not
   * loaded yet is loaded, the one worn before stays until it is ready.
   */
  setParts(entityId: string, slots: Readonly<Record<string, PartSlot>> | null): void;
  /** The worn parts' counters. */
  partsCounters(): CharacterPartsCounters;
  /** How many part files failed so far. */
  partFailures(): number;
  /** The models with bones on the palette pool (null: none are). */
  characterCounts(): PooledCharacterCounts | null;
  /** The palette pool's frame (after the batches were grouped): the batched characters' palettes written, but those in `skip` (not posed). */
  paletteFrame(skip?: Pick<ReadonlySet<string>, 'has'>): void;
  /** The entity's attached model instance (its asset id and root), or null. */
  instanceOf(entityId: string): { assetId: string; instance: ModelInstance } | null;
  /**
   * An entity's vertex paint changed and nothing else (its model's meshes,
   * its instance set's `paint`): it keeps what it draws until the new paint
   * is read, then only the paint is swapped (vertex-paint-update.ts).
   */
  updatePaint(entityId: string, paint: { readonly meshes?: readonly VertexPaintMesh[] | undefined; readonly instances?: InstanceSetRef | undefined }): void;
  /** A brush stroke's preview on an attached model, or on one copy of an instance set (null: nothing drawn to paint). */
  paintPreview(entityId: string, copy?: number): MeshPaintPreview | null;
  /**
   * Put an attached model's (or instance set's) materials on again from its
   * mapping now (a material swap); returns its root, or null when nothing is
   * attached for it.
   */
  reapplyMaterials(entityId: string): THREE.Object3D | null;
  /**
   * A model instance a block look is built from (one per asset and
   * piece, kept while the realization exists) — null while the asset loads
   * (`onReady` runs once when it is ready) or when it is not a model row.
   */
  blockInstance?(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null;
  /**
   * The clips of `clipAssetId` for a model of `rigAssetId`: its own, or
   * another file's (an animation-only one, or another model with bones of
   * the same names), which is loaded on first ask. Null until it is ready,
   * or when there is no such model asset.
   */
  clipsOf(clipAssetId: string, rigAssetId: string, entityId?: string): readonly THREE.AnimationClip[] | null;
  /** An entity's built instance set (its chunks map a picked instance back to a copy), or null. */
  instanceSet(entityId: string): BuiltInstanceSet | null;
  /** Every built instance set's copies by what they draw now, summed (diagnostics). */
  instanceStats(): InstanceSetStats;
  /** A decoded instance buffer (the copies' transforms), when loaded. */
  instanceBuffer(digest: string): Float32Array | undefined;
  /** Where the eyes are this frame (world metres) at `now` (ms): the sets loaded by tile near one are held, those far from all let go. */
  focusSets?(eyes: EyeList, now: number): void;
  /** Attach queued post-startup instance sets within `budgetMs` (returns attached count). */
  drainPendingSets?(budgetMs: number, now?: () => number): number;
  /** Number of ready instance sets waiting to attach. */
  pendingSetCount?(): number;
  /** Notify residency that an entity's holder moved. */
  notifyMoved?(entityId: string): void;
  /** Whether an entity's instance set is loaded by tile. */
  isTiledSet?(entityId: string): boolean;
  /** The sets loaded by tile held now. */
  heldSetIds?(): ReadonlySet<string>;
  /** The instance sets by how they load. */
  setCounters?(): InstanceSetCounters;
  /** Bytes the instance sets hold now: the buffers read and the built sets' copy rows. */
  setBytes?(): number;
  /** The model files that failed to load or build, with why (by asset id). */
  failures(): ReadonlyMap<string, { readonly code: string; readonly message: string }>;
  /** Dispose: cancel in-flight prepares, dispose the attached instances
   * (cloned materials + controllers + instances) and the store.
   *  Idempotent. */
  dispose(): void;
}

/** The attached sets' casting draws by where they cast. */
function casterCountsOf(sets: Iterable<AttachedInstanceSet>): SetCasterCounts {
  const out: SetCasterCounts = { static: 0, moved: 0, ownShadow: 0, unplaced: 0 };
  for (const set of sets) set.built.casterCounts(out);
  return out;
}

/** The instance sets by how they load, and the model files the tiled sets held now draw. */
export type InstanceSetCounters = InstanceResidencyCounters & {
  readonly models: number;
  /** The held sets' casting draws: into the cached static shadow map, or the dynamic one and why. */
  readonly casters: SetCasterCounts;
};

/** One instance-set entity (`components.instances`). */
export interface InstanceSetRef {
  readonly assetId: string;
  /** One piece of the model file (absent: the whole file). */
  readonly piece?: string;
  /** SHA-256 of the transform buffer. */
  readonly buffer: string;
  readonly count: number;
  /** The set's own chunk size (m); absent: the project's (`SceneAdapterModels.instanceChunkSize`). */
  readonly chunkSize?: number;
  /** The set's density falloff (its component's, the defaults filled in). */
  readonly density?: InstanceDensity;
  /** Each copy picks its own level (absent: its chunk's level). */
  readonly lodPerCopy?: boolean;
  /** Its painted copies (`components.instances.paint`). */
  readonly paint?: InstancePaint;
  /** Its copies' box and largest scale (`components.instances.bounds`; absent: it loads whole). */
  readonly bounds?: InstanceBounds;
  /** The screen size below which a copy draws its model's impostor (`components.instances.impostorSize`; absent: none). */
  readonly impostorSize?: number;
}



/** The models' shared draws the sets with nothing of their own draw through (null: each set draws its own). */
function modelSharesOf(ctx: ModelsRealizationContext): ModelShares | null {
  if (ctx.placeShared === undefined) return null;
  const changed = ctx.sharedChanged;
  const warm = ctx.warmShared;
  const park = ctx.parkShared;
  return new ModelShares({ place: ctx.placeShared, ...(changed !== undefined ? { changed } : {}), ...(warm !== undefined ? { warm } : {}), ...(park !== undefined ? { park } : {}), tuningRevision: () => ctx.lodTuning?.revision ?? 0, staticShadows: ctx.staticShadows ?? null });
}

/** A set just attached (its entity's flags on its meshes) with nothing of its own draws through its model's shared draws. */
function joinModelShare(shares: ModelShares, built: GpuCopySetHandle, ref: InstanceSetRef): void {
  const key = built.shareKey();
  if (key !== null) built.joinShare(shares.join(`${ref.assetId}|${ref.piece ?? ''}|${key}`, built.member));
}

/** How an instance set's copies are built: its chunks, density, levels (with its impostor quad, null: none yet), end and paint. */
function instanceSetBuildOptions(ctx: ModelsRealizationContext, entityId: string, ref: InstanceSetRef, quad: THREE.Mesh | null, painted: SetPaint | null): GpuCopySetOptions {
  return {
    ...setImpostorLevels(quad, ref.impostorSize, ctx.instanceEnd?.(entityId) ?? null),
    chunkSize: ref.chunkSize ?? ctx.models.instanceChunkSize ?? INSTANCE_CHUNK_METERS,
    density: ref.density ?? instanceDensityOf(undefined), lodPerCopy: ref.lodPerCopy === true,
    ...(ctx.lodTuning !== undefined ? { tuning: ctx.lodTuning } : {}),
    ...(ctx.copiesMoved !== undefined ? { moved: ctx.copiesMoved } : {}), ...(ctx.instanceEnd !== undefined ? { endOf: () => ctx.instanceEnd!(entityId) } : {}),
    ...(ctx.instanceEndStamp !== undefined ? { endStamp: () => ctx.instanceEndStamp!(entityId) } : {}),
    ...(painted !== null ? { paint: painted.paint } : {}),
    staticShadows: ctx.staticShadows ?? null,
    movesByItself: ctx.movesByItself?.(entityId) ?? false,
  };
}

/** The instance options for a model row: its piece, vertex-colour mode, occluder, and LOD switch points (`lod`: a placement's own, over the model's). */
function instanceOptionsOf(row: SceneAdapterModelAsset | undefined, piece: string | undefined, lod: ModelLodSettings | undefined): CreateInstanceOptions {
  const levels = lod ?? row?.lod;
  return { ...(piece !== undefined ? { piece } : {}), vertexColors: row?.vertexColors ?? 'data', ...(levels !== undefined ? { lod: levels } : {}), ...(row?.occluder !== undefined ? { occluder: row.occluder } : {}) };
}

// ---- block validation (fail-fast) ------------------

/** Validate the `models` block against the snapshot. `null` = valid. */
export function validateModelsBlock(ctx: {
  readonly schemaVersion: number;
  readonly models: SceneAdapterModels;
  readonly hasLoader: boolean;
  readonly modelEntities: ReadonlyMap<string, string>;
  readonly modelAnimationEntities: ReadonlyMap<string, { readonly assetId: string; readonly version: number }>;
  /** Entries may name entities of scenes that are not loaded yet (checked when they load). */
  readonly allowAbsent?: boolean;
}): AdapterError | null {
  if (ctx.schemaVersion !== 3 && ctx.schemaVersion !== 4) {
    return adapterError(
      'models_config_invalid',
      `the models block requires a schemaVersion 3 scene (found ${String(ctx.schemaVersion)}; a models block needs one)`,
    );
  }
  if (!ctx.hasLoader) {
    return adapterError(
      'models_config_invalid',
      'the models block requires an injected loader port (options.modelsLoader; the wrapper builds it from the ./gltf-loader subpath)',
    );
  }
  const m = ctx.models;
  if (typeof m !== 'object' || m === null) {
    return adapterError('models_config_invalid', 'the models block is missing');
  }
  if (typeof m.resolveBytes !== 'function') {
    return adapterError('models_config_invalid', 'the models block carries no resolveBytes function');
  }
  if (!Array.isArray(m.assets)) {
    return adapterError('models_config_invalid', 'the models block carries no assets list');
  }
  if (!Array.isArray(m.animation)) {
    return adapterError('models_config_invalid', 'the models block carries no animation list');
  }
  const seen = new Map<string, SceneAdapterModelAsset>();
  for (const row of m.assets) {
    if (typeof row !== 'object' || row === null) {
      return adapterError('models_config_invalid', 'a models assets row is not an object');
    }
    if (typeof row.assetId !== 'string' || row.assetId.length === 0 || row.assetId.length > 128) {
      return adapterError('models_config_invalid', 'a models assets row carries no valid assetId');
    }
    if (!isVersionNumber(row.version)) {
      return adapterError('models_config_invalid', `models assets row ${row.assetId} carries no valid version`);
    }
    if (!isDigest(row.sourceDigest)) {
      return adapterError('models_config_invalid', `models assets row ${row.assetId} carries no valid sourceDigest`);
    }
    const previous = seen.get(row.assetId);
    if (previous !== undefined) {
      // The capture dedupes to one row per assetId (the first recorded
      // explicit version wins, CC-44-6); two DIFFERENT versions for one
      // assetId cannot come from a manifest and would break the
      // assetId-keyed store's supersession — fail closed (defensive
      // residual). An exact duplicate row is harmless.
      if (previous.version !== row.version || previous.sourceDigest !== row.sourceDigest) {
        return adapterError(
          'models_config_invalid',
          `the models assets list carries two different versions for assetId ${row.assetId} (a manifest-derived block carries one row per assetId)`,
        );
      }
      continue;
    }
    seen.set(row.assetId, row);
  }
  for (const entry of m.animation) {
    if (typeof entry !== 'object' || entry === null) {
      return adapterError('models_config_invalid', 'a models animation entry is not an object');
    }
    if (typeof entry.entityId !== 'string' || entry.entityId.length === 0) {
      return adapterError('models_config_invalid', 'a models animation entry carries no entityId');
    }
    const entity = ctx.modelAnimationEntities.get(entry.entityId);
    if (entity === undefined && ctx.allowAbsent === true) continue;
    if (entity === undefined) {
      return adapterError(
        'models_config_invalid',
        `the models animation entry names entity ${entry.entityId} without a modelAnimation component (defensive residual; the manifest is closure-validated)`,
      );
    }
    if (!Number.isInteger(entry.version) || entry.version !== entity.version) {
      return adapterError(
        'models_config_invalid',
        `the models animation entry for ${entry.entityId} names version ${String(entry.version)} but the entity's modelAnimation binding is version ${entity.version}`,
      );
    }
    if (seen.get(entity.assetId) === undefined) {
      return adapterError(
        'models_config_invalid',
        `the models animation entry for ${entry.entityId} references assetId ${entity.assetId} with no resolved assets row (defensive residual)`,
      );
    }
  }
  return null;
}

// ---- per-instance material cloning ---------------------------------

/**
 * Give one attached instance its own material instances: every mesh
 * material (single or array) is cloned so a per-instance material change
 * (a look override) never reaches the shared
 * `PreparedVisualResource` or another instance. The clones share the
 * resource's textures (released with the resource, once); the CLONES are
 * owned by the attached instance and released by its disposal path.
 */
function cloneInstanceMaterials(instance: ModelInstance, cloneOf: (m: THREE.Material) => THREE.Material): THREE.Material[] {
  const clones: THREE.Material[] = [];
  const walk = (node: THREE.Object3D): void => {
    const mesh = node as THREE.Mesh;
    if (mesh.isMesh === true) {
      const material = mesh.material;
      if (Array.isArray(material)) {
        mesh.material = material.map((m) => {
          const c = cloneOf(m);
          clones.push(c);
          return c;
        });
      } else if (material instanceof THREE.Material) {
        const c = cloneOf(material);
        clones.push(c);
        mesh.material = c;
      }
    }
    for (const child of node.children) walk(child);
  };
  walk(instance.glbRoot);
  return clones;
}

// ---- the realization -------------------------------------------------------

/** Names each realization's holders apart (several may share one resource manager). */
let realizationSerial = 0;

/** A model file that could not be prepared, with the adapter's code for it. */
class ModelFileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Every built instance set's copies by what they draw now, summed. */
function sumInstanceStats(sets: Iterable<AttachedInstanceSet>): InstanceSetStats {
  let copies = 0;
  let inView = 0;
  let culled = 0;
  let thinned = 0;
  const byLevel: number[] = [];
  for (const set of sets) {
    const st = set.built.stats();
    copies += st.copies;
    inView += st.inView;
    culled += st.culled;
    thinned += st.thinned;
    st.byLevel.forEach((v, l) => (byLevel[l] = (byLevel[l] ?? 0) + v));
  }
  return { copies, inView, byLevel, culled, thinned };
}

/** One clone per resource material, shared by the placements (counted): `cloneOf` takes one, `releaseClone` gives it back. */
function sharedMaterialClones(): { cloneOf(m: THREE.Material): THREE.Material; releaseClone(clone: THREE.Material): void } {
  const sharedClones = new Map<THREE.Material, { clone: THREE.Material; refs: number }>();
  const cloneSources = new Map<THREE.Material, THREE.Material>();
  return {
    cloneOf(m) {
      let rec = sharedClones.get(m);
      if (rec === undefined) {
        const clone = m.clone();
        clone.userData[SHARED_MATERIAL_KEY] = true;
        rec = { clone, refs: 0 };
        sharedClones.set(m, rec);
        cloneSources.set(clone, m);
      }
      rec.refs += 1;
      return rec.clone;
    },
    releaseClone(clone) {
      const source = cloneSources.get(clone);
      const rec = source === undefined ? undefined : sharedClones.get(source);
      if (rec === undefined || source === undefined) {
        clone.dispose();
        return;
      }
      rec.refs -= 1;
      if (rec.refs > 0) return;
      sharedClones.delete(source);
      cloneSources.delete(clone);
      clone.dispose();
    },
  };
}

/**
 * The committed mapping's stage 5–6 re-check (rule 7): a mismatching mapping
 * is the hard `animation_role_unresolved` — the model renders statically at
 * its committed transform, one bounded diagnostic, the run proceeds.
 */
function attachRoleController(
  rec: AttachedModel,
  entry: SceneAdapterModelAnimation | undefined,
  version: number,
  viewFor: () => AnimationRoleView | null,
  crossfadeSeconds: number | undefined,
  live: Set<AnimationRoleController>,
): void {
  if (entry === undefined || entry.version !== version) return;
  // Pre-commit (no committed view yet): the constant neutral motion — the accepted pure selector then yields `idle`.
  const controllerRes = createAnimationRoleController(rec.instance, () => viewFor() ?? { stepIndex: 0, playerMotion: { speed: 0, grounded: true } }, crossfadeSeconds);
  if (controllerRes.ok !== true) {
    rec.roleUnresolved = true;
    rec.diagnosticCode = controllerRes.error.code;
    return;
  }
  const setRes = controllerRes.controller.setRoles(entry.roles, entry.version);
  if (setRes.ok === true) {
    rec.controller = controllerRes.controller;
    live.add(controllerRes.controller);
    return;
  }
  // Mismatch: the model stays attached, static; the (action-less) controller is released.
  rec.roleUnresolved = true;
  rec.diagnosticCode = setRes.error.code;
  try {
    controllerRes.controller.dispose();
  } catch {
    /* best effort */
  }
}

/** Remembers clip assets already acquired per holder and version so repeated pose asks skip `holdAsset`. */
class ClipHoldCache {
  private readonly byHolder = new Map<string, Map<string, number>>();
  has(holder: string, assetId: string, version: number): boolean { return this.byHolder.get(holder)?.get(assetId) === version; }
  record(holder: string, assetId: string, version: number): void {
    let m = this.byHolder.get(holder);
    if (m === undefined) this.byHolder.set(holder, (m = new Map()));
    m.set(assetId, version);
  }
  releaseHolder(holder: string): void { this.byHolder.delete(holder); }
  clear(): void { this.byHolder.clear(); }
}

/** Asset row lookup tracking dynamically discovered rows via a monotonic version counter. */
function createModelRows(models: SceneAdapterModels, isDisposed: () => boolean) {
  const givenRows = new Map<string, SceneAdapterModelAsset>();
  for (const row of models.assets) givenRows.set(row.assetId, row);
  const finding = new Set<string>();
  const rows = {
    version: 0,
    get(assetId: string): SceneAdapterModelAsset | undefined {
      if (models.liveRows === true) {
        const live = models.rowOf?.(assetId);
        if (live !== undefined) return live;
      }
      const hit = givenRows.get(assetId);
      if (hit !== undefined) return hit;
      const found = models.rowOf?.(assetId);
      if (found !== undefined) givenRows.set(assetId, found);
      return found;
    },
    has(assetId: string): boolean {
      return rows.get(assetId) !== undefined;
    },
    find(assetId: string, then: () => void): void {
      const find = models.findRow;
      if (find === undefined || finding.has(assetId)) return;
      finding.add(assetId);
      const done = (found: SceneAdapterModelAsset | undefined): void => {
        finding.delete(assetId);
        if (found === undefined || isDisposed()) return;
        givenRows.set(assetId, found);
        rows.version += 1;
        then();
      };
      void find(assetId).then(done, () => done(undefined));
    },
  };
  return rows;
}

/** An entity's material mapping (the asset's default under its own). */
function mappingForRow(row: SceneAdapterModelAsset | undefined, own: Readonly<Record<string, string>> | null): Record<string, string> | null {
  const base = row?.materials;
  if (base === undefined && own === null) return null;
  return { ...(base ?? {}), ...(own ?? {}) };
}

/** Count attached, undisposed model instances. */
function countLiveInstances(attached: Iterable<AttachedModel>): number {
  let n = 0;
  for (const a of attached) if (!a.disposed) n += 1;
  return n;
}

/** Compute bytes held by active instance sets (unique buffers plus copy rows). */
function computeSetBytes(
  instanceEntities: ReadonlyMap<string, InstanceSetRef>,
  residency: InstanceSetResidency,
  buffers: ReadonlyMap<string, Float32Array>,
  attachedSets: ReadonlyMap<string, AttachedInstanceSet>,
  paintOn: boolean,
): number {
  const named = new Set<string>();
  for (const [id, r] of instanceEntities) {
    if (!residency.wants(id)) continue;
    named.add(r.buffer);
    if (paintOn) for (const d of instancePaintDigests(r.paint)) named.add(d);
  }
  let bytes = 0;
  for (const d of named) bytes += buffers.get(d)?.byteLength ?? 0;
  for (const set of attachedSets.values()) bytes += set.rowBytes;
  return bytes;
}

/** The realization's block validated (null: valid). */
function configErrorOf(ctx: ModelsRealizationContext): ReturnType<typeof validateModelsBlock> {
  return validateModelsBlock({
    schemaVersion: ctx.schemaVersion,
    models: ctx.models,
    hasLoader: ctx.loader !== undefined,
    modelEntities: ctx.modelEntities,
    modelAnimationEntities: ctx.modelAnimationEntities,
    ...(ctx.allowAbsent === true ? { allowAbsent: true } : {}),
  });
}

/**
 * Show a model that arrived in the page's time between frames, or at once where there is none. It is held while it
 * waits: let go of and asked for again meanwhile, it is still this one.
 */
function arriveInTurn(arrivals: ModelsRealizationContext['arrivals'], arrived: () => void, hold: () => void, release: () => void): void {
  if (arrivals === undefined) return arrived();
  hold();
  const now = (): void => (arrived(), release());
  if (!arrivals.between(now)) now();
}

/**
 * The entities of `all` a file that is there is attached to: every one that draws it, or `of`, the one that asked while
 * it was there already (null: none, a worn part's file or a block look's). The others were attached as they came, and
 * going through every entity of a level for each one spawned would hold its frame up.
 */
function waitingFor<T>(assetId: string, of: string | null | undefined, all: ReadonlyMap<string, T>, assetOf: (row: T) => string): string[] {
  if (of === null) return [];
  if (of !== undefined) return all.has(of) && assetOf(all.get(of)!) === assetId ? [of] : [];
  const out: string[] = [];
  all.forEach((row, id) => {
    if (assetOf(row) === assetId) out.push(id);
  });
  return out;
}

export function createModelsRealization(ctx: ModelsRealizationContext): {
  readonly ok: true;
  readonly realization: ModelsRealization;
} | { readonly ok: false; readonly error: AdapterError } {
  // Fail-fast block validation — before any bytes are read.
  const configError = configErrorOf(ctx);
  if (configError !== null) return { ok: false, error: configError };
  const loader = ctx.loader as GlbLoaderPort;

  const store: VisualResourceStore = createVisualResourceStore();
  const { cloneOf, releaseClone } = sharedMaterialClones();
  // The entity maps grow and shrink with scene loads.
  const modelEntities = new Map(ctx.modelEntities);
  const modelAnimationEntities = new Map(ctx.modelAnimationEntities);
  const instanceEntities = new Map(ctx.instanceEntities ?? []);
  const modelPieces = new Map(ctx.modelPieces ?? []);
  const modelLods = new Map(ctx.modelLods ?? []);
  const paintOn = ctx.vertexPaint !== false;
  const modelPaint = new Map(paintOn ? (ctx.modelPaint ?? []) : []);
  const setPaintOf = (ref: InstanceSetRef | undefined): InstancePaint | undefined => (paintOn ? ref?.paint : undefined);
  const paintDigestsOf = (entityId: string): string[] => [...modelPaintDigests(modelPaint.get(entityId)), ...instancePaintDigests(setPaintOf(residency.wants(entityId) ? instanceEntities.get(entityId) : undefined))];
  const paintBlob = (digest: string): Uint8Array | undefined => {
    const f = buffers.get(digest);
    return f === undefined ? undefined : new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  };
  const paintPending = (entityId: string): boolean => paintDigestsOf(entityId).some((d) => bufferLoads.has(d));
  const repaintWaiting = new Set<string>();
  const applyMaterials = (entityId: string, assetId: string, root: THREE.Object3D): (() => void) | null => {
    const mapping = mappingForRow(rowsByAsset.get(assetId), ctx.entityMaterials?.(entityId) ?? null);
    return ctx.materialLibrary !== undefined && ctx.materialLibrary !== null && mapping !== null ? ctx.materialLibrary.apply(root, mapping, ctx.entityMaterialParams?.(entityId) ?? null) : null;
  };
  const instanceOptions = (assetId: string, piece: string | undefined, lod?: ModelLodSettings): CreateInstanceOptions => instanceOptionsOf(rowsByAsset.get(assetId), piece, lod);
  const attached = new Map<string, AttachedModel>();
  const attachedSets = new Map<string, AttachedInstanceSet>();
  const attachQueue = new InstanceSetAttachQueue();
  const shares = modelSharesOf(ctx);
  /** Brush previews drawn on attached models and sets. */
  const previews = new PaintPreviews({
    modelRoot: (id) => {
      const rec = attached.get(id);
      return rec === undefined || rec.disposed ? null : rec.instance.root;
    },
    copySource: (id) => {
      const set = attachedSets.get(id);
      const ref = instanceEntities.get(id);
      const floats = ref === undefined ? undefined : buffers.get(ref.buffer);
      const holder = ctx.holderFor(id);
      return set === undefined || ref === undefined || floats === undefined || holder === null ? null : { root: set.template.root, drawn: set.paint?.paint ?? null, floats, count: ref.count, holder };
    },
    storedPaint: (id, template) => {
      const setPaint = setPaintOf(instanceEntities.get(id));
      return setPaint !== undefined ? instanceSetPaint(template, setPaint, paintBlob) : null;
    },
    replaceSet: (id, paintOf) => replaceInstanceSet(id, paintOf),
    repainted: (id, root) => ctx.onRepainted?.(id, root),
  });
  /** Instance sets loaded by tile (instance-set-residency.ts); each holds its file as `set:<id>`. */
  const residency = new InstanceSetResidency({
    boundsOf: (id) => instanceEntities.get(id)?.bounds,
    endOf: (id) => ctx.instanceEnd?.(id) ?? null,
    endVersion: () => (ctx.models.liveRows === true || ctx.instanceEndVersion === undefined ? Number.NaN : rowsByAsset.version + ctx.instanceEndVersion()),
    tracksMoves: ctx.tracksMoves === true,
    movesByItself: (id) => ctx.movesByItself?.(id) ?? false,
    worldOf: (id, fresh) => {
      const h = ctx.holderFor(id);
      if (fresh) h?.updateWorldMatrix(true, false);
      return h?.matrixWorld.elements ?? null;
    },
    modelSizeOf: (id) => {
      const b = rowsByAsset.get(instanceEntities.get(id)?.assetId ?? '')?.bounds;
      return b === undefined ? null : Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    },
    hold: (id) => {
      const ref = instanceEntities.get(id);
      if (ref === undefined) return;
      holdSet(id, ref);
      for (const d of [ref.buffer, ...instancePaintDigests(setPaintOf(ref))]) ensureBuffer(d);
    },
    release: (id) => {
      attachQueue.remove(id);
      const set = attachedSets.get(id);
      if (set !== undefined) disposeInstanceSet(set);
      previews.forget(id);
      releaseHolder(setHolder(id));
      const ref = instanceEntities.get(id);
      for (const d of ref === undefined ? [] : [ref.buffer, ...instancePaintDigests(setPaintOf(ref))]) if (!buffers.inUse(d)) buffers.delete(d);
    },
  });
  const setHolder = (id: string): string => `${tag}/set:${id}`;
  const clipHolds = new ClipHoldCache();
  const releaseHolder = (holder: string): void => {
    clipHolds.releaseHolder(holder);
    resources.releaseHolder(holder);
    ownHolders.delete(holder);
  };
  /** Hold a set's file for it (a tiled set's apart from its entity's, so letting it go leaves the rest). */
  const holdSet = (id: string, ref: InstanceSetRef): void => holdAsset(ref.assetId, residency.isTiled(id) ? setHolder(id) : entityHolder(id), () => instanceEntities.get(id)?.assetId === ref.assetId && residency.wants(id), id);
  const liveControllers = new Set<AnimationRoleController>();
  const pendingHandles = new Map<string, VisualResourceHandle>(); // assetId → handle (the dispose cancel path)
  /**
   * The parsed files live in the resource manager, held by the entities
   * that show them (`entity:<id>`), the scenes being prepared (`hold:<n>`),
   * the block looks (`blocks`) and the animators that play an animation-only
   * file's clips (by entity); the manager frees one when its last holder
   * went and the step's scene changes settled.
   */
  const resources: ResourceManager = ctx.resources ?? createResourceManager({ schedule: (run) => queueMicrotask(run) });
  realizationSerial += 1;
  const tag = `models${realizationSerial}`;
  const clipsTagHolder = `${tag}/clips`;
  const entityHolder = (entityId: string): string => `${tag}/entity:${entityId}`;
  const blocksHolder = `${tag}/blocks`;
  /** Every holder name this realization used (released at dispose). */
  const ownHolders = new Set<string>();
  /** Assets this realization asked for (their manager entries may be gone since). */
  const known = new Set<string>();
  /** Assets being prepared for this realization (bytes resolving or the store load running). */
  const loading = new Set<string>();
  /** Model assets block looks use (kept loaded), their instances and the looks waiting for them. */
  const blockInstances = new Map<string, ModelInstance>();
  const blockWaiters = new Map<string, (() => void)[]>();
  const bufferLoads = new Set<string>();
  /** Assets and buffers held ahead of their entities, and the holds waiting for them. */
  const holds = new Set<{ readonly assets: ReadonlySet<string>; readonly buffers: ReadonlySet<string> }>();
  const buffers = new SetBuffers<InstanceSetRef>({ sets: instanceEntities, wants: (id) => residency.wants(id), paintOf: setPaintOf, modelPaint, holds });
  const holdWaiters = new Set<() => boolean>();
  let holdSerial = 0;
  const notifyHolds = (): void => {
    for (const check of [...holdWaiters]) if (check()) holdWaiters.delete(check);
  };
  // The settle gate: the prepares started at creation (the start scenes).
  // An explicit pending count, decremented INSIDE each completion callback
  // BEFORE `settleIfComplete` — never the handle's `state()`: between a
  // promise's resolution and the `.then` callback (a microtask gap) the
  // state is already non-pending but the attach has not run yet. Later
  // loads (a scene loaded during play) do not gate the settle.
  let pendingCount = 0;
  let initial = true;
  const initialAssets = new Set<string>();
  const failures = new ModelFailures();
  let disposed = false;

  // --- settle promise -------------------------------------------------------
  let settleResolve: ((r: ModelsSettledResult) => void) | null = null;
  const settledPromise = new Promise<ModelsSettledResult>((resolve) => {
    settleResolve = resolve;
  });
  let settled = false;
  function settle(result: ModelsSettledResult): void {
    if (settled) return;
    settled = true;
    if (settleResolve !== null) settleResolve(result);
  }
  function unresolvedCount(): number {
    let n = 0;
    for (const assetId of modelEntities.values()) if (!rowsByAsset.has(assetId)) n += 1;
    return n;
  }
  /** Assets this realization holds that are loaded or loading. */
  function heldAssetCount(): number {
    let n = 0;
    for (const assetId of [...known]) {
      const row = rowsByAsset.get(assetId);
      if (row !== undefined && resources.has(kindOf(row), keyOf(row))) n += 1;
      else known.delete(assetId);
    }
    return n;
  }
  function settleIfComplete(): void {
    if (settled || disposed) return;
    if (pendingCount > 0) return; // a completion has not attached yet
    if (failures.files.size > 0) {
      const first = failures.files.entries().next().value;
      if (first === undefined) return;
      const [assetId, { code }] = first;
      settle({
        ok: false,
        code,
        message: `the prepare for asset ${assetId} hard-failed (${code}) — the host mount fails before the play is presented`,
      });
      return;
    }
    settle({
      ok: true,
      assets: heldAssetCount(),
      instances: liveInstanceCount(),
      animations: liveControllers.size,
      unresolved: unresolvedCount(),
    });
  }
  function liveInstanceCount(): number {
    return countLiveInstances(attached.values());
  }

  // One row per assetId (validated above): one load per (assetId, version) through the shared store.
  const rowsByAsset = createModelRows(ctx.models, () => disposed);
  const findRow = rowsByAsset.find;
  /** An animation-only file is held as clips; any other as a model. */
  const kindOf = (row: SceneAdapterModelAsset): 'model' | 'clip' => (row.clipsFor !== undefined ? 'clip' : 'model');
  const keyOf = (row: SceneAdapterModelAsset): string => assetVersionKey(row.assetId, row.version);
  /** The parsed file of an asset, when it is loaded. */
  const readyResource = (assetId: string): PreparedVisualResource | undefined => {
    const row = rowsByAsset.get(assetId);
    return row === undefined ? undefined : resources.peek<PreparedVisualResource>(kindOf(row), keyOf(row));
  };
  const instanceOfEntity = (id: string): { assetId: string; instance: ModelInstance } | null => {
    const rec = attached.get(id);
    const assetId = modelEntities.get(id);
    return rec === undefined || rec.disposed || assetId === undefined ? null : { assetId, instance: rec.instance };
  };
  const pooled = ctx.skinPalettes === undefined || ctx.skinPalettes === null ? null : new PooledCharacters(ctx.skinPalettes, ctx.drawOf ?? (() => null), ctx.draws);
  /** The parts objects wear (character-parts.ts). */
  const parts = createCharacterParts({ hold: (assetId, holder, wanted) => holdAsset(assetId, holder, wanted, null), release: (h) => void (resources.releaseHolder(h), ownHolders.delete(h)), holderOf: entityHolder, readyResource, partForOf: (a) => rowsByAsset.get(a)?.partFor,
    cloneMaterial: cloneOf, releaseMaterial: releaseClone, applyMaterials, attached: (id, root) => ctx.onAttached?.(id, root), instanceOf: instanceOfEntity,
    lodOf: (id) => modelLods.get(id) ?? rowsByAsset.get(modelEntities.get(id) ?? '')?.lod, ...(ctx.arrivals !== undefined ? { between: (run: () => void) => ctx.arrivals!.between(run) } : {}), pooled, ...(ctx.drawOf !== undefined ? { drawOf: ctx.drawOf } : {}) });

  /** The texture assets models' extracted images are drawn from, held per file. */
  const imageHolds = ctx.models.loadTexture !== undefined ? textureHolds(resources, ctx.models.loadTexture) : null;

  /** The resource manager's load of one file: its verified bytes, then the cancellable store load. */
  const loadFile = (row: SceneAdapterModelAsset) => async (): Promise<LoadedResource<PreparedVisualResource>> => {
    let bytes: ArrayBuffer;
    try {
      bytes = await ctx.models.resolveBytes(row.assetId, row.version);
    } catch (e) {
      throw new ModelFileError('asset_missing', `the models resolveBytes rejected for ${row.assetId} v${row.version}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    }
    if (disposed) throw new ModelFileError('asset_load_cancelled', 'the realization was disposed');
    if (bytes.byteLength === 0) throw new ModelFileError('asset_load_cancelled', 'no bytes');
    const descriptor: AssetVersionDescriptor = { assetId: row.assetId, version: row.version, sourceDigest: row.sourceDigest, sourceByteLength: bytes.byteLength };
    // The file's extracted images are texture assets, held while the file is.
    const imageHolder = `model:${keyOf(row)}`;
    const images = row.textures !== undefined && imageHolds !== null ? { map: row.textures, load: (id: string) => imageHolds.get(id, imageHolder) } : undefined;
    const handle = store.load({ kind: 'bytes', descriptor, bytes: new Uint8Array(bytes) }, { loader, ...(images !== undefined ? { images } : {}), ...(ctx.arrivals !== undefined ? { turn: () => ctx.arrivals!.turn() } : {}) });
    pendingHandles.set(row.assetId, handle);
    const res = await handle.result;
    if (pendingHandles.get(row.assetId) === handle) pendingHandles.delete(row.assetId);
    if (res.ok === false) {
      imageHolds?.releaseHolder(imageHolder);
      throw new ModelFileError(res.error.code, res.error.message);
    }
    return {
      value: res.resource,
      ...res.resource.residentBytes(),
      free: (r) => {
        store.release(r);
        imageHolds?.releaseHolder(imageHolder);
      },
    };
  };

  /**
   * Hold an asset for `holder` (loading it the first time) and attach the entities waiting for it once it is ready.
   * `wanted` says whether the holder still wants it when its row had to be found first; `of`: the entity it is held
   * for ({@link waitingFor}).
   */
  function holdAsset(assetId: string, holder: string, wanted: () => boolean, of: string | null): void {
    if (disposed) return;
    const row = rowsByAsset.get(assetId);
    if (row === undefined) {
      // A model no row read so far names (a spawned copy's, say): found, then held by everyone who asked meanwhile.
      findRow(assetId, () => {
        for (const [id, a] of modelEntities) if (a === assetId) holdAsset(assetId, entityHolder(id), () => modelEntities.get(id) === assetId, id);
        for (const [id, r] of instanceEntities) if (r.assetId === assetId && residency.wants(id)) holdSet(id, r);
        if (wanted()) holdAsset(assetId, holder, wanted, of);
      });
      return;
    }
    if (!wanted()) return;
    const kind = kindOf(row);
    const key = keyOf(row);
    ownHolders.add(holder);
    known.add(assetId);
    const p = resources.acquire(kind, key, holder, loadFile(row));
    const ready = resources.peek<PreparedVisualResource>(kind, key);
    if (ready !== undefined) {
      if (kind !== 'clip') attachForAsset(assetId, ready, of);
      return;
    }
    if (loading.has(assetId)) return;
    loading.add(assetId);
    const gates = initial;
    if (gates) {
      pendingCount += 1;
      initialAssets.add(assetId);
    }
    const done = (): void => {
      loading.delete(assetId);
      if (gates) pendingCount -= 1;
    };
    const show = (resource: PreparedVisualResource): void => {
      // Rows that change (an editing host's reimport): a version that loads clears the failure of one before.
      if (ctx.models.liveRows === true) failures.files.delete(assetId);
      if (kind !== 'clip') {
        attachForAsset(assetId, resource);
        const waiting = blockWaiters.get(assetId);
        blockWaiters.delete(assetId);
        for (const cb of waiting ?? []) cb();
      }
      settleIfComplete();
      notifyHolds();
    };
    p.then(
      (resource) => {
        const arrived = (): void => (done(), disposed ? undefined : show(resource));
        if (kind === 'clip') return arrived();
        const arriving = `${tag}/arriving:${key}`;
        arriveInTurn(ctx.arrivals, arrived, () => (ownHolders.add(arriving), void resources.acquire(kind, key, arriving, loadFile(row))), () => releaseHolder(arriving));
      },
      (e: unknown) => {
        done();
        if (disposed) return;
        const code = e instanceof ModelFileError ? e.code : 'asset_corrupt';
        // Cancellation/stale are not errors.
        if (code !== 'asset_load_cancelled' && code !== 'asset_load_stale') failures.fileFailed(assetId, { code, message: e instanceof Error ? e.message : String(e) });
        notifyHolds();
        // The wrapper's resolver rejected for a declared row: a hard assets-phase failure.
        if (code === 'asset_missing') settle({ ok: false, code, message: e instanceof Error ? e.message : String(e) });
        else settleIfComplete();
      },
    );
  }

  /** `assetId`'s file is there: what waits for it is attached (`of`: {@link waitingFor}). */
  function attachForAsset(assetId: string, resource: PreparedVisualResource, of?: string | null): void {
    if (disposed) return;
    parts.assetReady(assetId);
    if (!rowsByAsset.has(assetId)) return;
    for (const id of waitingFor(assetId, of, modelEntities, (a) => a)) attachModel(id, assetId, resource);
    for (const id of waitingFor(assetId, of, instanceEntities, (r) => r.assetId)) scheduleSetAttach(id, instanceEntities.get(id)!);
  }

  function attachModel(entityId: string, assetId: string, resource: PreparedVisualResource): void {
    if (attached.has(entityId)) return;
    // Drawn with its paint from its first frame: attached once its paint is read (its arrival attaches it).
    if (paintPending(entityId)) return;
    const holder = ctx.holderFor(entityId);
    if (holder === null) return; // defensive: no holder — skip (bounded)
    const created = resource.createInstance({ ...instanceOptions(assetId, modelPieces.get(entityId), modelLods.get(entityId)), skeleton: 'shared' });
    if (created.ok === false) {
      // A piece the file does not hold, or (defensive: the loader validated the hierarchy) a file that gives no instance.
      failures.notMade(entityId, assetId, created.error);
      return;
    }
    failures.forget(entityId);
    const instance = created.instance;
    const cloned = cloneInstanceMaterials(instance, cloneOf);
    const undoPaint = applyModelPaint(instance.root, modelPaint.get(entityId) ?? [], paintBlob);
    holder.add(instance.root);
    const rec: AttachedModel = {
      entityId,
      instance,
      clonedMaterials: cloned,
      controller: null,
      roleUnresolved: false,
      diagnosticCode: null,
      disposed: false,
      undoPaint,
    };
    attached.set(entityId, rec);
    rec.undoMaterials = applyMaterials(entityId, assetId, instance.root);
    pooled?.put(entityId, rigSkeletonOf(instance.glbRoot)?.skeleton ?? null, instance.root);
    ctx.onAttached?.(entityId, instance.root);
    parts.rigAttached(entityId, assetId, instance);
    const anim = modelAnimationEntities.get(entityId);
    if (anim !== undefined && anim.assetId === assetId) attachRoleController(rec, ctx.models.animation.find((a) => a.entityId === entityId), anim.version, () => ctx.viewFor(entityId), ctx.models.crossfadeSeconds, liveControllers);
  }

  function scheduleSetAttach(entityId: string, ref: InstanceSetRef): void {
    if (ctx.budgetedSetAttach === true) {
      if (!disposed && !attachedSets.has(entityId) && residency.wants(entityId)) attachQueue.enqueue(entityId);
      return;
    }
    attachInstanceSet(entityId, ref);
  }

  function attachInstanceSet(entityId: string, ref: InstanceSetRef, paintOf?: (template: THREE.Object3D) => SetPaint | null): boolean {
    if (disposed || attachedSets.has(entityId) || !residency.wants(entityId)) return false;
    const resource = readyResource(ref.assetId);
    const floats = buffers.get(ref.buffer);
    const holder = ctx.holderFor(entityId);
    // A brush preview draws from what the set drew, not from stored paint still being read.
    if (resource === undefined || floats === undefined || holder === null || (paintOf === undefined && paintPending(entityId))) return false;
    const created = resource.createInstance(instanceOptions(ref.assetId, ref.piece));
    if (created.ok === false) return false;
    const template = created.instance;
    const setPaint = setPaintOf(ref);
    const painted = paintOf !== undefined ? paintOf(template.root) : setPaint !== undefined ? instanceSetPaint(template.root, setPaint, paintBlob) : null;
    // Its model's impostor baked later: a set still drawn without the quad is made again with it.
    const impostor = ref.impostorSize !== undefined ? (ctx.impostors?.use(ref.assetId, ref.piece, () => void (attachedSets.get(entityId)?.impostor?.quad === null && replaceInstanceSet(entityId))) ?? null) : null;
    const built = buildGpuCopySet(template, floats, ref.count, `instances:${entityId}`, instanceSetBuildOptions(ctx, entityId, ref, impostor?.quad ?? null, painted));
    holder.add(built.group);
    attachedSets.set(entityId, { entityId, template, built, undoMaterials: applyMaterials(entityId, ref.assetId, built.group), paint: painted, rowBytes: built.rowBytes, impostor });
    ctx.onAttached?.(entityId, built.group);
    if (shares !== null && painted === null) joinModelShare(shares, built, ref);
    ctx.models.onInstanceSetBuilt?.(entityId, built.chunks);
    residency.attached(entityId);
    return true;
  }

  function disposeInstanceSet(set: AttachedInstanceSet): void {
    // The chunks go before their materials may (a material released with its last user takes the
    // chunks' render objects, and with them the way to their instance buffers).
    set.built.dispose(); // the instance matrices (geometry/materials belong to the resource)
    set.paint?.dispose();
    set.impostor?.release();
    set.undoMaterials?.();
    try {
      set.template.dispose();
    } catch {
      /* best effort */
    }
    if (attachedSets.get(set.entityId) === set) attachedSets.delete(set.entityId);
  }

  /**
   * An attached set drawn again with other paint (its stored paint, or a
   * brush's preview): the new set is attached before the old one goes, so no
   * frame lacks its copies. False: nothing attached, or it could not be built
   * (the old one stays).
   */
  function replaceInstanceSet(entityId: string, paintOf?: (template: THREE.Object3D) => SetPaint | null): boolean {
    const old = attachedSets.get(entityId);
    const ref = instanceEntities.get(entityId);
    if (old === undefined || ref === undefined) return false;
    attachedSets.delete(entityId);
    attachInstanceSet(entityId, ref, paintOf);
    if (!attachedSets.has(entityId)) {
      attachedSets.set(entityId, old);
      return false;
    }
    disposeInstanceSet(old);
    return true;
  }

  /** An attached model drawn with its stored paint again (a brush preview being painted stays on top). */
  function repaintModel(entityId: string): void {
    const rec = attached.get(entityId);
    if (rec === undefined || rec.disposed) return;
    const p = previews.byEntity.get(entityId);
    p?.remove();
    const drew = new Map<THREE.Mesh, THREE.BufferGeometry>();
    rec.instance.root.traverse((o) => void ((o as THREE.Mesh).isMesh === true && drew.set(o as THREE.Mesh, (o as THREE.Mesh).geometry)));
    rec.undoPaint?.();
    rec.undoPaint = applyModelPaint(rec.instance.root, modelPaint.get(entityId) ?? [], paintBlob);
    for (const [mesh, before] of drew) relayout(mesh, before);
    if (p !== undefined) {
      if (p.life.repainted()) previews.byEntity.delete(entityId);
      else p.apply();
    }
    ctx.onRepainted?.(entityId, rec.instance.root);
  }

  function repaintSet(entityId: string): void {
    const p = previews.byEntity.get(entityId);
    if (p !== undefined && !p.life.repainted()) {
      // The brush is still painting: the stored paint goes under its preview.
      p.apply();
      return;
    }
    previews.byEntity.delete(entityId);
    replaceInstanceSet(entityId);
  }

  /** Entities whose stored paint changed in place and is read now: drawn with it. */
  function settleRepaints(): void {
    for (const id of [...repaintWaiting]) {
      if (paintPending(id)) continue;
      repaintWaiting.delete(id);
      if (attached.has(id)) repaintModel(id);
      else if (attachedSets.has(id)) repaintSet(id);
    }
  }

  const setBytes = (): number => computeSetBytes(instanceEntities, residency, buffers, attachedSets, paintOn);

  function ensureBuffer(digest: string): void {
    if (buffers.has(digest) || bufferLoads.has(digest)) return;
    const resolve = ctx.models.resolveBuffer;
    if (resolve === undefined) return;
    bufferLoads.add(digest);
    void resolve(digest).then(
      (bytes) => {
        bufferLoads.delete(digest);
        if (disposed) return;
        if (buffers.inUse(digest)) {
          buffers.set(digest, new Float32Array(bytes.slice(0)));
          for (const [entityId, ref] of instanceEntities) if (ref.buffer === digest || instancePaintDigests(setPaintOf(ref)).includes(digest)) scheduleSetAttach(entityId, ref);
        }
        attachPainted(digest);
        settleRepaints();
        notifyHolds();
      },
      () => {
        bufferLoads.delete(digest);
        // Paint that cannot be read is not drawn; its model is.
        attachPainted(digest);
        settleRepaints();
        notifyHolds();
      },
    );
  }

  /** The models whose paint a blob read (or failed to read) completes: attached now. */
  function attachPainted(digest: string): void {
    if (disposed) return;
    for (const [entityId, records] of modelPaint) {
      if (attached.has(entityId) || !records.some((r) => r.paint === digest)) continue;
      const assetId = modelEntities.get(entityId);
      const ready = assetId === undefined ? undefined : readyResource(assetId);
      if (assetId !== undefined && ready !== undefined) attachForAsset(assetId, ready, entityId);
    }
  }

  function disposeAttached(rec: AttachedModel): void {
    if (rec.disposed) return;
    rec.disposed = true;
    // A brush preview and the painted geometries go before the instance (they share its geometry's attributes).
    previews.takeOff(rec.entityId);
    rec.undoPaint?.();
    rec.undoPaint = null;
    ctx.onDetached?.(rec.entityId);
    parts.rigDetached(rec.entityId);
    pooled?.drop(rec.entityId);
    // A glow's own material copies go first (the material undo below restores the shared ones).
    releaseEmissiveLooks(rec.instance.root);
    rec.undoMaterials?.();
    if (rec.controller !== null) {
      try {
        rec.controller.dispose();
      } catch {
        /* best effort */
      }
      liveControllers.delete(rec.controller);
      rec.controller = null;
    }
    for (const material of rec.clonedMaterials) {
      try {
        releaseClone(material);
      } catch {
        /* best effort */
      }
    }
    rec.clonedMaterials.length = 0;
    // The instance disposal returns the instance reference to the resource
    // (the refcount rule: the LAST instance of a retired resource releases
    // the LoadedGlb once).
    try {
      rec.instance.dispose();
    } catch {
      /* best effort */
    }
    try {
      rec.instance.root.removeFromParent();
    } catch {
      /* best effort */
    }
    attached.delete(rec.entityId);
  }

  /** Hold the files of these entities (each entity holds its own). */
  function holdEntities(models: Iterable<[string, string]>, sets: Iterable<[string, InstanceSetRef]>): void {
    for (const [id, assetId] of models) holdAsset(assetId, entityHolder(id), () => modelEntities.get(id) === assetId, id);
    for (const [id, ref] of sets) if (residency.wants(id)) holdSet(id, ref);
  }

  // The start scenes' assets (these gate the settle), their parts with them.
  for (const [id, slots] of ctx.modelParts ?? []) parts.setSlots(id, slots);
  for (const id of instanceEntities.keys()) residency.add(id);
  const offBytes = residentBytes.register('instanceSets', setBytes);
  holdEntities(modelEntities, instanceEntities);
  for (const [id, ref] of instanceEntities) if (residency.wants(id)) ensureBuffer(ref.buffer);
  for (const id of new Set([...modelPaint.keys(), ...instanceEntities.keys()])) for (const d of paintDigestsOf(id)) ensureBuffer(d);
  initial = false;

  const realization: ModelsRealization = {
    blockInstance(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null {
      if (disposed) return null;
      if (!rowsByAsset.has(assetId)) {
        // A model no row read so far names: found, then the look is asked for again.
        findRow(assetId, onReady);
        return null;
      }
      // A rule's own switch points make a template of their own (the levels' distances are the template's).
      const key = `${assetId}|${piece ?? ''}|${lod !== undefined ? JSON.stringify(lod) : ''}`;
      const hit = blockInstances.get(key);
      if (hit !== undefined) return hit;
      const resource = readyResource(assetId);
      if (resource === undefined) {
        let list = blockWaiters.get(assetId);
        if (list === undefined) blockWaiters.set(assetId, (list = []));
        list.push(onReady);
        holdAsset(assetId, blocksHolder, () => true, null);
        return null;
      }
      holdAsset(assetId, blocksHolder, () => true, null);
      const made = resource.createInstance(instanceOptions(assetId, piece, lod));
      if (!made.ok) return null;
      blockInstances.set(key, made.instance);
      return made.instance;
    },
    updatePaint(entityId, paint): void {
      if (disposed || !paintOn) return;
      if (modelEntities.has(entityId)) {
        if (paint.meshes !== undefined && paint.meshes.length > 0) modelPaint.set(entityId, paint.meshes);
        else modelPaint.delete(entityId);
      }
      if (paint.instances !== undefined && instanceEntities.has(entityId)) instanceEntities.set(entityId, paint.instances);
      for (const d of paintDigestsOf(entityId)) ensureBuffer(d);
      repaintWaiting.add(entityId);
      settleRepaints();
      // The blobs the old paint read are let go (an undo reads them again).
      buffers.dropUnused();
    },
    paintPreview(entityId, copy) {
      if (disposed || !paintOn) return null;
      return copy === undefined ? previews.model(entityId) : previews.copy(entityId, copy);
    },
    reapplyMaterials(entityId: string) {
      const rec = attached.get(entityId);
      if (rec !== undefined && !rec.disposed) {
        const assetId = modelEntities.get(entityId);
        if (assetId === undefined) return null;
        // A new apply of the same root replaces the old one (what stays the same keeps its built material).
        rec.undoMaterials = applyMaterials(entityId, assetId, rec.instance.root);
        parts.reapplyMaterials(entityId);
        return rec.instance.root;
      }
      const set = attachedSets.get(entityId);
      const ref = instanceEntities.get(entityId);
      if (set === undefined || ref === undefined) return null;
      set.undoMaterials = applyMaterials(entityId, ref.assetId, set.built.group);
      return set.built.group;
    },
    setParts: (entityId, slots) => parts.setSlots(entityId, slots),
    partsCounters: () => parts.counters(), partFailures: () => parts.failures().size, characterCounts: () => pooled?.counts() ?? null, paletteFrame: (skip) => pooled?.frame(skip),
    instanceOf: instanceOfEntity,
    clipsOf(clipAssetId: string, rigAssetId: string, entityId?: string) {
      if (disposed) return null;
      if (clipAssetId === rigAssetId) return readyResource(rigAssetId)?.animationClips() ?? null;
      const row = rowsByAsset.get(clipAssetId);
      if (row === undefined) return null;
      const holder = entityId !== undefined ? entityHolder(entityId) : clipsTagHolder;
      if (!clipHolds.has(holder, clipAssetId, row.version)) {
        if (entityId !== undefined && !modelEntities.has(entityId)) return null;
        clipHolds.record(holder, clipAssetId, row.version);
        const wasInitial = initial;
        initial = false;
        holdAsset(clipAssetId, holder, () => true, null);
        initial = wasInitial;
      }
      return readyResource(clipAssetId)?.animationClips() ?? null;
    },
    instanceSet: (entityId) => attachedSets.get(entityId)?.built ?? null,
    instanceStats: () => sumInstanceStats(attachedSets.values()),
    instanceBuffer: (digest) => buffers.get(digest),
    focusSets(eyes, now) {
      if (!disposed) residency.focus(eyes, now);
    },
    pendingSetCount: () => attachQueue.size,
    drainPendingSets(budgetMs, now = () => (typeof performance !== 'undefined' ? performance.now() : 0)) {
      if (disposed) return 0;
      return attachQueue.drain(budgetMs, now, (id) => {
        const ref = instanceEntities.get(id);
        return ref !== undefined && attachInstanceSet(id, ref);
      });
    },
    notifyMoved(entityId) {
      if (!disposed) residency.moved(entityId);
    },
    isTiledSet: (entityId) => residency.isTiled(entityId),
    heldSetIds: () => residency.heldSets(),
    setCounters: () => ({ ...residency.counters(), models: new Set([...residency.heldSets()].map((id) => instanceEntities.get(id)?.assetId)).size, casters: casterCountsOf(attachedSets.values()) }),
    setBytes,
    failures: () => failures.all(parts.failures()),
    update(deltaSeconds: number): boolean {
      if (disposed) return false;
      for (const controller of [...liveControllers]) {
        const r = controller.update(deltaSeconds);
        if (r.ok === false) {
          // Defensive: detach a failing controller (its instance's disposal
          // path releases it too — idempotent).
          liveControllers.delete(controller);
          const rec = [...attached.values()].find((a) => a.controller === controller);
          if (rec !== undefined) rec.controller = null;
        }
      }
      return true;
    },

    counters(): SceneAdapterModelsDiagnostics {
      let pending = 0;
      for (const handle of pendingHandles.values()) {
        if (handle.state() === 'pending') pending += 1;
      }
      return {
        assets: heldAssetCount(),
        instances: liveInstanceCount(),
        pending,
        animations: liveControllers.size,
        failed: failures.files.size,
      };
    },

    settled(): Promise<ModelsSettledResult> {
      return settledPromise;
    },

    addEntities(entities): void {
      if (disposed) return;
      for (const [id, assetId] of entities.models) modelEntities.set(id, assetId);
      for (const [id, piece] of entities.pieces ?? []) modelPieces.set(id, piece);
      for (const [id, lod] of entities.lods ?? []) modelLods.set(id, lod);
      for (const [id, slots] of entities.parts ?? []) parts.setSlots(id, slots);
      for (const [id, anim] of entities.animations) modelAnimationEntities.set(id, anim);
      for (const [id, ref] of entities.instances) {
        instanceEntities.set(id, ref);
        if (!residency.isTiled(id) && !residency.wants(id)) residency.add(id);
      }
      if (paintOn) for (const [id, records] of entities.paints ?? []) modelPaint.set(id, records);
      // Paint first: a model whose paint is being read waits for it.
      for (const id of new Set([...(entities.paints?.keys() ?? []), ...entities.instances.keys()])) for (const d of paintDigestsOf(id)) ensureBuffer(d);
      holdEntities(entities.models, entities.instances);
      for (const [id, ref] of entities.instances) if (residency.wants(id)) ensureBuffer(ref.buffer);
    },

    removeEntities(entityIds): void {
      if (disposed) return;
      // A spawned character read no buffer: its going frees none, and nothing is asked of the sets that stay.
      let readBuffers = false;
      for (const id of entityIds) {
        readBuffers ||= instanceEntities.has(id) || modelPaint.has(id);
        attachQueue.remove(id);
        const rec = attached.get(id);
        if (rec !== undefined) disposeAttached(rec);
        const set = attachedSets.get(id);
        if (set !== undefined) disposeInstanceSet(set);
        previews.forget(id);
        repaintWaiting.delete(id);
        modelEntities.delete(id);
        modelAnimationEntities.delete(id);
        residency.remove(id);
        releaseHolder(setHolder(id));
        instanceEntities.delete(id);
        modelPieces.delete(id);
        failures.forget(id);
        modelLods.delete(id);
        parts.remove(id);
        modelPaint.delete(id);
        // Its file (and an animation-only file its animator played) is let go; freed once no one holds it.
        releaseHolder(entityHolder(id));
      }
      if (readBuffers) buffers.dropUnused();
    },

    hold(assetIds, bufferDigests) {
      const h = { assets: new Set([...assetIds].filter((a) => rowsByAsset.has(a))), buffers: new Set(bufferDigests) };
      if (disposed) return { ready: Promise.resolve(), release: () => undefined };
      holdSerial += 1;
      const holder = `${tag}/hold:${holdSerial}`;
      let released = false;
      holds.add(h);
      for (const assetId of h.assets) holdAsset(assetId, holder, () => !released, null);
      for (const digest of h.buffers) ensureBuffer(digest);
      const complete = (): boolean => {
        if (disposed) return true;
        for (const a of h.assets) if (loading.has(a)) return false;
        for (const d of h.buffers) if (bufferLoads.has(d)) return false;
        return true;
      };
      const ready = new Promise<void>((resolve) => {
        const check = (): boolean => {
          if (!complete()) return false;
          resolve();
          return true;
        };
        if (!check()) holdWaiters.add(check);
      });
      return {
        ready,
        release: () => {
          if (released || disposed) return;
          released = true;
          holds.delete(h);
          releaseHolder(holder);
          for (const digest of h.buffers) if (!buffers.inUse(digest)) buffers.delete(digest);
        },
      };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      offBytes();
      attachQueue.clear();
      // Cancel every in-flight prepare before releasing; a late
      // completion is discarded and released (never applied).
      for (const set of [...attachedSets.values()]) disposeInstanceSet(set);
      shares?.dispose();
      for (const rec of [...attached.values()]) disposeAttached(rec);
      parts.dispose();
      for (const inst of blockInstances.values()) inst.dispose();
      blockInstances.clear();
      blockWaiters.clear();
      clipHolds.clear();
      for (const holder of ownHolders) resources.releaseHolder(holder);
      ownHolders.clear();
      // What this realization's store parsed goes with it (a manager entry freed later finds it retired).
      try {
        store.dispose();
      } catch {
        /* best effort */
      }
      if (ctx.resources === undefined) resources.dispose();
      buffers.clear();
      liveControllers.clear();
      holds.clear();
      notifyHolds();
      if (!settled) {
        settle({
          ok: false,
          code: 'adapter_disposed',
          message: 'the adapter was disposed before the model prepares settled (the run is torn down; no late completion is applied)',
        });
      }
    },
  };

  // Nothing to prepare at creation: settle now.
  if (initialAssets.size === 0) settleIfComplete();

  return { ok: true, realization };
}

/** One realized instance set. */
interface AttachedInstanceSet {
  readonly entityId: string;
  /** The model instance the meshes' geometry/materials come from (holds the resource reference). */
  readonly template: ModelInstance;
  readonly built: GpuCopySetHandle;
  undoMaterials?: (() => void) | null;
  /** Its copies' paint streams (null: none drawn). */
  readonly paint: SetPaint | null;
  /** Bytes of its copies' rows. */
  readonly rowBytes: number;
  /** The impostor it wants (its `impostorSize`; null: none), let go with the set. */
  readonly impostor: { readonly quad: THREE.Mesh | null; release(): void } | null;
}
