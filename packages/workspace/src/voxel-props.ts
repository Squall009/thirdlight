/**
 * The stamped objects' prop overlays, written by the backend from the
 * records: each stamped object (`stampedObjects`: Static, a model, not
 * `stamp: false`, never a portal's leaf) whose model file has a prop stamp
 * is resampled into its lattice's cells at its whole transform
 * (`resamplePropStampInto`), a chunk at a time.
 *
 * **Which lattice**: an object whose middle (its stamp's box, placed) lies in
 * a structure grid's box (its generator's cells where its structure object
 * stands) is written into that grid's overlay, on the grid's own lattice, its
 * transform taken relative to the structure object's; else into the world
 * grid's; the lower grid id where boxes overlap. So a grid's overlay moves and
 * turns with its structure object with nothing rewritten (a table that is the
 * house's child keeps its place in the house), and an object crossing a grid's
 * edge moves between overlays.
 *
 * **A function of the records**: the overlay a project holds is what its
 * scenes, its model records and their files' stamps make, nothing else; a
 * step compares the placements before and after it (each by its lattice, its
 * place, its stamp and its materials) and writes again exactly the chunks a
 * changed placement left or reaches, from every placement there (a box index
 * of the placements by chunk). An undo or redo is such a step: nothing is
 * kept between steps, and the files come back to the same bytes. The
 * world's large plants (voxel-plants.ts) are placements too, each at its own
 * place, turn and size: a plant is stamped exactly as a hand-placed prop is.
 * A structure
 * regenerated rewrites nothing of its overlay unless its box changed under a
 * prop (the overlay holds the props' cells, not the walls': a reader composes
 * them, so a wall regenerated under a table keeps its cell).
 */
import { readFileSync } from 'node:fs';
import { invert, matrixPlace, multiply, compose, stampedObjects, type Mat4, type ModelVoxelStamp, type StampedObject } from '@thirdlight/project-model';
import {
  createDenseChunk,
  decodePropStamp,
  propStampBox,
  PROP_STAMP_CELL_M,
  resamplePropStampInto,
  VOXEL_SIZE_M,
  WORLD_GRID_ID,
  latticeAt,
  type LatticeGrid,
  type ChunkGrid,
  type GridPlacement,
  type PropPlace,
  type PropStamp,
  type PropStampMaterials,
} from '@thirdlight/voxel';
import type { PropChunkWrite } from './voxel-props-store';

/** A model asset as the writer reads it: its current file's digest and version, and its stamp materials. */
export interface PropModel {
  readonly version: number;
  readonly digest: string;
  readonly voxelStamp?: ModelVoxelStamp;
}

/** A structure grid as the lattice rule reads it: where its object stands and its generator's cells. */
export type PropGrid = LatticeGrid;

/** A stamped object placed in its lattice: what its cells are made of, and the cells it can write. */
export interface PropPlacement {
  readonly entityId: string;
  /** 0 the world grid, else the structure grid it stands in. */
  readonly lattice: number;
  readonly place: PropPlace;
  readonly stamp: PropStamp;
  readonly materials: PropStampMaterials;
  /** Lattice cells it can write (inclusive lo, exclusive hi). */
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
  /** Everything its cells depend on, as text: two placements of one key write the same cells. */
  readonly key: string;
}

/** A large plant as the writer places it: its name in the set, its species' model (one piece of it, optionally) and its pose. */
export interface PropPlant {
  readonly id: string;
  readonly assetId: string;
  readonly piece?: string;
  readonly at: readonly [number, number, number];
  /** Degrees about up. */
  readonly yaw: number;
  readonly scale: number;
}

