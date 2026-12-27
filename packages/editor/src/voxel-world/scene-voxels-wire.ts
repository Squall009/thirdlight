/**
 * The messages between the editor page and the worker that streams the
 * Scene view's voxel worlds (scene-voxels-worker.ts).
 */
import { parseRegionFileName, surfacePoint, surfacePointOut, VOXEL_SIZE_M, type RegionLayout, type ChunkDrawBatch, type CoverClearBoxes, type DamageLooksSource, type FlowField, type PlacedGrid, type PieceKitSource, type ReliefRingSettings, type SectionEdge, type SurfacePoint, type SurfaceSource, type WorldLevelsMetres, type WorldRingMetres } from '@thirdlight/voxel';
import type { FarView, WorldChange } from './range-world';

/** Page → worker. */
export type SceneVoxelsIn =
  /** Stream `world` (its route `url`, read with `headers`; derive workers from `workerUrl`) with a `voxelWorld` object's ring, levels and sections (its collision radius bounds level 0), its relief lattice steps (the view's quality level's), its pieces from the project's `kits` and piece seed, its broken cells drawn as the materials' `damaged` looks say. */
  | { readonly t: 'open'; readonly world: string; readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly workerUrl: string; readonly ring: WorldRingMetres; readonly levels: WorldLevelsMetres; readonly collision: { readonly radius: number }; readonly sectionEdge: SectionEdge; readonly reliefSteps: number; readonly kits: readonly PieceKitSource[]; readonly pieceSeed: number; readonly damaged: readonly DamageLooksSource[] }
  /** The view's quality level changed: `world`'s relief ring from now on (cells). */
  | { readonly t: 'relief'; readonly world: string; readonly ring: ReliefRingSettings }
  | { readonly t: 'close'; readonly world: string }
  /** The project's kits, piece seed or damaged looks changed: `world` derives again what the new piece table changes. */
  | { readonly t: 'kits'; readonly world: string; readonly kits: readonly PieceKitSource[]; readonly pieceSeed: number; readonly damaged: readonly DamageLooksSource[] }
  /**
   * What grows on the project's voxel ground from now on (the cover job's table: its dressings and the voxel
   * materials that name them; null: nothing) and the boxes of the props rule plants keep clear of (world metres,
   * six floats a prop, each named by its object; null: none): every open world, and those opened later, makes its ground cover by them.
   */
  | { readonly t: 'cover'; readonly table?: unknown; readonly clear?: CoverClearBoxes | null }
  /** The flow records every open world's liquid reads from now on (the open scenes' flow guides, the liquids' speed scales: `flowFieldOf`). */
  | { readonly t: 'flow'; readonly field: FlowField | null }
  /** Where the view looks (metres): every world streams around it. */
  | { readonly t: 'focus'; readonly x: number; readonly y: number; readonly z: number }
  /** The world map's camera (metres; null: the map closed): while it is set no world reads a chunk, its near field is let go, and its far field is selected from there. */
  | { readonly t: 'map'; readonly eye: readonly [number, number, number] | null }
  /** A change the backend applied to `world` (the editor feed's `voxelsChanged`). */
  | { readonly t: 'changed'; readonly world: string; readonly change: WorldChange }
  /** Read `world`'s far nodes over its changes again now, those an edit mode holds too (the backend builds them first). */
  | { readonly t: 'farNow'; readonly world: string }
  /** The page's GPU bytes of drawn chunks (`[cx, cy, cz, bytes]` repeated) of a world or a structure grid (its draw name). */
  | { readonly t: 'drawn'; readonly world: string; readonly bytes: readonly number[]; readonly coarse: number; readonly kits: number }
  /** Where the open scenes' structure objects of `world` place its grids, each with its structure's box (every one; a grid left out is not drawn). */
  | { readonly t: 'grids'; readonly world: string; readonly places: readonly PlacedGrid[] }
  /** What a ray (world metres) meets first within `maxM` in every world and its drawn grids, each grid in its own frame (`props`: a prop's whole cells too, which no other pick meets; `far`: the far nodes drawn too, where no level knows the place). */
  | { readonly t: 'pick'; readonly id: number; readonly origin: readonly [number, number, number]; readonly dir: readonly [number, number, number]; readonly maxM: number; readonly props?: boolean; readonly far?: boolean }
  /** The surface under a cell of `world`'s own lattice and its fields, the two distances with them, as the view holds the cells now. */
  | { readonly t: 'surface'; readonly id: number; readonly world: string; readonly cell: readonly [number, number, number] }
  /** The flow over `world`'s liquid surfaces within `radiusM` across of `at` (metres), as the view holds the cells and the flow records now. */
  | { readonly t: 'flowArrows'; readonly id: number; readonly world: string; readonly at: readonly [number, number, number]; readonly radiusM: number }
  /** Where the page's see-through subjects stand (world cells, x y z each; `n` its number for them): every world answers their rooms with its batches (ChunkDrawBatcher.setFocus). */
  | { readonly t: 'roomFocus'; readonly n: number; readonly cells: readonly number[] }
  /** The View menu's voxel debug views from now on (scene-voxels-overlays.ts). */
  | { readonly t: 'views'; readonly views: VoxelViewsOn };

