/**
 * A world's changes: what `ctx.voxels` writes (`set`, `dig`, `paint`, `damage`),
 * and the cells another machine of an online game tells this one.
 *
 * A change is checked whole first (its region loaded, its values in range) and
 * then written at once to the overlay of every grid it reaches: one id,
 * reported when every grid's swap is in. Whoever follows the cells hears of
 * them here: the changes' record, the grid's walk graph, the liquid that
 * settles, a structure's stamp in the world's light.
 */
import type { VoxelMaterialInfo } from '@thirdlight/project-model';
import { editBoxes, EditCommandError, EditRefused, heldWetness, MATERIAL_AIR, runtimeEditCommand, VOXEL_SIZE_M, type CellBox, type ChunkGrid, type VoxelEditCommand, type VoxelRecord, type VoxelStreamer, type WalkGraph } from '@thirdlight/voxel';

import { refused, REGION_IS, regionCellList, regionCells, validPaint, writeRecord, type RegionCells, type VoxelDamageResult, type VoxelEditResult, type VoxelHit, type VoxelPaint, type VoxelRefused, type VoxelRegion, type VoxelWrite } from './voxel-api';
import { breakRules, hitCells, hitProblem, lossOf, tellHit, type BreakRules, type HitOutcome, type HitTarget, type ToldHit } from './voxel-damage';
import { gridCellsIn, gridsNear, structureAt, structureHitGrid, worldHitGrid, type VoxelChanges } from './voxel-grid-access';
import type { VoxelGridHost } from './voxel-grid-host';
import type { GridWrites } from './voxel-rubble';
import type { WorldSettle } from './voxel-world-settle';

/** The world that is changed, as it is when the change is made. */
export interface EditedWorld {
  readonly name: string;
  readonly changes: VoxelChanges;
  /** Null: not loaded yet. */
  streamer(): VoxelStreamer | null;
  grids(): readonly VoxelGridHost[];
  walk(): WalkGraph | null;
  settler(): WorldSettle | null;
  /** Whether every cell of a region is loaded, the structures' too. */
  resident(r: RegionCells): boolean;
  nextEdit(): number;
}

type Chunk = readonly [number, number, number];

/** What a change writes to one grid (0: the world's own). */
interface Part {
  readonly grid: number;
  write(s: VoxelStreamer): { readonly cells: number; readonly group: number };
  /** The chunks whose walk it can change. */
  chunks(grid: ChunkGrid): readonly Chunk[];
}

/** A cell's record as a change reads it (one use at a time). */
const CELL: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const notAir = (v: Readonly<VoxelRecord>): boolean => v.material !== MATERIAL_AIR;

export class WorldEdits {
  private readonly breaks: BreakRules;
  /** The last hit that changed something: what the other machines of an online game are told of. */
  private lastHit: { readonly edit: number; readonly out: HitOutcome; readonly targets: readonly HitTarget[] } | null = null;

  constructor(
    private readonly world: EditedWorld,
    materials: ReadonlyMap<number, VoxelMaterialInfo>,
  ) {
    this.breaks = breakRules(materials);
  }

  /** A set writes the structures' cells that are not air there, and the world's own cells whose centres lie in no structure's solid cell. */
  set(region: VoxelRegion, voxel: VoxelWrite): VoxelEditResult {
    const r = this.regionOrRefuse(region);
    if ('ok' in r) return r;
    const v = writeRecord(voxel);
    if (v === null) return refused('invalid', 'a voxel is { material, role, shape?, wetness? } with each field in its range');
    if (v.material === MATERIAL_AIR || v.shape === 0) return this.dig(region);
    let cells = regionCellList(r);
    const grids = this.world.grids();
    if (grids.length > 0) {
      const kept: number[] = [];
      const s = VOXEL_SIZE_M;
      const probe: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
      for (let i = 0; i < cells.length; i += 3) if (structureAt(grids, (cells[i]! + 0.5) * s, (cells[i + 1]! + 0.5) * s, (cells[i + 2]! + 0.5) * s, probe) === null) kept.push(cells[i]!, cells[i + 1]!, cells[i + 2]!);
      cells = kept;
    }
    const world: VoxelEditCommand[] = cells.length > 0 ? [{ v: 2, grid: 0, kind: 'set', cells, voxel: v }] : [];
    return this.apply([...world, ...this.gridCommands(region, r, (g, c) => [{ v: 2, grid: g.frame.gridId, kind: 'set', cells: c, voxel: v }])]);
  }

