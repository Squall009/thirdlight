/**
 * The `voxelWorld` component: a scene entity that names one of the
 * project's voxel worlds (`voxels/<world>/`) and how it streams while the
 * scene is loaded (scenes change with `ctx.scenes.load/unload`).
 *
 * Every setting but the world is optional; absent, the voxel format's own
 * defaults apply (`@thirdlight/voxel`: the load ring, the collision ring,
 * the derive section edge and the saved-fields mask), so a default changed
 * there reaches every world that did not choose its own. Distances here are
 * metres; the voxel package counts cells of `VOXEL_SIZE_M`.
 *
 * - `ring`: chunks load within `loadRadius` across the ground and
 *   `loadHeight` above and below the focus, and stay until past
 *   `unloadRadius` / `unloadHeight` (the hysteresis; absent: the load
 *   distance plus the default ring's gap; never less than the load distance).
 * - `collision`: loaded chunks have physics bodies only within `radius`
 *   across the ground and `height` above and below a focus (never past the
 *   load ring, which holds the chunks).
 * - `levels`: the coarser levels of the world are drawn past `level0`
 *   (full detail, 0.5 m cells, within it), level 1 (1 m cells) to `level1`,
 *   level 2 (2 m cells) past that to the load ring. Level 0 is also the
 *   detail-piece ring: kit pieces are drawn where level 0 is and nowhere
 *   else. Level 0 always reaches at least as far as a chunk keeps its
 *   collider (the collision radius and the voxel format's hysteresis): the
 *   voxel package widens it. `relief`: walls, floors and ceilings within
 *   it of the camera are drawn carved to their materials' heights (fading
 *   to flat at it; 0: none); how finely is the quality level's
 *   (`voxelRelief`, 0 on every tier unless the level sets it), so a level
 *   without it draws them flat at any distance. Never past `level0`.
 * - `quality`: per quality level id, how the distances above change at that
 *   level: `scale` (every distance times it, in place of the level's own
 *   `voxelRings` scale), or distances of its own (`ring`, `collision`,
 *   `levels`, metres, each one set replacing the scaled one). A level the
 *   scene does not name scales by its own `voxelRings` (absent: its tier's).
 *   No ring distance is fixed anywhere else: the voxel package's defaults
 *   apply only where a scene leaves a distance out.
 * - `sectionEdge`: the edge (cells) of the sections a chunk is derived in.
 * - `savedFields`: which fields of a runtime change a game save keeps
 *   (the overlay's saved-fields mask; the rest is dropped on quit).
 * - `decalLayers`: the decal layers the world's surfaces and kit pieces are
 *   in, as any drawn object's (absent: every layer). A draw setting only:
 *   it never changes how the world streams.
 * - `blendMetres`: metres over which neighbouring voxel materials blend
 *   where neither sets its own `voxel.blendMetres` (absent: the engine's,
 *   `VOXEL_MATERIAL_LIMITS.blendMetresDefault`); where two meet the smaller
 *   wins. A draw setting too: shader data, no remesh.
 * - `bakeLevel`: how fine the world's far cache bakes its bricks, as the
 *   metres of a cell at its finest baked level: 2 (absent: the far cache's
 *   own levels), 1 or 0.5 (those levels baked too). The cache is the
 *   world's: a world two scenes name is baked to the finer of their levels,
 *   an export ships the levels down to it, and every scene drawing the world
 *   draws what its cache holds (a scene asking 2 m of a world another scene
 *   baked to 0.5 m draws the baked bricks too).
 * - `fineBuild`: whether the fine bricks past the detail ring the bake does
 *   not hold are built while playing: `off` (absent) or `compute` (on the
 *   GPU, WebGPU only). Past the detail ring a world draws 0.5 m bricks where
 *   they are baked round the camera or built, else its level-1/2 mesh rings:
 *   a world baked to 1 m or 2 m keeps the rings unless this is `compute`
 *   and the renderer can, and WebGL 2 builds nothing.
 * - `sea`: the world's sea, `{ level, material }` (metres; a liquid's voxel
 *   material id): the open water connected to the world's edge below the
 *   level. Its cells are composed where chunks are read, from the world's
 *   sea mask (a bit a 2 m column, rebuilt from the voxels), never written
 *   as region files; a basin below the level the sea does not reach stays
 *   dry. The sea is a source: the settle fills a breach from it.
 * - `waterTable`: the world's water table, `{ level, material }`: a cell
 *   the world as shipped holds as ground that a dig at run time opens below
 *   the level fills with that liquid (a source); the world's own open cells
 *   stay dry, and in the editor only a stroke made with its preview on
 *   fills. Independent of the sea: either, both or neither.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import { DEFAULT_QUALITY_LEVELS, levelVoxels, QUALITY_LEVEL_ID_RE, qualityLevelOf, VOXEL_RING_SCALE_MAX, VOXEL_RING_SCALE_MIN, type DrawnQualityLevel, type QualityLevelConfig } from './quality-levels';
import { DEFAULT_COLLISION_RING, DEFAULT_FAR_BAKE_LEVEL_M, DEFAULT_LEVEL_RINGS, FAR_BAKE_LEVELS_M, isFarBakeLevelM, DEFAULT_RELIEF_RADIUS_CELLS, DEFAULT_SAVED_FIELDS, DEFAULT_SECTION_EDGE, DEFAULT_STREAM_RING, PLANE_BIT, SECTION_EDGES, VOXEL_PLANES, VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE, type FarBakeLevelM, type FarFieldMode, type SectionEdge, type VoxelPlane } from '@thirdlight/voxel';
import { validateDecalLayerMask } from './decals';
import { isVoxelBlendMetres, VOXEL_MATERIAL_LIMITS } from './voxel-materials';
import type { ModelErrorV2 } from './errors';
import { STREAMING_RADIUS_LIMITS } from './streaming-limits';
import { resolveVoxelDraw, type ResolvedVoxelDraw } from './voxel-draw';

/**
 * The Problems code of a voxel world whose far cache the backend is still building: an export ships without it, a
 * Play draws nothing past the rings until it lands (the far field then holds no scene's ready).
 */
