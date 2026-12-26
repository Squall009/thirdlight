/**
 * Applying a voxel edit command: the one function the editor's commands,
 * MCP and a game's runtime set/dig all go through.
 *
 * - **Deterministic.** A cell's new voxel is a function of its old voxel and
 *   the command only (never of its neighbours or of the order cells are
 *   visited), computed with exactly rounded arithmetic, so the same command
 *   on the same voxels gives the same voxels everywhere, and chunks can be
 *   applied in any order or apart. A flood, a smooth and a flatten read the
 *   cells round the ones they write (edit-surface.ts): they are computed
 *   whole from the voxels before the stroke, then written, so they are as
 *   deterministic, but need every chunk they can read at once.
 * - **Per chunk.** The command's bounds are cut into chunks; each chunk's
 *   cells are visited in local-index order and its changes recorded on their
 *   own, so an undo record, dirty marks and rebuilds are per chunk.
 * - **All or nothing.** Everything that can refuse (grid, stamp, loaded
 *   chunks, world bounds, the memory budget of one edit) is checked before
 *   the first write.
 * - **Undo is its before-image.** Each changed chunk keeps the cells it had
 *   (or, when that is smaller, its whole canonical image). Undoing writes
 *   them back; redoing applies the command again, which gives the same
 *   voxels because the state is the one it was first applied to.
 *
 * A command that changes no cell reports 0 cells and an empty record; the
 * command layer refuses it as `no_change`.
 */
import { chunkKey, chunkOfKey, cellInWorld, type ChunkCoord, type ChunkGrid } from './coords';
import { CellDelta, chunkScratch, DELTA_CELL_BYTES, encodeDenseChunk, exportOrAir } from './cell-delta';
import { type BrushEdit, type CopyEdit, type EditMode, type FillEdit, type EditVoxel, type GasMode, type FloodEdit, type StampEdit, type VoxelEditCommand } from './edit-command';
import { copyBoxes, copyValues } from './edit-copy';
import { maskRows, rowHolds } from './edit-mask';
import { floodBox, floodFill, floodSpec, gasSmoothWrites, SMOOTH_READ_MARGIN_CELLS, surfaceWrites, type EachCovered, type ReadCell } from './edit-surface';
import { scratchImage, uniformImage } from './palette-chunk';
import { encodePaletteImage } from './palette-codec';
import { changedFields, changeFeeds, DENSITY_FULL, heldWetness, isConstructionRole, MATERIAL_AIR, materialSwap, readValue, SHAPE_FULL, valueOf, type VoxelRecord } from './record';
import { isGasRole, isMediumRole } from './role-traits';
import type { StampResolver, StampShape } from './stamp-shape';
import type { VoxelStoreCandidate } from './store';
import { emptyBox, growBox, type CellBox } from './stroke';
import { fillLeaks, type CellWrites, type FillLeak } from './water/body';
import { FILL_OUTSIDE } from './water/level-fill';
import { writeCells } from './water/write-cells';

/** The stores an edit writes, by grid id (0 the world grid, else a structure's grid). */
export interface EditGrids {
  store(gridId: number): VoxelStoreCandidate | undefined;
}

export interface EditOptions {
  /** Stamp shapes by id (needed by stamp commands). */
  readonly stamps?: StampResolver;
  /** The undo bytes one command may need at worst (default {@link UNDO_MEMORY_BUDGET_BYTES}): chunks it can touch × {@link chunkWorstUndoBytes}. */
  readonly budgetBytes?: number;
  /** When given, every chunk the edit can touch must be loaded; otherwise the edit is refused before any write. */
  readonly loaded?: (gridId: number, cx: number, cy: number, cz: number) => boolean;
  /** False: nobody undoes the edit (a running game's), so its changed chunks are listed without their before-images. */
  readonly undo?: boolean;
}

/** One chunk as it was before an edit: its changed cells' old voxels, or its whole image (null: it was absent, all air). */
export type ChunkBefore = { readonly kind: 'delta'; readonly delta: CellDelta } | { readonly kind: 'image'; readonly bytes: Uint8Array | null };

/** A chunk an edit changed. */
export interface EditedChunk {
  readonly grid: number;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
}

/** A chunk an edit changed, with what undoing it writes back. */
export interface ChunkUndo extends EditedChunk {
  readonly before: ChunkBefore;
}

export interface EditOutcome<Changed extends EditedChunk = ChunkUndo> {
  /** Cells whose voxel changed (0: the command changed nothing). */
  readonly cells: number;
  /** Changed chunks in key order: the undo record and the chunks to rebuild and save. */
  readonly chunks: readonly Changed[];
  /** The fields (a PLANE_BIT mask, record.ts) that changed in any cell. */
  readonly fields: number;
  /**
   * The derived parts its changes feed (DERIVED_PART bits): each cell's
   * change decided on its own (`changeFeeds`), so a stroke that only moves
   * cells between air and liquid feeds the liquid part alone, and one that
   * also digs ground beside it feeds what the dig feeds besides.
   */
  readonly parts: number;
  /**
   * The distinct material changes it made ({@link materialSwap}: from, to),
   * ascending: what tells a paint within one kit (shader data alone) from
   * one that moves cells to another kit's pieces.
   */
  readonly materialSwaps: readonly number[];
}

