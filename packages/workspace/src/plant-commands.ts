/**
 * The large-plant set through the commands: after a project command, a
 * stroke, a plant override command, and every undo or redo of one, the tiles
 * of each world whose inputs it changed are made again (voxel-plants.ts), a
 * tile whose list comes out the same left as it is, and then the prop
 * overlays are written again from the records with the plants among the
 * placements (prop-commands.ts): the regeneration is in the step of what
 * caused it.
 *
 * **What makes a tile again**: a change of the large species the worlds'
 * materials grow (a dressing's large species, a material's dressing): every
 * tile of every world; a stroke, a structure written, moved or deleted, a
 * spline's, water's or fog's write, and a hand-placed object stamped, moved
 * or taken away: the tiles its world cells meet once grown by the plants'
 * reach (`plantReachM`: the largest large spacing and the fields' own reach).
 * An override changes no list: the plants it names follow from the lists and
 * the overrides together.
 */
import { join } from 'node:path';
import { effectivePlants, largePlantTable, NO_PLANT_OVERRIDES, plantReachM, plantTilesOfRect, PLANT_TILE_M, structurePlacements, tableHasPlants, type PlacedPlant } from '@thirdlight/project-model';
import { chunkGrid, createDenseChunk, denseRecordAt, isCoverRole, resamplePropStampInto, roleBlocksAt, SHAPE_FULL, valueRole, valueShape, VOXEL_SIZE_M, WORLD_GRID_ID, type CellBox, type ChunkEdge, type ChunkGrid } from '@thirdlight/voxel';
import type { WorkspaceService } from './types';
import { projectRecords, scenesWorlds, type ProjectRecords, type PropRecordSource } from './prop-commands';
import { propPlacements, type PropPlacement } from './voxel-props';
import { inThreadPlantTiles, plantTileFile, readPlantLists, readPlantOverrides, worldPlantTiles, writePlantTile, type PlantTileResult, type PlantTileTask } from './voxel-plants';
import { readVoxelWorldManifest, VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';

/** What a step made of a world's plant set. */
export interface PlantReport {
  readonly world: string;
  /** Tiles made. */
  readonly tiles: number;
  /** The tile files that changed (written or gone). */
  readonly written: readonly string[];
  /** Plants the world holds now, overrides applied. */
  readonly plants: number;
  /** Override keys whose candidate no list holds (kept, reported). */
  readonly misfits: readonly string[];
  readonly ms: number;
}

/** The world cells a step changed, by world: what decides which tiles are made again. */
export type PlantBoxes = ReadonlyMap<string, readonly CellBox[]>;

const isEmpty = (b: CellBox): boolean => b.maxX < b.minX || b.maxZ < b.minZ;

/** A placement's lattice cells as a box (inclusive). */
const boxOf = (p: PropPlacement): CellBox => ({ minX: p.lo[0], minY: p.lo[1], minZ: p.lo[2], maxX: p.hi[0] - 1, maxY: p.hi[1] - 1, maxZ: p.hi[2] - 1 });

/** The hand-placed world-lattice placements whose cells changed between two sets (made, moved, gone). */
function changedBoxes(a: ReadonlyMap<string, PropPlacement>, b: ReadonlyMap<string, PropPlacement>): CellBox[] {
  const out: CellBox[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id);
    const y = b.get(id);
    if (x !== undefined && y !== undefined && x.key === y.key) continue;
    for (const p of [x, y]) if (p !== undefined && p.lattice === WORLD_GRID_ID) out.push(boxOf(p));
  }
  return out;
}

/** The whole cells of the hand placements within a rectangle of world cells (x, y, z, value; 4 numbers a cell). */
function wholeCells(grid: ChunkGrid, hand: readonly PropPlacement[], rect: readonly [number, number, number, number]): Int32Array {
  const out: number[] = [];
  const cells = createDenseChunk(grid);
  const e = grid.edge;
  for (const p of hand) {
    if (p.lattice !== WORLD_GRID_ID || p.hi[0] <= rect[0] || p.lo[0] > rect[2] || p.hi[2] <= rect[1] || p.lo[2] > rect[3]) continue;
    const lo = p.lo.map((v) => Math.floor(v / e));
    const hi = p.hi.map((v) => Math.floor((v - 1) / e));
    for (let cx = lo[0]!; cx <= hi[0]!; cx++) for (let cy = lo[1]!; cy <= hi[1]!; cy++) for (let cz = lo[2]!; cz <= hi[2]!; cz++) {
      cells.material.fill(0);
      cells.role.fill(0);
      cells.shape.fill(0);
      cells.wetness.fill(0);
      if (resamplePropStampInto(cells, grid, cx, cy, cz, p.stamp, p.place, p.materials) === 0) continue;
      for (let lx = 0; lx < e; lx++) for (let lz = 0; lz < e; lz++) for (let ly = 0; ly < e; ly++) {
        const i = (((lx << grid.shift) | lz) << grid.shift) | ly;
        const v = denseRecordAt(cells, i);
        if (v === 0) continue;
        const role = valueRole(v);
        if (!isCoverRole(role) || !roleBlocksAt(role, valueShape(v) === SHAPE_FULL)) continue;
        out.push(cx * e + lx, cy * e + ly, cz * e + lz, v | 0);
      }
    }
  }
  return Int32Array.from(out);
}