/** Worker → page. */
export type SceneVoxelsOut =
  | { readonly t: 'batch'; readonly batch: ChunkDrawBatch }
  /** `world` took the new kits: what they change swaps in with the swap group `group` (0: nothing to derive again). */
  | { readonly t: 'kits'; readonly world: string; readonly group: number }
  /** The world could not be opened or read again (it is not drawn, or drawn as it was). */
  | { readonly t: 'problem'; readonly world: string; readonly message: string }
  /** What a world holds (after it settles; tests and the status read it) and its extent (its listed regions' box, metres; null: none listed). */
  | { readonly t: 'state'; readonly world: string; readonly revision: number; readonly resident: number; readonly settled: boolean; readonly bytes: number; readonly grids?: Readonly<Record<string, { readonly resident: number; readonly settled: boolean }>>; readonly extent?: WorldExtent | null; readonly farWalk?: { readonly nodes: number; readonly bytes: number }; readonly rooms?: SceneRoomsState }
  /** What `world`'s far nodes miss of its changes, whenever that changed. */
  | { readonly t: 'farView'; readonly world: string; readonly view: FarView }
  /** A pick's answer: the nearest stop (metres along the ray), its world and grid (0: the world grid), or none. */
  | { readonly t: 'picked'; readonly id: number; readonly hit: ScenePickHit | null }
  /** A surface read's answer (null: the world is not open). */
  | { readonly t: 'surface'; readonly id: number; readonly read: SceneSurfaceRead | null }
  /** A flow read's answer: six numbers an arrow, a surface point and its flow (metres, m/s; null: the world is not open). */
  | { readonly t: 'flowArrows'; readonly id: number; readonly arrows: readonly number[] | null }
  /** A voxel debug view of `world` as built now (debug-overlay-geometry.ts' arrays, world metres; empty: nothing, or the view off) and what it holds. */
  | { readonly t: 'overlay'; readonly world: string; readonly kind: VoxelViewKind; readonly positions: Float32Array; readonly colours: Float32Array; readonly lines?: Float32Array; readonly counts: Readonly<Record<string, number>> };

/** The Scene view's voxel debug views (the View menu's Voxels). */
export type VoxelViewKind = 'regions' | 'walk' | 'roles' | 'barriers';
export type VoxelViewsOn = Readonly<Record<VoxelViewKind, boolean>>;
/** Every view, in the menu's order. */
export const VOXEL_VIEW_KINDS: readonly VoxelViewKind[] = Object.freeze(['regions', 'walk', 'roles', 'barriers']);

/** What a world's open regions cost the view's worker so far (scene-voxels-rooms.ts), beside its streamer's derive. */
export interface SceneRoomsState {
  readonly stitchMs: number;
  readonly chunks: number;
  readonly stampMs: number;
  readonly slices: number;
  /** The streamer's derives as sampled: how many, and their summed milliseconds (its recent samples). */
  readonly derives: number;
  readonly deriveMs: number;
  /** Regions and enclosed regions stitched now. */
  readonly regions: number;
  readonly enclosed: number;
}

/** A world's extent: the box of its listed region files (world metres). */
export interface WorldExtent {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** The box (world metres) a world's listed region files cover (`names`: the files; null: none of them a region of `layout`). */
export function regionsExtent(names: Iterable<string>, layout: RegionLayout, side: number): WorldExtent | null {
  let lo: [number, number, number] | null = null;
  let hi: [number, number, number] = [0, 0, 0];
  for (const n of names) {
    const r = parseRegionFileName(layout, n);
    if (r === null) continue;
    // A column's height is not in its name: a region side either way of the ground, as a stack's first row.
    const a = [r.rx, layout === 'column' ? -1 : r.ry, r.rz];
    const b = [r.rx + 1, layout === 'column' ? 1 : r.ry + 1, r.rz + 1];
    if (lo === null) {
      lo = [a[0]!, a[1]!, a[2]!];
      hi = [b[0]!, b[1]!, b[2]!];
    } else
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i]!, a[i]!);
        hi[i] = Math.max(hi[i]!, b[i]!);
      }
  }
  const m = side * VOXEL_SIZE_M;
  return lo === null ? null : { min: [lo[0] * m, lo[1] * m, lo[2] * m], max: [hi[0] * m, hi[1] * m, hi[2] * m] };
}

/**
 * What lies under a cell: a surface with its fields (the ones a dressing
 * rule reads, distances included), no surface within the per-point form's
 * reach, or cells the view has not loaded (never a guess).
 */
export type SceneSurfaceRead = { readonly state: 'surface'; readonly point: SurfacePoint } | { readonly state: 'none' } | { readonly state: 'unloaded' };

/** The surface under cell (x, y, z) of a world read through `src`, with its distances: the kernel's per-point form, nothing kept. */
export function sceneSurfaceRead(src: SurfaceSource, cell: readonly [number, number, number]): SceneSurfaceRead {
  const point = surfacePointOut();
  const got = surfacePoint(src, cell[0], cell[1], cell[2], true, point);
  return got === null ? { state: 'unloaded' } : got ? { state: 'surface', point } : { state: 'none' };
}

/**
 * Where a pick's ray stopped: metres along it, the world and grid (0: the world grid), the cell in that grid and the
 * face it entered by (the stopping cell's outward normal, in the grid's frame; 0, 0, 0: it started inside), and the
 * cell's voxel value (null: not read).
 */
export interface ScenePickHit {
  readonly world: string;
  readonly grid: number;
  readonly t: number;
  readonly cell: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly record: number | null;
}