/**
 * Why an edit could not be applied (nothing was written). A flood adds two:
 * `flood_leaks` (its fill would pass its reach or the world's edge; the
 * refusal carries where) and `flood_blocked` (the cell it starts from is
 * not open to it, or lies outside the world).
 */
export type EditRefusal = 'grid_unknown' | 'chunk_not_loaded' | 'stamp_unknown' | 'stamp_changed' | 'outside_world' | 'over_budget' | 'flood_leaks' | 'flood_blocked';

/**
 * Bytes of undo records an editor keeps in memory before spilling the
 * oldest to disk (a memory budget, not a step count), per open world. One
 * command's worst-case undo record must fit it too (see
 * {@link chunkWorstUndoBytes}): what bounds the work of a single stroke.
 */
export const UNDO_MEMORY_BUDGET_BYTES = 64 * 1024 * 1024;

/**
 * The most undo bytes a command can need for one chunk it touches: every
 * cell in a delta (a whole image is kept only when it is smaller).
 */
export function chunkWorstUndoBytes(grid: ChunkGrid): number {
  return UNDO_CHUNK_HEADER_BYTES + grid.cellsPerChunk * DELTA_CELL_BYTES;
}

export class EditRefused extends Error {
  override readonly name = 'EditRefused';
  constructor(
    readonly code: EditRefusal,
    message: string,
    /** `flood_leaks`: the places the fill leaks, as a water body's leaks are told (cells of the command's grid, a place per 16 m of ground). */
    readonly leaks?: readonly FillLeak[],
  ) {
    super(message);
  }
}

/**
 * A chunk that was absent (air) or one voxel everywhere before an edit has
 * a before-image of 0 or 13 bytes, known without encoding (when the store
 * tells its chunk form). A chunk with stored cells is compared with its
 * encoded before-image only once the delta outgrows the smallest image such
 * a chunk can have (its cells at one bit each), and at least this many
 * bytes: the encode costs ~0.5 ms at 32³, which a small stroke must not pay
 * for nothing.
 */
export const UNDO_IMAGE_CHECK_BYTES = 1024;

/** How much of a cell (0 … 1) a stroke covers, for cells of one chunk. */
type Cover = (x: number, y: number, z: number) => number;

/** What a command does in one chunk: its cells' coverage, or listed cells. */
interface Plan {
  /** The cells the command can change or, for a stroke computed whole, read. */
  readonly box: CellBox;
  readonly mode: EditMode | GasMode;
  readonly smooth: boolean;
  /** The voxel written (absent for a dig and a degas). */
  readonly voxel?: EditVoxel;
  /** A gas brush's density at full coverage (gas and degas only). */
  readonly density?: number;
  /** The exact shape written (set only). */
  readonly shape?: number;
  /** A version 7 paint's reach: it leaves liquid and gas cells, and with `only` paints just those materials' cells. */
  readonly paints?: { readonly only: readonly number[] | null };
  /** Coverage for the cells of one chunk, or null when the stroke cannot reach it. */
  readonly cover?: (grid: ChunkGrid, cx: number, cy: number, cz: number) => Cover | null;
  /** Listed cells by chunk key, local indices ascending (set and dig). */
  readonly cells?: Map<number, number[]>;
  /** Cells past each dab's own the stroke reads (a brush that smooths). */
  readonly margin?: number;
  /**
   * A stroke computed whole from the voxels before it (a flood, a smooth, a
   * flatten): its writes, every read made before the first of them. It may
   * refuse.
   */
  readonly whole?: (grid: ChunkGrid, read: ReadCell) => CellWrites;
  /**
   * A copy: the boxes whose chunks it reads and writes (the source's and the
   * destination's: a copy across the world touches two sets of chunks, not
   * the box round both), the boxes it writes, and its command.
   */
  readonly copy?: { readonly cmd: CopyEdit; readonly touched: readonly CellBox[]; readonly written: readonly CellBox[] };
}

/** What a stroke computed whole reads past the world's edge (the level fill's own mark for it). */
const OUTSIDE = FILL_OUTSIDE;

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/**
 * Coverage of the cell whose centre is (px, py, pz) by one dab at (cx, cy, cz):
 * the depth of the centre inside the shape plus half a cell, clamped, so a
 * hard stroke takes a cell when its centre is inside and a smooth one fades
 * over the cell at the rim.
 */
function dabCover(shape: BrushEdit['shape'], ex: number, ey: number, ez: number, dx: number, dy: number, dz: number): number {
  if (shape === 'sphere') return clamp01(ex - Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.5);
  if (shape === 'cylinder') return clamp01(Math.min(ex - Math.sqrt(dx * dx + dz * dz), ey - Math.abs(dy)) + 0.5);
  return clamp01(Math.min(ex - Math.abs(dx), ey - Math.abs(dy), ez - Math.abs(dz)) + 0.5);
}

/** The modes that write a cell from the cell alone. */
const cellMode = (c: BrushEdit): EditMode | GasMode => (c.mode === 'smooth' || c.mode === 'flatten' ? 'place' : c.mode);

