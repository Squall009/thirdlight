/**
 * Running the assembly derive for one chunk: gather the chunk and its
 * apron (rule radius + consumer reach deep) into a neighbourhood, then
 * derive. The worker's derive job and the main-thread path (tests, a
 * fallback without workers) share this, so both give the same bytes.
 */
import { buildApron, type Apron } from './apron';
import { createNeighbourhood, fillNeighbourhood, jobRadius, type AssemblyRuleSet, type Neighbourhood } from './assembly';
import { assemblyRules } from './rule-registry';
import { cellInWorld, SECTION_EDGES, type CellGrid, type ChunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import { deriveChunk, deriveCollision, hashDerived, type CollisionPart, type DerivedData, type DerivePieces, type DeriveTimes } from './derived-data';
import type { PieceTable } from './piece-table';
import type { ReliefOptions } from './relief-mesh';
import { hashShader, SHADER_BORDER_CELLS, shaderOfNeighbourhood, type ShaderOut } from './derived-shader';
import { GAS_REACH_CELLS, gasOfNeighbourhood, type GasPart } from './derived-gas';
import { LIQUID_REACH_CELLS, liquidOfNeighbourhood, type LiquidPart, type UnitFlow } from './derived-liquid';
import type { FlowField } from './water/flow';
import { DERIVED_PART, valueDensity, valueOf, type VoxelRecord } from './record';
import type { VoxelStoreCandidate } from './store';

interface Scratch {
  n: Neighbourhood;
  classes: Uint8Array;
  dense: DenseChunk;
}

const scratches = new Map<string, Scratch>();

/** A reusable neighbourhood, class array and dense chunk for an edge and pad (one set per thread). */
function scratchFor(grid: ChunkGrid, pad: number): Scratch {
  const key = `${grid.edge}:${pad}`;
  let s = scratches.get(key);
  if (s === undefined) {
    const n = createNeighbourhood(grid.edge, pad);
    s = { n, classes: new Uint8Array(n.values.length), dense: createDenseChunk(grid) };
    scratches.set(key, s);
  }
  return s;
}

/**
 * The kit pieces of a chunk's derive: the world's piece table (null: no
 * kit) and which chunk (or node of its level) it is, so each cell's
 * variant is read at its world cell.
 */
export interface ChunkPieces {
  readonly table: PieceTable | null;
  readonly chunk: readonly [number, number, number];
  /** The passing boxes that reach the chunk (collision-pass.ts; absent: none). */
  readonly pass?: Float32Array;
}

/** The pieces of a derive unit whose first cell is (lx, ly, lz) in its chunk. */
/** The flow records a chunk's liquid reads (water/flow.ts) and the chunk they are read for. */
export interface ChunkFlow {
  readonly field: FlowField | null;
  readonly chunk: readonly [number, number, number];
}

/** A unit's flow: the chunk's field, the unit's corner in world cells. */
function unitFlow(edge: number, f: ChunkFlow | null, lx = 0, ly = 0, lz = 0): UnitFlow | null {
  return f === null ? null : { field: f.field, origin: [f.chunk[0] * edge + lx, f.chunk[1] * edge + ly, f.chunk[2] * edge + lz] };
}

function unitPieces(edge: number, p: ChunkPieces | undefined, lx = 0, ly = 0, lz = 0): DerivePieces | undefined {
  if (p === undefined) return undefined;
  return { table: p.table, origin: [p.chunk[0] * edge + lx, p.chunk[1] * edge + ly, p.chunk[2] * edge + lz], ...(p.pass === undefined ? {} : { pass: p.pass }) };
}

/**
 * Derives a chunk of `store` (resident, or absent = air) whose apron is
 * already built (radius = jobRadius(rules)); `exportChunk` writes its cells.
 * A mip node of chunk-tree level `level` derives the same way from its own
 * cells and apron (mip-derive.ts); the result records the level. Prop cells
 * are drawn from level `propCellsLevel` up (absent: 1, every level but 0):
 * below it they are open, as at level 0, where the object's model draws.
 */
export function deriveWithApron(grid: ChunkGrid, rules: AssemblyRuleSet, apron: Apron, exportChunk: (out: DenseChunk) => boolean, times?: DeriveTimes, level = 0, pieces?: ChunkPieces, relief: ReliefOptions | null = null, flow: ChunkFlow | null = null, propCellsLevel = 1): DerivedData {
  const pad = jobRadius(rules);
  if (apron.radius !== pad) throw new RangeError(`assembly derive: apron ${apron.radius} deep, rules need ${pad}`);
  const s = scratchFor(grid, pad);
  const has = exportChunk(s.dense);
  fillNeighbourhood(s.n, grid, has ? s.dense : null, apron, level, propCellsLevel);
  return deriveChunk(s.n, rules, s.classes, times, level, unitPieces(grid.edge, pieces), relief, unitFlow(grid.edge, flow));
}

/** Derives chunk (cx, cy, cz) of a store in this thread (its neighbours read from the same store). */
export function deriveFromStore(store: VoxelStoreCandidate, cx: number, cy: number, cz: number, rules: AssemblyRuleSet | { id: string; version: number }, times?: DeriveTimes, table: PieceTable | null = null, field: FlowField | null = null): DerivedData {
  const r = 'resolve' in rules ? rules : assemblyRules(rules);
  const apron = buildApron(store, cx, cy, cz, jobRadius(r));
  return deriveWithApron(store.grid, r, apron, (out) => store.exportChunk(cx, cy, cz, out), times, 0, { table, chunk: [cx, cy, cz] }, null, { field, chunk: [cx, cy, cz] });
}

/**
 * A derive section inside a storage chunk: section `id` of a chunk of edge
 * E cut into sections of edge S is (sx · n + sz) · n + sy with n = E / S, the
 * same x, z, y order as cells; its first cell is (sx, sy, sz) · S in the chunk.
 */
export function sectionLocalOrigin(chunkEdge: number, sectionEdge: number, id: number): [number, number, number] {
  const n = chunkEdge / sectionEdge;
  const sy = id % n;
  const sz = Math.floor(id / n) % n;
  const sx = Math.floor(id / (n * n));
  return [sx * sectionEdge, sy * sectionEdge, sz * sectionEdge];
}

/** Section id of local section (sx, sy, sz) in a chunk cut into n sections a side. */
export function sectionIdOf(n: number, sx: number, sy: number, sz: number): number {
  return (sx * n + sz) * n + sy;
}

/** Throws unless a section edge divides the chunk edge and every id names a section of it, once. */
export function checkSections(chunkEdge: number, sectionEdge: number, ids: readonly number[]): void {
  if (!(SECTION_EDGES as readonly number[]).includes(sectionEdge) || sectionEdge > chunkEdge || chunkEdge % sectionEdge !== 0) throw new RangeError(`section edge ${sectionEdge} for chunks of ${chunkEdge}`);
  const count = (chunkEdge / sectionEdge) ** 3;
  const seen = new Set<number>();
  if (ids.length === 0) throw new RangeError('a section derive names at least one section');
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= count || seen.has(id)) throw new RangeError(`section id ${id} (of ${count})`);
    seen.add(id);
  }
}