  /** A dig empties the world's own cells and every structure's whose centres lie in the region. */
  dig(region: VoxelRegion): VoxelEditResult {
    const r = this.regionOrRefuse(region);
    if ('ok' in r) return r;
    return this.apply([{ v: 2, grid: 0, kind: 'dig', cells: regionCellList(r) }, ...this.gridCommands(region, r, (g, cells) => [{ v: 2, grid: g.frame.gridId, kind: 'dig', cells }])]);
  }

  /**
   * Paint keeps each cell's shape and role, which differ from cell to cell:
   * the cells are written by one exact set a resulting voxel (each in its
   * grid: the world's own cells, every structure's), all applied in this
   * task so they swap together as one change.
   */
  paint(region: VoxelRegion, paint: VoxelPaint): VoxelEditResult {
    const r = this.regionOrRefuse(region);
    if ('ok' in r) return r;
    if (!validPaint(paint)) return refused('invalid', 'a paint is { material?, wetness? } (at least one; material 1 or more)');
    const painted = (grid: number, s: VoxelStreamer, list: readonly number[]): VoxelEditCommand[] => {
      const groups = new Map<string, { voxel: VoxelRecord; cells: number[] }>();
      for (let i = 0; i < list.length; i += 3) {
        const v = s.voxelAt(list[i]!, list[i + 1]!, list[i + 2]!, CELL);
        if (v.material === MATERIAL_AIR) continue;
        const material = paint.material ?? v.material;
        const wetness = heldWetness(v.role, paint.wetness ?? v.wetness);
        if (material === v.material && wetness === v.wetness) continue;
        const key = `${material},${v.role},${v.shape},${wetness}`;
        let g = groups.get(key);
        if (g === undefined) groups.set(key, (g = { voxel: { material, role: v.role, shape: v.shape, wetness }, cells: [] }));
        g.cells.push(list[i]!, list[i + 1]!, list[i + 2]!);
      }
      return [...groups.values()].map((g) => ({ v: 2, grid, kind: 'set', cells: g.cells, voxel: g.voxel }) as const);
    };
    return this.apply([...painted(0, this.world.streamer()!, regionCellList(r)), ...this.gridCommands(region, r, (g, cells) => painted(g.frame.gridId, g.streamer, cells))]);
  }

  /** A hit takes integrity from the world's own built cells and every structure's whose centres lie in the region, and what breaks falls (voxel-damage.ts). */
  damage(region: VoxelRegion, hit: VoxelHit): VoxelDamageResult {
    const r = this.regionOrRefuse(region);
    if ('ok' in r) return r;
    const wrong = hitProblem(hit);
    if (wrong !== null) return refused('invalid', wrong);
    const targets = [{ grid: worldHitGrid(this.world.streamer()!), cells: regionCellList(r) }, ...gridsNear(this.world.grids(), r).map((g) => ({ grid: structureHitGrid(g), cells: gridCellsIn(g, region, r, notAir, CELL) }))];
    const out = hitCells(targets, lossOf(region, hit), this.breaks, hit.rubble !== false);
    const done = this.write([...out.built, ...out.rubble]);
    if (!done.ok) return done;
    if (done.cells > 0) this.lastHit = { edit: done.edit, out, targets };
    return Object.freeze({ ...done, damaged: out.damaged, broken: out.broken });
  }

  /** What the hit an answer names left, for the other machines of an online game to write (empty: it was not the last one). */
  toldHit(edit: number): readonly ToldHit[] {
    const h = this.lastHit;
    return h?.edit === edit ? tellHit(h.out, h.targets.map((t) => t.grid)) : [];
  }

  /** Cells written with the values they take, each in its grid, as one change (those of a grid this world does not hold are left out). */
  write(writes: readonly GridWrites[]): VoxelEditResult {
    const held = new Set([0, ...this.world.grids().map((g) => g.frame.gridId)]);
    const own = writes.filter((w) => held.has(w.grid));
    const done = this.made(own.map((w) => ({ grid: w.grid, write: (s) => s.editCells(w), chunks: (grid) => chunksRound(grid, cellBoxes(w.cells)) })));
    if (done.ok && done.cells > 0) for (const w of own) if (w.grid === 0) this.world.settler()?.wrote(w.cells);
    return done;
  }