/** A dab's cells with `margin` more round them: cells whose centre lies within extent + half a cell of the dab. */
function dabBox(c: BrushEdit, i: number, margin: number): CellBox {
  const [ex, ey, ez] = c.size;
  const p = c.points;
  return { minX: Math.ceil(p[i]! - ex - 1) - margin, minY: Math.ceil(p[i + 1]! - ey - 1) - margin, minZ: Math.ceil(p[i + 2]! - ez - 1) - margin, maxX: Math.floor(p[i]! + ex) + margin, maxY: Math.floor(p[i + 1]! + ey) + margin, maxZ: Math.floor(p[i + 2]! + ez) + margin };
}

/**
 * A brush that smooths or flattens: its cells are the brush's, with the
 * cells it reads beside them; its writes are computed whole.
 */
function surfacePlan(c: BrushEdit): Plan {
  const brush = brushPlan({ ...c, mode: 'place' });
  const margin = c.mode === 'smooth' ? SMOOTH_READ_MARGIN_CELLS : 0;
  const own = brush.box;
  const box: CellBox = { minX: own.minX - margin, minY: own.minY - margin, minZ: own.minZ - margin, maxX: own.maxX + margin, maxY: own.maxY + margin, maxZ: own.maxZ + margin };
  const whole = (grid: ChunkGrid, read: ReadCell): CellWrites => {
    const each: EachCovered = (visit) => {
      const m = grid.mask;
      const s = grid.shift;
      for (const ch of chunksOf(grid, own)) {
        const cover = brush.cover!(grid, ch.cx, ch.cy, ch.cz);
        if (cover === null) continue;
        const ox = ch.cx << s;
        const oy = ch.cy << s;
        const oz = ch.cz << s;
        for (let x = Math.max(own.minX, ox); x <= Math.min(own.maxX, ox + m); x++) for (let z = Math.max(own.minZ, oz); z <= Math.min(own.maxZ, oz + m); z++) for (let y = Math.max(own.minY, oy); y <= Math.min(own.maxY, oy + m); y++) {
          const cov = cover(x, y, z);
          if (cov > 0) visit(x, y, z, cov);
        }
      }
    };
    return c.voxel !== undefined ? gasSmoothWrites(c, each, read) : surfaceWrites(c, own, each, read);
  };
  return { box, mode: 'place', smooth: false, margin, whole };
}

/** A flood: the cells its reach bounds, and the level fill written into them, or its refusal. */
function floodPlan(c: FloodEdit): Plan {
  const spec = floodSpec(c);
  const box = floodBox(spec);
  if (box === null) throw new EditRefused('flood_blocked', 'the flood starts outside the world: its seed or its level lies past the world\'s bounds');
  const whole = (_grid: ChunkGrid, read: ReadCell): CellWrites => {
    const fill = floodFill(spec, read);
    if (fill.status === 'seed_blocked') {
      const at = fill.start ?? spec.seed;
      throw new EditRefused('flood_blocked', `the flood's start cell (${at[0]}, ${at[1]}, ${at[2]}) is not open to it (ground, a built cell, an opening or another medium): move the seed into the space to fill`);
    }
    if (fill.status === 'breached') {
      const leaks = fillLeaks(fill);
      const named = leaks.slice(0, LEAKS_NAMED).map((l) => `past ${l.kind === 'reach' ? 'its reach' : 'the world\'s edge'} near cell (${Math.floor(l.at[0])}, ${Math.floor(l.at[1])}, ${Math.floor(l.at[2])}) (${l.cells} cell${l.cells === 1 ? '' : 's'})`);
      throw new EditRefused('flood_leaks', `the flood leaks in ${leaks.length} place${leaks.length === 1 ? '' : 's'}: ${named.join('; ')}${leaks.length > LEAKS_NAMED ? '; …' : ''}. Nothing was written: close the gap, lower the level or widen the reach`, leaks);
    }
    return { cells: fill.cells, values: fill.values };
  };
  return { box, mode: 'place', smooth: false, whole };
}

/** Leak places a refusal's message names (the refusal carries them all). */
const LEAKS_NAMED = 4;

function brushPlan(c: BrushEdit): Plan {
  const [ex, ey, ez] = c.size;
  const p = c.points;
  const box = emptyBox();
  // Cells whose centre lies within extent + half a cell of a dab.
  for (let i = 0; i < p.length; i += 3) growBox(box, Math.ceil(p[i]! - ex - 1), Math.ceil(p[i + 1]! - ey - 1), Math.ceil(p[i + 2]! - ez - 1), Math.floor(p[i]! + ex), Math.floor(p[i + 1]! + ey), Math.floor(p[i + 2]! + ez));
  const cover = (grid: ChunkGrid, cx: number, cy: number, cz: number): Cover | null => {
    const e = grid.edge;
    const x0 = cx * e;
    const y0 = cy * e;
    const z0 = cz * e;
    const dabs: number[] = [];
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]!;
      const y = p[i + 1]!;
      const z = p[i + 2]!;
      if (x + ex + 1 < x0 || x - ex - 1 > x0 + e || y + ey + 1 < y0 || y - ey - 1 > y0 + e || z + ez + 1 < z0 || z - ez - 1 > z0 + e) continue;
      dabs.push(x, y, z);
    }
    if (dabs.length === 0) return null;
    return (x, y, z) => {
      let best = 0;
      for (let i = 0; i < dabs.length && best < 1; i += 3) {
        const v = dabCover(c.shape, ex, ey, ez, x + 0.5 - dabs[i]!, y + 0.5 - dabs[i + 1]!, z + 0.5 - dabs[i + 2]!);
        if (v > best) best = v;
      }
      return best;
    };
  };
  return { box, mode: cellMode(c), smooth: c.smooth, ...(c.voxel !== undefined ? { voxel: c.voxel } : {}), ...(c.density !== undefined ? { density: c.density } : {}), cover };
}