export const VOXEL_FAR_CACHE_BUILDING_PROBLEM = 'voxel_far_cache_building';

/**
 * The project settings key of the most voxel workers a page of the game runs (absent: the engine's count, the machine's
 * threads less three, at most `VOXEL_WORKERS_CAP`). It only lowers that count.
 */
export const VOXEL_WORKERS_KEY = 'voxel_workers';

/** The project's voxel worker cap (its settings' `voxel_workers`; absent or not a whole number from 1: null, none). */
export function voxelWorkersOf(settings: unknown): number | null {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)[VOXEL_WORKERS_KEY] : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null;
}

/** The project settings key of the voxel piece seed: which of a kit slot's meshes each piece draws, and its jitter. */
export const VOXEL_PIECE_SEED_KEY = 'voxel_piece_seed';

/** The largest voxel piece seed (a voxel piece table holds a u32). */
export const VOXEL_PIECE_SEED_MAX = 0xffffffff;

/** The project's voxel piece seed (its settings' `voxel_piece_seed`; absent or out of range: 0). */
export function voxelPieceSeedOf(settings: unknown): number {
  const v = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>)[VOXEL_PIECE_SEED_KEY] : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= VOXEL_PIECE_SEED_MAX ? v : 0;
}

export interface VoxelWorldRing {
  /** Metres across the ground within which chunks load. */
  loadRadius?: number;
  /** Metres across the ground past which loaded chunks go (below `loadRadius`: taken as it). */
  unloadRadius?: number;
  /** Metres above and below the focus within which chunks load. */
  loadHeight?: number;
  /** Metres above and below past which loaded chunks go (below `loadHeight`: taken as it). */
  unloadHeight?: number;
}

export interface VoxelWorldCollision {
  /** Metres across the ground from a focus within which chunks have bodies. */
  radius?: number;
  /** Metres above and below a focus within which chunks have bodies. */
  height?: number;
}

export interface VoxelWorldLevels {
  /** Metres across the ground from a focus within which the world is drawn at full detail. */
  level0?: number;
  /** Metres across the ground within which level 1 (1 m cells) is drawn; past it, level 2 (below `level0`: taken as it). */
  level1?: number;
  /** Metres from the camera within which surfaces are carved to their materials' heights (0: none; past `level0`: taken as it). */
  relief?: number;
}

/** A world's ring distances (metres), each group and field optional: what a scene, a quality level of it, or a script sets. */
export interface VoxelWorldRings {
  ring?: VoxelWorldRing;
  collision?: VoxelWorldCollision;
  levels?: VoxelWorldLevels;
}

/** A scene's distances at one quality level: a scale of its own distances, and distances that replace the scaled ones. */
export interface VoxelWorldQuality extends VoxelWorldRings {
  /** 0.25–4: every distance times this at the level (absent: the level's `voxelRings`, else its tier's). */
  scale?: number;
}