  /** Applies commands (each in its grid: the world's, or a structure's) as one change. */
  private apply(commands: readonly VoxelEditCommand[]): VoxelEditResult {
    const checked: VoxelEditCommand[] = [];
    try {
      for (const c of commands) checked.push(runtimeEditCommand(c));
    } catch (e) {
      if (e instanceof EditCommandError) return refused('invalid', e.message);
      throw e;
    }
    const done = this.made(checked.map((c) => ({ grid: c.grid, write: (s) => s.edit(c), chunks: (grid) => commandChunks(grid, c) })));
    if (done.ok && done.cells > 0) this.world.settler()?.edited(checked);
    return done;
  }

  /** Writes the parts of a change: one id, one report once all their groups swapped. */
  private made(parts: readonly Part[]): VoxelEditResult {
    const { changes } = this.world;
    const s = this.world.streamer();
    if (s === null) return this.notLoaded();
    const change = changes.begin(this.world.nextEdit(), true);
    let cells = 0;
    try {
      for (const part of parts) {
        const g = part.grid === 0 ? null : (this.world.grids().find((h) => h.frame.gridId === part.grid) ?? null);
        const to = g?.streamer ?? s;
        const o = part.write(to);
        if (o.cells === 0) continue;
        cells += o.cells;
        changes.joined(change, part.grid, o.group);
        // A path asked before the edit's swap reads its chunks as not current and waits for them.
        (g?.walk ?? this.world.walk())?.editSent(o.group, part.chunks(to.grid));
        // A structure's cells changed: its stamp into the world's light, sun heights and rooms is read again.
        if (g !== null) g.stampDirty = true;
      }
    } catch (e) {
      // A region's residency is checked before, so a refusal here is a command the format refuses, or cells told by another machine that are not loaded here.
      if (e instanceof EditRefused) return refused(e.code === 'chunk_not_loaded' ? 'not_resident' : 'invalid', e.message);
      throw e;
    } finally {
      changes.end(change);
    }
    return Object.freeze({ ok: true, edit: change.edit, cells });
  }

  private notLoaded(): VoxelRefused {
    return refused('not_resident', `voxel world "${this.world.name}" is not loaded yet`);
  }

  private regionOrRefuse(region: VoxelRegion): RegionCells | VoxelRefused {
    const r = regionCells(region);
    if (r === null) return refused('invalid', REGION_IS);
    if (this.world.streamer() === null) return this.notLoaded();
    if (!this.world.resident(r)) return refused('not_resident', 'the region is not loaded (whenResident tells when it is)');
    return r;
  }

  /** The commands `make` gives for the cells of a region that are not air, a structure grid each. */
  private gridCommands(region: VoxelRegion, r: RegionCells, make: (g: VoxelGridHost, cells: number[]) => readonly VoxelEditCommand[]): VoxelEditCommand[] {
    return this.world.grids().flatMap((g) => {
      const cells = gridCellsIn(g, region, r, notAir, CELL);
      return cells.length > 0 ? make(g, cells) : [];
    });
  }
}

/** The chunks whose walk a command can change. */
function commandChunks(grid: ChunkGrid, cmd: VoxelEditCommand): readonly Chunk[] {
  try {
    return chunksRound(grid, editBoxes(grid, cmd));
  } catch {
    return [];
  }
}

/** Each of some cells (x, y, z each) as a box. */
function* cellBoxes(cells: ArrayLike<number>): Generator<CellBox> {
  for (let i = 0; i < cells.length; i += 3) {
    const [x, y, z] = [cells[i]!, cells[i + 1]!, cells[i + 2]!];
    yield { minX: x, maxX: x, minY: y, maxY: y, minZ: z, maxZ: z };
  }
}

/**
 * The chunks boxes of cells and a cell round them lie in (a cell edited changes whether the one over it stands, and
 * the clearance of those under it).
 */
function chunksRound(grid: ChunkGrid, boxes: Iterable<CellBox>): readonly Chunk[] {
  const s = grid.shift;
  const seen = new Set<string>();
  const out: Chunk[] = [];
  // Each box apart: a moving copy's source and destination may lie far apart.
  for (const b of boxes) for (let cx = (b.minX - 1) >> s; cx <= (b.maxX + 1) >> s; cx++) for (let cy = (b.minY - 1) >> s; cy <= (b.maxY + 1) >> s; cy++) for (let cz = (b.minZ - 1) >> s; cz <= (b.maxZ + 1) >> s; cz++) {
    const k = `${cx},${cy},${cz}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([cx, cy, cz]);
  }
  return out;
}
