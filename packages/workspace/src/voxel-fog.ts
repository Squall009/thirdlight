/**
 * Fog bodies in the editor's backend: a `fogBody` object's gas voxels
 * written into its lattice from its record, and written again when the
 * record or what lies in its box changes, as part of the change (a
 * regenerated structure of the voxel engine's foundations: a definition
 * whose voxels the backend writes).
 *
 * - **Which lattice**: the props' rule (`latticeAt`, voxel-props.ts): a body
 *   whose box's middle lies in a structure grid's box (its generator's
 *   cells where its structure object stands; the lowest grid id where boxes
 *   overlap) writes that grid's cells and none of the world's; else the
 *   world grid's. Nothing is stored for it. A body has no turn of its own:
 *   in a grid its box is its middle and size on the grid's axes, its place
 *   taken relative to the structure object (as a prop's transform is),
 *   clipped to the grid's box. A body is placed as a prop is: a root body
 *   keeps its place in the world, and when the house moves or turns it is
 *   placed again where it now stands in the house's frame (its cells in the
 *   grid written again in the same step), or in the world's once its middle
 *   leaves the box; a structure's child (its place composed through the
 *   structure by `sceneFogBodies`, the one composition) keeps its place in
 *   the grid, so the same key and nothing written when the house moves.
 * - **A command** that makes, changes, moves or deletes a body writes its
 *   gas as its own stroke after the water's: the boxes it left cleared of
 *   its gas (in the lattice it left), the box it has written, attached to
 *   the command's project entry (one undo step with the scene edit). The
 *   cells under structures, splines and water the same command wrote are
 *   followed too, and a structure grid the command's structures wrote (a
 *   regenerate writes the generator's voxels over its bodies' gas) has its
 *   bodies written again in the same step.
 * - **A stroke** of the world or a hand edit on a structure's grid: the
 *   parts of every body's box the stroke's cells (and the water that
 *   followed it) meet are written again in the same stroke, after the edit
 *   and the water: a dug cell takes the fog, raised ground keeps none. A
 *   body's gas in a grid is never kept as the structure's hand edit (its
 *   capture reads it as air: `fogOwnsCell`).
 *
 * A body is written a chunk at a time and nothing of it is held between
 * steps: each cell's value follows from the records and the cell, so an
 * undo or a redo (which put the stroke's chunks back as they were) needs
 * nothing read again. No work bound of a stroke applies to it: a box is
 * bound only by the world, or by its grid's box. In the world grid a cell a
 * structure's wall stands over is left (read as the water's fill reads it,
 * but to the world's bounds: a box reaches past the region files there are,
 * and the writes make the files they need).
 */
import { FOG_BODY_PATCH_METRES_DEFAULT, placedStructureGrids, type SceneFogBody } from '@thirdlight/project-model';
import {
  FILL_OUTSIDE,
  fogBodySpec,
  fogChunks,
  fogChunkWrites,
  fogRegions,
  GridFrame,
  valueOf,
  VOXEL_SIZE_M,
  WORLD_GRID_ID,
  type CellBox,
  type ChunkUndo,
  type FillWorld,
  type FogBodySpec,
  type StructureDefinition,
  type StructureGenerator,
  type VoxelRecord,
} from '@thirdlight/voxel';
import { latticeAt, type PropGrid } from './voxel-props';
import type { RegionWorld } from './voxel-world-files';
import { StepWrites, waterFillWorld, type WaterWorld } from './voxel-water';

/** A fog body placed in its lattice. */
export interface FogPlaced {
  readonly entityId: string;
  readonly world: string;
  /** 0 the world grid, else the structure grid its box's middle stands in. */
  readonly lattice: number;
  /** Its box in its lattice's cells (in a grid: on the grid's axes, clipped to the grid's box). */
  readonly spec: FogBodySpec;
  /** Everything its cells depend on, as text: two placements of one key write the same cells. */
  readonly key: string;
}

/** A body a command changed: as it was placed and as it is (null: none, or no place). */
export interface FogChange {
  readonly before: FogPlaced | null;
  readonly after: FogPlaced | null;
}

/** The cells a step changed some other way, by lattice: the world grid's, and each structure grid's (in its own cells). */
export interface FogEdits {
  readonly world: readonly CellBox[];
  readonly grids: ReadonlyMap<number, readonly CellBox[]>;
}

/** What a step wrote of the fog. */
export interface FogWrites {
  /** The undo record, newest writes first (so it goes before the edit's own record). */
  readonly record: ChunkUndo[];
  readonly cells: number;
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  /** The world cells written (inclusive; null: none in the world grid). */
  readonly box: CellBox | null;
  /** The world chunks written ([cx, cy, cz] each; a grid's chunks are in the record). */
  readonly chunks: Array<readonly [number, number, number]>;
  /** Milliseconds the fog took (reads and writes). */
  readonly ms: number;
}

/** A grid-local metre rounded to a micrometre: a turn's rounding noise makes no new key, and no cell face moves by it. */
const MICRO = 1e6;
const micro = (v: number): number => Math.round(v * MICRO) / MICRO;

/** A body's spec standing on `at` (its lattice's metres). */
function specAt(b: SceneFogBody, at: readonly [number, number, number]): FogBodySpec {
  const patchiness = b.body.patchiness ?? 0;
  const patches = patchiness > 0 ? { patchiness, metres: b.body.patchMetres ?? FOG_BODY_PATCH_METRES_DEFAULT } : undefined;
  return fogBodySpec(at, b.body.size, b.body.material, b.body.density, b.body.fade, VOXEL_SIZE_M, patches);
}