/** What the writer reads of a project to place its stamped objects. */
export interface PropRecords {
  /** Every scene (each once). */
  readonly scenes: readonly unknown[];
  /** Model assets by id. */
  readonly models: ReadonlyMap<string, PropModel>;
  /** The large plants of a world, each stamped as a hand-placed prop is (absent: none). */
  plants?(world: string): readonly PropPlant[];
  /** The world's structure grids by id. */
  grids(world: string): ReadonlyMap<number, PropGrid>;
  /** A model file's stamp, or one piece's of it (null: it has nothing to stamp, or it cannot be made). */
  stamp(assetId: string, model: PropModel, piece?: string): Promise<PropStamp | null>;
}

/** The stamp materials a model's cells carry (null: none chosen yet; one alone stands for both). */
export function stampMaterialsOf(s: ModelVoxelStamp | undefined): PropStampMaterials | null {
  const solid = s?.solid ?? s?.cover;
  const cover = s?.cover ?? s?.solid;
  return solid === undefined || cover === undefined ? null : { solid, cover };
}

/** The middle of a stamp's box in its model's metres. */
function stampMiddle(s: PropStamp): [number, number, number] {
  return [0, 1, 2].map((a) => (s.lo[a]! + s.size[a]! / 2) * PROP_STAMP_CELL_M) as [number, number, number];
}

const applyPoint = (m: Mat4, p: readonly number[]): [number, number, number] => [
  m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]!,
  m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]!,
  m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + m[14]!,
];

/** A grid's place as a matrix (its object's position and yaw, unit scale). */
function gridMatrix(p: GridPlacement): Mat4 {
  return compose({ position: [p.position[0], p.position[1], p.position[2]], rotation: [0, Math.sin(p.yawRad / 2), 0, Math.cos(p.yawRad / 2)], scale: [1, 1, 1] });
}

/** A plant's matrix: its place, its turn about up and its uniform size. */
function plantMatrix(p: PropPlant): Mat4 {
  const h = (p.yaw * Math.PI) / 360;
  return compose({ position: [p.at[0], p.at[1], p.at[2]], rotation: [0, Math.sin(h), 0, Math.cos(h)], scale: [p.scale, p.scale, p.scale] });
}

/** The placement id of a large plant (apart from every object id). */
export const plantPlacementId = (id: string): string => `plant:${id}`;

/** One stamped object placed in its lattice (null: its model has no stamp or no materials yet). */
async function placementOf(r: PropRecords, o: Pick<StampedObject, 'entityId' | 'assetId' | 'matrix'> & { readonly piece?: string; readonly grid?: number | null }, grids: ReadonlyMap<number, PropGrid>): Promise<PropPlacement | null> {
  const model = r.models.get(o.assetId);
  if (model === undefined) return null;
  const materials = stampMaterialsOf(model.voxelStamp);
  if (materials === null) return null;
  const stamp = await r.stamp(o.assetId, model, o.piece);
  if (stamp === null) return null;
  const lattice = latticeAt(grids, applyPoint(o.matrix, stampMiddle(stamp)), o.grid);
  const inv = lattice === WORLD_GRID_ID ? null : invert(gridMatrix(grids.get(lattice)!.place));
  const local = inv === null ? o.matrix : multiply(inv, o.matrix);
  const place = matrixPlace(local);
  let box: { lo: [number, number, number]; hi: [number, number, number] };
  try {
    box = propStampBox(stamp, place);
  } catch {
    // A transform the resampler refuses (a zero scale) stamps nothing.
    return null;
  }
  const key = JSON.stringify([lattice, place, model.digest, materials, o.piece ?? null]);
  return { entityId: o.entityId, lattice, place, stamp, materials, lo: box.lo, hi: box.hi, key };
}

/**
 * Every placed stamped object of `world`, by object id (the first of an id read twice), then its large plants by
 * {@link plantPlacementId} (each placed as a hand-placed object is, its model its species'); `plants` false: the
 * hand-placed objects alone.
 */
