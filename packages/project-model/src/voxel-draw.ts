/**
 * Every distance a voxel world is drawn by, at one quality level: the one
 * authority the streamer, the stamped models' cut, the large plants, ground
 * cover, the kit pieces and the far field's fine fade read
 * (`resolveVoxelWorld`'s `draw`). Each value is composed here from the
 * constant its owning package defines (the rings in `@thirdlight/voxel`
 * `stream-ring.ts`, the far error and its nominal view in `far-field.ts`, the
 * baked hold and fine fade in `far-fine.ts`, cover's default reach in
 * `scatter.ts`); nothing here is stored and no reader keeps a distance of its
 * own beside it.
 *
 * The far field measures its error in pixels of a nominal view (720 rows over
 * 60°, `FAR_VIEW_PIXELS_PER_RADIAN`), not the real viewport: the floor GPU
 * draws 720 rows, and an object's end by size reads the same view, so the
 * two agree on what is "too small to see".
 *
 * Pure data.
 */
import { CHUNK_EDGES, DEFAULT_LEVEL_RINGS, detailReadReachCells, FAR_FINE_FADE_START_SHARE, FAR_VIEW_PIXELS_PER_RADIAN, farFineFade, VOXEL_SIZE_M, worldLevelRings } from '@thirdlight/voxel';
import { COVER_FADE_START, SCATTER_COVER_DISTANCE_DEFAULT } from './scatter';

/** Seconds a copy's switch between two levels (or a model's hand-over at a ring's edge) is cross-faded over. */
export const COPY_LEVEL_FADE_S = 0.25;

/**
 * Share of a distance end over which what ends there dithers out (an object's end by size, the plant band's end, the
 * kit pieces' end): the last tenth, so the fade is a band of a few metres at the detail ring and of about twenty at the
 * mesh rings' end.
 */
export const DRAW_FADE_BAND_SHARE = 0.1;

/** A world's draw distances at one quality level (metres unless named otherwise). */
export interface ResolvedVoxelDraw {
  /** Chunks are read within this of the focus and kept to `unloadM`. */
  readonly loadM: number;
  readonly unloadM: number;
  /** Chunks have bodies within this of a focus. */
  readonly collisionM: number;
  /** Level 0, the detail ring, as the streamer draws it (never inside the collision ring and its hysteresis). */
  readonly detailM: number;
  /** Level 1's outer edge; level 2 runs past it to {@link meshRingsEndM}. */
  readonly level1M: number;
  /** Where the mesh rings end and the far field draws the world: the load ring. */
  readonly meshRingsEndM: number;
  /** How far past its ring a level is kept once chosen, so a focus moving back and forth does not swap it. */
  readonly levelHysteresisM: number;
  /** The far field's on-screen error a cell may make (pixels of the nominal view). */
  readonly farErrorPixels: number;
  /** Pixels a radian of the nominal view the far error and the ends by size are measured in (720 rows, 60°). */
  readonly pixelsPerRadian: number;
  /** Baked 0.5 m far bricks are held to this whatever the error says. */
  readonly fineHoldM: number;
  /** Fine bricks' textures fade to the far palette from this share of the fade's end. */
  readonly fineFadeShare: number;
  /** Where that fade starts and ends on a world baked to 0.5 m (metres from the eye). */
  readonly fineFade: readonly [number, number];
  /** The ring a world baked to 0.5 m reads its chunks to (for chunks of the format's larger edge, 16 m). */
  readonly readRingM: number;
  /** The farthest any ground cover reaches (a species may ask for less): the detail ring, its host. */
  readonly coverReachM: number;
  /** Cover thins from this share of its reach to none at it. */
  readonly coverThinShare: number;
  /** The lowest derived level whose meshes draw prop cells (below it the model or impostor draws instead). */
  readonly propCellsLevel: number;
  /**
   * Where stamped models and plants end at the most: the farthest the last level that leaves prop cells out can be
   * drawn (past the load ring when that is the mesh rings: a node stays drawn while its chunks stay resident).
   */
  readonly bandEndM: number;
  /** Seconds a swap at a ring's edge is cross-faded over. */
  readonly fadeS: number;
  /** Share of a distance end over which what ends there dithers out. */
  readonly fadeBandShare: number;
  /** Where kit detail pieces end: level 0's edge. */
  readonly piecesEndM: number;
}

/** What the draw distances are composed from: the world's resolved rings (metres) and its level's far settings. */
export interface VoxelDrawInputs {
  readonly ring: { readonly loadRadius: number; readonly unloadRadius: number };
  readonly collision: { readonly radius: number };
  readonly levels: { readonly level0: number; readonly level1: number };
  readonly farErrorPixels: number;
  readonly fineHoldM: number;
  readonly propCellsLevel: number;
}

/** The format's larger chunk edge (cells): the read ring is reported for 16 m chunks. */
const READ_CHUNK_EDGE = Math.max(...CHUNK_EDGES);