/** A body placed by the props' lattice rule among `grids` (its world's structure grids; null: it has no place). */
export function placeFogBody(b: SceneFogBody, grids: ReadonlyMap<number, PropGrid>): FogPlaced | null {
  if (b.at === null) return null;
  const lattice = latticeAt(grids, [b.at[0], b.at[1] + b.body.size[1] / 2, b.at[2]]);
  const g = lattice === WORLD_GRID_ID ? undefined : grids.get(lattice)!;
  const spec = g === undefined ? specAt(b, b.at) : { ...specAt(b, new GridFrame(g.place).toGrid(b.at[0], b.at[1], b.at[2]).map(micro) as [number, number, number]), clip: g.box };
  return { entityId: b.entityId, world: b.body.world, lattice, spec, key: JSON.stringify([lattice, spec]) };
}

/** Every body of `bodies` placed among `grids` (those with no place left out). */
export function placeFogBodies(bodies: readonly SceneFogBody[], grids: ReadonlyMap<number, PropGrid>): FogPlaced[] {
  return bodies.map((b) => placeFogBody(b, grids)).filter((p): p is FogPlaced => p !== null);
}

/** Each world's structure grids as the lattice rule reads them (their place and box by `gen`), from the scenes. */
export function fogGrids(scenes: readonly unknown[], gen: StructureGenerator<StructureDefinition>): Map<string, Map<number, PropGrid>> {
  return new Map([...placedStructureGrids(scenes, gen)].map(([world, list]) => [world, new Map(list.map((g) => [g.gridId, { place: g, box: g.box }]))]));
}

/** The cells of each chunk ([cx, cy, cz], of `shift`: log2 of the chunk's edge), a box each. */
export function chunkCellBoxes(chunks: ReadonlyArray<readonly [number, number, number]>, shift: number): CellBox[] {
  const e = (1 << shift) - 1;
  return chunks.map(([cx, cy, cz]) => ({ minX: cx << shift, maxX: (cx << shift) + e, minY: cy << shift, maxY: (cy << shift) + e, minZ: cz << shift, maxZ: (cz << shift) + e }));
}

/** A structure grid as its bodies' writer reads it: its cells inside its box, nothing outside (null: the grid is not open). */
function gridFill(w: WaterWorld, gridId: number, box: CellBox): { fill: FillWorld; into: { gridId: number; world: RegionWorld } } | null {
  const rw = w.grids.find((g) => g.place.gridId === gridId)?.world;
  if (rw === undefined) return null;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const value = (x: number, y: number, z: number): number => (x < box.minX || x > box.maxX || y < box.minY || y > box.maxY || z < box.minZ || z > box.maxZ ? FILL_OUTSIDE : valueOf(rw.store.voxelAt(x, y, z, rec)));
  return { fill: { value }, into: { gridId, world: rw } };
}

/**
 * A step's fog, one lattice after another (the world grid, then the structure grids by id): each body of `world` in
 * `changes` written again over the boxes it left and stands in, and every body's box where `edits` meet it.
 * `placed` are the world's bodies as the scenes place them now, `grids` its structure grids now. Null: nothing
 * written.
 */
export function rewriteFog(w: WaterWorld, world: string, grids: ReadonlyMap<number, PropGrid>, changes: readonly FogChange[], placed: readonly FogPlaced[], edits: FogEdits): FogWrites | null {
  const t0 = performance.now();
  const ofWorld = (p: FogPlaced | null): p is FogPlaced => p !== null && p.world === world;
  const before = changes.map((c) => c.before).filter(ofWorld);
  const after = changes.map((c) => c.after).filter(ofWorld);
  const all = placed.filter(ofWorld);
  const lattices = new Set([...before, ...after].map((p) => p.lattice));
  if (edits.world.length > 0) lattices.add(WORLD_GRID_ID);
  for (const [id, b] of edits.grids) if (b.length > 0) lattices.add(id);
  const out = new StepWrites();
  const shift = w.world.opts.grid.shift;
  let worldFill: FillWorld | null = null;
  for (const lattice of [...lattices].sort((a, b) => a - b)) {
    const specs = (list: readonly FogPlaced[]): FogBodySpec[] => list.filter((p) => p.lattice === lattice).map((p) => p.spec);
    const bodies = specs(all);
    const gone = specs(before);
    const now = specs(after);
    const e = lattice === WORLD_GRID_ID ? edits.world : (edits.grids.get(lattice) ?? []);
    const regions = fogRegions([...gone, ...now], bodies, e);
    if (regions.length === 0) continue;
    let fill: FillWorld;
    let into: { gridId: number; world: RegionWorld } | undefined;
    if (lattice === WORLD_GRID_ID) fill = worldFill ??= waterFillWorld(w, false);
    else {
      // A grid no structure stands on now (deleted with its structure): its cells went with it.
      const g = grids.get(lattice);
      const gf = g === undefined ? null : gridFill(w, lattice, g.box);
      if (gf === null) continue;
      ({ fill, into } = gf);
    }
    for (const c of fogChunks(regions, shift)) out.write(w, fogChunkWrites(c, shift, regions, bodies, gone, fill), into);
  }
  if (out.cells === 0) return null;
  return { record: out.record, cells: out.cells, parts: out.parts, materialSwaps: [...out.swaps].sort((a, b) => a - b), box: out.box, chunks: [...out.chunks.values()], ms: performance.now() - t0 };
}

/** After a change of the cells inside `edits`: the parts of every body's box they meet written again, each in its lattice. */
export function followFog(w: WaterWorld, world: string, grids: ReadonlyMap<number, PropGrid>, placed: readonly FogPlaced[], edits: FogEdits): FogWrites | null {
  return placed.length === 0 ? null : rewriteFog(w, world, grids, [], placed, edits);
}