function stampPlan(c: StampEdit, shape: StampShape): Plan {
  const [sx, sy, sz] = shape.size;
  const [ox, oy, oz] = c.origin;
  const [co, si] = c.yaw;
  const k = c.scale;
  const box = emptyBox();
  for (const lx of [0, sx]) for (const ly of [0, sy]) for (const lz of [0, sz]) {
    const wx = ox + k * (co * lx - si * lz);
    const wy = oy + k * ly;
    const wz = oz + k * (si * lx + co * lz);
    growBox(box, Math.floor(wx - 1), Math.floor(wy - 1), Math.floor(wz - 1), Math.floor(wx), Math.floor(wy), Math.floor(wz));
  }
  const cov = shape.coverage;
  // Nearest sample of the shape under the cell's centre, mapped back into the stamp's frame.
  const sample: Cover = (x, y, z) => {
    const dx = (x + 0.5 - ox) / k;
    const dy = (y + 0.5 - oy) / k;
    const dz = (z + 0.5 - oz) / k;
    const ix = Math.floor(co * dx + si * dz);
    const iy = Math.floor(dy);
    const iz = Math.floor(co * dz - si * dx);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= sx || iy >= sy || iz >= sz) return 0;
    return cov[(ix * sz + iz) * sy + iy]! / DENSITY_FULL;
  };
  return { box, mode: c.mode, smooth: c.smooth, ...(c.voxel !== undefined ? { voxel: c.voxel } : {}), cover: () => sample };
}

function listPlan(grid: ChunkGrid, cells: readonly number[], mode: EditMode, voxel?: EditVoxel, shape?: number): Plan {
  const box = emptyBox();
  const byChunk = new Map<number, number[]>();
  const s = grid.shift;
  const m = grid.mask;
  for (let i = 0; i < cells.length; i += 3) {
    const x = cells[i]!;
    const y = cells[i + 1]!;
    const z = cells[i + 2]!;
    growBox(box, x, y, z, x, y, z);
    const key = chunkKey(grid, x >> s, y >> s, z >> s);
    let list = byChunk.get(key);
    if (list === undefined) byChunk.set(key, (list = []));
    list.push((((x & m) << s) | (z & m)) << s | (y & m));
  }
  for (const [key, list] of byChunk) byChunk.set(key, [...new Set(list)].sort((a, b) => a - b));
  return { box, mode, smooth: false, ...(voxel !== undefined ? { voxel } : {}), ...(shape !== undefined ? { shape } : {}), cells: byChunk };
}

function planOf(grid: ChunkGrid, cmd: VoxelEditCommand, stamps: StampResolver | undefined): Plan {
  const plan = strokePlan(grid, cmd, stamps);
  if ((cmd.kind !== 'brush' && cmd.kind !== 'fill' && cmd.kind !== 'stamp') || cmd.mode !== 'paint' || cmd.v < 7) return plan;
  return { ...plan, paints: { only: cmd.only ?? null } };
}

function strokePlan(grid: ChunkGrid, cmd: VoxelEditCommand, stamps: StampResolver | undefined): Plan {
  switch (cmd.kind) {
    case 'brush':
      return cmd.mode === 'smooth' || cmd.mode === 'flatten' ? surfacePlan(cmd) : brushPlan(cmd);
    case 'flood':
      return floodPlan(cmd);
    case 'fill': {
      const [x0, y0, z0] = cmd.min;
      const [x1, y1, z1] = cmd.max;
      return { box: { minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1 }, mode: cmd.mode, smooth: false, ...(cmd.voxel !== undefined ? { voxel: cmd.voxel } : {}), cover: fillCover(cmd) };
    }
    case 'stamp': {
      const found = stamps?.(cmd.stamp.id);
      if (found === undefined) throw new EditRefused('stamp_unknown', `stamp ${cmd.stamp.id} is not known`);
      if (found.hash !== cmd.stamp.hash) throw new EditRefused('stamp_changed', `stamp ${cmd.stamp.id} has changed since the command was made`);
      return stampPlan(cmd, found.shape);
    }
    case 'set':
      return listPlan(grid, cmd.cells, cmd.voxel.material === MATERIAL_AIR ? 'dig' : 'place', cmd.voxel.material === MATERIAL_AIR ? undefined : cmd.voxel, cmd.voxel.shape);
    case 'dig':
      return listPlan(grid, cmd.cells, 'dig');
    case 'copy':
      return copyPlan(cmd);
  }
}

/**
 * A fill's coverage: 1 in every cell of its box, or with a mask only in the columns it sets (their rows read once);
 * a chunk none of whose columns the mask sets is left as it is.
 */