/** A world's draw distances from its resolved rings and its level's far settings. */
export function resolveVoxelDraw(i: VoxelDrawInputs): ResolvedVoxelDraw {
  const levelHysteresisM = DEFAULT_LEVEL_RINGS.hysteresis * VOXEL_SIZE_M;
  const rings = worldLevelRings(i.levels, i.collision.radius, levelHysteresisM);
  const detailM = rings.radii[0]! * VOXEL_SIZE_M;
  const level1M = rings.radii[1]! * VOXEL_SIZE_M;
  // Level-1 and level-2 nodes exist only over resident chunks: the mesh rings end at the load ring.
  const meshRingsEndM = i.ring.loadRadius;
  // Chunks are read within the load ring but kept to the unload ring (by their centres), and a node is drawn over
  // resident chunks: walking away, a mesh node stands out to the unload ring and half a chunk's diagonal. Where its
  // cells are left open the model is all that draws, so the band runs that far; the mask cuts it where the node goes.
  const meshNodesReachM = i.ring.unloadRadius + (READ_CHUNK_EDGE * VOXEL_SIZE_M) / Math.SQRT2;
  const bandEndM = Math.max(detailM, i.propCellsLevel <= 1 ? detailM : i.propCellsLevel === 2 ? Math.min(level1M, meshNodesReachM) : meshNodesReachM);
  return Object.freeze({
    loadM: i.ring.loadRadius,
    unloadM: i.ring.unloadRadius,
    collisionM: i.collision.radius,
    detailM,
    level1M,
    meshRingsEndM,
    levelHysteresisM,
    farErrorPixels: i.farErrorPixels,
    pixelsPerRadian: FAR_VIEW_PIXELS_PER_RADIAN,
    fineHoldM: i.fineHoldM,
    fineFadeShare: FAR_FINE_FADE_START_SHARE,
    // Baked fine levels need no chunk resident, so the load ring does not end their fade (far-field.ts does the same).
    fineFade: Object.freeze(farFineFade(i.farErrorPixels, FAR_VIEW_PIXELS_PER_RADIAN, Infinity, READ_CHUNK_EDGE, i.fineHoldM, FAR_FINE_FADE_START_SHARE)),
    readRingM: detailReadReachCells(rings.radii[0]!, rings.hysteresis, READ_CHUNK_EDGE) * VOXEL_SIZE_M,
    coverReachM: detailM,
    coverThinShare: COVER_FADE_START,
    propCellsLevel: i.propCellsLevel,
    bandEndM,
    fadeS: COPY_LEVEL_FADE_S,
    fadeBandShare: DRAW_FADE_BAND_SHARE,
    piecesEndM: detailM,
  });
}

/**
 * Where an object of size `sizeM` ends at a world's draw distances: where its size falls under the far error on the
 * nominal view (size × pixels a radian ÷ error), never inside the detail ring and never past the band's end. The size
 * is the largest extent of its box, not its height: a fence or a dock 1 m tall and 40 m long is still a long line on
 * screen, and past its end neither its model nor its cells (left open inside the mesh rings) draw.
 */
export function objectDrawEndM(sizeM: number, draw: Pick<ResolvedVoxelDraw, 'detailM' | 'bandEndM' | 'pixelsPerRadian' | 'farErrorPixels'>): number {
  return objectDrawEndOfBand(sizeM, objectDrawEndBand(draw));
}

/** {@link objectDrawEndM}'s rule on a band already resolved (an object of size `sizeM`, times its scale where it has one). */
export function objectDrawEndOfBand(sizeM: number, band: { readonly metresPerSize: number; readonly min: number; readonly max: number }): number {
  return Math.max(band.min, Math.min(band.max, Math.max(0, sizeM) * band.metresPerSize));
}

/**
 * {@link objectDrawEndM}'s rule as a band, for draws that apply it per copy on the GPU (each copy's size times its
 * scale): metres of end a metre of size, never under `min` (the detail ring) nor past `max` (the band's end).
 */
export function objectDrawEndBand(draw: Pick<ResolvedVoxelDraw, 'detailM' | 'bandEndM' | 'pixelsPerRadian' | 'farErrorPixels'>): { readonly metresPerSize: number; readonly min: number; readonly max: number } {
  return { metresPerSize: draw.pixelsPerRadian / draw.farErrorPixels, min: draw.detailM, max: draw.bandEndM };
}

/**
 * How far a cover species reaches: its own `coverDistance` (absent: {@link SCATTER_COVER_DISTANCE_DEFAULT}), never past
 * the world's cover reach (`reachM`; null: no world's reach known, its own distance).
 */
export function coverReachOf(coverDistance: number | undefined, reachM: number | null): number {
  const own = coverDistance ?? SCATTER_COVER_DISTANCE_DEFAULT;
  return reachM === null ? own : Math.min(own, reachM);
}