/** The large-plant set's follow-up of each step (StructureCommands runs it, after the voxels it writes and before the overlays). */
export class PlantFollow {
  constructor(
    private readonly service: Pick<WorkspaceService, 'readCapturedV3' | 'projectDir'>,
    private readonly source: PropRecordSource,
    /** Where a step's tiles are made (the backend's far cache worker threads; absent: this thread). */
    private readonly jobs: (tasks: readonly PlantTileTask[]) => AsyncIterable<PlantTileResult> = inThreadPlantTiles,
  ) {}

  private worldDir(projectId: string, world: string): string | null {
    const dir = this.service.projectDir(projectId);
    return dir === null ? null : join(dir, VOXEL_WORLDS_FOLDER, world);
  }

  /** A project's records with each of its worlds' plants as their files hold them now (null: not open). */
  read(projectId: string): ProjectRecords | null {
    const r = projectRecords(this.service, projectId);
    if (r === null) return null;
    const plants = new Map<string, readonly PlacedPlant[]>();
    for (const world of scenesWorlds(r.scenes)) {
      const set = this.plantSet(projectId, world);
      if (set !== null && set.plants.length > 0) plants.set(world, set.plants);
    }
    return { ...r, plants };
  }

  /** A world's plants and misfits now (null: it has no plant files). */
  private plantSet(projectId: string, world: string): ReturnType<typeof effectivePlants> | null {
    const dir = this.worldDir(projectId, world);
    if (dir === null) return null;
    const lists = readPlantLists(dir);
    let overrides = NO_PLANT_OVERRIDES;
    try {
      overrides = readPlantOverrides(dir);
    } catch {
      // A malformed overrides file holds no override here: the plant commands refuse to write over it.
    }
    return lists.size === 0 && overrides.added.length === 0 && overrides.erased.length === 0 && Object.keys(overrides.moved).length === 0 ? null : effectivePlants(lists.values(), overrides);
  }

  /**
   * The tiles a step from `before` to `after` changed the inputs of, made again; `boxes`: the world cells it wrote or
   * moved structures over. Answers a report a world it made tiles of.
   */
  async regenerate(projectId: string, before: ProjectRecords, after: ProjectRecords, boxes: PlantBoxes): Promise<PlantReport[]> {
    const table = largePlantTable(after.content as Parameters<typeof largePlantTable>[0]);
    const all = JSON.stringify(largePlantTable(before.content as Parameters<typeof largePlantTable>[0])) !== JSON.stringify(table);
    const grows = tableHasPlants(table);
    if (!all && !grows) return [];
    const reach = plantReachM(table);
    const reports: PlantReport[] = [];
    const was = this.source.records(projectId, before);
    const now = this.source.records(projectId, after);
    for (const world of [...new Set([...scenesWorlds(before.scenes), ...scenesWorlds(after.scenes)])].sort()) {
      const t0 = performance.now();
      const dir = this.worldDir(projectId, world);
      if (dir === null) continue;
      let edge: ChunkEdge;
      try {
        edge = readVoxelWorldManifest(dir).edge as ChunkEdge;
      } catch {
        continue;
      }
      const grid = chunkGrid(edge);
      const hand = [...(await propPlacements(now, world, false)).values()];
      const changed = [...(boxes.get(world) ?? []), ...changedBoxes(await propPlacements(was, world, false), new Map(hand.map((p) => [p.entityId, p])))].filter((b) => !isEmpty(b));
      if (!all && changed.length === 0) continue;
      const grids = structurePlacements(after.scenes).get(world) ?? [];
      const stored = [...readPlantLists(dir).values()].map((l) => l.tile);
      const known = new Map([...worldPlantTiles(dir, grids), ...stored].map((t) => [`${t[0]},${t[1]}`, t] as const));
      const due = new Map<string, readonly [number, number]>();
      if (all) for (const [k, t] of known) due.set(k, t);
      else {
        const m = VOXEL_SIZE_M;
        for (const b of changed) for (const t of plantTilesOfRect(b.minX * m, b.minZ * m, (b.maxX + 1) * m, (b.maxZ + 1) * m, reach)) if (known.has(`${t[0]},${t[1]}`)) due.set(`${t[0]},${t[1]}`, t);
      }
      if (due.size === 0) continue;
      const tiles = [...due.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const written: string[] = [];
      const land = (tile: readonly [number, number], bytes: Uint8Array | null): void => {
        if (writePlantTile(dir, tile, bytes)) written.push(plantTileFile(tile));
      };
      if (!grows) for (const t of tiles) land(t, null);
      else {
        const cellsReach = Math.ceil(reach / VOXEL_SIZE_M);
        const side = PLANT_TILE_M / VOXEL_SIZE_M;
        const tasks: PlantTileTask[] = tiles.map((tile) => ({ worldDir: dir, grids, tile, table, whole: wholeCells(grid, hand, [tile[0] * side - cellsReach, tile[1] * side - cellsReach, (tile[0] + 1) * side + cellsReach, (tile[1] + 1) * side + cellsReach]) }));
        for await (const r of this.jobs(tasks)) land(r.tile, r.bytes);
      }
      const set = this.plantSet(projectId, world);
      reports.push({ world, tiles: tiles.length, written: written.sort(), plants: set?.plants.length ?? 0, misfits: set?.misfits ?? [], ms: performance.now() - t0 });
    }
    return reports;
  }
}
