/**
 * The bench forest: a neutral wood of a square kilometre on the 8 km world, for judging how plants are drawn from the
 * detail ring's edge out to a kilometre. Its trees are the engine's own starter tree (the Basic Kit's `basic-tree`,
 * grown by a dressing whose one large species is the kit's Woodland tree with the bench's seed and density), placed
 * through the commands a designer's tools send: the kit added (one undo step; left as found when it is there
 * already), the dressing, an instance of the world's grass naming it, and the instance painted over the top cells of
 * the square by brush strokes that follow the ground (its heights read with `queryVoxels`). The large-plant set grows
 * the trees there, stamps them into the prop overlay and draws them as stored copies; the tree's first stamp makes its
 * two far colours as for any model. Taken out by the project's undo, newest first, so the world's files end as they
 * were (a paint cannot be painted back: the ground under it is of several materials).
 *
 * Engine-owned test data for pictures and measuring, not a product feature.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SCATTER_LIMITS, type DressingDef, type DressingSpecies } from '@thirdlight/project-model';
import { canonicalEditCommand, chunkGrid, editChunks, EditRefused, VOXEL_SIZE_M, type ChunkEdge } from '@thirdlight/voxel';
import { QUERY_POINTS_MAX } from '@thirdlight/workspace';

import { addBenchKit, basicKitDressings, undoBenchSteps, type BenchCoverApi, type BenchUndoStep } from './bench-cover';
import { assetIdOf } from './bench-stand';
import { TALL_TREE, tallTreeGlb } from './bench-tall-tree';
import { BENCH_FOREST_SQUARE } from './lighting-cameras';

/**
 * Where the forest stands and what makes it: the square (lighting-cameras.ts, beside the cameras that look at it), the
 * spacing of the height samples and brush dabs, the kit's dressing and species it is grown from, its own dressing and
 * the instance of the world's grass (a voxel id no bench and no world cell uses) its ground is painted with.
 */
export const BENCH_FOREST = Object.freeze({
  square: BENCH_FOREST_SQUARE,
  step: 8,
  kitDressing: 'basic-woodland',
  kitTree: 'basic-tree',
  dressing: 'bench-forest',
  floor: Object.freeze({ materialId: 'mat-bench-forest-floor', name: 'Bench forest floor', id: 4020, instanceOf: 'voxel-grass' }),
  /** The seed the species is grown with when none is given. */
  seed: 1,
  /**
   * The tall tree's species (bench-tall-tree.ts, about 20 m): the kit tree's conditions, spaced for a crown 6 m
   * across, and drawn as its impostor from about 155 m (the engine's switch for its 10.9 m sphere at 0.15): inside
   * low's and medium's plant band (192 m), so the band shows the impostor between the model and the far cells (at
   * 0.1 the switch fell at 233 m, past the band, and the model drew to its end).
   */
  tall: Object.freeze({ density: 0.008, spacing: 8, impostorSize: 0.15 }),
});

/** The kit's Woodland tree as its pack holds it. */
export function kitTreeSpecies(): DressingSpecies {
  const d = basicKitDressings().find((x) => x.dressingId === BENCH_FOREST.kitDressing);
  const s = d?.species.find((x) => x.class === 'large' && x.model === BENCH_FOREST.kitTree);
  if (s === undefined) throw new Error(`the Basic Kit's ${BENCH_FOREST.kitDressing} has no large ${BENCH_FOREST.kitTree}`);
  return s;
}

/**
 * The forest's settings: the species' seed and its density in plants a square metre (absent: the kit's own), and its
 * `impostorSize`, the share of the view's height below which a tree draws as its impostor (absent: the kit's own,
 * none: its model all the way). The size is a drawing field: changing it grows no plant again.
 */
export interface BenchForestGrow {
  readonly seed?: number;
  readonly density?: number;
  readonly impostorSize?: number;
  /** Which tree grows: the Basic Kit's small one (default) or the bench's tall one (bench-tall-tree.ts). */
  readonly tree?: BenchForestTree;
}

export type BenchForestTree = 'kit' | 'tall';

/** The tall tree's species: the kit tree's conditions and scale, the tall tree's model, spacing and impostor size. */
export function tallTreeSpecies(model: string): DressingSpecies {
  const t = BENCH_FOREST.tall;
  return { ...kitTreeSpecies(), model, density: t.density, spacing: t.spacing, impostorSize: t.impostorSize };
}