export interface VoxelWorldComponent extends VoxelWorldRings {
  /** The world's name: its folder `voxels/<world>/` in the project. */
  world: string;
  /** Per quality level id, the distances at that level (absent: the level's scale of the distances above). */
  quality?: Record<string, VoxelWorldQuality>;
  /** Cells along a derive section's edge (absent: the voxel default). */
  sectionEdge?: SectionEdge;
  /** The fields a game save keeps of a runtime change, in the voxel planes' order (absent: the voxel default). */
  savedFields?: VoxelPlane[];
  /** The decal layers its draws are in (absent: every layer). */
  decalLayers?: number;
  /** Metres neighbouring voxel materials blend over where neither sets its own (absent: the engine's default). */
  blendMetres?: number;
  /** Metres of a cell at the finest level the world's far cache bakes bricks for (absent: 2, the cache's own levels). */
  bakeLevel?: FarBakeLevelM;
  /** Whether fine bricks the bake does not hold are built while playing (absent: off). */
  fineBuild?: VoxelFineBuild;
  /** The world's sea (absent: none). */
  sea?: VoxelWorldWaterLevel;
  /** The world's water table (absent: none). */
  waterTable?: VoxelWorldWaterLevel;
}

/** A sea's or a water table's level and liquid. */
export interface VoxelWorldWaterLevel {
  /** The surface's height in the scene (metres). */
  level: number;
  /** The liquid's voxel material id (a material whose voxel use is liquid). */
  material: number;
}

/** A sea's or water table's level bound (metres either way): the voxel world's own height (cells of the region grid's 16-bit coordinates). */
export const VOXEL_WORLD_WATER_LEVEL_MAX = 0x8000 * VOXEL_SIZE_M;

/** How a world's fine far bricks the bake does not hold are made while playing: not at all, or by GPU compute (WebGPU). */
export const VOXEL_FINE_BUILDS = Object.freeze(['off', 'compute'] as const);
export type VoxelFineBuild = (typeof VOXEL_FINE_BUILDS)[number];

/** Whether a value is a fine build setting. */
export function isVoxelFineBuild(v: unknown): v is VoxelFineBuild {
  return (VOXEL_FINE_BUILDS as readonly unknown[]).includes(v);
}

export const VOXEL_WORLD_FIELDS: readonly string[] = Object.freeze(['world', 'ring', 'collision', 'levels', 'quality', 'sectionEdge', 'savedFields', 'decalLayers', 'blendMetres', 'bakeLevel', 'fineBuild', 'sea', 'waterTable']);
export const VOXEL_WORLD_QUALITY_FIELDS = ['scale', 'ring', 'collision', 'levels'] as const;
export const VOXEL_WORLD_RING_FIELDS = ['loadRadius', 'unloadRadius', 'loadHeight', 'unloadHeight'] as const;
export const VOXEL_WORLD_COLLISION_FIELDS = ['radius', 'height'] as const;
export const VOXEL_WORLD_LEVEL_FIELDS = ['level0', 'level1', 'relief'] as const;
/** Distance fields that may be 0 (none) rather than at least `STREAMING_RADIUS_LIMITS.min`. */
const ZERO_ALLOWED: ReadonlySet<string> = new Set(['relief']);

const cellsToMetres = (cells: number): number => cells * VOXEL_SIZE_M;

/** The voxel format's defaults in metres, as a world without its own settings streams. */
export const VOXEL_WORLD_DEFAULTS = Object.freeze({
  ring: Object.freeze({
    loadRadius: cellsToMetres(DEFAULT_STREAM_RING.loadRadius),
    unloadRadius: cellsToMetres(DEFAULT_STREAM_RING.unloadRadius),
    loadHeight: cellsToMetres(DEFAULT_STREAM_RING.loadHeight),
    unloadHeight: cellsToMetres(DEFAULT_STREAM_RING.unloadHeight),
  }),
  collision: Object.freeze({ radius: cellsToMetres(DEFAULT_COLLISION_RING.radius), height: cellsToMetres(DEFAULT_COLLISION_RING.height) }),
  levels: Object.freeze({ level0: cellsToMetres(DEFAULT_LEVEL_RINGS.radii[0]!), level1: cellsToMetres(DEFAULT_LEVEL_RINGS.radii[1]!), relief: cellsToMetres(DEFAULT_RELIEF_RADIUS_CELLS) }),
  sectionEdge: DEFAULT_SECTION_EDGE,
  savedFields: Object.freeze(planesOf(DEFAULT_SAVED_FIELDS)),
  blendMetres: VOXEL_MATERIAL_LIMITS.blendMetresDefault,
  bakeLevel: DEFAULT_FAR_BAKE_LEVEL_M,
  fineBuild: 'off' as VoxelFineBuild,
});