export async function propPlacements(r: PropRecords, world: string, plants = true): Promise<Map<string, PropPlacement>> {
  const grids = r.grids(world);
  const out = new Map<string, PropPlacement>();
  for (const o of stampedObjects(r.scenes)) {
    if (o.world !== world || out.has(o.entityId)) continue;
    const p = await placementOf(r, o, grids);
    if (p !== null) out.set(o.entityId, p);
  }
  if (!plants) return out;
  for (const plant of r.plants?.(world) ?? []) {
    const entityId = plantPlacementId(plant.id);
    const p = await placementOf(r, { entityId, assetId: plant.assetId, ...(plant.piece !== undefined ? { piece: plant.piece } : {}), matrix: plantMatrix(plant) }, grids);
    if (p !== null) out.set(entityId, p);
  }
  return out;
}

/** What {@link propChangePlan} wrote, with the plants it placed (resolved to their cells' boxes): its work. */
export interface PropChangePlan extends PropWritePlan {
  readonly plantsPlaced: number;
}

/** Model metres a stamp's cells reach from its model's origin at most (any turn). */
function stampReachM(s: PropStamp): number {
  let r = 0;
  for (const x of [s.lo[0], s.lo[0] + s.size[0]]) for (const y of [s.lo[1], s.lo[1] + s.size[1]]) for (const z of [s.lo[2], s.lo[2] + s.size[2]]) r = Math.max(r, Math.hypot(x, y, z));
  return r * PROP_STAMP_CELL_M;
}

const plantKey = (p: PropPlant): string => JSON.stringify([p.assetId, p.piece ?? null, p.at, p.yaw, p.scale]);
const modelKey = (r: PropRecords, assetId: string): string => {
  const m = r.models.get(assetId);
  return m === undefined ? '' : JSON.stringify([m.digest, m.voxelStamp ?? null]);
};

/**
 * The chunks a step that took a world's records from `was` to `now` writes, as {@link propChunkWrites} over every
 * placement gives them, with only the large plants that can reach them placed: the hand-placed objects all, the plants
 * whose records changed (made, moved, turned, sized, gone), and the unchanged plants whose stamp, turned and sized
 * any way about their place, reaches a dirty chunk. A world's plants are many (a forest), and a step changes a few
 * tiles of them: the rest are not resampled nor placed. Where the step changed what places every plant (a structure
 * grid's place, a plant model's file or materials), or a plant stands in a structure grid's lattice, every placement
 * is made, as before.
 */
