/**
 * Fog bodies in the editor's backend: a `fogBody` object's gas voxels
 * written into its world grid from its record, and written again when the
 * record or what lies in its box changes, as part of the change (a
 * regenerated structure of the voxel engine's foundations: a definition
 * whose voxels the backend writes).
 *
 * - **A command** that makes, changes, moves or deletes a body writes its
 *   gas as its own stroke after the water's: the boxes it left cleared of
 *   its gas, the box it has written, attached to the command's project
 *   entry (one undo step with the scene edit). The cells under structures,
 *   splines and water the same command wrote are followed too.
 * - **A stroke** of the world or a hand edit on a structure's grid: the
 *   parts of every body's box the stroke's cells (and the water that
 *   followed it) meet are written again in the same stroke, after the edit
 *   and the water: a dug cell takes the fog, raised ground keeps none.
 *
 * A body is written a chunk at a time and nothing of it is held between
 * steps: each cell's value follows from the records and the cell, so an
 * undo or a redo (which put the stroke's chunks back as they were) needs
 * nothing read again. No work bound of a stroke applies to it: a box is
 * bound only by the world. The world grid alone is written; a cell a
 * structure's wall stands over is left (read as the water's fill reads it,
 * but to the world's bounds: a box reaches past the region files there are,
 * and the writes make the files they need).
 */
import { FOG_BODY_PATCH_METRES_DEFAULT, type SceneFogBody } from '@thirdlight/project-model';
import { fogBodySpec, fogChunks, fogChunkWrites, fogRegions, VOXEL_SIZE_M, type CellBox, type ChunkUndo, type FogBodySpec } from '@thirdlight/voxel';
import { StepWrites, waterFillWorld, type WaterWorld } from './voxel-water';

/** A body a command changed: as it was and as it is (null: none). */
export interface FogChange {
  readonly before: SceneFogBody | null;
  readonly after: SceneFogBody | null;
}

/** What a step wrote of the fog. */
export interface FogWrites {
  /** The undo record, newest writes first (so it goes before the edit's own record). */
  readonly record: ChunkUndo[];
  readonly cells: number;
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  /** The cells written (inclusive; null: none). */
  readonly box: CellBox | null;
  /** The world chunks written ([cx, cy, cz] each). */
  readonly chunks: Array<readonly [number, number, number]>;
  /** Milliseconds the fog took (reads and writes). */
  readonly ms: number;
}

/** A body's spec in the world's cells (null: it has no place). */
export function fogSpecOf(b: SceneFogBody): FogBodySpec | null {
  const patchiness = b.body.patchiness ?? 0;
  const patches = patchiness > 0 ? { patchiness, metres: b.body.patchMetres ?? FOG_BODY_PATCH_METRES_DEFAULT } : undefined;
  return b.at === null ? null : fogBodySpec(b.at, b.body.size, b.body.material, b.body.density, b.body.fade, VOXEL_SIZE_M, patches);
}

const specs = (bodies: readonly SceneFogBody[]): FogBodySpec[] => bodies.map(fogSpecOf).filter((s): s is FogBodySpec => s !== null);

/**
 * Writes the fog over `regions` (world cells) from `bodies` (the world's, as the scenes hold them now) and `gone`
 * (the records the changed bodies left), a chunk at a time. Null: nothing written.
 */
function writeRegions(w: WaterWorld, bodies: readonly FogBodySpec[], gone: readonly FogBodySpec[], regions: readonly CellBox[]): FogWrites | null {
  const t0 = performance.now();
  if (regions.length === 0) return null;
  const fw = waterFillWorld(w, false);
  const out = new StepWrites();
  const shift = w.world.opts.grid.shift;
  for (const c of fogChunks(regions, shift)) out.write(w, fogChunkWrites(c, shift, regions, bodies, gone, fw));
  if (out.cells === 0) return null;
  return { record: out.record, cells: out.cells, parts: out.parts, materialSwaps: [...out.swaps].sort((a, b) => a - b), box: out.box, chunks: [...out.chunks.values()], ms: performance.now() - t0 };
}

/**
 * A command's fog: each body of `world` it made, changed, moved or deleted written again over its old and new
 * boxes, and every body's box where `edits` (the world cells the command's structures, splines and water wrote)
 * meet it. `bodies` are the world's bodies as the scenes hold them now.
 */
export function rewriteFog(w: WaterWorld, world: string, changes: readonly FogChange[], bodies: readonly SceneFogBody[], edits: readonly CellBox[]): FogWrites | null {
  const inWorld = (b: SceneFogBody | null): SceneFogBody | null => (b !== null && b.body.world === world ? b : null);
  const gone = specs(changes.map((c) => inWorld(c.before)).filter((b): b is SceneFogBody => b !== null));
  const now = specs(changes.map((c) => inWorld(c.after)).filter((b): b is SceneFogBody => b !== null));
  const all = specs(bodies.filter((b) => b.body.world === world));
  return writeRegions(w, all, gone, fogRegions([...gone, ...now], all, edits));
}

/** After a change of the world's cells inside `edits` (world cells): the parts of every body's box they meet written again. */
export function followFog(w: WaterWorld, bodies: readonly SceneFogBody[], edits: readonly CellBox[]): FogWrites | null {
  const all = specs(bodies);
  return all.length === 0 ? null : writeRegions(w, all, [], fogRegions([], all, edits));
}
