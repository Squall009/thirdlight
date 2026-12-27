/**
 * The streamer of a world named by a scene's `voxelWorld` object, as every
 * place that streams one builds it: the runtime's world host (Play, an
 * exported game) and the editor's Scene view. The object's ring and level
 * distances are in metres and become cells here; the world derives with the engine's
 * world rules (terrain features included) in its derive sections; the base store is the world's
 * files. What each place adds (bodies, edits, draws) hangs on the result.
 *
 * Every such place draws the project's voxel kits the same way: the piece
 * table of its kits and its piece seed ({@link worldPieceTable}; a material
 * no kit binds draws no pieces), built where the streamer runs and again
 * where the pieces are drawn (the same kits and seed give the same bytes).
 *
 * A world whose connection has a far cache (`far`) draws its far field as
 * the quality level says (`far.mode`, its error), switched without a reload.
 */
import type { ChunkSource } from './region-source';
import { VOXEL_SIZE_M, type ChunkGrid, type SectionEdge } from './coords';
import { DEFAULT_LEVEL_RINGS, DEFAULT_STREAM_RING, VOXEL_STREAM_BUDGET_BYTES, type StreamRing } from './stream-ring';
import { COLLISION_RING_HYSTERESIS_CELLS } from './collision-ring';
import type { LevelRings } from './lod-select';
import { createWorldStore } from './palette-store';
import { jobRadius } from './assembly';
import { WORLD_RULES } from './rule-registry';
import type { ReliefRingSettings } from './relief-ring';
import { fineLevelsChanged, VoxelStreamer } from './voxel-streamer';
import type { WorkerPool } from './worker-pool';
import type { DirtyTracker } from './dirty-tracker';
import type { ChunkBox } from './grid-place';
import type { DamageLooksSource } from './damage-stages';
import { buildPieceTable, type PieceKitSource, type PieceTable } from './piece-table';
import { FAR_FIELD_BY_TIER, farViewOf, type FarFieldMode, type FarNodeSource } from './far-field';

/**
 * The piece table a world streamed with the world rules draws `kits` with,
 * the project's piece `seed` deciding every mesh pick: the kits by their
 * test binding; every other material draws no pieces. `damaged`: what the
 * materials are drawn in as they break (absent: none; whoever only draws
 * the pieces needs none, they number alike). Problems (a material
 * two kits bind, an unknown slot) are the kit check's to report; the table
 * draws regardless.
 */
export function worldPieceTable(kits: readonly PieceKitSource[], seed: number, damaged: readonly DamageLooksSource[] = []): PieceTable {
  return buildPieceTable(kits, WORLD_RULES, seed, damaged).table;
}

/** A world's ring in metres (a `voxelWorld` object's, resolved). */
export interface WorldRingMetres {
  readonly loadRadius: number;
  readonly unloadRadius: number;
  readonly loadHeight: number;
  readonly unloadHeight: number;
}

/** A world's level distances in metres (a `voxelWorld` object's, resolved): level 0 within `level0`, level 1 within `level1`, level 2 past it; relief within `relief`. */
export interface WorldLevelsMetres {
  readonly level0: number;
  readonly level1: number;
  readonly relief?: number;
}

/**
 * The level rings in cells. Level 0 reaches at least as far as a chunk keeps
 * its collision body (the collision radius and its hysteresis), so what a
 * character touches is what is drawn; level 1 is never inside level 0. The hysteresis is the world's resolved one
 * (`hysteresisM`, metres; absent: the voxel default's).
 */
export function worldLevelRings(levels: WorldLevelsMetres | undefined, collisionRadius: number | undefined, hysteresisM?: number): LevelRings {
  const cells = (m: number): number => m / VOXEL_SIZE_M;
  const D = DEFAULT_LEVEL_RINGS.radii;
  const keep = collisionRadius === undefined ? 0 : cells(collisionRadius) + COLLISION_RING_HYSTERESIS_CELLS;
  const r0 = Math.max(levels === undefined ? D[0]! : cells(levels.level0), keep);
  const r1 = Math.max(levels === undefined ? D[1]! : cells(levels.level1), r0);
  return { radii: [r0, r1], hysteresis: hysteresisM === undefined ? DEFAULT_LEVEL_RINGS.hysteresis : cells(hysteresisM) };
}

/**
 * The ring in cells. The near lane (which loads the pool serves first) is the
 * default ring's, no wider than the load ring: it is the work queue's split,
 * not a distance a scene sets.
 */
export function worldStreamRing(r: WorldRingMetres): StreamRing {
  const cells = (m: number): number => m / VOXEL_SIZE_M;
  const loadRadius = cells(r.loadRadius);
  return { loadRadius, unloadRadius: cells(r.unloadRadius), loadHeight: cells(r.loadHeight), unloadHeight: cells(r.unloadHeight), nearRadius: Math.min(loadRadius, DEFAULT_STREAM_RING.nearRadius) };
}

/** A world's distances as a `voxelWorld` object resolves them (metres), its memory budget (absent or null: the connection's, else the low tier's) and its relief lattice steps (absent or 0: none). */
export interface WorldRingSettings {
  readonly ring: WorldRingMetres;
  readonly levels?: WorldLevelsMetres;
  readonly collision?: { readonly radius: number };
  readonly budgetBytes?: number | null;
  readonly reliefSteps?: number;
  /** How the world is drawn past its near rings (absent: meshes at the default error, where the connection has a far cache). */
  readonly far?: { readonly mode: FarFieldMode; readonly errorPixels: number; readonly gpuBudgetBytes?: number; readonly fineHoldM?: number; readonly fineFadeShare?: number };
  /** The world's resolved draw distances the streamer reads (project-model `resolveVoxelWorld`'s `draw`; absent: the voxel defaults). */
  readonly draw?: { readonly levelHysteresisM: number; readonly propCellsLevel?: number };
  /** Fine far bricks past the detail ring built while playing (the world's fine build; VoxelStreamer.setFineBricks; absent: off). */
  readonly fineBricks?: boolean;
}