export async function propChangePlan(grid: ChunkGrid, was: PropRecords, now: PropRecords, world: string): Promise<PropChangePlan> {
  const plantsWas = was.plants?.(world) ?? [];
  const plantsNow = now.plants?.(world) ?? [];
  const whole = async (): Promise<PropChangePlan> => ({ ...propChunkWrites(grid, await propPlacements(was, world), await propPlacements(now, world)), plantsPlaced: plantsWas.length + plantsNow.length });
  const gridsKey = (r: PropRecords): string => JSON.stringify([...r.grids(world)].map(([id, g]) => [id, g.place, g.box]));
  const assets = new Set([...plantsWas, ...plantsNow].map((p) => p.assetId));
  if (gridsKey(was) !== gridsKey(now) || [...assets].some((a) => modelKey(was, a) !== modelKey(now, a))) return whole();
  const before = await propPlacements(was, world, false);
  const after = await propPlacements(now, world, false);
  const wasById = new Map(plantsWas.map((p) => [p.id, p]));
  const nowById = new Map(plantsNow.map((p) => [p.id, p]));
  let placed = 0;
  const gridsWas = was.grids(world);
  const gridsNow = now.grids(world);
  const place = async (r: PropRecords, p: PropPlant, grids: ReadonlyMap<number, PropGrid>): Promise<PropPlacement | null> => {
    placed++;
    return placementOf(r, { entityId: plantPlacementId(p.id), assetId: p.assetId, ...(p.piece !== undefined ? { piece: p.piece } : {}), matrix: plantMatrix(p) }, grids);
  };
  const changed = new Set<string>();
  for (const id of new Set([...wasById.keys(), ...nowById.keys()])) {
    const a = wasById.get(id);
    const b = nowById.get(id);
    if (a !== undefined && b !== undefined && plantKey(a) === plantKey(b)) continue;
    changed.add(id);
    const pa = a === undefined ? null : await place(was, a, gridsWas);
    const pb = b === undefined ? null : await place(now, b, gridsNow);
    if (pa !== null) before.set(pa.entityId, pa);
    if (pb !== null) after.set(pb.entityId, pb);
  }
  // The dirty chunks: what a changed placement left or reaches (as propChunkWrites finds them).
  const dirty = propChunkWrites(grid, before, after);
  if (dirty.writes.length === 0) return { ...dirty, plantsPlaced: placed };
  if (dirty.writes.some((c) => c.grid !== 0) || [...before.values(), ...after.values()].some((p) => p.entityId.startsWith('plant:') && p.lattice !== 0)) return whole();
  // Each unchanged plant whose reach meets a dirty chunk (metres, any turn): placed into both sides alike.
  const e = grid.edge * VOXEL_SIZE_M;
  const boxes = dirty.writes.map((c) => [c.cx * e, c.cy * e, c.cz * e, (c.cx + 1) * e, (c.cy + 1) * e, (c.cz + 1) * e] as const);
  const round = boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])] as const);
  const reachOf = new Map<string, number>();
  for (const p of plantsNow) {
    if (changed.has(p.id)) continue;
    const key = `${p.assetId}\u0000${p.piece ?? ''}`;
    let r0 = reachOf.get(key);
    if (r0 === undefined) {
      const model = now.models.get(p.assetId);
      const stamp = model === undefined ? null : await now.stamp(p.assetId, model, p.piece);
      reachOf.set(key, (r0 = stamp === null ? -1 : stampReachM(stamp)));
    }
    if (r0 < 0) continue;
    // A cell's width more than the stamp's reach: a cell the stamp only touches is the resampler's to decide.
    const r = r0 * Math.abs(p.scale) + VOXEL_SIZE_M;
    const [x, y, z] = p.at;
    const near = (b: readonly number[]): boolean => x + r >= b[0]! && x - r <= b[3]! && y + r >= b[1]! && y - r <= b[4]! && z + r >= b[2]! && z - r <= b[5]!;
    if (!near(round) || !boxes.some(near)) continue;
    const pl = await place(now, p, gridsNow);
    if (pl === null) continue;
    before.set(pl.entityId, pl);
    after.set(pl.entityId, pl);
  }
  return { ...propChunkWrites(grid, before, after), plantsPlaced: placed };
}

/** The worlds any stamped object of the scenes stands in. */
export function stampedWorlds(scenes: readonly unknown[]): Set<string> {
  return new Set(stampedObjects(scenes).map((o) => o.world));
}

const chunkKeyOf = (lattice: number, cx: number, cy: number, cz: number): string => `${lattice}:${cx},${cy},${cz}`;

/** The chunks a placement can write (inclusive), as keys. */
function chunksOf(p: PropPlacement, edge: number): Array<{ key: string; cx: number; cy: number; cz: number }> {
  const out: Array<{ key: string; cx: number; cy: number; cz: number }> = [];
  const lo = p.lo.map((v) => Math.floor(v / edge));
  const hi = p.hi.map((v) => Math.floor((v - 1) / edge));
  for (let cx = lo[0]!; cx <= hi[0]!; cx++) for (let cy = lo[1]!; cy <= hi[1]!; cy++) for (let cz = lo[2]!; cz <= hi[2]!; cz++) out.push({ key: chunkKeyOf(p.lattice, cx, cy, cz), cx, cy, cz });
  return out;
}

