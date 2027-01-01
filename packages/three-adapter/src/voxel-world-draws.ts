/**
 * A game page's voxel worlds as drawn: one chunk view a world, fed by the
 * batches the simulation sends (`@thirdlight/voxel` chunk-batch.ts). The
 * world runs with the simulation (a worker or the page itself); this side
 * only replaces chunk draws, a batch's all between the same two frames: in
 * the task it arrives in when making its draws fits what is left of the
 * frame's budget, else made over the next frames and shown whole in one
 * (voxel-batch-stage.ts), the batches after it waiting their turn.
 *
 * The views hang under the scene adapter's scene and draw in its world
 * coordinates, so a world's chunks lie where the scene's objects do; their
 * origin stays at the world origin and is never re-based. Precision far out
 * comes from the view's materials instead: they place vertices relative to
 * the camera with a model-view made in 64 bits (camera-relative.ts), which
 * a 32-bit re-base of the views alone could not give, since the GPU would
 * still subtract the camera's large position from theirs.
 *
 * With mip levels a batch also carries the coarser levels' node draws and
 * the seams between levels; a change of the levels drawn arrives whole in
 * one batch, so the old level is drawn until the new one is complete.
 *
 * Each world's material table is built from the project's material records
 * (`voxel-material-looks.ts`; ids without one draw their stand-in), given
 * and replaced with {@link VoxelWorldDraws.setMaterials}: a record changed
 * rewrites every world's table and nothing else (looks are shader data, so
 * no chunk is derived, meshed or uploaded again).
 *
 * The records' surface texture sets draw from the material pool
 * (voxel-world-looks.ts, voxel-material-pool.ts): three arrays of slots
 * (one a map) that the textures the drawn chunks hold stream into by
 * distance from their own map files (`mapFile`: Play from the build's files,
 * the editor from the backend's), sized by the quality level's texel
 * density and memory (read each frame through `residency`). A material
 * whose texture is not resident draws its colour times the texture's mean;
 * ids without a set draw their flat colour; no chunk is derived or meshed
 * again when a texture arrives or leaves (only the tables are rewritten).
 *
 * Kit pieces draw from one kit set for every world on the page (the
 * project's kits: every world derives with the engine's world rules, so
 * one piece table numbers them all), given and replaced with
 * {@link VoxelWorldDraws.setKits}.
 *
 * Decals: a world's draws are in the decal layers its `voxelWorld` object
 * sets, and its chunks' surfaces reach the scene's clipped decals, both
 * through the link the scene adapter keeps on its scene
 * (voxel-world-decals.ts); projected decals need nothing more, they mark
 * every lit draw of the scene their boxes reach.
 *
 * Every drawn chunk's GPU bytes go back to the simulation (`report`), where
 * they count as the chunk's mesh part of the world's stream budget; the
 * nodes' and seams' bytes go with them as one sum, counted in its mip share,
 * and the kit meshes' and textures' bytes, which every world on the page
 * draws from, counted whole in each world's budget (each must leave room for
 * them). They are reported again when kit meshes arrive (the pieces that
 * waited for them are built then) and when the kits change.
 *
 * Relief: where a world asks for it its chunks arrive with their bodies'
 * faces as patches beside their plain surfaces, and the batches say how
 * finely and how far (`relief`); the view carves those near the eye from
 * them (voxel-relief-draw.ts). A page can draw them all flat
 * (voxel-world-relief.ts).
 *
 * A lost graphics device takes with it what the worlds keep only there (the
 * shader grids, the far bricks, the light volume, the sun heights, the
 * material pool). So every draw goes at the loss ({@link VoxelWorldDraws.lost})
 * and once another device draws the worlds are asked for again
 * ({@link VoxelWorldDraws.restored}); the simulation never notices.
 *
 * Every picture of a split screen shows these draws, each the near ground of
 * its own view's part and the far field round it (voxel-near-parts.ts). What
 * goes by the eye goes by all of theirs; the scene adapter says which
 * pictures there are before it draws them ({@link VoxelWorldDraws.seen}).
 *
 * While a world is drawn, an animation-frame loop retires replaced grid
 * textures and records frame times, so an edit's way to the screen can be
 * measured: from the edit (the simulation's swap less its edit-to-swap ms)
 * over the hop to this page to the first frame drawn after the batch.
 */