/** What one section of a derive job gives: its derived data, or its shader data alone, and how long the parts took. */
export interface SectionResult {
  readonly id: number;
  /** CRC-32 of the canonical bytes (encodeDerived, or encodeShader for the shader data alone). */
  readonly hash: number;
  readonly assembly: DerivedData | null;
  /** The shader data alone (a job of only the surface-keeping parts, asked for it), else null. */
  readonly shader: ShaderOut | null;
  /** The liquid part alone (a job of only the surface-keeping parts, asked for it; null: no liquid), else absent. */
  readonly liquid?: LiquidPart | null;
  /** The gas part alone (a job of only the surface-keeping parts, asked for it; null: no gas), else absent. */
  readonly gas?: GasPart | null;
  /** The collision alone (a collision-only job: the full derive's `collision` and `ground`), else absent. */
  readonly collision?: CollisionPart;
  readonly times: DeriveTimes;
}

const subScratches = new Map<string, Scratch>();

/** A reusable section-sized neighbourhood and class array (one set per thread and edge/pad). */
function sectionScratch(grid: ChunkGrid, edge: number, pad: number): Scratch {
  const key = `${edge}:${pad}`;
  let s = subScratches.get(key);
  if (s === undefined) {
    const n = createNeighbourhood(edge, pad);
    s = { n, classes: new Uint8Array(n.values.length), dense: createDenseChunk(grid) };
    subScratches.set(key, s);
  }
  return s;
}