/**
 * The bake level a world is baked to: the finest `bakeLevel` any scene's `voxelWorld` naming it sets (absent
 * everywhere: the default). The cache is the world's, so the scene asking most decides.
 */
export function voxelWorldBakeLevel(scenes: readonly unknown[], world: string): FarBakeLevelM {
  return voxelWorldBakeLevels(scenes).get(world) ?? DEFAULT_FAR_BAKE_LEVEL_M;
}

/** Every world the scenes' `voxelWorld` components name, with the bake level it is baked to ({@link voxelWorldBakeLevel}). */
export function voxelWorldBakeLevels(scenes: readonly unknown[]): Map<string, FarBakeLevelM> {
  const out = new Map<string, FarBakeLevelM>();
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    for (const e of entities) {
      const v = (e as { components?: { voxelWorld?: { world?: unknown; bakeLevel?: unknown } } } | null)?.components?.voxelWorld;
      if (typeof v?.world !== 'string') continue;
      const level = isFarBakeLevelM(v.bakeLevel) ? v.bakeLevel : DEFAULT_FAR_BAKE_LEVEL_M;
      const had = out.get(v.world);
      out.set(v.world, had === undefined || level < had ? level : had);
    }
  }
  return out;
}

/**
 * The components whose `world` field names a voxel world by its folder name: what a world's delete asks of the
 * scenes and what its rename rewrites. A spline and a stamped object take their scene's world and name none.
 */
export const WORLD_NAMING_COMPONENTS = ['voxelWorld', 'voxelStructure', 'waterBody', 'fogBody'] as const;
export type WorldNamingComponent = (typeof WORLD_NAMING_COMPONENTS)[number];

/** An object whose component names a world. */
export interface WorldReference {
  readonly sceneId: string | null;
  readonly entityId: string;
  readonly component: WorldNamingComponent;
}

/** Every object of the scenes whose {@link WORLD_NAMING_COMPONENTS} name `world`, in scene and entity order (a scene given twice read once). */
export function worldReferences(scenes: readonly unknown[], world: string): WorldReference[] {
  const out: WorldReference[] = [];
  const seen = new Set<string>();
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    const sceneId = typeof (sc as { sceneId?: unknown }).sceneId === 'string' ? (sc as { sceneId: string }).sceneId : null;
    if (sceneId !== null && seen.has(sceneId)) continue;
    if (sceneId !== null) seen.add(sceneId);
    for (const e of entities as Array<{ id?: unknown; components?: Record<string, { world?: unknown } | undefined> } | null>) {
      if (typeof e?.id !== 'string') continue;
      for (const component of WORLD_NAMING_COMPONENTS) if (e.components?.[component]?.world === world) out.push({ sceneId, entityId: e.id, component });
    }
  }
  return out;
}

/** The blend metres a world's `voxelWorld` value draws with where no material sets its own (absent or out of range: the default). */
export function voxelWorldBlendMetres(c: unknown): number {
  const v = (c as { blendMetres?: unknown } | null | undefined)?.blendMetres;
  return isVoxelBlendMetres(v) ? v : VOXEL_WORLD_DEFAULTS.blendMetres;
}

/** Every voxel world setting resolved: metres, and the saved fields as the voxel planes' bit mask. */
export interface ResolvedVoxelWorld {
  readonly world: string;
  readonly ring: Readonly<Required<VoxelWorldRing>>;
  readonly collision: Readonly<Required<VoxelWorldCollision>>;
  readonly levels: Readonly<Required<VoxelWorldLevels>>;
  readonly sectionEdge: SectionEdge;
  readonly savedFields: number;
  /** The quality level the distances are for (null: none known; the scene's own distances). */
  readonly quality: string | null;
  /** The level's stream memory budget in bytes (null: none known; the host's, else the low tier's). */
  readonly budgetBytes: number | null;
  /** How finely near surfaces are carved: points along 16 pixels (the level's `voxelRelief`; 0: they are drawn flat, and with no level known). */
  readonly reliefSteps: number;
  /** How the world is drawn past its near rings, the far nodes' on-screen error (the level's `voxelFarField`, `voxelFarError`) the GPU bytes they may hold and the metres it holds baked 0.5 m bricks to (the tier's); with no level known, the medium tier's. */
  readonly far: { readonly mode: FarFieldMode; readonly errorPixels: number; readonly gpuBudgetBytes: number; readonly fineHoldM: number; readonly fineFadeShare: number };
  /** Whether fine far bricks the bake does not hold are built while playing (`fineBuild: 'compute'`; the page turns it off where it cannot). */
  readonly fineBricks: boolean;
  /** Every distance the world is drawn by at the level (voxel-draw.ts): the one authority its readers take them from. */
  readonly draw: ResolvedVoxelDraw;
}