/** The forest's species with `impostorSize` set (null: left out, the model all the way), refused outside the format's bounds. */
export function withImpostorSize(species: DressingSpecies, size: number | null): DressingSpecies {
  const { impostorSize: _was, ...rest } = species;
  if (size === null) return rest;
  const L = SCATTER_LIMITS.impostorSize;
  if (!(size >= L.min && size <= L.max)) throw new Error(`the bench forest's impostorSize is a share of the view's height in [${L.min}, ${L.max}], not ${String(size)}`);
  return { ...rest, impostorSize: size };
}

/** The forest's dressing: the kit's Woodland tree as its one species, at the seed, density and impostor size given. */
export function benchForestDressing(grow: BenchForestGrow = {}, tallModel: string | null = null): DressingDef {
  if (grow.tree === 'tall' && tallModel === null) throw new Error('the bench forest\'s tall tree needs its model imported first');
  const tree = grow.tree === 'tall' ? tallTreeSpecies(tallModel!) : kitTreeSpecies();
  const density = grow.density ?? tree.density;
  if (!(density > 0)) throw new Error(`the bench forest's density is a number over 0 (plants a square metre), not ${String(grow.density)}`);
  const grown = { ...tree, seed: grow.seed ?? BENCH_FOREST.seed, density };
  return { dressingFormat: 1, dressingId: BENCH_FOREST.dressing, name: 'Bench forest', species: [grow.impostorSize === undefined ? grown : withImpostorSize(grown, grow.impostorSize)] };
}

/** One `queryVoxels` heights read (its columns are the dab centres of the rows it covers). */
export interface ForestHeightsQuery {
  readonly min: readonly [number, number];
  readonly max: readonly [number, number];
  readonly step: number;
}

/** A heights answer: its first column, step and size, and the top surface's height a column (null: none read). */
export interface ForestHeights {
  readonly min: readonly [number, number];
  readonly step: number;
  readonly nx: number;
  readonly nz: number;
  readonly heights: ReadonlyArray<number | null>;
}

/** Columns of the square a side: one at the middle of each step-sized block. */
const columnsASide = (): number => Math.round(BENCH_FOREST.square.side / BENCH_FOREST.step);

/** The heights reads that cover the square's columns, whole rows each, oldest row first. */
export function forestHeightQueries(): ForestHeightsQuery[] {
  const { square, step } = BENCH_FOREST;
  const n = columnsASide();
  const rows = Math.max(1, Math.floor(QUERY_POINTS_MAX / n));
  const first = (i: number): number => i * step + step / 2;
  const out: ForestHeightsQuery[] = [];
  for (let r = 0; r < n; r += rows) {
    const last = Math.min(n, r + rows) - 1;
    out.push({ min: [square.x0 + first(0), square.z0 + first(r)], max: [square.x0 + first(n - 1), square.z0 + first(last)], step });
  }
  return out;
}

/** The heights reads put together into one grid of the square's columns. */
export function joinForestHeights(parts: readonly ForestHeights[]): ForestHeights {
  if (parts.length === 0) throw new Error('no heights read');
  const nx = parts[0]!.nx;
  if (parts.some((p) => p.nx !== nx || p.step !== parts[0]!.step)) throw new Error('the heights reads do not share their columns');
  return { min: parts[0]!.min, step: parts[0]!.step, nx, nz: parts.reduce((n, p) => n + p.nz, 0), heights: parts.flatMap((p) => [...p.heights]) };
}

/**
 * The half heights (cells) a stroke's box dabs may take: a dab goes in the smallest that reaches its column's top
 * from the ground under every neighbour's half-way point; steeper ground than the largest grows no tree (the kit's
 * tree keeps to 25° slopes) and is left unpainted.
 */
export const FOREST_DAB_HALF_HEIGHTS = Object.freeze([3, 6, 12, 24] as const);

/** Columns a side of the blocks a stroke is made of (whole blocks, so a stroke's chunks lie together). */
const BLOCK_COLUMNS = 16;

/**
 * The paint strokes of the square's top cells with voxel id `material`: brushes of box dabs a step apart, one at each
 * column, centred on its top cell, so each paints the top cells of its block and the few under them (role and shape
 * kept). A stroke holds dabs of one half height, whole blocks of columns, as many as the edit's undo budget lets one
 * stroke touch in a world of chunks of `edge` cells (the engine's own count, `editChunks`). Same heights, same strokes.
 */