function fillCover(cmd: FillEdit): Plan['cover'] {
  const mask = cmd.mask;
  if (mask === undefined) return () => () => 1;
  const rows = maskRows(mask, cmd.min, cmd.max);
  const [x0, , z0] = cmd.min;
  const sets = (row: readonly number[] | undefined, lo: number, hi: number): boolean => {
    if (row === undefined) return false;
    for (let k = 0; k < row.length; k += 2) if (row[k]! <= hi && row[k + 1]! > lo) return true;
    return false;
  };
  const cover: Cover = (x, _y, z) => (rowHolds(rows[z - z0]!, x - x0) ? 1 : 0);
  return (grid, cx, _cy, cz) => {
    const lo = cx * grid.edge - x0;
    const hi = lo + grid.edge - 1;
    for (let z = cz * grid.edge - z0, end = z + grid.edge; z < end; z++) if (sets(rows[z], lo, hi)) return cover;
    return null;
  };
}

/** A copy: the cells it can change are its destination's (and with `move` its source's), the chunks it touches both boxes'. */
function copyPlan(cmd: CopyEdit): Plan {
  const { source, written } = copyBoxes(cmd);
  const box = emptyBox();
  for (const b of written) growBox(box, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
  return { box, mode: 'place', smooth: false, copy: { cmd, touched: [written[0]!, source], written } };
}

/** The chunks of several cell boxes, each once, in key order (x, then z, then y). */
function chunksOfBoxes(grid: ChunkGrid, boxes: readonly CellBox[]): ChunkCoord[] {
  const keys = new Set<number>();
  for (const b of boxes) for (const c of chunksOf(grid, b)) keys.add(chunkKey(grid, c.cx, c.cy, c.cz));
  return [...keys].sort((p, q) => p - q).map((k) => chunkOfKey(grid, k));
}

/**
 * The voxel a stroke leaves in a cell covering `cov` of it, written into
 * `out`; false when the cell stays as it is.
 */
function nextVoxel(plan: Plan, cov: number, old: Readonly<VoxelRecord>, out: VoxelRecord): boolean {
  const v = plan.voxel;
  // A construction shape is integrity, not a fill: a smooth rim places whole blocks where it covers half a cell.
  const smooth = plan.smooth && (v?.role === undefined || !isConstructionRole(v.role));
  if (!smooth && cov < 0.5) return false;
  const oldAir = old.material === MATERIAL_AIR;
  // Exact shape (set) or full, or the coverage as a fill level at a smooth rim.
  const t = plan.shape ?? (smooth ? (cov >= 1 ? SHAPE_FULL : Math.max(1, Math.round(cov * SHAPE_FULL))) : SHAPE_FULL);
  switch (plan.mode) {
    case 'place':
      out.material = v!.material;
      out.role = v!.role!;
      out.wetness = v!.wetness;
      out.shape = t;
      break;
    case 'add': {
      const open = oldAir || isMediumRole(old.role);
      if (open) {
        out.material = v!.material;
        out.role = v!.role!;
        out.wetness = v!.wetness;
        out.shape = t;
      } else if (smooth && old.material === v!.material && old.shape < t) {
        out.material = old.material;
        out.role = old.role;
        out.wetness = old.wetness;
        out.shape = t;
      } else return false;
      break;
    }
    case 'dig': {
      if (oldAir) return false;
      const left = smooth ? Math.min(old.shape, SHAPE_FULL - t) : 0;
      if (left <= 0) {
        out.material = MATERIAL_AIR;
        out.role = 0;
        out.wetness = 0;
        out.shape = 0;
      } else {
        out.material = old.material;
        out.role = old.role;
        out.wetness = old.wetness;
        out.shape = left;
      }
      break;
    }
    case 'gas': {
      // The coverage scales the density (a hard rim covers a cell whole); what rounds to none leaves the cell.
      const d = Math.round(plan.density! * (smooth ? cov : 1));
      if (d <= 0) return false;
      // Air, or the same gas thinner than this: never another gas, a liquid, an opening or a body.
      const same = !oldAir && isGasRole(old.role) && old.material === v!.material;
      if (!oldAir && !(same && old.shape < d)) return false;
      out.material = v!.material;
      out.role = v!.role!;
      out.wetness = 0;
      out.shape = d;
      break;
    }
    case 'degas': {
      // Any gas, of any material; everything else under the brush is left.
      if (oldAir || !isGasRole(old.role)) return false;
      const d = Math.round(plan.density! * (smooth ? cov : 1));
      if (d <= 0) return false;
      const left = old.shape - d;
      if (left <= 0) {
        out.material = MATERIAL_AIR;
        out.role = 0;
        out.wetness = 0;
        out.shape = 0;
      } else {
        out.material = old.material;
        out.role = old.role;
        out.wetness = old.wetness;
        out.shape = left;
      }
      break;
    }
    case 'paint':
      if (oldAir || !paintReaches(plan, old)) return false;
      out.material = v!.material;
      // A paint that names no role leaves each cell its own, and a role that holds no wetness dry.
      out.role = v!.role ?? old.role;
      out.wetness = v!.role === undefined ? heldWetness(old.role, v!.wetness) : v!.wetness;
      out.shape = old.shape;
      break;
  }
  return out.material !== old.material || out.role !== old.role || out.wetness !== old.wetness || out.shape !== old.shape;
}

/** Whether a paint changes a cell (not air): before version 7 every one; from it, a named material's, else any but a liquid's or a gas's. */
function paintReaches(plan: Plan, old: Readonly<VoxelRecord>): boolean {
  if (plan.paints === undefined) return true;
  const only = plan.paints.only;
  return only !== null ? only.includes(old.material) : !isMediumRole(old.role);
}

/** Chunk keys of a cell box, in key order (x, then z, then y). */
function chunksOf(grid: ChunkGrid, b: CellBox): ChunkCoord[] {
  const s = grid.shift;
  const out: ChunkCoord[] = [];
  for (let cx = b.minX >> s; cx <= b.maxX >> s; cx++) for (let cz = b.minZ >> s; cz <= b.maxZ >> s; cz++) for (let cy = b.minY >> s; cy <= b.maxY >> s; cy++) out.push({ cx, cy, cz });
  return out;
}

/**
 * The before-record of one chunk from its delta: the delta, or the whole
 * before-image when that is smaller. `form`: the chunk's form before the
 * edit, when the store tells it.
 */
function beforeOf(store: VoxelStoreCandidate, c: ChunkCoord, delta: CellDelta, form: 'absent' | 'uniform' | 'stored' | undefined): ChunkBefore {
  if (form === 'absent') return { kind: 'image', bytes: null };
  if (form === 'uniform') {
    // Every cell held the voxel the first changed cell held.
    const image = encodeUniform(store.grid, delta.values[0]!);
    return image.length < delta.byteLength ? { kind: 'image', bytes: image } : { kind: 'delta', delta: trimmed(delta) };
  }
  const check = Math.max(UNDO_IMAGE_CHECK_BYTES, form === 'stored' ? store.grid.cellsPerChunk / 8 : 0);
  if (delta.byteLength <= check) return { kind: 'delta', delta: trimmed(delta) };
  const cells = exportOrAir(store, c.cx, c.cy, c.cz, chunkScratch(store.grid).cells);
  delta.applyToDense(cells);
  const image = encodeDenseChunk(store.grid, cells);
  if (image === null || image.length < delta.byteLength) return { kind: 'image', bytes: image };
  return { kind: 'delta', delta: trimmed(delta) };
}

/** The codec bytes of a chunk that is one record value everywhere. */
function encodeUniform(grid: ChunkGrid, value: number): Uint8Array {
  const img = scratchImage(grid);
  uniformImage(img, value);
  return encodePaletteImage(img);
}

/** A delta whose arrays are exactly as long as its cells (so memory equals its counted bytes). */
function trimmed(d: CellDelta): CellDelta {
  if (d.cells.length === d.count) return d;
  const t = new CellDelta(d.count);
  t.cells.set(d.cells.subarray(0, d.count));
  t.values.set(d.values.subarray(0, d.count));
  t.count = d.count;
  return t;
}

/**
 * The chunks a command (canonical) can touch, in key order: what an edit
 * run off the main thread is sent, and what must be loaded for it. Refuses
 * like {@link applyEdit} (outside the world, unknown or changed stamp).
 */
export function editChunks(grid: ChunkGrid, cmd: VoxelEditCommand, stamps?: StampResolver, budgetBytes: number = UNDO_MEMORY_BUDGET_BYTES): ChunkCoord[] {
  const plan = planOf(grid, cmd, stamps);
  checkBudget(grid, cmd, plan, budgetBytes);
  return planChunks(grid, plan);
}

/**
 * The cell box a command (canonical) can change: what dependents are
 * invalidated from (every result within the dependency radius of it).
 */
export function editBounds(grid: ChunkGrid, cmd: VoxelEditCommand, stamps?: StampResolver): CellBox {
  return { ...planOf(grid, cmd, stamps).box };
}

/**
 * The cell boxes a command (canonical) can change, apart: one box for every
 * kind but a moving copy, whose source and destination may lie far apart
 * (followers read each, not the box round both). Their union is
 * {@link editBounds}.
 */
export function editBoxes(grid: ChunkGrid, cmd: VoxelEditCommand, stamps?: StampResolver): CellBox[] {
  const plan = planOf(grid, cmd, stamps);
  return plan.copy !== undefined ? plan.copy.written.map((b) => ({ ...b })) : [{ ...plan.box }];
}

/** Chunks a cell box spans (a count, without listing them). */
function boxChunkCount(grid: ChunkGrid, b: CellBox): number {
  const s = grid.shift;
  return ((b.maxX >> s) - (b.minX >> s) + 1) * ((b.maxY >> s) - (b.minY >> s) + 1) * ((b.maxZ >> s) - (b.minZ >> s) + 1);
}

/**
 * The chunks a plan can touch, counted up to `limit + 1` (past that the
 * exact number does not matter): listed cells' chunks, a box's chunks, or
 * for a brush the union of each dab's chunks (a long thin stroke touches
 * far fewer chunks than its bounding box).
 */
function touchedChunks(grid: ChunkGrid, cmd: VoxelEditCommand, plan: Plan, limit: number): number {
  if (plan.cells !== undefined) return plan.cells.size;
  if (plan.copy !== undefined) {
    if (plan.copy.touched.some((b) => boxChunkCount(grid, b) > limit)) return limit + 1;
    return chunksOfBoxes(grid, plan.copy.touched).length;
  }
  if (cmd.kind !== 'brush') return boxChunkCount(grid, plan.box);
  const p = cmd.points;
  const s = grid.shift;
  const seen = new Set<string>();
  for (let i = 0; i < p.length; i += 3) {
    const b = dabBox(cmd, i, plan.margin ?? 0);
    if (boxChunkCount(grid, b) > limit) return limit + 1;
    for (let cx = b.minX >> s; cx <= b.maxX >> s; cx++) for (let cz = b.minZ >> s; cz <= b.maxZ >> s; cz++) for (let cy = b.minY >> s; cy <= b.maxY >> s; cy++) {
      seen.add(`${cx},${cy},${cz}`);
      if (seen.size > limit) return limit + 1;
    }
  }
  return seen.size;
}

/**
 * Refuses (`over_budget`) a command whose worst-case undo record would not
 * fit the budget: the memory, and with it the time, one command may take.
 * A budget, not a count: a stroke over fewer, smaller chunks fits more.
 */
function checkBudget(grid: ChunkGrid, cmd: VoxelEditCommand, plan: Plan, budgetBytes: number): void {
  const per = chunkWorstUndoBytes(grid);
  const limit = Math.floor(budgetBytes / per);
  const n = touchedChunks(grid, cmd, plan, limit);
  if (n > limit) {
    const mib = (v: number): string => (v / (1024 * 1024)).toFixed(1);
    throw new EditRefused('over_budget', `the stroke can touch more than ${limit} chunks of ${grid.edge}³ cells (up to ${mib(per)} MiB of undo each), over the ${mib(budgetBytes)} MiB undo budget of one edit: split it into smaller strokes`);
  }
}

function planChunks(grid: ChunkGrid, plan: Plan): ChunkCoord[] {
  const b = plan.box;
  if (!cellInWorld(b.minX, b.minY, b.minZ) || !cellInWorld(b.maxX, b.maxY, b.maxZ)) throw new EditRefused('outside_world', 'the edit reaches outside the world');
  if (plan.copy !== undefined) return chunksOfBoxes(grid, plan.copy.touched);
  return plan.cells !== undefined ? [...plan.cells.keys()].sort((p, q) => p - q).map((k) => chunkOfKey(grid, k)) : chunksOf(grid, b);
}

/**
 * Applies a command (already canonical: {@link canonicalEditCommand}) and
 * returns the changed cells and the undo record. Refuses with
 * {@link EditRefused} before writing anything.
 */
export function applyEdit(grids: EditGrids, cmd: VoxelEditCommand, opts: EditOptions & { readonly undo: false }): EditOutcome<EditedChunk>;
export function applyEdit(grids: EditGrids, cmd: VoxelEditCommand, opts?: EditOptions): EditOutcome;
export function applyEdit(grids: EditGrids, cmd: VoxelEditCommand, opts: EditOptions = {}): EditOutcome<EditedChunk> {
  const store = grids.store(cmd.grid);
  if (store === undefined) throw new EditRefused('grid_unknown', `grid ${cmd.grid} is not loaded`);
  const grid = store.grid;
  const plan = planOf(grid, cmd, opts.stamps);
  const b = plan.box;
  checkBudget(grid, cmd, plan, opts.budgetBytes ?? UNDO_MEMORY_BUDGET_BYTES);
  const chunks = planChunks(grid, plan);
  if (opts.loaded !== undefined) {
    for (const c of chunks) if (!opts.loaded(cmd.grid, c.cx, c.cy, c.cz)) throw new EditRefused('chunk_not_loaded', `chunk (${c.cx}, ${c.cy}, ${c.cz}) of grid ${cmd.grid} is not loaded`);
  }
  const old: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  if (plan.whole !== undefined) {
    // Read whole, then written: the fill or the relaxation sees the voxels as they were, never its own writes.
    const writes = plan.whole(grid, (x, y, z) => (cellInWorld(x, y, z) ? valueOf(store.voxelAt(x, y, z, old)) : OUTSIDE));
    const done = writeCells(store, cmd.grid, writes);
    return { cells: done.cells, chunks: done.chunks, fields: done.fields, parts: done.parts, materialSwaps: done.materialSwaps };
  }
  const next: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  // A copy reads its whole source before the first write: what each written cell takes.
  const copied = plan.copy === undefined ? null : copyValues(plan.copy.cmd, (x, y, z) => valueOf(store.voxelAt(x, y, z, old)));
  const edited: (EditedChunk | ChunkUndo)[] = [];
  let changed = 0;
  let fields = 0;
  let parts = 0;
  const swaps = new Set<number>();
  let lastSwap = -1;
  const s = grid.shift;
  const m = grid.mask;
  for (const c of chunks) {
    const ox = c.cx << s;
    const oy = c.cy << s;
    const oz = c.cz << s;
    const delta = new CellDelta();
    const form = store.chunkForm?.(c.cx, c.cy, c.cz);
    const visit = (lx: number, ly: number, lz: number, cov: number): void => {
      const x = ox + lx;
      const y = oy + ly;
      const z = oz + lz;
      store.voxelAt(x, y, z, old);
      if (copied !== null) {
        const v = copied(x, y, z);
        if (v < 0 || v === valueOf(old)) return;
        readValue(v, next);
      } else if (!nextVoxel(plan, cov, old, next)) return;
      const before = valueOf(old);
      const after = valueOf(next);
      fields |= changedFields(before, after);
      parts |= changeFeeds(before, after);
      if (old.material !== next.material) {
        const sw = materialSwap(old.material, next.material);
        // A stroke writes one material: the last change is nearly always the same one.
        if (sw !== lastSwap) swaps.add(sw);
        lastSwap = sw;
      }
      delta.push((((lx << s) | lz) << s) | ly, before);
      store.setVoxel(x, y, z, next);
    };
    const listed = plan.cells?.get(chunkKey(grid, c.cx, c.cy, c.cz));
    if (plan.copy !== undefined) {
      // The written boxes' cells in this chunk in local-index order (a delta's cells ascend), each once.
      const boxes = plan.copy.written.filter((wb) => wb.maxX >= ox && wb.minX <= ox + m && wb.maxY >= oy && wb.minY <= oy + m && wb.maxZ >= oz && wb.minZ <= oz + m);
      if (boxes.length === 0) continue;
      const lo = (k: 'minX' | 'minY' | 'minZ', o: number): number => Math.max(Math.min(...boxes.map((wb) => wb[k])), o) - o;
      const hi = (k: 'maxX' | 'maxY' | 'maxZ', o: number): number => Math.min(Math.max(...boxes.map((wb) => wb[k])), o + m) - o;
      const x0 = lo('minX', ox);
      const x1 = hi('maxX', ox);
      const y0 = lo('minY', oy);
      const y1 = hi('maxY', oy);
      const z0 = lo('minZ', oz);
      const z1 = hi('maxZ', oz);
      for (let lx = x0; lx <= x1; lx++) for (let lz = z0; lz <= z1; lz++) for (let ly = y0; ly <= y1; ly++) {
        const x = ox + lx;
        const y = oy + ly;
        const z = oz + lz;
        if (boxes.some((wb) => x >= wb.minX && x <= wb.maxX && y >= wb.minY && y <= wb.maxY && z >= wb.minZ && z <= wb.maxZ)) visit(lx, ly, lz, 1);
      }
    } else if (listed !== undefined) {
      for (const i of listed) visit(i >>> (s << 1), i & m, (i >>> s) & m, 1);
    } else {
      const cover = plan.cover!(grid, c.cx, c.cy, c.cz);
      if (cover === null) continue;
      const x0 = Math.max(b.minX, ox) - ox;
      const x1 = Math.min(b.maxX, ox + m) - ox;
      const y0 = Math.max(b.minY, oy) - oy;
      const y1 = Math.min(b.maxY, oy + m) - oy;
      const z0 = Math.max(b.minZ, oz) - oz;
      const z1 = Math.min(b.maxZ, oz + m) - oz;
      for (let lx = x0; lx <= x1; lx++) for (let lz = z0; lz <= z1; lz++) for (let ly = y0; ly <= y1; ly++) {
        const cov = cover(ox + lx, oy + ly, oz + lz);
        if (cov > 0) visit(lx, ly, lz, cov);
      }
    }
    if (delta.count === 0) continue;
    changed += delta.count;
    const at: EditedChunk = { grid: cmd.grid, cx: c.cx, cy: c.cy, cz: c.cz };
    edited.push(opts.undo === false ? at : { ...at, before: beforeOf(store, c, delta, form) });
  }
  return { cells: changed, chunks: edited, fields, parts, materialSwaps: [...swaps].sort((a, b) => a - b) };
}

/**
 * Writes an undo record's before-images back (the undo transaction). The
 * chunks must be loaded and as the edit left them (history is last in,
 * first out); returns the chunks written, for rebuilds and dirty marks.
 */
export function applyUndo(grids: EditGrids, record: readonly ChunkUndo[]): ChunkUndo[] {
  for (const u of record) if (grids.store(u.grid) === undefined) throw new EditRefused('grid_unknown', `grid ${u.grid} is not loaded`);
  for (const u of record) {
    const store = grids.store(u.grid)!;
    if (u.before.kind === 'delta') u.before.delta.applyToStore(store, u.cx, u.cy, u.cz);
    else if (u.before.bytes === null) store.dropChunk(u.cx, u.cy, u.cz);
    else store.decodeChunk(u.cx, u.cy, u.cz, u.before.bytes);
  }
  return [...record];
}

/** Bytes an undo record holds (what the undo budget counts). */
export function undoRecordBytes(record: readonly ChunkUndo[]): number {
  let n = 0;
  for (const u of record) n += UNDO_CHUNK_HEADER_BYTES + (u.before.kind === 'delta' ? u.before.delta.count * DELTA_CELL_BYTES : (u.before.bytes?.length ?? 0));
  return n;
}

/** Bytes of one chunk's header in an encoded undo record (grid u32, cx cy cz i16, kind u8, length u32). */
export const UNDO_CHUNK_HEADER_BYTES = 15;