/** The planes of a `PLANE_BIT` mask, in the voxel planes' order. */
export function planesOf(mask: number): VoxelPlane[] {
  return VOXEL_PLANES.filter((p) => (mask & PLANE_BIT[p]) !== 0);
}

/** The `PLANE_BIT` mask of a list of planes. */
export function planeMaskOf(planes: readonly VoxelPlane[]): number {
  let mask = 0;
  for (const p of planes) mask |= PLANE_BIT[p];
  return mask;
}

/** The scene's own distances, the voxel defaults where it leaves one out (an unload distance: the default ring's gap past its load distance). */
function baseRings(c: VoxelWorldRings): { ring: Required<VoxelWorldRing>; collision: Required<VoxelWorldCollision>; levels: Required<VoxelWorldLevels> } {
  const D = VOXEL_WORLD_DEFAULTS;
  const r = c.ring ?? {};
  const loadRadius = r.loadRadius ?? D.ring.loadRadius;
  const loadHeight = r.loadHeight ?? D.ring.loadHeight;
  return {
    ring: { loadRadius, unloadRadius: r.unloadRadius ?? loadRadius + (D.ring.unloadRadius - D.ring.loadRadius), loadHeight, unloadHeight: r.unloadHeight ?? loadHeight + (D.ring.unloadHeight - D.ring.loadHeight) },
    collision: { radius: c.collision?.radius ?? D.collision.radius, height: c.collision?.height ?? D.collision.height },
    levels: { level0: c.levels?.level0 ?? D.levels.level0, level1: c.levels?.level1 ?? D.levels.level1, relief: c.levels?.relief ?? D.levels.relief },
  };
}

/**
 * A world's settings with the voxel defaults filled in, at a quality level
 * (`level`; null or absent: none known, the scene's own distances and no
 * budget). At a level every distance is scaled (the scene's `quality`
 * entry's `scale`, else the level's `voxelRings`, else its tier's: the
 * load ring's radii and level 1 by the tier's reach scale, the rest by its
 * ring scale), then replaced where the entry sets one of its own. A player's
 * own distance (`DrawnQualityLevel`) moves both alike, all but the collision
 * distances: what a game stands on is the level's. An unload distance below
 * its load distance is taken as the load distance (no hysteresis), since an
 * unload ring inside the load ring would drop chunks the ring just loaded.
 * Likewise a level-1 distance below the level-0 one is taken as it (no
 * level-1 band). A scaled distance stays within the limits an authored one
 * has ({@link STREAMING_RADIUS_LIMITS}).
 *
 * `farGpuBytes`: the far field's GPU budget the page holds to on its machine (its `farGpu` memory row, scaled by the
 * machine figure only the page knows), told to the simulation beside the quality id; absent, null or not a positive
 * number: the tier's floor.
 */