export function forestPaintStrokes(h: ForestHeights, material: number, edge: ChunkEdge = 32): Array<Record<string, unknown>> {
  const c = (m: number): number => Math.floor(m / VOXEL_SIZE_M + 1e-9);
  const half = Math.round(h.step / VOXEL_SIZE_M / 2);
  const at = (ix: number, iz: number): number | null => (ix < 0 || iz < 0 || ix >= h.nx || iz >= h.nz ? null : (h.heights[iz * h.nx + ix] ?? null));
  // Dabs by half height, then by block (row-major), each a cell triple.
  const dabs = new Map<number, Map<number, number[]>>(FOREST_DAB_HALF_HEIGHTS.map((y) => [y, new Map()]));
  const blocksX = Math.ceil(h.nx / BLOCK_COLUMNS);
  for (let iz = 0; iz < h.nz; iz++) {
    for (let ix = 0; ix < h.nx; ix++) {
      const top = at(ix, iz);
      if (top === null) continue;
      let rise = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const n = at(ix + dx, iz + dz);
        if (n !== null) rise = Math.max(rise, Math.abs(n - top));
      }
      // Half-way to a neighbour the ground lies about half its rise off; two cells more for the bends between.
      const need = Math.ceil(rise / VOXEL_SIZE_M / 2) + 2;
      const y = FOREST_DAB_HALF_HEIGHTS.find((v) => v >= need);
      if (y === undefined) continue;
      const block = Math.floor(iz / BLOCK_COLUMNS) * blocksX + Math.floor(ix / BLOCK_COLUMNS);
      const list = dabs.get(y)!;
      // The top cell is the one the surface's height lies in (a height on a cell's floor is the cell under it).
      (list.get(block) ?? list.set(block, []).get(block)!).push(c(h.min[0] + ix * h.step) + 0.5, Math.ceil(top / VOXEL_SIZE_M - 1e-9) - 0.5, c(h.min[1] + iz * h.step) + 0.5);
    }
  }
  const grid = chunkGrid(edge);
  const stroke = (y: number, points: number[]): Record<string, unknown> => ({ v: 3, grid: 0, kind: 'brush', shape: 'box', size: [half, y, half], points, mode: 'paint', voxel: { material, wetness: 0 }, smooth: false });
  const fits = (cmd: Record<string, unknown>): boolean => {
    try {
      editChunks(grid, canonicalEditCommand(cmd));
      return true;
    } catch (e) {
      if (e instanceof EditRefused && e.code === 'over_budget') return false;
      throw e;
    }
  };
  const out: Array<Record<string, unknown>> = [];
  for (const [y, blocks] of dabs) {
    let points: number[] = [];
    for (const block of [...blocks.keys()].sort((a, b) => a - b)) {
      const more = [...points, ...blocks.get(block)!];
      if (points.length === 0 || fits(stroke(y, more))) points = more;
      else {
        out.push(stroke(y, points));
        points = [...blocks.get(block)!];
      }
      if (!fits(stroke(y, points))) throw new Error(`a block of ${BLOCK_COLUMNS} × ${BLOCK_COLUMNS} columns of dabs ${y} cells high is over one edit's undo budget`);
    }
    if (points.length > 0) out.push(stroke(y, points));
  }
  return out;
}