/** Copies a section's cells and its pad out of its chunk's neighbourhood (both of the same pad), the section's first cell at local (lx, ly, lz). */
export function cropNeighbourhood(full: Neighbourhood, lx: number, ly: number, lz: number, out: Neighbourhood): void {
  const fs = full.side;
  const os = out.side;
  const fv = full.values;
  const fsArr = full.shapes;
  const ov = out.values;
  const osArr = out.shapes;
  for (let x = 0; x < os; x++) for (let z = 0; z < os; z++) {
    const src = ((lx + x) * fs + (lz + z)) * fs + ly;
    const dst = (x * os + z) * os;
    for (let y = 0; y < os; y++) {
      ov[dst + y] = fv[src + y]!;
      osArr[dst + y] = fsArr[src + y]!;
    }
  }
  out.level = full.level;
  out.propCellsLevel = full.propCellsLevel ?? 1;
  out.roleMask = full.roleMask;
}

/**
 * Derives sections of one chunk whose apron is built (radius =
 * jobRadius(rules)): the chunk's neighbourhood is filled once, then each
 * section's own neighbourhood (its cells and the same pad) is cut out of it
 * and derived as a cube of the section's edge. A section of the chunk's
 * whole edge is the chunk's derive, byte for byte. A mip node's sections
 * derive the same way (`level` > 0).
 */
export function deriveSectionsWithApron(grid: ChunkGrid, rules: AssemblyRuleSet, apron: Apron, exportChunk: (out: DenseChunk) => boolean, sectionEdge: number, ids: readonly number[], level = 0, pieces?: ChunkPieces, relief: ((id: number) => ReliefOptions | null) | null = null, flow: ChunkFlow | null = null): SectionResult[] {
  checkSections(grid.edge, sectionEdge, ids);
  const pad = jobRadius(rules);
  if (apron.radius !== pad) throw new RangeError(`assembly derive: apron ${apron.radius} deep, rules need ${pad}`);
  const s = scratchFor(grid, pad);
  fillNeighbourhood(s.n, grid, exportChunk(s.dense) ? s.dense : null, apron, level);
  const sub = sectionEdge === grid.edge ? s : sectionScratch(grid, sectionEdge, pad);
  return ids.map((id) => {
    const at = sectionLocalOrigin(grid.edge, sectionEdge, id);
    if (sub !== s) cropNeighbourhood(s.n, ...at, sub.n);
    const times: DeriveTimes = { evaluateUs: 0, consumersUs: 0, meshUs: 0 };
    const assembly = deriveChunk(sub.n, rules, sub.classes, times, level, unitPieces(grid.edge, pieces, ...at), relief?.(id) ?? null, unitFlow(grid.edge, flow, ...at));
    return { id, hash: hashDerived(assembly), assembly, shader: null, times };
  });
}

/**
 * The collision alone of sections of one chunk whose apron is built (radius = jobRadius(rules)), cut out of the
 * chunk's neighbourhood as {@link deriveSectionsWithApron} cuts them: each section's `collision` and `ground` are the
 * full derive's, byte for byte (`hash` 0: the parts are compared array by array).
 */
export function deriveSectionCollisionsWithApron(grid: ChunkGrid, rules: AssemblyRuleSet, apron: Apron, exportChunk: (out: DenseChunk) => boolean, sectionEdge: number, ids: readonly number[], pieces?: ChunkPieces): SectionResult[] {
  checkSections(grid.edge, sectionEdge, ids);
  const pad = jobRadius(rules);
  if (apron.radius !== pad) throw new RangeError(`collision derive: apron ${apron.radius} deep, rules need ${pad}`);
  const s = scratchFor(grid, pad);
  fillNeighbourhood(s.n, grid, exportChunk(s.dense) ? s.dense : null, apron);
  const sub = sectionEdge === grid.edge ? s : sectionScratch(grid, sectionEdge, pad);
  return ids.map((id) => {
    const at = sectionLocalOrigin(grid.edge, sectionEdge, id);
    if (sub !== s) cropNeighbourhood(s.n, ...at, sub.n);
    const times: DeriveTimes = { evaluateUs: 0, consumersUs: 0, meshUs: 0 };
    const collision = deriveCollision(sub.n, rules, sub.classes, times, 0, unitPieces(grid.edge, pieces, ...at));
    return { id, hash: 0, assembly: null, shader: null, collision, times };
  });
}

/**
 * The parts a derive builds from the voxels alone, with no assembly evaluation, so a section's surfaces stand while
 * they are made again: the shader data and the media's parts (the liquid's, the gas's).
 */
export const SURFACE_KEEPING_PARTS = DERIVED_PART.shader | DERIVED_PART.liquid | DERIVED_PART.gas;