export function resolveVoxelWorld(c: VoxelWorldComponent, level?: DrawnQualityLevel | null, farGpuBytes?: number | null): ResolvedVoxelWorld {
  const D = VOXEL_WORLD_DEFAULTS;
  const b = baseRings(c);
  const at = level === null || level === undefined ? null : levelVoxels(level);
  const own = level === null || level === undefined ? undefined : c.quality?.[level.id];
  const player = at?.playerScale ?? 1;
  const sceneScale = own?.scale === undefined ? undefined : own.scale * player;
  const k = sceneScale ?? at?.ringScale ?? 1;
  // The relief distance has its tier's own scale (sized by what is seen, not by the budget's area).
  const kRelief = sceneScale ?? at?.reliefScale ?? 1;
  // The near field's reach (the load ring's radii, level 1) has its tier's own scale too (never under medium's).
  const kReach = sceneScale ?? at?.reachScale ?? 1;
  const kCollision = own?.scale ?? at?.collisionScale ?? 1;
  const factor = (group: keyof VoxelWorldRings, field: string): number => (group === 'collision' ? kCollision : field === 'relief' ? kRelief : (group === 'ring' && field.endsWith('Radius')) || field === 'level1' ? kReach : k);
  const pick = (group: keyof VoxelWorldRings, field: string): number => {
    const set = (own?.[group] as Readonly<Record<string, number | undefined>> | undefined)?.[field];
    if (set !== undefined && (player === 1 || group === 'collision')) return set;
    const scaled = set !== undefined ? set * player : (b[group] as Readonly<Record<string, number>>)[field]! * factor(group, field);
    if (scaled === 0 && ZERO_ALLOWED.has(field)) return 0;
    return Math.min(STREAMING_RADIUS_LIMITS.max, Math.max(STREAMING_RADIUS_LIMITS.min, scaled));
  };
  const collision = Object.freeze({ radius: pick('collision', 'radius'), height: pick('collision', 'height') });
  // Only loaded chunks have bodies: a player who sees less far keeps the ground the level gives them.
  const least = player < 1 ? collision : { radius: 0, height: 0 };
  const loadRadius = Math.max(least.radius, pick('ring', 'loadRadius'));
  const loadHeight = Math.max(least.height, pick('ring', 'loadHeight'));
  const level0 = pick('levels', 'level0');
  const ring = Object.freeze({ loadRadius, unloadRadius: Math.max(loadRadius, pick('ring', 'unloadRadius')), loadHeight, unloadHeight: Math.max(loadHeight, pick('ring', 'unloadHeight')) });
  const levels = Object.freeze({ level0, level1: Math.max(level0, pick('levels', 'level1')), relief: Math.min(level0, pick('levels', 'relief')) });
  const v = at ?? NO_LEVEL_VOXELS;
  const draw = resolveVoxelDraw({ ring, collision, levels, farErrorPixels: v.farError, fineHoldM: v.farFineHoldM, propCellsLevel: v.propCellsLevel });
  return Object.freeze({
    world: c.world,
    ring,
    collision,
    levels,
    sectionEdge: c.sectionEdge ?? D.sectionEdge,
    savedFields: c.savedFields !== undefined ? planeMaskOf(c.savedFields) : DEFAULT_SAVED_FIELDS,
    quality: level?.id ?? null,
    budgetBytes: at?.budgetBytes ?? null,
    reliefSteps: at?.relief ?? 0,
    far: Object.freeze({ mode: v.farField, errorPixels: draw.farErrorPixels, gpuBudgetBytes: typeof farGpuBytes === 'number' && Number.isFinite(farGpuBytes) && farGpuBytes > 0 ? farGpuBytes : v.farGpuBudget, fineHoldM: draw.fineHoldM, fineFadeShare: draw.fineFadeShare }),
    fineBricks: (c.fineBuild ?? D.fineBuild) === 'compute',
    draw,
  });
}

/** What a world is drawn with past its near rings when no quality level is known: the medium tier's. */
const NO_LEVEL_VOXELS = levelVoxels({ lighting: 'medium' });

/** The engine's quality level named `id` (else its highest): what a view without a project's own levels resolves a world at. */
export function engineQualityLevel(id: string | null): QualityLevelConfig {
  return qualityLevelOf(DEFAULT_QUALITY_LEVELS, id);
}

const L = STREAMING_RADIUS_LIMITS;
const inRange = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= L.min && v <= L.max;
function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

function validateDistances(v: unknown, path: string, what: string, keys: readonly string[], errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, `${what} is an object {${keys.map((k) => `${k}?`).join(', ')}} in metres`, v);
  for (const k of Object.keys(v)) if (!keys.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown ${what} field "${k}" (${keys.join(', ')})`, k);
  for (const k of keys) {
    if (v[k] === undefined || inRange(v[k]) || (v[k] === 0 && ZERO_ALLOWED.has(k))) continue;
    err(errors, 'field_value', `${path}/${k}`, `${k} is ${ZERO_ALLOWED.has(k) ? `0 (none) or ` : ''}${L.min}-${L.max} metres`, v[k]);
  }
}

/** `ring?`, `collision?`, `levels?` of a scene, a quality entry or a script's change. */
export function validateVoxelWorldRings(value: Record<string, unknown>, path: string, errors: ModelErrorV2[]): void {
  if (value['ring'] !== undefined) validateDistances(value['ring'], `${path}/ring`, 'ring', VOXEL_WORLD_RING_FIELDS, errors);
  if (value['collision'] !== undefined) validateDistances(value['collision'], `${path}/collision`, 'collision', VOXEL_WORLD_COLLISION_FIELDS, errors);
  if (value['levels'] !== undefined) validateDistances(value['levels'], `${path}/levels`, 'levels', VOXEL_WORLD_LEVEL_FIELDS, errors);
}

function validateQuality(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'quality is an object { <level id>: { scale?, ring?, collision?, levels? } }', value);
  for (const [id, q] of Object.entries(value)) {
    const at = `${path}/${id}`;
    if (!QUALITY_LEVEL_ID_RE.test(id)) err(errors, 'field_value', at, 'a quality level id is a lowercase letter, then up to 31 lowercase letters, digits, _ or -', id);
    if (!isPlainObject(q)) {
      err(errors, 'field_type', at, 'a level\'s distances are an object { scale?, ring?, collision?, levels? }', q);
      continue;
    }
    for (const k of Object.keys(q)) if (!(VOXEL_WORLD_QUALITY_FIELDS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${at}/${k}`, `unknown field "${k}" (${VOXEL_WORLD_QUALITY_FIELDS.join(', ')})`, k);
    const scale = q['scale'];
    if (scale !== undefined && (typeof scale !== 'number' || !Number.isFinite(scale) || scale < VOXEL_RING_SCALE_MIN || scale > VOXEL_RING_SCALE_MAX)) err(errors, 'field_value', `${at}/scale`, `scale is ${VOXEL_RING_SCALE_MIN}-${VOXEL_RING_SCALE_MAX}`, scale);
    validateVoxelWorldRings(q, at, errors);
  }
}