/** What a step wrote, and the time it took (ms) and the placements it resampled. */
export interface PropWritePlan {
  readonly writes: PropChunkWrite[];
  /** Placements whose cells changed (made, moved, turned, scaled, deleted, a new stamp or materials). */
  readonly changed: number;
  /** Placements resampled into the chunks written (a chunk's every placement). */
  readonly resampled: number;
  readonly ms: number;
}

/**
 * The chunks to write after a step that took a world's placements from
 * `before` to `after`: every chunk a changed placement left or reaches, made
 * again from all of `after`'s placements there (each chunk's cells as the
 * resampler gives them, the stronger prop of two). Pure: the same placements
 * give the same chunks in any order.
 */
export function propChunkWrites(grid: ChunkGrid, before: ReadonlyMap<string, PropPlacement>, after: ReadonlyMap<string, PropPlacement>): PropWritePlan {
  const t0 = performance.now();
  const dirty: DirtyChunks = new Map();
  let changed = 0;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id);
    const b = after.get(id);
    if (a !== undefined && b !== undefined && a.key === b.key) continue;
    changed++;
    for (const p of [a, b]) if (p !== undefined) for (const c of chunksOf(p, grid.edge)) dirty.set(c.key, { lattice: p.lattice, cx: c.cx, cy: c.cy, cz: c.cz });
  }
  return planChunks(grid, dirty, after, changed, t0);
}

/**
 * The chunks to write to make a world's overlays whole from the records: every chunk the overlays hold now (`held`)
 * and every chunk a placement of `after` reaches, each made again from all of `after`'s placements there. What a
 * write the overlays missed (a refused one) left out of step is put right by it.
 */
export function propChunkRebuild(grid: ChunkGrid, held: Iterable<{ readonly grid: number; readonly cx: number; readonly cy: number; readonly cz: number }>, after: ReadonlyMap<string, PropPlacement>): PropWritePlan {
  const t0 = performance.now();
  const dirty: DirtyChunks = new Map();
  for (const h of held) dirty.set(chunkKeyOf(h.grid, h.cx, h.cy, h.cz), { lattice: h.grid, cx: h.cx, cy: h.cy, cz: h.cz });
  for (const p of after.values()) for (const c of chunksOf(p, grid.edge)) dirty.set(c.key, { lattice: p.lattice, cx: c.cx, cy: c.cy, cz: c.cz });
  return planChunks(grid, dirty, after, after.size, t0);
}

type DirtyChunks = Map<string, { lattice: number; cx: number; cy: number; cz: number }>;

/** Each dirty chunk to make again from all of `after`'s placements there. */
function planChunks(grid: ChunkGrid, dirty: DirtyChunks, after: ReadonlyMap<string, PropPlacement>, changed: number, t0: number): PropWritePlan {
  // The box index: each dirty chunk's placements.
  const at = new Map<string, PropPlacement[]>();
  for (const p of after.values()) for (const c of chunksOf(p, grid.edge)) if (dirty.has(c.key)) (at.get(c.key) ?? at.set(c.key, []).get(c.key)!).push(p);
  const writes: PropChunkWrite[] = [];
  let resampled = 0;
  for (const key of [...dirty.keys()].sort()) {
    const d = dirty.get(key)!;
    const list = at.get(key) ?? [];
    resampled += list.length;
    writes.push({
      grid: d.lattice, cx: d.cx, cy: d.cy, cz: d.cz,
      get cells() {
        if (list.length === 0) return null;
        const cells = createDenseChunk(grid);
        let n = 0;
        for (const p of list) n += resamplePropStampInto(cells, grid, d.cx, d.cy, d.cz, p.stamp, p.place, p.materials);
        return n === 0 ? null : cells;
      },
    });
  }
  return { writes, changed, resampled, ms: performance.now() - t0 };
}

/** A stamp decoded from its cache file (null: none). */
export function readStampFile(path: string | null): PropStamp | null {
  return path === null ? null : decodePropStamp(new Uint8Array(readFileSync(path)));
}