import type { ClusterLights } from './cluster-build';
import * as THREE from 'three';
import { frameArbiter, pageFlagOn, residentBytes, threadProfiler, wallClock } from '@thirdlight/shared';
import type { FogWindowGrid, FogWindowRenderer, FogWindowStats } from './fog-density-window';
import { chunkGrid, FloatingOrigin, MATERIAL_BITS, type FarGlowPalette, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, SKY_NONE, SkyColumns, VOXEL_SIZE_M, WETNESS_MAX, type ChunkDrawBatch, type ChunkDrawWire, type ChunkEdge, type FarLightSource, type FarSeenWire, type GridPlaceWire, type LiquidPart, type CellBox, type ReliefSettings, GridFrame } from '@thirdlight/voxel';
import { farGlowPalette } from './voxel-far-glow';
import type { WarmDraw } from './program-warmer';
import type { FarLooks } from './voxel-far-palette';
import { drawsRound, landTopsBox, VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { groundDepthFromUrl } from './voxel-ground-depth';
import type { VoxelGroundPool } from './voxel-ground-pool';
import type { VoxelReliefStats } from './voxel-relief-draw';
import type { FluidEyeAnswer } from './fluid-underwater';
import { VoxelFluidLooks } from './voxel-liquid-draw';
import type { FluidLibrary } from './material-library';
import { placedUse, WorldLooks, type LooksUses, type VoxelTextureResidency } from './voxel-world-looks';
import { VOXEL_POOL_MAX_LAYERS } from './voxel-material-levels';
import type { VoxelMaterialPoolStats } from './voxel-material-pool';
import type { ResidencyUse } from './voxel-material-residency';
import type { LevelCopyRenderer } from './region-texture';
import type { VoxelMapFile } from './voxel-slot-files';
import { pageGrantMs, VoxelBatchStage, voxelBatchFrameMs } from './voxel-batch-stage';
import { DEFAULT_QUALITY_LEVELS, levelLighting, levelVoxels, memoryBudgetBytes, qualityLevelOf, voxelWorldBlendMetres, type QualityLevelConfig, type ResolvedVoxelDraw, type TextureSlotSet, type VoxelTextureMap } from '@thirdlight/project-model';
import type { VoxelLookRecord } from './voxel-material-looks';
import type { VoxelKitSet } from './voxel-kit-pieces';
import { voxelWorldDecalsOf } from './voxel-world-decals';
import { VoxelWorldLights } from './voxel-world-lights';
import { STORE_COPY_BYTES, type VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface, type VoxelSurface } from './voxel-surface';
import { NO_PIECES_END_M } from './voxel-piece-tint';
import type { CoverTint } from './voxel-cover-tint';
import { LightStoreChoice, voxelGasFromUrl, voxelLightStoreFromUrl, voxelLiquidFromUrl, voxelPathsFromUrl, voxelShadowsFromUrl, type VoxelLightStore } from './voxel-surface-path';
import type { SunFieldHost } from './voxel-sun-field';
import { sceneShadowsOf, type SceneShadowLink } from './shadow-casters';
import { VoxelPortalCasters } from './voxel-portal-casters';
import { farFeedbackFromUrl } from './voxel-far-feedback';
import type { VoxelFarView } from './voxel-far-mesh';
import type { VoxelDrawnLevels } from './stamped-draw-cut';
import { farVisibilityFromUrl } from './voxel-far-visibility';
import { fineTextureFromUrl } from './voxel-far-fine-shade';
import { pageSearch } from './renderer-factory';
import { gpuPassHides, type GpuPassHide } from './gpu-pass-hides';
import { fineDeviceOf } from './voxel-fine-bricks';
import { VoxelWalkGpu } from './voxel-walk-gpu';
import type { FarBakedLight } from './voxel-far-baked-light';
import { FAR_LIGHT_URL_PARAM, WorldsFarLight } from './voxel-far-light-look';
import type { VoxelLightVolume } from './voxel-light-volume';
import type { VoxelFocusRooms } from './voxel-focus-rooms';
import type { PictureEye } from './voxel-fluid-handover';
import { WorldPictures } from './voxel-world-pictures';
import { WorldRelief } from './voxel-world-relief';
import type { VoxelCover } from './voxel-cover';

/** One edit's way to the screen, as this page saw it (ms). */
export interface VoxelEditToScreen {
  readonly world: string;
  readonly groups: readonly number[];
  readonly sections: number;
  readonly chunks: number;
  /** Edit → swap where the world runs. */
  readonly swapMs: number;
  /** The batch's way from there to this page. */
  readonly hopMs: number;
  /** Replacing the batch's draws here. */
  readonly applyMs: number;
  /** Edit → the first frame drawn after the batch. */
  readonly visibleMs: number;
  /** Frames begun from the edit to that frame (1: the next frame showed it). */
  readonly frames: number;
}

export interface VoxelWorldDrawsOptions {
  /** The scene the views hang under (null until the adapter has one). */
  scene(): THREE.Scene | null;
  /** The renderer the shader grids upload through (null until it can draw). */
  renderer(): VoxelGridRenderer | null;
  /** Drawn chunks' GPU bytes for the simulation (`[cx, cy, cz, bytes]` repeated), every drawn node's and seam's summed, and the kit meshes' and textures'. */
  report(world: string, bytes: number[], coarse: number, kits: number): void;
  /** A round of a world's far field visibility feedback for where the world runs (absent: none is made). */
  farSeen?(world: string, seen: FarSeenWire): void;
  /** A world's fine far nodes cannot be built on this page (WebGL 2): where it runs, fine bricks go off. */
  fineUnavailable?(world: string): void;
  /**
   * The page's walk feed changed ({@link VoxelWorldDraws.walkFeed}): where the worlds run, their batches carry walk
   * blocks for this feed (every block known first), or none (0: nothing on the page reads the GPU walk).
   */
  walkFeed?(feed: number): void;
  /** Every world's draws are to be sent again from the start ({@link VoxelWorldDraws.restored}); answered with {@link VoxelWorldDraws.anew} and the same number. */
  again?(n: number): void;
  /** Where a world's baked far light is read (null: it has none; absent: none is drawn). */
  farLight?(world: string): FarLightSource | null;
  /** A batch was applied (a view drawing on demand draws a frame). */
  applied?(): void;
  /**
   * Where a world's draws are handed for their programs ahead (the scene adapter's warmer): its surfaces in each pass
   * and its kits' pieces when the world is opened, its far draws as they are made (absent: built at their first draw).
   */
  warm?(d: WarmDraw): void;
  /** Without {@link warm}: where what carving needs is handed, once a world asks for relief (absent: nothing is carved). */
  warmCarving?(d: WarmDraw): void;
  /** The rooms the page's see-through subjects stand in: the batches' answers go to it (absent: none are kept). */
  readonly rooms?: Pick<VoxelFocusRooms, 'answer' | 'drop'>;
  /** The kit pieces every world draws (absent: none until {@link VoxelWorldDraws.setKits}). */
  readonly kits?: VoxelKitSet | null;
  /** The material records the worlds' tables are built from (absent: every id its stand-in until {@link VoxelWorldDraws.setMaterials}). */
  readonly materials?: readonly VoxelLookRecord[];
  /** The material library's fluid side the liquid draws with (its clock, the waves' wind, the tier, graphs; absent or null: a still clock). */
  fluid?(): FluidLibrary | null;
  /** The liquid keeps the clock running, so the page draws frame after frame while it shows (default true; false: it moves only when the page draws for another reason). */
  readonly fluidAnimated?: boolean;
  /** A texture's map file (one KTX2 a texture, as stored; null: not there yet; unlisted: never, it draws flat). Absent: no texture sets drawn. */
  mapFile?(map: VoxelTextureMap, texture: string): Promise<VoxelMapFile>;
  /** A file's edge known before it is read (Play: the build's map rows): the pool sized from them, never made again mid-Play. */
  mapEdge?(map: VoxelTextureMap, texture: string): number | null;
  /** The quality level the pool is sized by (absent: the low tier's). */
  readonly residency?: VoxelTextureResidency;
  /** A Problems line of the material pool (a texture refused a slot; the pool full). */
  onProblem?(code: string, message: string): void;
  /** The camera's place (world metres; null: none yet), the first picture's where there are several: the material pool ranks textures by distance from it. */
  eye?(): readonly number[] | null;
  /**
   * The worlds' surfaces and kit pieces cast and receive shadows (default false: the editor's Scene view): as static
   * casters of the scene's cached maps where its adapter keeps them, each draw's change reported where it stands;
   * and the key light's shadow square is centred on the worlds' ground under the camera. `?voxelShadows=off` turns
   * it off on a page (a comparison).
   */
  readonly shadows?: boolean;
  /**
   * The worlds may be lit by the page's lighting store (default false: the editor's Scene view): with
   * `?voxelLight=volume` on WebGPU a voxel light volume gives them sky light and bounce (voxel-light-volume.ts); the
   * default store (`off`) draws them as before.
   */
  readonly lighting?: boolean;
  /** The page's lamps as its clustered lights gathered them last (absent or null: none; the light volume's lamps). */
  lamps?(): ClusterLights | null;
  /**
   * Where the worlds' ground cover is drawn: the scene's point-set cover path's voxel source (voxel-cover.ts; absent
   * or null: the batches' cover is not drawn). Asked when a batch shows, so it may come with the adapter.
   */
  cover?(): Pick<VoxelCover, 'receive' | 'close' | 'setBudget' | 'place'> | null;
}

/**
 * What a level-0 chunk of a batch hands the light volume (`VoxelLightVolume.chunkGrid`): its shader grid (null with
 * −1: it went; undefined: unchanged) and its liquid part (null: none; undefined: not in this change). A liquid-only or
 * gas-only change brings that part alone, no grid: the grid the volume holds stands.
 */
export function volumeChunkArgs(c: Pick<ChunkDrawWire, 'kind' | 'cells' | 'solid' | 'liquid'>): [Uint16Array | null | undefined, number, LiquidPart | null | undefined] {
  if (c.kind === 'remove') return [null, -1, null];
  const gridless = c.kind === 'liquid' || c.kind === 'gas' || (c.kind === 'surface' && c.solid === undefined);
  const liquid = c.kind === 'draw' || c.kind === 'liquid' ? (c.liquid ?? null) : undefined;
  return [gridless ? undefined : (c.cells ?? null), c.solid ?? (c.cells !== undefined ? -1 : 0), liquid];
}

/** The engine quality level `id` names (an unknown id: the default's), as a page with no project levels sizes by it. */
export function voxelQualityLevelAt(id: string | null, levels: readonly QualityLevelConfig[] = DEFAULT_QUALITY_LEVELS): QualityLevelConfig {
  return qualityLevelOf(levels, id);
}

/** The quality level of `levels` (absent: the engine's) named `id` (else the highest) and the voxel texel density it keeps. */
export function voxelTexelDensityAt(id: string | null, levels: readonly QualityLevelConfig[] = DEFAULT_QUALITY_LEVELS): { readonly level: string; readonly texelDensity: number } {
  const l = qualityLevelOf(levels, id);
  return { level: l.id, texelDensity: levelVoxels(l).texelDensity };
}

/** One world as drawn: objects (chunks and nodes of every level), per level, seams, triangles (seams included). */
export interface VoxelWorldDrawStats {
  readonly chunks: number;
  readonly levels: readonly number[];
  readonly seams: number;
  readonly triangles: number;
  readonly seamTriangles: number;
  /** Its gas as the march draws it: whether the march's last frame found the eye in gas, and whether the density overlay draws. */
  readonly gas: {
    readonly eyeInside: boolean;
    readonly overlay: boolean;
    /** The density window (null: none made: no gas drawn, or the page has no eye): its texel, texels, gas chunks, GPU bytes, its first corner, the eye it was placed from and where its gas is (view metres), and what it has sent. */
    readonly window: (FogWindowStats & { readonly texelM: number; readonly size: readonly [number, number, number]; readonly gasChunks: number; readonly gpuBytes: number; readonly boxMin: number[]; readonly eye: number[]; readonly gasBounds: { readonly lo: readonly number[]; readonly hi: readonly number[] }; readonly known: string[] }) | null;
  };
  /** Its liquid as drawn near: the liquid meshes' triangles (not in `triangles`) and their faces (far water: `far.water`). */
  readonly liquid: { readonly triangles: number; readonly quads: number };
  readonly instances: number;
  /** Of them kit pieces, and the piece draws (one a piece kind across the chunks, a draw call each a pass). */
  readonly kitInstances: number;
  /** Shut openings casting the sun's shadow (voxel-portal-casters.ts). */
  readonly shutCasters: number;
  readonly pieceDraws: number;
  /** Of them, as the view last drew: the draws it drew some of and the instances it drew. */
  readonly pieceDrawsInView: number;
  readonly piecesInView: number;
  /** The near surfaces drawn together (null: each draws alone; `voxel-ground-pool.ts`). */
  readonly ground: ReturnType<VoxelGroundPool['stats']> | null;
  readonly meshBuilds: number;
  readonly shaderSets: number;
  /** Surface draws by their program's path (`materials-projection`, voxel-surface-path.ts). */
  readonly paths: Record<string, number>;
  /** Material table uploads (a record changed) and the ms the last one took. */
  readonly tableUploads: number;
  readonly tableMs: number;
  /** Metres its materials blend over where none sets its own (its `voxelWorld` object's, else the default). */
  readonly blendM: number;
  /** Whether the program draws texture sets, and the material pool's counts (null: no pool on this page). */
  readonly textured: boolean;
  readonly materialPool: VoxelMaterialPoolStats | null;
  /** The texel density the pool is sized at. */
  readonly texelDensity: number;
  /** The relief as last told (null: not yet): points along 16 pixels, how far (metres), whether the page draws it; what the view carves now. */
  readonly relief: { readonly n: number; readonly radiusM: number; readonly displace: boolean; readonly carved: VoxelReliefStats | null } | null;
  /** The far field as drawn: nodes, bricks and triangles (bricks draw none), draws, GPU bytes and the times the brick atlas gave space back. */
  readonly far: { readonly nodes: number; readonly bricks: number; /** The far water drawn (null: none drawn on this page). */ readonly water: { readonly nodes: number; readonly quads: number } | null; /** The far fog drawn (null: none drawn on this page). */ readonly fog: { readonly nodes: number; readonly boxes: number; readonly gpuBytes: number } | null; readonly triangles: number; readonly draws: number; readonly gpuBytes: number; readonly trims: number; /** Bricks and pages the trims moved down (a jump's survivors). */ readonly moved: { readonly bricks: number; readonly pages: number }; readonly covered: number; readonly cover: { readonly hidden: number; readonly edge: number }; readonly pass: 'visibility' | 'half' | 'direct'; readonly visibilityBytes: number; readonly feedback: VoxelFarView['feedbackStats']; /** Its baked light. */ readonly light: FarBakedLight['state']; readonly fine: VoxelFarView['fineState']; readonly fineBaked: { readonly drawn: readonly number[]; readonly read: number } };
}

/**
 * A view's casters of the sun's shadow over its shut openings (voxel-portal-casters.ts), under its root and placed by
 * its origin (never moved: these views draw relative to a fixed origin), reporting to the scene's static shadow map;
 * none without shadows.
 */
function portalCastersOf(view: VoxelChunkView, origin: FloatingOrigin, shadows: boolean, link: SceneShadowLink | null): VoxelPortalCasters | null {
  if (!shadows) return null;
  const c = new VoxelPortalCasters(origin, link?.revision ?? null);
  view.root.add(c.root);
  return c;
}

interface WorldDraw {
  readonly view: VoxelChunkView;
  readonly surface: VoxelSurface;
  /** A structure grid's draws: its surface and piece batches are its world's (never set up, framed or disposed here). */
  readonly shared: boolean;
  /** The nodes' and seams' GPU bytes last reported, and the kits'. */
  coarse: number;
  kits: number;
  /** The relief as the last batch told it (null: not yet). */
  relief: ReliefSettings | null;
  /** Stops following the world's decal layers. */
  unlink: () => void;
  /** The sun's shadow over the grid's shut openings that stop light (null: no shadows drawn). */
  readonly casters: VoxelPortalCasters | null;
  /** A structure grid's: its world, id, where it stands and its structure's box (what its world's fog window gives the grid). */
  grid?: { readonly world: string; readonly id: number; position: readonly [number, number, number]; yawRad: number; box: CellBox };
}

/** A batch received and not shown yet: its stage once its draws are being made. */
interface Waiting {
  readonly b: ChunkDrawBatch;
  readonly at: number;
  stage: VoxelBatchStage | null;
  /** ms spent making it so far. */
  ms: number;
}

/** Frame intervals the staging budget is taken from (the median of the newest). */
const BUDGET_FRAMES = 8;
/** The batches made into draws and the shader grids uploaded, as spans of the page's thread. */
const VOXEL_DRAWS_SPAN = threadProfiler.span('voxel draws made', 'voxelApply');
const VOXEL_GRIDS_SPAN = threadProfiler.span('voxel grids uploaded', 'voxelApply');
/** Fog's density windows filled from the gas chunks (within the arbiter's `fogWindow` slice): a share of a Play start. */
const FOG_WINDOW_SPAN = threadProfiler.span('fog window fill', 'voxelApply');
/** The sun heights composed and uploaded (voxel-sun-field.ts), a span of the page's thread. */

/** The axis a structure grid's yaw turns about. */
const GRID_UP = new THREE.Vector3(0, 1, 0);

/**
 * The structure grids standing in world `world`, as its fog window reads them: each one's frame from the world's
 * cells (its view's floating origin, `origin`) to its own, its box, and its view's gas.
 */
function fogGrids(worlds: Iterable<WorldDraw>, world: string, origin: FloatingOrigin): FogWindowGrid[] {
  const out: FogWindowGrid[] = [];
  const o = origin.origin;
  for (const w of worlds) {
    const g = w.grid;
    if (g === undefined || g.world !== world) continue;
    // The window's cells are the world's from its origin; the grid's root stands in the world view's frame.
    const frame = new GridFrame({ gridId: g.id, position: [g.position[0] + o.x * VOXEL_SIZE_M, g.position[1] + o.y * VOXEL_SIZE_M, g.position[2] + o.z * VOXEL_SIZE_M], yawRad: g.yawRad });
    const gases = w.view.gases;
    out.push({ id: g.id, frame, box: g.box, part: (cx, cy, cz) => gases.part(cx, cy, cz), gasChunks: () => gases.gasChunks() });
  }
  return out;
}

/** Whether two cell boxes are the same cells. */
const sameBox = (a: CellBox, b: CellBox): boolean => a.minX === b.minX && a.minY === b.minY && a.minZ === b.minZ && a.maxX === b.maxX && a.maxY === b.maxY && a.maxZ === b.maxZ;

/** Edits kept for measurements. */
const EDITS_KEPT = 64;
/** The median of the last frames' intervals (ms; null: too few frames yet). */
function frameInterval(t: readonly number[]): number | null {
  if (t.length <= BUDGET_FRAMES) return null;
  const d = Array.from({ length: BUDGET_FRAMES }, (_, i) => t[t.length - 1 - i]! - t[t.length - 2 - i]!).sort((a, b) => a - b);
  return d[BUDGET_FRAMES >> 1]!;
}

/** Frame times kept (wall-clock ms): a few seconds at a high refresh rate. */
const FRAMES_KEPT = 600;

/** The draw rings of the worlds' near and far fields as GPU passes (level 0, the mesh rings, pieces, fine and coarse bricks). */
function voxelRingPasses(views: () => readonly VoxelChunkView[], applied: () => void): GpuPassHide[] {
  const near = (ring: 'level0' | 'meshRings' | 'pieces', name: string): GpuPassHide => ({
    category: 'near', ring, name,
    present: () => views().some((v) => v.nearRingDrawn(ring)),
    hide: (h) => {
      for (const v of views()) v.hideNearRing(ring, h);
      applied();
    },
  });
  const far = (which: 'fine' | 'coarse', name: string): GpuPassHide => ({
    category: 'far', ring: which === 'fine' ? 'fineBricks' : 'coarseBricks', name,
    present: () => views().some((v) => v.far.rings.drawn(which)),
    hide: (h) => {
      for (const v of views()) v.far.rings.hide(which, h);
      applied();
    },
  });
  return [near('level0', 'voxel level-0 surfaces'), near('meshRings', 'voxel level 1–2 meshes and seams'), near('pieces', 'voxel kit pieces'), far('fine', 'voxel fine bricks'), far('coarse', 'voxel coarse far nodes')];
}

/** Scratch for the eye handed to the fog windows. */

/** Where world `world`'s far field is solid at a page position (metres; null: the world is not drawn here, or nothing there). */
export function farSolidAt(draws: VoxelWorldDraws, world: string, x: number, y: number, z: number): { level: number; inside: boolean } | null {
  return draws.farOf(world)?.solidAt(x / VOXEL_SIZE_M, y / VOXEL_SIZE_M, z / VOXEL_SIZE_M) ?? null;
}

/** Scratch for {@link nearReachOf}: the eye in a far view's own frame. */
const reachEye = new THREE.Vector3();

/**
 * The farthest any of `fars`' near fields draws from a page position (metres; its near cover's farthest corner) in
 * picture `slot`, null where none draws. A structure grid's cover lies in its grid's frame, so the eye is taken into
 * each far view's frame through its root (placed under the grid's) before it is measured; the placing is rigid, so the
 * distance is the page's. Grids are kept: their near surfaces share the depth range the world's far hits are sorted
 * against.
 */
export function nearReachOf(fars: readonly Pick<VoxelFarView, 'cover' | 'root'>[], x: number, y: number, z: number, slot = 0): number | null {
  let reach: number | null = null;
  for (const f of fars) {
    // A grid placed since the last draw has not had its world matrix made yet; the far root never updates its own
    // matrix, so three makes its world matrix only when forced.
    f.root.updateWorldMatrix(true, false, true);
    const e = f.root.worldToLocal(reachEye.set(x, y, z));
    const r = f.cover.reachFrom(e.x, e.y, e.z, slot);
    if (r !== null) reach = Math.max(reach ?? 0, r);
  }
  return reach;
}

/**
 * The one mask of the levels `draws`' worlds are drawn at, as the stamped models' and plants' cut reads it (the scene
 * adapter's `voxelLevels`); `draws` a function where the page makes its draws again. `coverTints`: the page's ground
 * cover tints now (`CoverTintsHeld.now`), handed to the surfaces with the ends when the frame names none.
 */
export function drawnLevelsOf(draws: VoxelWorldDraws | (() => VoxelWorldDraws), coverTints?: () => ReadonlyMap<number, CoverTint> | undefined): VoxelDrawnLevels {
  const d = typeof draws === 'function' ? draws : () => draws;
  // A world whose near cover has not been sent yet has no mask (undefined): its models and plants are cut by distance
  // until the first cover, and what that cover finds drawn takes its place at once.
  const cover = (world: string) => ((c) => (c?.sent === true ? c : undefined))(d().farOf(world)?.cover);
  return { seen: (pictures) => d().pictures.seen(pictures), at: (world, x, y, z) => cover(world)?.levelAt(x, y, z), version: (world) => cover(world)?.version, setDrawEnds: (of, tints) => d().setDrawEnds(of, tints ?? coverTints?.()), nearReach: (x, y, z, slot) => nearReachOf(d().fars(), x, y, z, slot), arriving: () => d().pictures.any && !d().nearSettled() };
}

/** Each world's near water handed over to its far water round the eyes as they are now (voxel-fluid-handover.ts). True: a picture changes with it. */
function handWater(worlds: Iterable<WorldDraw>, looks: VoxelFluidLooks, eyes: readonly PictureEye[], now: number): boolean {
  for (const { slot, at } of eyes) looks.setEye(slot, at[0]!, at[2]!);
  let changed = false;
  for (const w of worlds) if (!w.shared) changed = w.view.handover?.frame(eyes, now) === true || changed;
  return changed;
}

/** A view's liquid, near and far, hidden as the measurement has it now (a world made while it is hidden starts hidden). */
function liquidHiddenIn(view: VoxelChunkView, hidden: boolean): void {
  view.liquids.setHidden(hidden);
  view.far.media.liquid?.setHidden(hidden);
}

export class VoxelWorldDraws {
  private readonly worlds = new Map<string, WorldDraw>();
  /** Where structure grids stand when told so over what their batches name (their objects moved): by draw name, kept until the draws are disposed (a grid drawn again stands there). */
  private readonly places = new Map<string, Pick<GridPlaceWire, 'position' | 'yawRad'>>();
  /** Batches waiting for the renderer (the adapter starts asynchronously) or for their draws to be made, oldest first. */
  private readonly waiting: Waiting[] = [];
  /** ms spent making and showing batches since the last animation frame. */
  private spent = 0;
  /** Batches made over more than one frame, the most frames one took, and the longest ms showing one took (its commit) and making a step of one. */
  readonly staging = { spread: 0, framesMax: 0, commitMsMax: 0, prepareMsMax: 0 };
  private readonly tickState = {
    frameTimes: [] as number[],
    unseen: [] as { e: Omit<VoxelEditToScreen, 'visibleMs' | 'frames'>; editAt: number }[],
    usesScratch: [] as ResidencyUse[],
    usesResult: { eye: [0, 0, 0], beside: [], uses: [], sight: null, sightViews: null } as { -readonly [K in keyof LooksUses]-?: Exclude<LooksUses[K], undefined> },
  };
  /** The pictures these worlds are shown in. */
  readonly pictures = new WorldPictures(this.worlds, () => this.opts.eye?.() ?? null);
  /** How their near surfaces are carved. */
  readonly relief = new WorldRelief(this.worlds, () => this.opts.applied?.());
  private raf: number | null = null;
  private disposed = false;
  readonly edits: VoxelEditToScreen[] = [];
  batches = 0;
  /** Batches applied and level-0 chunk draws replaced (shader-only included). */
  applied = 0;
  replaced = 0;
  /** The kits' meshes, and what stops hearing that more of them are there. */
  private readonly kits: { set: VoxelKitSet | null; unlisten: (() => void) | null } = { set: null, unlisten: null };
  /** The material tables and texture arrays every world draws with (voxel-world-looks.ts). */
  private readonly looks: WorldLooks;
  /** The liquid programs every world draws with (made with the first view; the records kept for it). */
  private fluidLooks: VoxelFluidLooks | null = null;
  private fluidRecords: readonly VoxelLookRecord[] = [];
  /**
   * A view's switches: whether gas draws as the density overlay, and whether liquid is hidden (a GPU measurement's
   * `fluids` hide).
   */
  private readonly shown = { gasOverlay: false, noLiquid: false };

  /** The near and far draws' entries in the page's GPU measurement (taken out on dispose). */
  private readonly unregister: (() => void)[] = [];
  /** Each world's occupancy walk blocks on the GPU (WebGPU only; voxel-walk-gpu.ts). */
  private readonly walks = new Map<string, VoxelWalkGpu>();
  /** Each world's sky heights by chunk column, as the batches bring them (every renderer: plain arrays). */
  private readonly skies = new Map<string, SkyColumns>();
  /** The page's lighting store: the query's, a bench's, or the level's tier's. */
  readonly lightStore: LightStoreChoice;
  /** The scene shadow link whose ground this page tells (taken back on dispose). */
  private groundLink: SceneShadowLink | null = null;
  private readonly ground = (x: number, z: number): number | null => this.groundAt(x, z);
  /** The lights these worlds bring to the scene: their sun heights, and the light volume or its stand-in. */
  readonly lights: VoxelWorldLights;
  /** Readers of the GPU walk ({@link readWalk}), the feed they get (0: none), the store's own read (the volume). */
  private readonly walkFed = { readers: 0, now: 0, made: 0 };
  private storeRead: (() => void) | null = null;
  /** The worlds lost with a graphics device: how often they were asked for again, whether that answer is still to come, and which they are. */
  private readonly again = { asked: 0, owed: false, worlds: [] as readonly string[] };

  /** The worlds' baked far light: what a bake of it is told, and its bakes read again (voxel-far-light-look.ts). */
  readonly farLight: WorldsFarLight;

  constructor(private readonly opts: VoxelWorldDrawsOptions) {
    const draws = this.worlds;
    this.farLight = new WorldsFarLight({
      scene: () => opts.scene(),
      renderer: () => opts.renderer(),
      lamps: () => opts.lamps?.() ?? null,
      on: opts.farLight !== undefined && pageFlagOn(pageSearch(), FAR_LIGHT_URL_PARAM),
      *worlds() {
        for (const [name, w] of draws) if (!w.shared) yield [name, w.view.far.light] as const;
      },
      ids: () => this.fluidRecords.flatMap((m) => (m.voxel === undefined ? [] : [m.voxel.id])),
      mode: () => opts.residency?.level()?.voxelBakedLight,
      again: () => opts.applied?.(),
    });
    const worlds = this.worlds;
    this.looks = new WorldLooks({
      opts,
      *surfaces() {
        for (const w of worlds.values()) if (!w.shared) yield w.surface;
      },
      renderer: () => this.opts.renderer() as unknown as LevelCopyRenderer | null,
      maxLayers: () => {
        const d = (this.opts.renderer() as unknown as { backend?: { device?: { limits?: { maxTextureArrayLayers?: number } } } } | null)?.backend?.device;
        return d?.limits?.maxTextureArrayLayers ?? VOXEL_POOL_MAX_LAYERS;
      },
      uses: () => this.materialUses(),
      meansGiven: () => this.volumeBounce(),
      problem: (code, message) => this.opts.onProblem?.(code, message),
      applied: () => this.opts.applied?.(),
    });
    this.lights = new VoxelWorldLights({
      opts,
      drawn: (name) => (name === undefined ? worlds.size > 0 : worlds.has(name)),
      eye: () => this.opts.eye?.() ?? null,
      drawsRound: (name, eye, metres) => {
        const w = worlds.get(name);
        return w !== undefined && drawsRound(w.view, eye, metres);
      },
      walks: this.walks,
      skies: () => this.skies.values(),
      look: (m) => this.looks.look(m),
      ground: (x, z) => this.groundAt(x, z),
      store: (tier) => {
        this.setLightStore(tier);
        return this.lightStore.current;
      },
      volumeMade: () => this.volumeBounce(),
      nearBaked: (name) => worlds.get(name)?.view.far.light.near ?? null,
      further: () => this.pictures.further,
      enter: (camera) => this.pictures.enter(camera),
    });
    this.lightStore = new LightStoreChoice(opts.lighting === true ? voxelLightStoreFromUrl(pageSearch()) : null);
    if (this.lightStore.query !== null) this.setLightStore({ tierOn: false, webgpu: false });
    this.unregister.push(
      gpuPassHides.register({ category: 'near', name: 'voxel near surfaces and kit pieces', present: () => [...this.worlds.values()].some((w) => w.view.count > 0), hide: (h) => this.showNear(!h) }),
      gpuPassHides.register({ category: 'far', name: 'voxel far field', present: () => [...this.worlds.values()].some((w) => w.view.far.nodes > 0), hide: (h) => this.showFar(!h) }),
      // The rings inside near and far, read apart only by a measurement by ring (each hides with its category too).
      ...voxelRingPasses(() => [...this.worlds.values()].map((w) => w.view), () => this.opts.applied?.()).map((p) => gpuPassHides.register(p)),
      gpuPassHides.register({ category: 'fluids', name: 'voxel liquid surfaces, near and far', present: () => [...this.worlds.values()].some((w) => w.view.liquids.triangles > 0 || (w.view.far.media.liquid?.quads ?? 0) > 0), hide: (h) => this.hideLiquid(h) }),
      gpuPassHides.register(this.relief.pass),
      // The walk's blocks are a share of the chunks drawn (a page a mixed block): the page's copy with the stream, the
      // GPU's against the walk's own row.
      residentBytes.register('voxelStream', () => {
        let n = 0;
        for (const g of this.walks.values()) n += g.table.bytes;
        for (const k of this.skies.values()) n += k.bytes;
        return n;
      }),
      // The material pool's three arrays on the GPU: the memory report's voxelMaterials row.
      residentBytes.register('voxelMaterials', () => this.looks.stats()?.bytes ?? 0),
      residentBytes.register('voxelWalk', () => {
        let n = 0;
        for (const g of this.walks.values()) n += g.gpuBytes;
        return n;
      }),
    );
    this.setKits(opts.kits ?? null);
    if (opts.materials !== undefined) this.setMaterials(opts.materials);
  }

  /**
   * The worlds' material tables from these records from now on: each open world's table is rewritten and uploaded
   * (nothing else changes); records whose looks read the same change nothing. False: nothing changed.
   */
  setMaterials(materials: readonly VoxelLookRecord[]): boolean {
    this.fluidRecords = materials;
    const fluids = this.fluidLooks?.setRecords(materials) === true;
    if (!this.looks.setLooks(materials)) {
      if (fluids) this.opts.applied?.();
      return fluids;
    }
    // The light volume's cells beside a material whose bounce colour or glow changed are written again.
    this.lights.volume?.looksChanged();
    this.looks.load(materials);
    this.opts.applied?.();
    return true;
  }

  /**
   * Each world's draw ends from `of` (the world's resolved draw at the level drawn; null: none known): its kit pieces'
   * end and band share, and its cover's reach, where the ground's cover tint is whole (it also stands for the clumps the
   * level leaves out). A structure grid draws with its world's surface. `coverTints`: the voxel materials' ground cover tints (by id, the same for every world; absent:
   * as they were), written to a surface's table only when the map is a new one.
   */
  setDrawEnds(of: (world: string) => Pick<ResolvedVoxelDraw, 'piecesEndM' | 'fadeBandShare' | 'coverReachM'> | null, coverTints?: ReadonlyMap<number, CoverTint>): void {
    const density = this.opts.residency?.level()?.groundCover ?? 1;
    for (const [name, w] of this.worlds) {
      if (w.shared) continue;
      const d = of(name);
      w.surface.pieceTint.setEnd(d?.piecesEndM ?? NO_PIECES_END_M, d?.fadeBandShare ?? 0);
      w.surface.setCoverReach(d?.coverReachM ?? NO_PIECES_END_M, density);
      if (w.view.handover !== null) w.view.handover.ringM = d?.coverReachM ?? null;
      if (coverTints !== undefined) w.surface.setCoverTints(coverTints);
    }
  }

  /** Shows or hides every world's near field draws (chunks, seams, kit pieces; nothing is rebuilt). */
  showNear(on: boolean): void {
    for (const w of this.worlds.values()) w.view.showNear(on);
    this.opts.applied?.();
  }

  /** The far node drawn at a world point (metres) of a world and whether the point is inside its solid (null: none drawn there; a coverage check). */
  /**
   * World `world`'s far view (undefined: the world is not drawn here): where its far field is solid (`solidAt`, cells)
   * and its near cover, the one mask of the levels its near field draws (`cover.levelAt`, page metres: what a stamped
   * object's model is cut by).
   */
  farOf(world: string): VoxelFarView | undefined {
    return this.worlds.get(world)?.view.far;
  }

  /** Every world's far view: its near cover and its far field. */
  fars(): VoxelFarView[] {
    return [...this.worlds.values()].map((w) => w.view.far);
  }

  /**
   * The box (metres, the page's) round the land `world`'s near field draws now, by its tops (null: it draws none): all
   * of a small world, and what lies round the focus of one that reaches past its near field.
   */
  landBox(world: string): THREE.Box3 | null {
    const box = landTopsBox(this.worlds.get(world)?.view.nearObjects() ?? []);
    return box.isEmpty() ? null : box;
  }

  /** Every world's near field and far field draws now (a measuring run draws them again, gpu-headroom.ts). */
  roots(): { readonly near: THREE.Object3D[]; readonly far: THREE.Object3D[] } {
    const worlds = [...this.worlds.values()];
    return { near: worlds.flatMap((w) => w.view.nearObjects()), far: worlds.map((w) => w.view.far.root) };
  }

  /** Shows or hides every world's far field draws (a picture of the near field alone; nothing is rebuilt). */
  showFar(on: boolean): void {
    for (const w of this.worlds.values()) w.view.far.setVisible(on);
    this.opts.applied?.();
  }

  /** Hides or shows every world's liquid, near and far (a GPU measurement's `fluids` hide; nothing is rebuilt). */
  hideLiquid(hidden: boolean): void {
    this.shown.noLiquid = hidden;
    for (const w of this.worlds.values()) liquidHiddenIn(w.view, hidden);
    this.opts.applied?.();
  }

  /** Every world draws its kit pieces from `set` from now on (each view as {@link VoxelChunkView.setKits}); meshes arriving later draw a frame. */
  setKits(set: VoxelKitSet | null): void {
    this.kits.unlisten?.();
    this.kits.set = set;
    // The views build their waiting pieces first (they subscribed before this): then a view drawing on demand draws them.
    this.kits.unlisten = set === null ? null : set.meshes.onLoaded(() => this.opts.applied?.());
    for (const w of this.worlds.values()) w.view.setKits(set);
    this.opts.applied?.();
  }

  /** The kit meshes' and textures' GPU bytes (every world draws from them). */
  /** A view built the pieces that waited for kit meshes (or took new kits): its draws' bytes and the kits' go back again. */
  private rebuilt(name: string): void {
    const w = this.worlds.get(name);
    if (w === undefined) return;
    w.coarse = w.view.coarseBytes();
    w.kits = this.kits.set?.meshes.gpuBytes() ?? 0;
    this.opts.report(name, w.view.chunkBytes(), w.coarse, w.kits);
  }

  /**
   * A batch from the simulation: shown now when the renderer can take it and its draws fit the frame's budget, else
   * made over the next frames and shown whole in one; later batches wait for it.
   */
  receive(b: ChunkDrawBatch): void {
    // Between a lost device and the worlds sent again a batch holds a change of draws no longer there.
    if (this.disposed || this.again.owed) return;
    this.batches++;
    // The see-through subjects' rooms are taken at once: they draw nothing of their own.
    if (b.rooms !== undefined) this.opts.rooms?.answer(b.world, b.rooms);
    if (b.closed === true) this.opts.rooms?.drop(b.world);
    this.waiting.push({ b, at: wallClock(), stage: null, ms: 0 });
    this.pump();
    this.loop();
  }

  /**
   * The graphics device was lost: every world's draws go, with all they kept on it alone, and what still comes is
   * dropped until the worlds are sent again ({@link restored}).
   */
  lost(): void {
    if (this.disposed) return;
    this.again.asked++;
    // Lost again before they were back: the same ones.
    if (this.worlds.size > 0) this.again.worlds = [...this.worlds.keys()];
    this.again.owed = true;
    this.closeAll();
    this.lights.lost();
  }

  /** Another device draws from now on: the worlds lost with the last one are asked for again, then the walk's blocks. */
  restored(): void {
    if (!this.again.owed || this.disposed) return;
    this.opts.again?.(this.again.asked);
    if (this.walkFed.readers === 0) return;
    this.walkFed.now = ++this.walkFed.made;
    this.opts.walkFeed?.(this.walkFed.now);
  }

  /** The batches from here on hold the worlds from the start: the answer to asking `n` (of an older one, the device lost again since, nothing is taken). */
  anew(n: number): void {
    if (n === this.again.asked) this.again.owed = false;
  }

  /**
   * Whether the worlds lost with a graphics device are as they were round the camera: each with its near field whole
   * (its cover comes with the last of it), and all settled there ({@link nearSettled}).
   */
  whole(): boolean {
    return !this.again.owed && this.again.worlds.every((name) => this.worlds.get(name)?.view.far.cover.whole === true) && this.nearSettled();
  }

  /**
   * Makes and shows waiting batches in order within what is left of this frame's budget (at least one draw where it
   * has any), and of what the frame has beside the page's other work unless an edit waits among them: the player
   * looks at that. Without animation frames (a test, a worker) every batch is shown whole at once.
   */
  private pump(): void {
    if (this.waiting.length === 0) return;
    threadProfiler.begin(VOXEL_DRAWS_SPAN);
    this.pumpWithin();
    threadProfiler.end(VOXEL_DRAWS_SPAN);
  }

  private pumpWithin(): void {
    const frames = typeof requestAnimationFrame === 'function';
    const interval = frameInterval(this.tickState.frameTimes);
    let left = frames ? voxelBatchFrameMs(interval) - this.spent : Infinity;
    if (left <= 0) return;
    if (frames && !this.waiting.some((w) => w.b.swaps.length > 0)) left = Math.min(left, pageGrantMs('voxelBatch', interval));
    const from = performance.now();
    let at = from;
    while (this.waiting.length > 0 && at - from < left) {
      const w = this.waiting[0]!;
      const shown = this.step(w, () => performance.now() - from < left);
      const now = performance.now();
      w.ms += now - at;
      at = now;
      if (!shown) break;
      this.waiting.shift();
    }
    this.spent += at - from;
    if (frames) frameArbiter.took('voxelBatch', at - from);
  }

  /** The median of the page's newest frame intervals (null: too few frames yet). */
  private readonly onTick = (): void => {
    this.raf = null;
    if (this.disposed) return;
    const now = wallClock();
    const frameTimes = this.tickState.frameTimes;
    frameTimes.push(now);
    if (frameTimes.length > FRAMES_KEPT) frameTimes.splice(0, frameTimes.length - FRAMES_KEPT);
    const unseen = this.tickState.unseen;
    if (unseen.length > 0) {
      for (const u of unseen) {
        const frames = frameTimes.filter((t) => t > u.editAt).length;
        this.edits.push(Object.freeze({ ...u.e, visibleMs: now - u.editAt, frames }));
      }
      unseen.length = 0;
      if (this.edits.length > EDITS_KEPT) this.edits.splice(0, this.edits.length - EDITS_KEPT);
    }
    this.spent = 0;
    this.pump();
    threadProfiler.begin(VOXEL_GRIDS_SPAN);
    this.storesFrame();
    threadProfiler.end(VOXEL_GRIDS_SPAN);
    this.lights.frame();
    // Fog's density windows: each world's round the pictures' eyes, in the tier's shape, the chunks touched read within
    // the arbiter's `fogWindow` slice. A structure grid's gas is in its world's window, inside the grid's box.
    const eyes = this.pictures.eyes();
    const seats = this.pictures.seats();
    if (seats.length > 0) {
      const fog = levelLighting(this.opts.residency?.level() ?? { lighting: 'low' }).fog;
      const r = this.opts.renderer() as unknown as FogWindowRenderer | null;
      threadProfiler.begin(FOG_WINDOW_SPAN);
      for (const w of this.worlds.values()) if (!w.shared) w.view.gases.windowFrame(r, seats, fog, wallClock);
      threadProfiler.end(FOG_WINDOW_SPAN);
    }
    // The far fog is handed over at the window's edge as it stands now (none: every far box drawn whole).
    for (const w of this.worlds.values()) if (!w.shared) w.view.farGasFrame();
    if (this.fluidLooks !== null && handWater(this.worlds.values(), this.fluidLooks, eyes, now)) this.opts.applied?.();
    // Cover keeps to the memory the drawn level's tier gives it (the memory budget table's `voxelCover` entry).
    this.opts.cover?.()?.setBudget(memoryBudgetBytes(this.opts.residency?.level() ?? {}, 'voxelCover'));
    this.looks.frame(now);
    if (this.worlds.size > 0 || this.waiting.length > 0) this.loop();
  };

  private loop(): void {
    if (this.raf !== null || this.disposed || typeof requestAnimationFrame !== 'function') return;
    this.raf = requestAnimationFrame(this.onTick);
  }

  /** The volume's bounce colours: the looks' colours times their textures' means (the pool's, read from the files). */
  private volumeBounce(): void {
    this.lights.volume?.setBounceMeans(this.looks.bounceMeans());
    // The far glows read the same means: each far field draws its palette again.
    for (const w of this.worlds.values()) w.view.far.glowChanged();
  }

  /**
   * What the far fields read of the looks: every material's far glow by the light volume's rule, and the looks and
   * texture means the bricks' provisional colours read before their first palette, both as of now.
   */
  private readonly farLooks: FarLooks & { glows(): FarGlowPalette } = {
    look: (m) => this.looks.look(m),
    means: () => this.looks.bounceMeans(),
    glows: () => farGlowPalette((m) => this.looks.look(m), this.looks.bounceMeans()),
  };

  /** The eyes (the pictures' cameras; world metres) and every world's drawn surfaces with their materials (null: no eye yet). */
  private materialUses(): LooksUses | null {
    const [eye, ...beside] = this.pictures.eyes().map((e) => e.at);
    if (eye === undefined) return null;
    const out = this.tickState.usesResult;
    out.eye = eye;
    out.beside = beside;
    out.sight = this.pictures.sight();
    out.sightViews = this.pictures.sightViews();
    if (this.worlds.size === 1) {
      for (const w of this.worlds.values()) {
        if (!w.shared) {
          out.uses = w.view.materialUses();
          return out;
        }
      }
    }
    const uses = this.tickState.usesScratch;
    uses.length = 0;
    for (const w of this.worlds.values()) {
      if (!w.shared) {
        const list = w.view.materialUses();
        for (let i = 0; i < list.length; i++) uses.push(list[i]!);
        continue;
      }
      // A structure grid's chunks lie in its own frame: placed by its root to where its world draws them.
      const list = w.view.materialUses();
      for (let i = 0; i < list.length; i++) uses.push(placedUse(list[i]!, w.view.root));
    }
    out.uses = uses;
    return out;
  }

  /** The worlds' stores on the GPU that are changing their size (near, far and the light's walk), filled for a frame ({@link STORE_COPY_BYTES} between them). */
  private storesFrame(): void {
    const r = this.opts.renderer() as unknown as VoxelGridRenderer | null;
    let bytes = STORE_COPY_BYTES;
    for (const w of this.worlds.values()) {
      if (!w.shared) bytes -= w.surface.gridRoom.frame(r, bytes).bytes;
      bytes -= w.view.far.trimmer.frame(bytes);
    }
    this.farLight.frame(r);
    for (const g of this.walks.values()) bytes -= g.frame(bytes);
  }

  /**
   * Every world's near grid texture replaced by a larger one now, as when it fills (a check: draws made before the
   * replacement read the new texture); each world's grid regions after.
   */
  growGrids(): Record<string, number> {
    const r = this.opts.renderer();
    const out: Record<string, number> = {};
    if (r === null) return out;
    for (const [name, w] of this.worlds) {
      if (w.shared) continue;
      w.surface.grids.grow(r as unknown as VoxelGridRenderer);
      out[name] = w.surface.grids.capacity;
    }
    return out;
  }

  /** The voxel light volume (null: the store is not the volume, or not made yet). */
  lightVolume(): VoxelLightVolume | null {
    return this.lights.volume;
  }

  /**
   * Whether the light round the camera has settled, as a scene's readiness waits for it: with the volume as the store,
   * once its world is drawn and lit round the eye; with any other store (its tier draws none, WebGL 2, `?voxelLight=off`)
   * there is nothing to wait for.
   */
  nearLightSettled(): boolean {
    if (this.opts.lighting !== true || this.lightStore.current !== 'volume') return true;
    return this.lights.drawsVolumeWorld() && this.lights.volume?.progress().nearSettled === true;
  }

  /**
   * Whether what is drawn round the camera is settled, as a scene's ready waits for it: the light ({@link
   * nearLightSettled}) and the near materials' textures (never ready over flat near materials; a full pool's fallbacks
   * count as settled). With several pictures also the ground of each: one just added has none of its own at first.
   */
  nearSettled(): boolean {
    return this.nearLightSettled() && this.looks.ready() && this.pictures.grounded;
  }

  /** Fog drawn by its density (an editor's overlay) or as a game draws it, in every world's views now and those made later. */
  setGasOverlay(on: boolean): void {
    this.shown.gasOverlay = on;
    for (const w of this.worlds.values()) w.view.gases.setOverlay(on);
    this.opts.applied?.();
  }

  /** The sun march off (true) or back to the tier's (a page hook's comparison). */
  setSunOff(off: boolean): void {
    this.lights.sun?.setOff(off);
    this.opts.applied?.();
  }

  /** The sun field's CPU reference at a world point (null: no field; a check of what the compute pass writes). */
  sunProbe(p: readonly number[], eye?: readonly number[]): ReturnType<SunFieldHost['field']['probe']> | null {
    return this.lights.sun?.field.probe(p, eye) ?? null;
  }

  /** The sun field as drawn (null: none on this page). */
  sunStats(): { readonly steps: number; readonly waiting: readonly number[]; readonly farHeld: number; readonly marching: number; readonly farNodes: number; readonly nearOrigin: readonly number[]; readonly farOrigin: readonly number[]; readonly bytes: number; readonly topMax: number; readonly stats: Record<string, number> } | null {
    const s = this.lights.sun;
    return s === null ? null : { steps: s.steps, waiting: [...s.field.waiting], farHeld: s.field.far.held, marching: s.field.marching, farNodes: s.field.far.count, nearOrigin: s.field.near.origin, farOrigin: s.field.far.window.origin, bytes: s.field.bytes, topMax: Math.max(s.field.near.topMax, s.field.far.window.topMax), stats: { ...s.field.stats } };
  }

  /**
   * A world's draws, made with its first batch. A structure grid's (`place`) are a view under a root at its place,
   * turned by its yaw (its chunks and seams placed below it in the grid's frame; what reads the world, the cull tests
   * and the shadow casters' reports, reads through it), drawing with its world's surface (one material set and grid
   * store for every grid) and putting its kit pieces into its world's piece batches, turned and placed there: grids add
   * their chunks' surfaces to the frame's draws, never a draw a kind a grid. Its world's draws are made first.
   */
  private world(name: string, edge: number, scene: THREE.Scene, renderer: VoxelGridRenderer, place?: GridPlaceWire): WorldDraw {
    let w = this.worlds.get(name);
    if (w !== undefined) return w;
    if (place !== undefined) {
      const base = this.world(place.world, edge, scene, renderer);
      const webgpu = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true;
      const shadows = this.opts.shadows === true && voxelShadowsFromUrl(pageSearch());
      const link = shadows ? sceneShadowsOf(scene) : null;
      const grid = chunkGrid(edge as ChunkEdge);
      const origin = new FloatingOrigin({ grid });
      const view = new VoxelChunkView({ grid, origin, surface: base.surface, renderer, kits: this.kits.set, fluids: this.fluids(), fastPaths: webgpu && voxelPathsFromUrl(pageSearch()), liquid: voxelLiquidFromUrl(pageSearch()), gas: voxelGasFromUrl(pageSearch()), shadows, staticShadows: link?.revision ?? null, farVisibility: farVisibilityFromUrl(pageSearch()), farGlows: this.farLooks.glows, farLooks: this.farLooks, sharedPieces: base.view.pieces, sharedGround: base.view.ground, gasChanged: () => this.worlds.get(place.world)?.view.gases.gridChanged(place.grid) });
      view.rebuilt = () => this.rebuilt(name);
      liquidHiddenIn(view, this.shown.noLiquid);
      view.gases.setOverlay(this.shown.gasOverlay);
      view.root.name = `voxel-world ${name}`;
      const at = this.places.get(name) ?? place;
      view.root.position.set(at.position[0], at.position[1], at.position[2]);
      view.root.quaternion.setFromAxisAngle(GRID_UP, at.yawRad);
      scene.add(view.root);
      // Placed before any draw reports where it stands.
      view.root.updateMatrixWorld(true);
      const decals = voxelWorldDecalsOf(scene);
      view.setDecalLayers(decals?.layersOf(place.world));
      view.setDecalSurfaces(decals?.surfaces ?? null);
      const unlink = decals?.onChange((world) => {
        if (world !== place.world) return;
        view.setDecalLayers(decals.layersOf(place.world));
        this.opts.applied?.();
      }) ?? ((): void => undefined);
      this.worlds.set(name, (w = { view, surface: base.surface, shared: true, coarse: 0, kits: 0, relief: null, unlink, casters: portalCastersOf(view, origin, shadows, link), grid: { world: place.world, id: place.grid, position: [at.position[0], at.position[1], at.position[2]], yawRad: at.yawRad, box: { ...place.box } } }));
      this.pictures.show(view);
      // Its box is known before any of its chunks: the world's fog gives way inside it from now on.
      base.view.gases.gridChanged(place.grid);
      return w;
    }
    const grid = chunkGrid(edge as ChunkEdge);
    const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: this.looks.look, blendMetres: voxelWorldDecalsOf(scene)?.blendOf(name) ?? voxelWorldBlendMetres(null) });
    this.looks.give(surface);
    // Per-draw programs on WebGPU only: WebGL 2 keeps the one program it drew with.
    const webgpu = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend === true;
    const shadows = this.opts.shadows === true && voxelShadowsFromUrl(pageSearch());
    const link = shadows ? sceneShadowsOf(scene) : null;
    if (link !== null && link.ground === null) {
      link.ground = this.ground;
      this.groundLink = link;
    }
    const origin = new FloatingOrigin({ grid });
    const view = new VoxelChunkView({ grid, origin, surface, renderer, kits: this.kits.set, fluids: this.fluids(), fastPaths: webgpu && voxelPathsFromUrl(pageSearch()), liquid: voxelLiquidFromUrl(pageSearch()), gas: voxelGasFromUrl(pageSearch()), groundDepth: groundDepthFromUrl(pageSearch()), shadows, staticShadows: link?.revision ?? null, farVisibility: farVisibilityFromUrl(pageSearch()), farGlows: this.farLooks.glows, farLooks: this.farLooks, ...(this.opts.farSeen !== undefined && farFeedbackFromUrl(pageSearch()) ? { onFarSeen: (seen: FarSeenWire) => this.opts.farSeen!(name, seen) } : {}), ...(this.opts.fineUnavailable !== undefined ? { onFineUnavailable: () => this.opts.fineUnavailable!(name) } : {}), ...((t) => (t !== null ? { fineTexture: t } : {}))(fineTextureFromUrl(pageSearch())) });
    view.rebuilt = () => this.rebuilt(name);
    liquidHiddenIn(view, this.shown.noLiquid);
    view.gases.setOverlay(this.shown.gasOverlay);
    view.far.light.setSource(this.opts.farLight?.(name) ?? null);
    const sunField = this.lights.open(name, edge, scene);
    if (sunField !== null)
      view.far.nodesChanged = (added, removed) => {
        for (const k of removed) sunField.farRemoved(`${name}|${k}`);
        for (const a of added) sunField.farAdded(`${name}|${a.key}`, a.node, a.bricks);
      };
    view.root.name = `voxel-world ${name}`;
    scene.add(view.root);
    view.ground?.drawIn(scene);
    view.root.updateMatrixWorld(true);
    const { warm, warmCarving } = this.opts;
    const to = warm ?? warmCarving;
    if (to !== undefined) view.warm((d) => to(d), warm === undefined);
    const decals = voxelWorldDecalsOf(scene);
    view.setDecalLayers(decals?.layersOf(name));
    view.setDecalSurfaces(decals?.surfaces ?? null);
    // The world's object changed its layers or blend: both are draw data (no remesh; the blend a uniform).
    const unlink = decals?.onChange((world) => {
      if (world !== name) return;
      view.setDecalLayers(decals.layersOf(name));
      surface.setBlendMetres(decals.blendOf(name));
      this.opts.applied?.();
    }) ?? ((): void => undefined);
    this.worlds.set(name, (w = { view, surface, shared: false, coarse: 0, kits: 0, relief: null, unlink, casters: portalCastersOf(view, origin, shadows, link) }));
    view.gases.setGrids(() => fogGrids(this.worlds.values(), name, origin));
    this.pictures.show(view);
    return w;
  }

  /**
   * A structure grid's draws (`name`, its draw name) stand at `place` from now on: its object was moved or turned.
   * Its surfaces move with their root at once and its kit pieces are placed again in its world's batches; nothing is
   * read or derived again. A grid not drawn yet is drawn there when its first batch comes.
   */
  placeGrid(name: string, place: Pick<GridPlaceWire, 'position' | 'yawRad'>): void {
    this.places.set(name, { position: [place.position[0], place.position[1], place.position[2]], yawRad: place.yawRad });
    const w = this.worlds.get(name);
    if (w === undefined || !w.shared) return;
    // Its floors' cover moves with it.
    if (w.grid !== undefined) this.opts.cover?.()?.place(name, { world: w.grid.world, position: [place.position[0], place.position[1], place.position[2]], yawRad: place.yawRad });
    w.view.root.position.set(place.position[0], place.position[1], place.position[2]);
    w.view.root.quaternion.setFromAxisAngle(GRID_UP, place.yawRad);
    w.view.placed();
    if (w.grid !== undefined) {
      w.grid.position = [place.position[0], place.position[1], place.position[2]];
      w.grid.yawRad = place.yawRad;
      this.worlds.get(w.grid.world)?.view.gases.gridChanged(w.grid.id);
    }
    this.opts.applied?.();
  }

  /** A world's sky heights (null: none arrived yet). */
  sky(world: string): SkyColumns | null {
    return this.skies.get(world) ?? null;
  }

  /**
   * The ground under world point (x, z) in metres: the top of the highest solid cell there that a world drawn here
   * knows (null: none knows the column, or nothing is solid in it).
   */
  groundAt(x: number, z: number): number | null {
    let top: number | null = null;
    for (const k of this.skies.values()) {
      const h = k.heightAt(Math.floor(x / VOXEL_SIZE_M), Math.floor(z / VOXEL_SIZE_M));
      if (h !== null && h > SKY_NONE && (top === null || h * VOXEL_SIZE_M > top)) top = h * VOXEL_SIZE_M;
    }
    return top;
  }

  /**
   * The lighting store from now on: one a bench or a check names (it compares the stores on one page without loading
   * it again; the tier no longer decides), or the tier's (each frame, unless the page's query or a bench named one).
   */
  setLightStore(choice: VoxelLightStore | { tierOn: boolean; webgpu: boolean }): void {
    const store = this.lightStore.next(choice);
    if (this.opts.lighting !== true || store === null || store === this.lightStore.current) return;
    this.lightStore.current = store;
    if (store === 'volume') this.storeRead ??= this.readWalk();
    else {
      this.lights.unseat();
      this.storeRead?.();
      this.storeRead = null;
    }
  }

  /**
   * A reader of the worlds' GPU walks from now on (the light volume, a bench's check), until the call it returns: while
   * there is one, the batches carry walk blocks; the first reader gets every block known, sent again; when the last
   * goes, every world's walk is released and the batches carry none.
   */
  readWalk(): () => void {
    if (this.walkFed.readers++ === 0) {
      this.walkFed.now = ++this.walkFed.made;
      this.opts.walkFeed?.(this.walkFed.now);
    }
    let done = false;
    return () => {
      if (done || this.disposed) return;
      done = true;
      if (--this.walkFed.readers > 0) return;
      this.walkFed.now = 0;
      for (const g of this.walks.values()) g.dispose();
      this.walks.clear();
      this.opts.walkFeed?.(0);
    };
  }

  /** The walk feed the batches are asked for now (0: no reader, none). */
  get walkFeed(): number {
    return this.walkFed.now;
  }

  /** A world's occupancy walk on the GPU (null: none yet, or not WebGPU). */
  walk(world: string): VoxelWalkGpu | null {
    return this.walks.get(world) ?? null;
  }

  /** A batch's walk blocks into its world's GPU walk (WebGL 2: none, the blocks are dropped; another feed's: dropped). */
  private applyWalk(world: string, wires: ChunkDrawBatch['walk'], feed: number | undefined): void {
    if (wires === undefined || wires.length === 0 || feed !== this.walkFed.now || feed === 0) return;
    let g = this.walks.get(world);
    if (g === undefined) {
      const r = this.opts.renderer();
      const device = r === null ? null : fineDeviceOf(r);
      if (device === null) return;
      g = new VoxelWalkGpu(device as ConstructorParameters<typeof VoxelWalkGpu>[0]);
      this.walks.set(world, g);
    }
    const v = world === this.lights.volumeWorld ? this.lights.volume : null;
    const was = v?.beforeWalk(g.table, wires) ?? null;
    g.apply(wires);
    if (was !== null) v!.afterWalk(g.table, was);
  }

  private close(name: string): void {
    this.opts.cover?.()?.close(name);
    this.lights.close(name);
    this.walks.get(name)?.dispose();
    this.walks.delete(name);
    this.skies.delete(name);
    const w = this.worlds.get(name);
    if (w === undefined) return;
    for (const q of this.waiting) if (q.stage?.view === w.view) q.stage.discard();
    this.worlds.delete(name);
    // A grid gone: its box's texels hold the world's gas again.
    if (w.grid !== undefined) this.worlds.get(w.grid.world)?.view.gases.gridChanged(w.grid.id);
    w.unlink();
    w.casters?.dispose();
    w.view.root.removeFromParent();
    w.view.dispose();
    if (!w.shared) w.surface.dispose();
  }

  /**
   * Makes more of a waiting batch's draws while `more()` says so and shows the batch once they are all made; true
   * when it was shown. False also while the renderer or the scene is not there yet (nothing was made).
   */
  private step(q: Waiting, more: () => boolean): boolean {
    const b = q.b;
    if (b.closed === true) {
      this.close(b.world);
      this.opts.applied?.();
      return true;
    }
    if (q.stage === null) {
      const scene = this.opts.scene();
      const renderer = this.opts.renderer();
      if (scene === null || renderer === null) return false;
      q.stage = new VoxelBatchStage(this.world(b.world, b.edge, scene, renderer, b.place).view, b);
    }
    const t0 = performance.now();
    const ready = q.stage.prepare(more);
    this.staging.prepareMsMax = Math.max(this.staging.prepareMsMax, performance.now() - t0);
    if (!ready) return false;
    const w = this.worlds.get(b.world)!;
    if (b.place !== undefined && w.grid !== undefined && !sameBox(w.grid.box, b.place.box)) {
      // A regenerate changed the structure's box: the world's fog gives way in the new one.
      w.grid.box = { ...b.place.box };
      this.worlds.get(w.grid.world)?.view.gases.gridChanged(w.grid.id);
    }
    if (b.relief !== undefined) this.relief.told(w, b.relief);
    if (b.shut !== undefined) w.casters?.set(b.shut);
    this.lights.comes(b);
    if (b.world === this.lights.volumeWorld && this.lights.volume !== null) {
      for (const c of b.chunks) if ((c.level ?? 0) === 0) this.lights.volume.chunkGrid(c.cx, c.cy, c.cz, ...volumeChunkArgs(c));
    }
    if (b.place === undefined) for (const c of b.chunks) if ((c.level ?? 0) === 0 && (c.kind === 'remove' || c.solidKey !== undefined)) w.view.far.light.near.grid(c.cx, c.cy, c.cz, c.kind === 'remove' ? null : c.solidKey!);
    this.applyWalk(b.world, b.walk, b.walkFeed);
    if (b.sky !== undefined) {
      let k = this.skies.get(b.world);
      if (k === undefined) this.skies.set(b.world, (k = new SkyColumns(b.edge)));
      k.apply(b.sky);
      this.lights.sun?.skyChanged(b.sky);
    }
    const t1 = performance.now();
    const done = q.stage.commit();
    this.staging.commitMsMax = Math.max(this.staging.commitMsMax, performance.now() - t1);
    if (q.stage.steps > 1) this.staging.spread++;
    this.staging.framesMax = Math.max(this.staging.framesMax, q.stage.steps);
    // The cover, after the chunks it grows on; a structure grid's in its frame, placed where the grid stands now.
    if (b.cover !== undefined) {
      const at = b.place === undefined ? undefined : (this.places.get(b.world) ?? b.place);
      this.opts.cover?.()?.receive(b.world, b.edge, b.cover, at === undefined ? undefined : { world: b.place!.world, position: [at.position[0], at.position[1], at.position[2]], yawRad: at.yawRad });
    }
    this.replaced += done.chunkBytes.length / 4;
    this.applied++;
    const was = [w.coarse, w.kits];
    w.coarse = done.coarseBytes;
    w.kits = this.kits.set?.meshes.gpuBytes() ?? 0;
    if (done.chunkBytes.length > 0 || was[0] !== w.coarse || was[1] !== w.kits) this.opts.report(b.world, done.chunkBytes, w.coarse, w.kits);
    this.opts.applied?.();
    const applyMs = q.ms + performance.now() - t0;
    const hopMs = q.at - b.sentAt;
    for (const s of b.swaps) {
      this.tickState.unseen.push({ e: { world: b.world, groups: s.groups, sections: s.sections, chunks: s.chunks, swapMs: s.ms, hopMs, applyMs }, editAt: b.sentAt - s.ms });
    }
    return true;
  }

  /** What is drawn (diagnostics and tests). */
  stats(): { worlds: Record<string, VoxelWorldDrawStats>; batches: number; applied: number; replaced: number; waiting: number; staging: VoxelWorldDraws['staging'] } {
    const worlds: Record<string, VoxelWorldDrawStats> = {};
    for (const [name, { view, surface, relief }] of this.worlds) worlds[name] = { chunks: view.count, levels: view.levelCounts(), seams: view.seamCount, triangles: view.triangles, seamTriangles: view.seamTriangles, gas: { eyeInside: view.gases.eyeRun !== null, overlay: view.gases.overlay, window: view.gases.window === null ? null : { texelM: view.gases.window.texelM, size: view.gases.window.size, gasChunks: view.gases.window.gasChunks, gpuBytes: view.gases.window.bytes(), boxMin: (view.gases.window.box.value as THREE.Vector4).toArray().slice(0, 3), eye: [...view.gases.window.eyeM], gasBounds: view.gases.window.gasBounds(), known: [...view.gases.window.known()].map((c) => c.join(',')), ...view.gases.window.stats } }, liquid: { triangles: view.liquids.triangles, quads: view.liquids.quads }, instances: view.instances, kitInstances: view.instances, shutCasters: this.worlds.get(name)?.casters?.count ?? 0, pieceDraws: view.pieceDraws, pieceDrawsInView: view.pieceDraws === 0 ? 0 : view.pieces.drawsInView, piecesInView: view.pieceDraws === 0 ? 0 : view.pieces.instancesInView, ground: view.ground?.stats() ?? null, meshBuilds: view.meshBuilds, shaderSets: view.shaderSets, paths: view.pathCounts(), tableUploads: surface.tableUploads, tableMs: surface.tableMs, blendM: surface.blendMetres, textured: surface.textured, materialPool: this.looks.stats(), texelDensity: this.looks.density, relief: relief === null ? null : { n: relief.n, radiusM: relief.radius * VOXEL_SIZE_M, displace: this.relief.displace, carved: view.reliefStats() }, far: { nodes: view.far.nodes, bricks: view.far.bricks, water: view.far.media.liquid === null ? null : { nodes: view.far.media.liquid.nodes, quads: view.far.media.liquid.quads }, fog: view.far.media.gas === null ? null : { nodes: view.far.media.gas.nodes, boxes: view.far.media.gas.boxes, gpuBytes: view.far.media.gas.bytes }, triangles: view.far.triangles, draws: view.far.draws, gpuBytes: view.far.bytes, trims: view.far.trimmer.trims, moved: { ...view.far.trimmer.moved }, covered: view.far.coveredNodes, cover: { hidden: view.far.coverState.covered, edge: view.far.coverState.edge }, pass: view.far.brickPass, visibilityBytes: view.far.visibilityBytes, feedback: view.far.feedbackStats, light: view.far.light.state, fine: view.far.fineState, fineBaked: { drawn: [...view.far.fineDrawn], read: view.far.fineBakedIn } } };
    return { worlds, batches: this.batches, applied: this.applied, replaced: this.replaced, waiting: this.waiting.length, staging: { ...this.staging } };
  }

  /** Whether a world shown may come to hold a liquid or a gas (`interactive`: one that movers clear): its records have one. */
  private expects(use: 'liquid' | 'gas' | 'interactive'): boolean {
    return this.worlds.size > 0 && this.fluidRecords.some((m) => (use === 'interactive' ? m.voxel?.gas?.interactive === true : m.voxel?.use === use));
  }

  /** The page's liquid programs, made with the first view (the material library is the adapter's, there by then). */
  private fluids(): VoxelFluidLooks {
    if (this.fluidLooks === null) {
      const library = this.opts.fluid?.() ?? null;
      this.fluidLooks = new VoxelFluidLooks(library, (id) => voxelStandInLook(id).colour, this.opts.fluidAnimated !== false);
      this.fluidLooks.setRecords(this.fluidRecords);
      // The underwater view and the listener ask these worlds where the eye stands in their liquid.
      if (library !== null) this.unregister.push(library.underwater.watch((at) => this.liquidEye(at), () => this.fluidLooks?.built === true, () => this.expects('liquid')));
      // Fog's march draws the gas of these worlds' views (a structure grid's gas is drawn in its world's window).
      const worlds = this.worlds;
      if (library !== null)
        this.unregister.push(
          library.fogMarch.watch(function* () {
            for (const w of worlds.values()) if (!w.shared) yield w.view.gases;
          }, { gas: () => this.expects('gas'), interactive: () => this.expects('interactive') }),
        );
    }
    return this.fluidLooks;
  }

  /** The liquid at a world point (the eye) in these worlds' drawn chunks: one holding it, else the highest surface just under it. */
  private liquidEye(at: THREE.Vector3): FluidEyeAnswer | null {
    let best: { inside: boolean; material: number; surfaceY: number } | null = null;
    for (const w of this.worlds.values()) {
      const a = w.view.liquidEye(at);
      if (a === null) continue;
      if (a.inside || best === null || a.surfaceY > best.surfaceY) best = a;
      if (a.inside) break;
    }
    return best === null || this.fluidLooks === null ? null : { ...best, fluid: this.fluidLooks.fluidOf(best.material) };
  }

  /** Every world's draws, what waits to be shown and the material pool go. */
  private closeAll(): void {
    for (const name of [...this.worlds.keys()]) this.close(name);
    // Walks and sky heights of worlds whose draws never came (a batch's blocks arrive before its first draw).
    for (const g of this.walks.values()) g.dispose();
    this.walks.clear();
    this.skies.clear();
    for (const q of this.waiting) q.stage?.discard();
    this.waiting.length = 0;
    this.looks.dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.unregister.splice(0)) off();
    if (this.groundLink?.ground === this.ground) this.groundLink.ground = null;
    this.groundLink = null;
    this.lights.dispose();
    if (this.raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf);
    this.kits.unlisten?.();
    this.kits.unlisten = null;
    this.closeAll();
    this.fluidLooks?.dispose();
    this.farLight.dispose();
    this.fluidLooks = null;
  }
}