/** The relief ring of a world's settings: its lattice steps and where it displaces (cells; none without both). */
export function worldReliefRing(settings: Pick<WorldRingSettings, 'levels' | 'reliefSteps'>): ReliefRingSettings {
  const n = settings.reliefSteps ?? 0;
  const metres = settings.levels?.relief ?? 0;
  return n === 0 || metres <= 0 ? { n: 0, radius: 0 } : { n, radius: metres / VOXEL_SIZE_M };
}

/**
 * New distances for a running world's streamer, without a reload: the load
 * ring and the levels kept derived re-plan at the next update, the levels
 * drawn are chosen again and change in one swap (stream-lod.ts), the budget
 * applies at the next update (evicting down to it if it shrank), and the
 * relief ring is planned again (its changed sections swap together).
 */
export function applyWorldRings(streamer: VoxelStreamer, settings: WorldRingSettings): void {
  // The level rings first: a baked world's read ring ends at the detail ring's reach.
  streamer.mips?.lod.setRings(worldLevelRings(settings.levels, settings.collision?.radius, settings.draw?.levelHysteresisM));
  // The levels that leave prop cells to the objects' models (their nodes derive again where that changed).
  streamer.mips?.setPropCellsLevel(settings.draw?.propCellsLevel ?? 1);
  streamer.setRing(worldStreamRing(settings.ring));
  if (settings.budgetBytes !== undefined && settings.budgetBytes !== null) streamer.budgetBytes = settings.budgetBytes;
  streamer.relief?.set(worldReliefRing(settings));
  if (settings.far !== undefined) streamer.far?.setView({ ...farViewOf(settings.far.mode), ...farSettings(settings.far) });
  // A far mode or bake level change may give the near rings up or back, and with them the read ring.
  fineLevelsChanged(streamer);
}

/** The far view a world's settings give beyond its mode: the error, and the GPU budget, baked hold and fine fade share where set. */
function farSettings(far: NonNullable<WorldRingSettings['far']>): { errorPixels: number; gpuBudgetBytes?: number; fineHoldM?: number; fineFadeShare?: number } {
  return { errorPixels: far.errorPixels, ...(far.gpuBudgetBytes !== undefined ? { gpuBudgetBytes: far.gpuBudgetBytes } : {}), ...(far.fineHoldM !== undefined ? { fineHoldM: far.fineHoldM } : {}), ...(far.fineFadeShare !== undefined ? { fineFadeShare: far.fineFadeShare } : {}) };
}

/** A world's memory budget (bytes): its settings', else its connection's, else the low tier's. Its grids share it. */
export function worldBudgetBytes(settings: Pick<WorldRingSettings, 'budgetBytes'>, connBudget?: number): number {
  return settings.budgetBytes ?? connBudget ?? VOXEL_STREAM_BUDGET_BYTES.low;
}

/**
 * A streamer for a world: the chunks around its focus read from `source`, decoded and derived in `pool`, its pieces
 * chosen from `pieces` (absent: no kit, plain voxel faces). A structure grid's names its `gridId`, the world's
 * `tracker` (one id space for every job of the pool they share) and the chunks it reads (`extent`).
 */
export function worldStreamer(conn: { readonly grid: ChunkGrid; readonly source: ChunkSource; readonly pool: WorkerPool; readonly budgetBytes?: number; readonly pieces?: PieceTable | null; readonly far?: FarNodeSource; readonly fineBricks?: boolean; readonly detailHeld?: boolean; readonly gridId?: number; readonly tracker?: DirtyTracker; readonly extent?: ChunkBox | null }, settings: WorldRingSettings & { readonly sectionEdge: SectionEdge }): VoxelStreamer {
  // The connection's word (the page's: a bench's switch, or a renderer that cannot build) over the world's setting.
  const fine = conn.fineBricks ?? settings.fineBricks === true;
  return new VoxelStreamer({
    store: createWorldStore(conn.grid),
    ...(conn.gridId !== undefined ? { gridId: conn.gridId } : {}),
    // The connection's word only: a bench holds level 0 back to see what a fast flight draws.
    ...(conn.detailHeld === true ? { detailHeld: true } : {}),
    ...(conn.tracker !== undefined ? { tracker: conn.tracker } : {}),
    ...(conn.extent != null ? { extent: conn.extent } : {}),
    source: conn.source,
    pool: conn.pool,
    ring: worldStreamRing(settings.ring),
    budgetBytes: worldBudgetBytes(settings, conn.budgetBytes),
    dependencyRadius: jobRadius(WORLD_RULES),
    derive: true,
    rules: WORLD_RULES,
    sectionEdge: settings.sectionEdge,
    levels: worldLevelRings(settings.levels, settings.collision?.radius, settings.draw?.levelHysteresisM),
    ...(settings.draw?.propCellsLevel !== undefined ? { propCellsLevel: settings.draw.propCellsLevel } : {}),
    relief: worldReliefRing(settings),
    ...(conn.pieces !== undefined ? { pieces: conn.pieces } : {}),
    // The far field is made wherever the world has a far cache, so a level switching it on needs no reload.
    ...(conn.far !== undefined ? { far: { source: conn.far, ...farViewOf(settings.far?.mode ?? FAR_FIELD_BY_TIER.medium), ...(settings.far !== undefined ? farSettings(settings.far) : {}), ...(fine ? { fine: true } : {}) } } : {}),
  });
}