export function validateVoxelWorldComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'voxelWorld is an object { world, ring?, collision?, levels?, quality?, sectionEdge?, savedFields?, decalLayers?, blendMetres?, bakeLevel?, fineBuild?, sea?, waterTable? }', value);
  for (const k of Object.keys(value)) if (!VOXEL_WORLD_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown voxelWorld field "${k}" (${VOXEL_WORLD_FIELDS.join(', ')})`, k);
  const world = value['world'];
  if (world === undefined) err(errors, 'field_missing', `${path}/world`, "voxelWorld needs its world's name");
  else if (typeof world !== 'string' || !VOXEL_WORLD_NAME_RE.test(world)) err(errors, 'field_value', `${path}/world`, `a world name matches ${VOXEL_WORLD_NAME_RE.source}`, world);
  validateVoxelWorldRings(value, path, errors);
  if (value['quality'] !== undefined) validateQuality(value['quality'], `${path}/quality`, errors);
  const edge = value['sectionEdge'];
  if (edge !== undefined && !(SECTION_EDGES as readonly unknown[]).includes(edge)) err(errors, 'field_value', `${path}/sectionEdge`, `sectionEdge is one of ${SECTION_EDGES.join(', ')} cells`, edge);
  const saved = value['savedFields'];
  if (saved !== undefined) {
    if (!Array.isArray(saved)) err(errors, 'field_type', `${path}/savedFields`, `savedFields is a list of ${VOXEL_PLANES.join(', ')}`, saved);
    else {
      saved.forEach((p, i) => {
        if (!(VOXEL_PLANES as readonly unknown[]).includes(p)) err(errors, 'field_value', `${path}/savedFields/${i}`, `a saved field is one of ${VOXEL_PLANES.join(', ')}`, p);
        else if (saved.indexOf(p) !== i) err(errors, 'field_value', `${path}/savedFields/${i}`, `"${String(p)}" is listed twice`, p);
      });
    }
  }
  validateDecalLayerMask(value['decalLayers'], `${path}/decalLayers`, errors, 0);
  const blend = value['blendMetres'];
  if (blend !== undefined && !isVoxelBlendMetres(blend)) err(errors, 'field_value', `${path}/blendMetres`, `blendMetres is 0-${VOXEL_MATERIAL_LIMITS.blendMetresMax} m`, blend);
  const bake = value['bakeLevel'];
  if (bake !== undefined && !isFarBakeLevelM(bake)) err(errors, 'field_value', `${path}/bakeLevel`, `bakeLevel is one of ${FAR_BAKE_LEVELS_M.join(', ')} m`, bake);
  const build = value['fineBuild'];
  if (build !== undefined && !isVoxelFineBuild(build)) err(errors, 'field_value', `${path}/fineBuild`, `fineBuild is one of ${VOXEL_FINE_BUILDS.join(', ')}`, build);
  for (const k of ['sea', 'waterTable'] as const) if (value[k] !== undefined) validateWaterLevel(value[k], `${path}/${k}`, k, errors);
}

function validateWaterLevel(v: unknown, path: string, what: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, `${what} is { level, material }`, v);
  for (const k of Object.keys(v)) if (k !== 'level' && k !== 'material') err(errors, 'field_unexpected', `${path}/${k}`, `unknown ${what} field "${k}" (level, material)`, k);
  const level = v['level'];
  if (level === undefined) err(errors, 'field_missing', `${path}/level`, `${what} needs its level (the surface height in metres)`);
  else if (typeof level !== 'number' || !Number.isFinite(level) || Math.abs(level) > VOXEL_WORLD_WATER_LEVEL_MAX) err(errors, 'field_value', `${path}/level`, `level is a height in metres within ±${VOXEL_WORLD_WATER_LEVEL_MAX}`, level);
  const material = v['material'];
  if (material === undefined) err(errors, 'field_missing', `${path}/material`, `${what} needs its liquid's voxel material`);
  else if (typeof material !== 'number' || !Number.isInteger(material) || material < VOXEL_MATERIAL_LIMITS.idMin || material > VOXEL_MATERIAL_LIMITS.idMax) err(errors, 'field_value', `${path}/material`, `material is a voxel material id (${VOXEL_MATERIAL_LIMITS.idMin}-${VOXEL_MATERIAL_LIMITS.idMax})`, material);
}

