/**
 * The sea past the world's region files, drawn to the horizon: what the far
 * water (voxel-far-liquid.ts) draws where no far node is, from the world's
 * sea alone (`@thirdlight/voxel` far-sea.ts: its level, its fluid and the
 * gaps its mask leaves), reading no region file and storing nothing.
 *
 * - **Rectangles only.** It lays the sea out as rectangles in the far
 *   channel's own fields, at its level, as deep as the depth byte reaches
 *   (no bed), and hands them to the far water's view: one geometry, one
 *   program, one look (the fluid's, deep), hidden where level 0 draws and
 *   fogged as every far draw.
 * - **Where.** The gaps' rectangles (2 m columns of region columns no file
 *   covers, where the mask says sea), and four flat quads round the mask's
 *   box out to the far draws' reach ({@link FAR_DEPTH_MAX_M} past it): the
 *   two along z the whole width, the two along x the box's depth between
 *   them, never over the box itself.
 * - **The seam.** The far water draws its rectangles of the sea's liquid
 *   within one height step of the level at the level, so the plane and a
 *   coarse node's quantized sea meet flush; a re-base places the quads again
 *   with the far water's groups.
 */
import { FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_HEIGHT_STEPS, SEA_MASK_COLUMN_M, VOXEL_SIZE_M, type ChunkGrid, type FarSeaWire } from '@thirdlight/voxel';
import { FAR_DEPTH_MAX_M } from './far-depth';
import type { FarLiquidPart, FarLiquidView } from './voxel-far-liquid';

/** A sea rectangle's corner depths: no bed, all four (two bytes to a field). */
const DEEP = FAR_LIQUID_DEPTH_NONE | (FAR_LIQUID_DEPTH_NONE << 8);

/** The largest column a rectangle field holds. */
const FIELD_MAX = 0xffff;

/** The level whose cell is a sea mask column (2 m). */
const MASK_LEVEL = Math.round(Math.log2(SEA_MASK_COLUMN_M / VOXEL_SIZE_M));

/**
 * The sea's parts past the far nodes, each a stand-in node at `level` and its rectangles: the gaps at the mask's
 * level, the four quads round the box at the coarsest level whose cell the box's corners still fall on that holds
 * them in a rectangle's fields (`reachM` past the box, cut to fit).
 */
export function farSeaParts(grid: ChunkGrid, sea: FarSeaWire, reachM = FAR_DEPTH_MAX_M): Array<FarLiquidPart & { readonly level: number }> {
  const parts: Array<FarLiquidPart & { readonly level: number }> = [];
  const [bx, bz, bw, bd] = sea.box;
  const levelCells = sea.levelM / VOXEL_SIZE_M;
  const height = (level: number): { ny: number; h: number } => {
    const cell = 2 ** level;
    const ny = Math.floor(levelCells / (grid.edge * cell));
    return { ny, h: Math.round(((levelCells - ny * grid.edge * cell) / cell) * FAR_LIQUID_HEIGHT_STEPS) };
  };
  if (sea.gaps.length > 0) {
    // Laid out from the node holding the box's corner, in 2 m columns.
    const nx = Math.floor(bx / grid.edge);
    const nz = Math.floor(bz / grid.edge);
    const ox = bx - nx * grid.edge;
    const oz = bz - nz * grid.edge;
    const { ny, h } = height(MASK_LEVEL);
    const rects: number[] = [];
    for (let i = 0; i < sea.gaps.length; i += 4) rects.push(sea.gaps[i]! + ox, sea.gaps[i + 1]! + oz, sea.gaps[i + 2]! + ox, sea.gaps[i + 3]! + oz, h, sea.material, DEEP, DEEP);
    parts.push({ level: MASK_LEVEL, node: { level: MASK_LEVEL, nx, ny, nz }, rects: Uint16Array.from(rects) });
  }
  // The box's corners in cells; the outer quads' level: coarser while its cell still divides them and the span fits.
  const cells = [bx, bz, bx + bw, bz + bd].map((c) => c * (SEA_MASK_COLUMN_M / VOXEL_SIZE_M));
  const reachCells = reachM / VOXEL_SIZE_M;
  let level = MASK_LEVEL;
  const fits = (l: number): boolean => (Math.max(bw, bd) * (SEA_MASK_COLUMN_M / VOXEL_SIZE_M) + 2 * reachCells) / 2 ** l + 2 * grid.edge <= FIELD_MAX;
  while (!fits(level) && cells.every((c) => c % 2 ** (level + 1) === 0)) level++;
  const cell = 2 ** level;
  const span = grid.edge * cell;
  // Out to the reach in whole columns, the reach cut where the fields cannot hold it.
  let reach = Math.ceil(reachCells / cell);
  const room = Math.floor((FIELD_MAX - 2 * grid.edge - Math.max(cells[2]! - cells[0]!, cells[3]! - cells[1]!) / cell) / 2);
  reach = Math.max(0, Math.min(reach, room));
  const [x0, z0, x1, z1] = [cells[0]! / cell - reach, cells[1]! / cell - reach, cells[2]! / cell + reach, cells[3]! / cell + reach];
  const nx = Math.floor((x0 * cell) / span);
  const nz = Math.floor((z0 * cell) / span);
  const ox = nx * grid.edge;
  const oz = nz * grid.edge;
  const [ix0, iz0, ix1, iz1] = [cells[0]! / cell, cells[1]! / cell, cells[2]! / cell, cells[3]! / cell];
  const { ny, h } = height(level);
  const quads = [
    [x0, z0, x1, iz0],
    [x0, iz1, x1, z1],
    [x0, iz0, ix0, iz1],
    [ix1, iz0, x1, iz1],
  ].filter(([a, b, c, d]) => c! > a! && d! > b!);
  const rects: number[] = [];
  for (const [a, b, c, d] of quads) rects.push(a! - ox, b! - oz, c! - ox, d! - oz, h, sea.material, DEEP, DEEP);
  if (rects.length > 0) parts.push({ level, node: { level, nx, ny, nz }, rects: Uint16Array.from(rects) });
  return parts;
}

/** The sea past the far nodes: hands its rectangles and level to the far water's view (null: none drawn). */
export class FarSeaView {
  private wire: FarSeaWire | null = null;

  constructor(
    private readonly grid: ChunkGrid,
    private readonly liquid: FarLiquidView,
  ) {}

  /** The world's sea changed (null: none from now on). */
  apply(sea: FarSeaWire | null): void {
    this.wire = sea;
    this.liquid.setSea(sea === null ? null : { material: sea.material, levelM: sea.levelM }, sea === null ? [] : farSeaParts(this.grid, sea));
  }

  /** The sea as last applied (null: none). */
  get sea(): FarSeaWire | null {
    return this.wire;
  }

  /** Quads it draws. */
  get quads(): number {
    return this.liquid.seaQuads;
  }
}