/** What the forest's calls answer: the bench cover's api and a query (`queryVoxels`'s answer, as it is). */
export interface BenchForestApi extends BenchCoverApi {
  query(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const codeOf = (r: Record<string, unknown>): string | undefined => (r['error'] as { code?: string } | undefined)?.code;

/** A placed forest: what was written, its undo, and its species' impostor size changed in place (false: it was that already). */
export interface BenchForest {
  readonly facts: Record<string, unknown>;
  undo(): Promise<void>;
  setImpostorSize(size: number | null): Promise<boolean>;
}

/**
 * Places the bench forest in `world`; returns what was written and the undo. A step refused stops the placing, and
 * what was made is taken out. The forest's own dressing or floor already in the project (a stopped run's) is refused
 * before anything is written: it is taken out by that run's undo, or by hand.
 */
export async function placeBenchForest(b: BenchForestApi, world: string, grow: BenchForestGrow = {}, log: (s: string) => void = console.log): Promise<BenchForest> {
  const F = BENCH_FOREST;
  const steps: BenchUndoStep[] = [];
  const kit = await addBenchKit(b, 'bench forest', log);
  if (kit.added) steps.push('pack');
  // The tall tree's file written into its own folder and imported (one undo step; the folder goes with it).
  const tallFolder = join(b.projectDir, ...TALL_TREE.folder.split('/'));
  const tall = grow.tree === 'tall';
  if (tall && existsSync(tallFolder)) throw new Error(`the bench forest's tall tree folder ${TALL_TREE.folder} is there already (a stopped run's?): take it out first`);
  const undo = async (): Promise<void> => void (await undoBenchSteps(b, steps, 'bench forest', log, (kind) => {
    if (kind === 'pack') kit.removeFiles();
    if (kind === 'import') rmSync(tallFolder, { recursive: true, force: true });
  }));
  const step = async (kind: BenchUndoStep, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await b.raw(op, args);
    if (r['ok'] !== true) throw new Error(`the bench forest's ${op}: ${codeOf(r) === 'no_change' ? 'there already (a stopped run\'s?): take it out first' : JSON.stringify(r).slice(0, 400)}`);
    steps.push(kind);
    return r;
  };
  let dressing: DressingDef;
  let drawn: DressingDef;
  try {
    let tallModel: string | null = null;
    if (tall) {
      mkdirSync(tallFolder, { recursive: true });
      writeFileSync(join(tallFolder, TALL_TREE.file), tallTreeGlb());
      await step('import', 'importAssets', { folder: TALL_TREE.folder });
      tallModel = assetIdOf(b.projectDir, TALL_TREE.folder, TALL_TREE.file);
    }
    dressing = benchForestDressing(grow, tallModel);
    drawn = dressing;
    await step('dressing', 'setDressing', { dressing });
    const t0 = performance.now();
    const named = await step('material', 'setMaterial', { material: { materialId: F.floor.materialId, name: F.floor.name, shader: 'standard', params: {}, textures: {}, instanceOf: F.floor.instanceOf, voxel: { id: F.floor.id, dressing: F.dressing } } });
    log(`bench forest: the floor named in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const parts: ForestHeights[] = [];
    for (const q of forestHeightQueries()) {
      const r = await b.query('queryVoxels', { world, heights: { min: [...q.min], max: [...q.max], step: q.step } });
      const h = r['heights'] as ForestHeights | undefined;
      if (r['ok'] !== true || h === undefined) throw new Error(`the bench forest's heights: ${JSON.stringify(r).slice(0, 400)}`);
      parts.push(h);
    }
    const heights = joinForestHeights(parts);
    const strokes = forestPaintStrokes(heights, F.floor.id);
    const painted: Array<Record<string, unknown>> = [];
    for (const command of strokes) {
      const t1 = performance.now();
      const r = await step('stroke', 'editVoxels', { world, command });
      const grown = ((r['plants'] as Array<{ plants: number; written: string[] }> | undefined) ?? [])[0];
      const dabs = (command['points'] as number[]).length / 3;
      painted.push({ halfHeight: (command['size'] as number[])[1], dabs, cells: r['cells'] ?? null, plants: grown?.plants ?? null, tiles: grown?.written.length ?? null, s: Number(((performance.now() - t1) / 1000).toFixed(1)) });
      log(`bench forest: ${dabs} dabs painted, ${String(r['cells'] ?? '?')} cells, ${grown?.plants ?? '?'} plants in the world, ${grown?.written.length ?? 0} tiles written`);
    }
    const unread = heights.heights.filter((v) => v === null).length;
    log(`bench forest: placed (${steps.join(', ')})`);
    // A later impostor size is one more dressing step, taken out by the same undo (newest first).
    const setImpostorSize = async (size: number | null): Promise<boolean> => {
      const species = withImpostorSize(drawn.species[0]!, size);
      if (species.impostorSize === drawn.species[0]!.impostorSize) return false;
      const next = { ...drawn, species: [species] };
      await step('dressing', 'setDressing', { dressing: next });
      drawn = next;
      log(`bench forest: impostorSize ${size === null ? 'left out' : String(size)}`);
      return true;
    };
    return { facts: { tree: tall ? 'tall' : 'kit', square: F.square, seed: dressing.species[0]!.seed, density: dressing.species[0]!.density, species: dressing.species[0], columns: heights.heights.length, unread, named: named['plants'] ?? null, painted }, undo, setImpostorSize };
  } catch (e) {
    await undo().catch((err: unknown) => log(`bench forest: not all taken out after a failed placing: ${String(err)}`));
    throw e;
  }
}