/**
 * The apron a derive of only `parts` ({@link SURFACE_KEEPING_PARTS}, DERIVED_PART bits) reads: the deepest of
 * theirs, {@link SHADER_BORDER_CELLS}, {@link LIQUID_REACH_CELLS} and {@link GAS_REACH_CELLS}.
 */
export function partsApronRadius(parts: number): number {
  return Math.max(parts & DERIVED_PART.shader ? SHADER_BORDER_CELLS : 0, parts & DERIVED_PART.liquid ? LIQUID_REACH_CELLS : 0, parts & DERIVED_PART.gas ? GAS_REACH_CELLS : 0);
}

/**
 * Only the surface-keeping parts (`parts`, DERIVED_PART bits of {@link SURFACE_KEEPING_PARTS}) of sections of one
 * chunk, from its apron {@link partsApronRadius} deep: no assembly evaluation. Each is the full derive's, byte for
 * byte (`hash` the shader data's, 0 without it). `table`: the piece table the full derive took (its materials'
 * damaged looks are shader data).
 */
export function deriveSectionPartsWithApron(grid: ChunkGrid, apron: Apron, exportChunk: (out: DenseChunk) => boolean, sectionEdge: number, ids: readonly number[], parts: number, flow: ChunkFlow | null = null, table: PieceTable | null = null): SectionResult[] {
  checkSections(grid.edge, sectionEdge, ids);
  if ((parts & ~SURFACE_KEEPING_PARTS) !== 0 || parts === 0) throw new RangeError(`parts derive: parts ${parts} are not the shader data, the liquid part or the gas part`);
  const pad = partsApronRadius(parts);
  if (apron.radius !== pad) throw new RangeError(`parts derive: apron ${apron.radius} deep, parts ${parts} read ${pad}`);
  const s = scratchFor(grid, pad);
  fillNeighbourhood(s.n, grid, exportChunk(s.dense) ? s.dense : null, apron);
  const sub = sectionEdge === grid.edge ? s : sectionScratch(grid, sectionEdge, pad);
  return ids.map((id) => {
    const at = sectionLocalOrigin(grid.edge, sectionEdge, id);
    if (sub !== s) cropNeighbourhood(s.n, ...at, sub.n);
    const shader = parts & DERIVED_PART.shader ? shaderOfNeighbourhood(sub.n, table) : null;
    const t0 = performance.now();
    const liquid = parts & DERIVED_PART.liquid ? liquidOfNeighbourhood(sub.n, unitFlow(grid.edge, flow, ...at)) : undefined;
    const t1 = performance.now();
    const gas = parts & DERIVED_PART.gas ? gasOfNeighbourhood(sub.n) : undefined;
    const times: DeriveTimes = { evaluateUs: 0, consumersUs: 0, meshUs: 0, ...(liquid === undefined ? {} : { liquidUs: (t1 - t0) * 1000 }), ...(gas === undefined ? {} : { gasUs: (performance.now() - t1) * 1000 }) };
    return { id, hash: shader === null ? 0 : hashShader(shader), assembly: null, shader, ...(liquid === undefined ? {} : { liquid }), ...(gas === undefined ? {} : { gas }), times };
  });
}

/**
 * Derives section (sx, sy, sz) of `sections` (a section grid) from a store
 * in this thread, reading every cell of its neighbourhood with `voxelAt`
 * (a path of its own, independent of chunk payloads and aprons: what a
 * worker's section results are checked against). Sections of the store's
 * chunk edge are chunks, derived as {@link deriveFromStore} does.
 */
export function deriveSectionFromStore(store: VoxelStoreCandidate, sections: CellGrid, sx: number, sy: number, sz: number, rules: AssemblyRuleSet, table: PieceTable | null = null): DerivedData {
  if (sections.edge === store.grid.edge) return deriveFromStore(store, sx, sy, sz, rules, undefined, table);
  const pad = jobRadius(rules);
  const n = createNeighbourhood(sections.edge, pad);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const ox = (sx << sections.shift) - pad;
  const oy = (sy << sections.shift) - pad;
  const oz = (sz << sections.shift) - pad;
  const side = n.side;
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) {
    const i = (x * side + z) * side + y;
    const wx = ox + x;
    const wy = oy + y;
    const wz = oz + z;
    if (!cellInWorld(wx, wy, wz)) continue;
    store.voxelAt(wx, wy, wz, v);
    n.values[i] = valueOf(v);
    n.shapes[i] = valueDensity(n.values[i]!);
  }
  return deriveChunk(n, rules, undefined, undefined, 0, { table, origin: [sx << sections.shift, sy << sections.shift, sz << sections.shift] });
}