/** Ring distance groups in canonical form, field by field (into `out`). */
export function canonicalVoxelWorldRings(c: VoxelWorldRings, out: VoxelWorldRings): void {
  if (c.ring !== undefined) {
    const ring: VoxelWorldRing = {};
    for (const k of VOXEL_WORLD_RING_FIELDS) if (c.ring[k] !== undefined) ring[k] = c.ring[k];
    out.ring = ring;
  }
  if (c.collision !== undefined) {
    const collision: VoxelWorldCollision = {};
    for (const k of VOXEL_WORLD_COLLISION_FIELDS) if (c.collision[k] !== undefined) collision[k] = c.collision[k];
    out.collision = collision;
  }
  if (c.levels !== undefined) {
    const levels: VoxelWorldLevels = {};
    for (const k of VOXEL_WORLD_LEVEL_FIELDS) if (c.levels[k] !== undefined) levels[k] = c.levels[k];
    out.levels = levels;
  }
}

/** `voxelWorld` in canonical form: fields in order, only those set, quality levels by id, saved fields in the voxel planes' order. */
export function canonicalVoxelWorld(c: VoxelWorldComponent): VoxelWorldComponent {
  const out: VoxelWorldComponent = { world: c.world };
  canonicalVoxelWorldRings(c, out);
  if (c.quality !== undefined) {
    const quality: Record<string, VoxelWorldQuality> = {};
    for (const id of Object.keys(c.quality).sort()) {
      const q = c.quality[id]!;
      const one: VoxelWorldQuality = {};
      if (q.scale !== undefined) one.scale = q.scale;
      canonicalVoxelWorldRings(q, one);
      quality[id] = one;
    }
    out.quality = quality;
  }
  if (c.sectionEdge !== undefined) out.sectionEdge = c.sectionEdge;
  if (c.savedFields !== undefined) out.savedFields = planesOf(planeMaskOf(c.savedFields));
  if (c.decalLayers !== undefined) out.decalLayers = c.decalLayers;
  if (c.blendMetres !== undefined) out.blendMetres = c.blendMetres;
  if (c.bakeLevel !== undefined) out.bakeLevel = c.bakeLevel;
  if (c.fineBuild !== undefined) out.fineBuild = c.fineBuild;
  if (c.sea !== undefined) out.sea = { level: c.sea.level, material: c.sea.material };
  if (c.waterTable !== undefined) out.waterTable = { level: c.waterTable.level, material: c.waterTable.material };
  return out;
}

/** The sea of a world (`voxelWorld.sea` of the first `voxelWorld` component naming it that holds one), or null: none. */
export function voxelWorldSea(scenes: readonly unknown[], world: string): { readonly level: number; readonly material: number } | null {
  return voxelWorldLevel(scenes, world, 'sea');
}

/** A world's water table as its scenes set it (null: none), read as {@link voxelWorldSea} reads the sea. */
export function voxelWorldWaterTable(scenes: readonly unknown[], world: string): { readonly level: number; readonly material: number } | null {
  return voxelWorldLevel(scenes, world, 'waterTable');
}

function voxelWorldLevel(scenes: readonly unknown[], world: string, key: 'sea' | 'waterTable'): { readonly level: number; readonly material: number } | null {
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    for (const e of entities) {
      const v = (e as { components?: { voxelWorld?: { world?: unknown; sea?: { level?: unknown; material?: unknown }; waterTable?: { level?: unknown; material?: unknown } } } } | null)?.components?.voxelWorld;
      const l = v?.[key];
      if (v?.world !== world || l === undefined) continue;
      const { level, material } = l;
      if (typeof level === 'number' && typeof material === 'number') return { level, material };
    }
  }
  return null;
}
