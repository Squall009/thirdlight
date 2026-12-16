/**
 * `queryVoxels`: an agent's (and a tool's) read of the project's voxel
 * worlds, with no editor or game running. It reads the worlds through the
 * backend's own open (voxel-world-open.ts: a world's region files load when
 * a read reaches them and drop again past the resident budget), never a
 * whole world, and it keeps nothing.
 *
 * - **No `world`**: every world of the project's `voxels/` folder: its
 *   revision, the box its listed region files span, its structure grids
 *   (with where their objects place them), its prop overlay's files, the
 *   far bake level its scenes ask, whether its far cache is current, and
 *   what this process holds of it (`residency`).
 * - **`points`** (`[x, y, z]` or `[x, z]` for the top, metres): the cell at
 *   each, as a running game's `ctx.voxels.get` answers it (a structure's
 *   cell where it is not air, else the world's own; each lattice's prop
 *   overlay composed as every reader composes it), and the surface under it
 *   by the surface fields' per-point form (surface-fields.ts: the one
 *   arithmetic of the dressing rules, the workers and `ctx.voxels.surfaceAt`;
 *   a structure's surface first, the world's cells reading structures
 *   through their stamps), with the two distances when `distances` is true.
 * - **`heights`** `{min, max, step}`: the top surface's height on a grid of
 *   columns, at most as many points as the `terrain` read takes.
 * - **`columns`** `{min, max, step}`: a whole box of columns in bulk (a
 *   world's check), each column's top as the `[x, z]` point read answers it
 *   (the same reads), packed as little-endian arrays; walked a region tile
 *   at a time, the tile's reads let go before the next.
 * - **`plants`** `{tiles}`: the large plants of those tiles, as the editor's
 *   plants route answers them.
 *
 * - **`heightmap`** (without `world`): an image of the project read as a
 *   heightmap import would read it (heightmap-source.ts): its format, size,
 *   sample range and no-data value; with `metresPerPixel` (and `origin`,
 *   `heights`) the extent it would cover and the heights it would make, so a
 *   form can show what an import will write before it is sent.
 *
 * Rooms, portals and paths are a running game's reads (`ctx.voxels`): they
 * come from the region stitch and the walk, which run where a world streams.
 *
 * A cell past the world's listed region files is air (no region file is
 * read there); a cell whose region file is listed but cannot be read is not
 * known, and the point answers `damaged` instead of guessing.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { structurePlacements, voxelWorldBakeLevel } from '@thirdlight/project-model';
import {
  cellInWorld,
  chunkKeyOrNone,
  chunksPerRegionSide,
  composePropValue,
  composeSurface,
  GridFrame,
  parseRegionFileName,
  roleTraits,
  stampClassOfValue,
  STAMP_CLASS,
  SURFACE_NO_ROW,
  SURFACE_UNKNOWN,
  surfacePointOut,
  surfaceAnswerFields,
  surfaceTopDown,
  valueMaterial,
  valueOf,
  valueRole,
  valueShape,
  valueWetness,
  VOXEL_SIZE_M,
  VOXEL_WORLD_NAME_RE,
  WORLD_CELL_MAX_XZ,
  WORLD_CELL_MAX_Y,
  WORLD_CELL_MIN_XZ,
  WORLD_CELL_MIN_Y,
  WORLD_GRID_ID,
  SURFACE_PAD_CELLS,
  type CellBox,
  type GridPlacement,
  type SurfaceHit,
  type SurfaceLattice,
  type SurfaceSource,
  type VoxelRecord,
} from '@thirdlight/voxel';
import { heightRange, HeightmapUnreadable, parseHeightmapSpec, RowCount, type HeightmapOpen, type HeightSource } from './heightmap-source';
import { farCacheStale } from './voxel-far-cache';
import { plantTilesAnswer } from './voxel-plants';
import { refuse, type OpenWorld, type VoxelWorldError } from './voxel-world-answers';
import { VOXEL_WORLD_MANIFEST, VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';
import { queued } from './voxel-world-open';
import { gridBoxInWorld, gridCells, worldCells } from './voxel-water';
import type { RegionWorld } from './voxel-world-files';
import type { VoxelWorlds } from './voxel-worlds';

/** The most points (or columns) one query asks about. */
export const QUERY_POINTS_MAX = 1024;

/** The most columns one `columns` read takes: a 512 m square at a cell a column, in arrays of a few MB. */
export const QUERY_COLUMNS_MAX = 1 << 20;

/** A `columns` answer's none values: a cell row where a column has no top, a height or water where it has none. */
export const COLUMN_NO_CELL = -32768;

/** The most cells one roles count reads (a box of the world grid, about 16.8 million: a 2 × 2 km square 4 m deep). */
export const QUERY_COUNT_CELLS_MAX = 1 << 24;

/** The query op (one of the commands' query ops). */
export const VOXEL_QUERY_OP = 'queryVoxels';

/** What the reads need besides the worlds: the project's scenes as stored (structure places, bake levels). */
export interface VoxelQueryDeps {
  readonly worlds: VoxelWorlds;
  projectDir(projectId: string): string | null;
  /** The game folder (a heightmap read's image is read from there). */
  gameDir(projectId: string): string | null;
  scenes(projectId: string): readonly unknown[];
  /** The heightmap readers (absent: a `heightmap` read is refused). */
  readonly open?: HeightmapOpen;
}

/** A world as the listing answers it. */
export interface VoxelWorldSummary {
  readonly world: string;
  readonly revision: number;
  /** The box (metres, min inclusive, max exclusive) the world grid's listed region files span; null: none. Its height is open (null) in a column layout. */
  readonly extent: { readonly min: readonly [number, number | null, number]; readonly max: readonly [number, number | null, number] } | null;
  readonly regions: number;
  readonly grids: ReadonlyArray<{ readonly id: number; readonly regions: number; readonly overlay: number; readonly place: GridPlacement | null }>;
  /** The world grid's prop overlay: its region files (0: none). */
  readonly overlay: number;
  /** The far level (metres) the world's scenes bake it down to. */
  readonly bakeLevel: number;
  /** Whether the far cache is current with the world's revision (else why not: "not built" or what is stale). */
  readonly far: { readonly current: boolean; readonly why?: string };
  readonly residency: ReturnType<VoxelWorlds['worlds']['residency']>;
}

/** A cell as the points read answers it. */
export interface VoxelQueryCell {
  /** The lattice: 0 the world's own cells, else a structure's grid. */
  readonly grid: number;
  /** The cell in that lattice's cells. */
  readonly cell: readonly [number, number, number];
  readonly material: number;
  readonly role: number;
  readonly roleName: string | null;
  readonly shape: number;
  readonly wetness: number;
}

/** A surface as the points read answers it: `ctx.voxels.surfaceAt`'s fields. */
export interface VoxelQuerySurface {
  readonly grid: number;
  /** The surface cell's middle (world metres). */
  readonly at: readonly [number, number, number];
  readonly height: number;
  readonly slope: number;
  readonly material: number;
  readonly role: number;
  readonly roleName: string | null;
  readonly wetness: number;
  readonly sky: boolean;
  readonly water: { readonly top: number; readonly depth: number; readonly material: number } | null;
  readonly gas: { readonly bottom: number; readonly top: number; readonly density: number; readonly material: number } | null;
  readonly materialEdge?: number;
  readonly construction?: number;
}

export type VoxelQueryResult = { readonly ok: true; readonly op: typeof VOXEL_QUERY_OP; readonly [k: string]: unknown } | { readonly ok: false; readonly error: VoxelWorldError };

const M = VOXEL_SIZE_M;
const cellOf = (v: number): number => Math.floor(v / M);
/** A cell column's number: its x and z from the world's least, side by side. */
const columnKey = (x: number, z: number): number => (x - WORLD_CELL_MIN_XZ) * (WORLD_CELL_MAX_XZ - WORLD_CELL_MIN_XZ + 1) + (z - WORLD_CELL_MIN_XZ);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(finite);

/** One lattice the reads go through: the world grid, or a placed structure grid in its own frame. */
interface Lattice {
  readonly id: number;
  readonly cells: RegionWorld;
  readonly props: RegionWorld | null;
  /** Null for the world grid. */
  readonly frame: GridFrame | null;
  /** Its region tiles turned into the world (world cells; null: the world grid, or a grid that lists none): where it may stand before it is loaded. */
  readonly coarse: CellBox | null;
  /** A structure grid loaded for this read (whole: they are small); the world grid's region files load as reads reach them. */
  loaded: boolean;
  /** A structure grid's cells (its own frame) once loaded; null: the world grid (no bound) or an empty grid. */
  box: CellBox | null;
  /** A structure grid's cells as a box of world cells (null until loaded, or for the world grid). */
  worldBox: CellBox | null;
  /** Each chunk's state as read, of the cells and of the overlay: whether it can be read (false: damaged). */
  readonly ready: Map<number, boolean>;
  readonly propsReady: Map<number, boolean>;
}

/** The reads of one query over one open world: its lattices, read cell by cell through the world's open. */
class WorldRead {
  private readonly rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  private readonly world: Lattice;
  /** The placed structure grids, ascending by id (the order a point asks them in). */
  private readonly grids: Lattice[];
  /** Each column's span as read, by its cell column's number ({@link columnKey}); let go with each tile of a bulk read. */
  private readonly spans = new Map<number, readonly [number, number]>();
  /** Whether a read met a region file listed but unreadable. */
  damaged = false;

  constructor(
    private readonly w: OpenWorld,
    places: readonly GridPlacement[],
  ) {
    this.world = { id: WORLD_GRID_ID, cells: w.world, props: w.props.get(WORLD_GRID_ID) ?? null, frame: null, coarse: null, loaded: true, box: null, worldBox: null, ready: new Map(), propsReady: new Map() };
    this.grids = [...places]
      .filter((p) => w.grids.has(p.gridId))
      .sort((a, b) => a.gridId - b.gridId)
      .map((p) => {
        const cells = w.grids.get(p.gridId)!;
        const tiles = worldCells(cells);
        return { id: p.gridId, cells, props: w.props.get(p.gridId) ?? null, frame: new GridFrame(p), coarse: tiles === null ? null : gridBoxInWorld(tiles, p), loaded: false, box: null, worldBox: null, ready: new Map(), propsReady: new Map() };
      });
  }

  /**
   * Loads the structure grids that may stand within the surface fields' reach of the columns asked (world metres),
   * and only those: a read never loads the grids of the whole world.
   */
  async prepare(columns: ReadonlyArray<readonly [number, number]>, box?: { readonly min: readonly [number, number]; readonly max: readonly [number, number] }): Promise<void> {
    const r = SURFACE_PAD_CELLS + 1;
    for (const g of this.grids) {
      const c = g.coarse;
      const inBox = box !== undefined && c !== null && cellOf(box.max[0]) >= c.minX - r && cellOf(box.min[0]) <= c.maxX + r && cellOf(box.max[1]) >= c.minZ - r && cellOf(box.min[1]) <= c.maxZ + r;
      if (c === null || (!inBox && !columns.some(([x, z]) => cellOf(x) >= c.minX - r && cellOf(x) <= c.maxX + r && cellOf(z) >= c.minZ - r && cellOf(z) <= c.maxZ + r))) continue;
      await g.cells.ensureAll();
      if (g.props !== null) await g.props.ensureAll();
      g.loaded = true;
      g.box = gridCells(g.cells);
      if (g.box !== null) g.worldBox = gridBoxInWorld(g.box, { gridId: g.id, position: g.frame!.position, yawRad: g.frame!.yawRad });
    }
  }

  /** Every region world this read used (what is trimmed back to its budget after). */
  lattices(): RegionWorld[] {
    return [this.world, ...this.grids].flatMap((l) => (l.props === null ? [l.cells] : [l.cells, l.props]));
  }

  /**
   * What a tile of a bulk read held let go: its region worlds trimmed back to their budget, and the chunks' states and
   * the column spans read forgotten (a chunk trimmed is read again when a later tile reaches it).
   */
  releaseTile(): void {
    for (const rw of this.lattices()) rw.trim();
    for (const l of [this.world, ...this.grids]) {
      l.ready.clear();
      l.propsReady.clear();
    }
    this.spans.clear();
  }

  /** The world grid's region tile side in cells (what a bulk read walks by). */
  tileCells(): number {
    const o = this.world.cells.opts;
    return chunksPerRegionSide(o.grid, o.footprint) * o.grid.edge;
  }

  /** A cell of one region world: its value, or {@link SURFACE_UNKNOWN} where its chunk cannot be read. */
  private raw(rw: RegionWorld, ready: Map<number, boolean>, x: number, y: number, z: number): number {
    if (!cellInWorld(x, y, z)) return 0;
    const g = rw.opts.grid;
    const key = chunkKeyOrNone(g, x >> g.shift, y >> g.shift, z >> g.shift);
    if (key < 0) return 0;
    let ok = ready.get(key);
    if (ok === undefined) ready.set(key, (ok = rw.ensureNow(x >> g.shift, y >> g.shift, z >> g.shift)));
    if (!ok) {
      this.damaged = true;
      return SURFACE_UNKNOWN;
    }
    return valueOf(rw.store.voxelAt(x, y, z, this.rec));
  }

  /** A lattice's cell with its prop overlay composed (outside a grid's box: air). */
  value(l: Lattice, x: number, y: number, z: number): number {
    const b = l.box;
    if (l.frame !== null && (b === null || x < b.minX || x > b.maxX || y < b.minY || y > b.maxY || z < b.minZ || z > b.maxZ)) return 0;
    const v = this.raw(l.cells, l.ready, x, y, z);
    if (v === SURFACE_UNKNOWN || l.props === null) return v;
    const p = this.raw(l.props, l.propsReady, x, y, z);
    return p === SURFACE_UNKNOWN ? p : composePropValue(v, p);
  }

  /** The structure grids loaded for this read whose cells stand over the world column (wx, wz) (metres). */
  private gridsAt(wx: number, wz: number): Lattice[] {
    const x = cellOf(wx);
    const z = cellOf(wz);
    return this.grids.filter((g) => {
      const b = g.worldBox;
      return g.loaded && b !== null && x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
    });
  }

  /** The lattice cell a world point (metres) falls in. */
  private cellIn(l: Lattice, x: number, y: number, z: number): [number, number, number] {
    if (l.frame === null) return [cellOf(x), cellOf(y), cellOf(z)];
    const p = l.frame.toGrid(x, y, z);
    return [cellOf(p[0]), cellOf(p[1]), cellOf(p[2])];
  }

  /** A lattice as the per-point form reads it: its cells; for the world grid, the structures over it through their stamps. */
  source(l: Lattice): SurfaceSource {
    const own: SurfaceSource = { cellM: M, value: (x, y, z) => this.value(l, x, y, z), top: (x, z) => this.span(l, x, z)[1] };
    if (l.frame !== null || this.grids.length === 0) return own;
    return {
      ...own,
      built: (x, y, z) => {
        for (const g of this.gridsAt((x + 0.5) * M, (z + 0.5) * M)) {
          const b = g.worldBox!;
          if (y < b.minY || y > b.maxY) continue;
          const [gx, gy, gz] = this.cellIn(g, (x + 0.5) * M, (y + 0.5) * M, (z + 0.5) * M);
          const v = this.raw(g.cells, g.ready, gx, gy, gz);
          if (v !== SURFACE_UNKNOWN && stampClassOfValue(v) === STAMP_CLASS.stop) return true;
        }
        return false;
      },
    };
  }

  /**
   * The rows of a lattice's column that can hold anything (inclusive): a structure's box, or the world grid's listed
   * region tiles there (and its overlay's), up to the top of any structure standing over it. Past them is air.
   */
  private span(l: Lattice, x: number, z: number): readonly [number, number] {
    if (l.frame !== null) return l.box === null ? [0, -1] : [l.box.minY, l.box.maxY];
    const key = columnKey(x, z);
    const had = this.spans.get(key);
    if (had !== undefined) return had;
    let lo = WORLD_CELL_MAX_Y;
    let hi = WORLD_CELL_MIN_Y - 1;
    for (const r of [l.cells, ...(l.props === null ? [] : [l.props])]) {
      const side = chunksPerRegionSide(r.opts.grid, r.opts.footprint) * r.opts.grid.edge;
      for (const name of r.listedRegions()) {
        // A listed file that could not be read has no address read from it: its name gives its tile, so its cells read
        // as not known (damaged), never as air.
        const a = r.files.get(name)?.address ?? parseRegionFileName(r.opts.layout, name, r.opts.prefix);
        if (a === null || Math.floor(x / side) !== a.rx || Math.floor(z / side) !== a.rz) continue;
        lo = Math.min(lo, r.opts.layout === 'stacked' ? a.ry * side : WORLD_CELL_MIN_Y);
        hi = Math.max(hi, r.opts.layout === 'stacked' ? (a.ry + 1) * side - 1 : WORLD_CELL_MAX_Y);
      }
    }
    // A structure standing over the column reaches higher than the ground's tiles.
    for (const s of this.gridsAt((x + 0.5) * M, (z + 0.5) * M)) hi = Math.max(hi, s.worldBox!.maxY);
    const out = [lo, hi] as const;
    this.spans.set(key, out);
    return out;
  }

  /**
   * The world grid's cells in a box of cells (both corners inclusive), the prop overlay composed, counted by role
   * name (air left out); `damaged` marks a box that meets a region file listed but unreadable (its cells not counted).
   */
  roleCounts(min: readonly [number, number, number], max: readonly [number, number, number]): { counts: Record<string, number>; damaged: boolean } {
    this.damaged = false;
    const byRole = new Array<number>(16).fill(0);
    for (let x = min[0]; x <= max[0]; x++) for (let z = min[2]; z <= max[2]; z++) for (let y = min[1]; y <= max[1]; y++) {
      const v = this.value(this.world, x, y, z);
      if (v !== SURFACE_UNKNOWN && v !== 0) byRole[valueRole(v)]!++;
    }
    const counts: Record<string, number> = {};
    byRole.forEach((n, r) => {
      if (n > 0) counts[roleTraits(r).name ?? `role ${r}`] = n;
    });
    return { counts, damaged: this.damaged };
  }

  /** The cell at a world point (metres): a structure's where it is not air, else the world's own. Null: not known. */
  cell(x: number, y: number, z: number): VoxelQueryCell | null {
    for (const l of [...this.gridsAt(x, z), this.world]) {
      const c = this.cellIn(l, x, y, z);
      const v = this.value(l, c[0], c[1], c[2]);
      if (v === SURFACE_UNKNOWN) return null;
      if (v === 0 && l !== this.world) continue;
      const role = valueRole(v);
      return { grid: l.id, cell: c, material: valueMaterial(v), role, roleName: roleTraits(role).name, shape: valueShape(v), wetness: valueWetness(v) };
    }
    return null;
  }

  /**
   * The surface under a world point (metres), as `ctx.voxels.surfaceAt` reads it: a structure's surface under the
   * point first (ascending grid id), else the world's. Null: none within reach; `unknown`: a cell needed is damaged.
   */
  surface(x: number, y: number, z: number, distances: boolean): VoxelQuerySurface | null | 'unknown' {
    const out = surfacePointOut();
    const hit = composeSurface(this.gridsAt(x, z).map((g) => this.lattice(g)), this.lattice(this.world), x, y, z, distances, out);
    return hit === null || hit === 'unknown' ? hit : answer(hit, distances, out);
  }

  /** A lattice as the composition reads it (its source the same at every row). */
  private lattice(l: Lattice): SurfaceLattice {
    const src = this.source(l);
    const frame = l.frame;
    return { grid: l.id, cellAt: (x, y, z) => this.cellIn(l, x, y, z), source: () => src, ...(frame !== null ? { toWorld: (x: number, y: number, z: number) => frame.toWorld(x, y, z) } : {}) };
  }

  /** The world height (metres) of the middle of a column's highest body cell over every lattice standing there; null: none. */
  topY(x: number, z: number): number | null {
    let best: number | null = null;
    for (const l of [...this.gridsAt(x, z), this.world]) {
      const c = this.cellIn(l, x, 0, z);
      const src = this.source(l);
      const [lo, hi] = this.span(l, c[0], c[2]);
      const row = surfaceTopDown((r) => {
        const v = this.value(l, c[0], r, c[2]);
        return v === SURFACE_UNKNOWN || src.built?.(c[0], r, c[2]) === true ? 0 : v;
      }, lo, hi);
      if (row === SURFACE_NO_ROW) continue;
      const y = (row + 0.5) * M + (l.frame === null ? 0 : l.frame.toWorld(0, 0, 0)[1]);
      if (best === null || y > best) best = y;
    }
    return best;
  }
}

/** The surface fields as the query answers them: the composed fields with the role's name, the distances only when asked. */
function answer(hit: SurfaceHit, distances: boolean, p: ReturnType<typeof surfacePointOut>): VoxelQuerySurface {
  const { materialEdge, construction, ...f } = surfaceAnswerFields(hit, p, distances);
  return { ...f, roleName: roleTraits(f.role).name, ...(distances ? { materialEdge: materialEdge!, construction: construction! } : {}) };
}

/** The voxel world reads of `queryVoxels`, over the backend's open worlds. */
export class VoxelQueries {
  constructor(private readonly deps: VoxelQueryDeps) {}

  /** `{heightmap: {image, size?, metresPerPixel?, heights?, origin?, noData?}}`: the image as an import reads it, and what it would cover. */
  private async heightmap(projectId: string, a: Record<string, unknown>): Promise<VoxelQueryResult> {
    const extra = Object.keys(a).find((k) => k !== 'heightmap');
    if (extra !== undefined) return refuse('field_unexpected', 'validation', `a heightmap read takes nothing else (${extra})`, `/args/${extra}`);
    const h = a['heightmap'];
    if (typeof h !== 'object' || h === null || Array.isArray(h)) return refuse('invalid_request', 'validation', 'heightmap is {image, size?, metresPerPixel?, heights?, origin?, noData?}', '/args/heightmap');
    const o = h as Record<string, unknown>;
    // The spec's own checks, with the fields a read may leave out filled in (they change nothing read).
    const parsed = parseHeightmapSpec({ metresPerPixel: 1, heights: { metresPerUnit: 1 }, material: 1, ...o }, '/args/heightmap', []);
    if (!parsed.ok) return parsed;
    const spec = parsed.spec;
    const gameDir = this.deps.gameDir(projectId);
    if (gameDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    if (this.deps.open === undefined) return refuse('heightmap_unreadable', 'internal', 'this backend reads no heightmaps');
    let source: HeightSource;
    try {
      source = await this.deps.open(gameDir, spec);
    } catch (e) {
      if (e instanceof HeightmapUnreadable) return refuse('heightmap_unreadable', 'validation', e.message, '/args/heightmap/image');
      throw e;
    }
    try {
      const image = { format: source.format, width: source.width, height: source.height, unitMax: source.unitMax, noData: source.noData, windowed: source.windowed };
      if (o['metresPerPixel'] === undefined) return { ok: true, op: VOXEL_QUERY_OP, heightmap: image };
      const range = o['heights'] === undefined ? null : await heightRange(source, spec, new RowCount());
      const m = spec.metresPerPixel;
      const extent = { min: [spec.origin[0], spec.origin[1]], max: [spec.origin[0] + source.width * m, spec.origin[1] + source.height * m] };
      return { ok: true, op: VOXEL_QUERY_OP, heightmap: { ...image, extent, ...(range !== null ? { heights: range } : {}) } };
    } finally {
      await source.close();
    }
  }

  /** Answers one `queryVoxels {world?, points?, distances?, heights?, plants?, roles?}` (or `{heightmap}`). */
  async query(projectId: string, args: unknown): Promise<VoxelQueryResult> {
    const a = (typeof args === 'object' && args !== null && !Array.isArray(args) ? args : args === undefined ? {} : null) as Record<string, unknown> | null;
    if (a === null) return refuse('invalid_request', 'validation', 'args is an object', '/args');
    if (a['world'] === undefined && a['heightmap'] !== undefined) return this.heightmap(projectId, a);
    const known = a['world'] === undefined ? [] : ['world', 'points', 'distances', 'heights', 'columns', 'plants', 'roles'];
    for (const k of Object.keys(a)) if (!known.includes(k)) return refuse('field_unexpected', 'validation', a['world'] === undefined ? `without world the query lists the worlds, or reads a heightmap, and takes nothing else (${k})` : `queryVoxels takes world, points, distances, heights, columns, plants, roles (not ${k})`, `/args/${k}`);
    if (a['world'] === undefined) return this.list(projectId);
    const world = a['world'];
    if (typeof world !== 'string' || !VOXEL_WORLD_NAME_RE.test(world)) return refuse('invalid_request', 'validation', `world is a world name (${VOXEL_WORLD_NAME_RE.source})`, '/args/world');
    if (a['points'] === undefined && a['heights'] === undefined && a['columns'] === undefined && a['plants'] === undefined && a['roles'] === undefined) return refuse('invalid_request', 'validation', 'with world, ask points, heights, columns, plants or roles', '/args');
    const roles = a['roles'] === undefined ? undefined : roleBox(a['roles']);
    if (roles !== undefined && 'error' in roles) return refuse('invalid_request', 'validation', roles.error, '/args/roles');
    if (a['distances'] !== undefined && typeof a['distances'] !== 'boolean') return refuse('invalid_request', 'validation', 'distances is true or false', '/args/distances');
    const points = a['points'];
    if (points !== undefined && (!Array.isArray(points) || points.length === 0 || points.length > QUERY_POINTS_MAX || !points.every((p) => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(finite)))) {
      return refuse('invalid_request', 'validation', `points is 1 to ${QUERY_POINTS_MAX} world points [x, y, z] (the cell there and the surface under it) or [x, z] (the top)`, '/args/points');
    }
    const heights = a['heights'] === undefined ? undefined : heightGrid(a['heights'], 'heights');
    if (heights !== undefined && 'error' in heights) return refuse(heights.code, 'validation', heights.error, '/args/heights');
    const bulk = a['columns'] === undefined ? undefined : heightGrid(a['columns'], 'columns');
    if (bulk !== undefined && 'error' in bulk) return refuse(bulk.code, 'validation', bulk.error, '/args/columns');
    const plants = a['plants'];
    let tiles: Array<[number, number]> | undefined;
    if (plants !== undefined) {
      const t = (plants as { tiles?: unknown } | null)?.tiles;
      if (typeof plants !== 'object' || plants === null || Object.keys(plants).some((k) => k !== 'tiles') || !Array.isArray(t) || t.length === 0 || !t.every((v) => pair(v) && v.every(Number.isInteger))) {
        return refuse('invalid_request', 'validation', 'plants is {tiles: [[tx, tz], …]} (256 m tiles, at least one)', '/args/plants');
      }
      tiles = t as Array<[number, number]>;
    }
    const w = await this.open(projectId, world);
    if ('ok' in w) return w;
    const places = structurePlacements(this.deps.scenes(projectId)).get(world) ?? [];
    const columns: Array<readonly [number, number]> = Array.isArray(points) ? (points as number[][]).map((p) => [p[0]!, p[p.length - 1]!] as const) : [];
    if (heights !== undefined) for (let iz = 0; iz < heights.nz; iz++) for (let ix = 0; ix < heights.nx; ix++) columns.push([heights.min[0] + ix * heights.step, heights.min[1] + iz * heights.step]);
    // A bulk read's box: its structures are loaded for it as a whole (they are small), its columns never listed.
    const bulkBox = bulk === undefined ? undefined : { min: bulk.min, max: [bulk.min[0] + (bulk.nx - 1) * bulk.step, bulk.min[1] + (bulk.nz - 1) * bulk.step] as const };
    return queued(w, async (): Promise<VoxelQueryResult> => {
      const read = new WorldRead(w, places);
      await read.prepare(columns, bulkBox);
      const distances = a['distances'] === true;
      const out: Record<string, unknown> = { ok: true, op: VOXEL_QUERY_OP, world, revision: w.manifest.revision };
      try {
        if (Array.isArray(points)) {
          out['points'] = (points as number[][]).map((p) => {
            read.damaged = false;
            const top = p.length === 2 ? read.topY(p[0]!, p[1]!) : p[1]!;
            const where = p.length === 2 ? { at: [p[0]!, p[1]!] } : { at: [p[0]!, p[1]!, p[2]!] };
            if (top === null) return read.damaged ? { ...where, damaged: true, cell: null, surface: null } : { ...where, cell: null, surface: null };
            const cell = read.cell(p[0]!, top, p[p.length - 1]!);
            const s = read.surface(p[0]!, top, p[p.length - 1]!, distances);
            return { ...where, ...(read.damaged ? { damaged: true } : {}), cell, surface: s === 'unknown' ? null : s };
          });
        }
        if (roles !== undefined) {
          const { counts, damaged } = read.roleCounts(roles.min, roles.max);
          out['roles'] = { min: roles.min, max: roles.max, counts, ...(damaged ? { damaged: true } : {}) };
        }
        if (heights !== undefined) {
          const h: Array<number | null> = [];
          for (let iz = 0; iz < heights.nz; iz++) for (let ix = 0; ix < heights.nx; ix++) {
            const x = heights.min[0] + ix * heights.step;
            const z = heights.min[1] + iz * heights.step;
            const top = read.topY(x, z);
            const s = top === null ? null : read.surface(x, top, z, false);
            h.push(s === null || s === 'unknown' ? null : s.height);
          }
          out['heights'] = { min: heights.min, step: heights.step, nx: heights.nx, nz: heights.nz, heights: h };
        }
        if (bulk !== undefined) out['columns'] = readColumns(read, bulk);
      } finally {
        for (const rw of read.lattices()) rw.trim();
      }
      if (tiles !== undefined) out['plants'] = plantTilesAnswer(w.dir, world, tiles, true).tiles;
      return out as VoxelQueryResult;
    });
  }

  /** A world opened through the backend's open, read again first when someone else changed its files. */
  private async open(projectId: string, world: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }> {
    const open = this.deps.worlds.worlds;
    const w = await open.load(projectId, world);
    if ('ok' in w) return w;
    if (open.changedOnDisk(w).length === 0) return w;
    // The worlds' own read of a changed folder (it drops what was held of the old files).
    const info = await this.deps.worlds.info(projectId, world);
    if (!info.ok) return info;
    return open.load(projectId, world);
  }

  /** Every world of the project. */
  private async list(projectId: string): Promise<VoxelQueryResult> {
    const projectDir = this.deps.projectDir(projectId);
    if (projectDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    const folder = join(projectDir, VOXEL_WORLDS_FOLDER);
    const names = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory() && VOXEL_WORLD_NAME_RE.test(d.name) && existsSync(join(folder, d.name, VOXEL_WORLD_MANIFEST))).map((d) => d.name).sort() : [];
    const scenes = this.deps.scenes(projectId);
    const placed = structurePlacements(scenes);
    const worlds: Array<VoxelWorldSummary | { world: string; error: VoxelWorldError }> = [];
    for (const name of names) {
      const w = await this.open(projectId, name);
      if ('ok' in w) {
        worlds.push({ world: name, error: w.error });
        continue;
      }
      worlds.push(
        await queued(w, async (): Promise<VoxelWorldSummary> => {
          const m = w.manifest;
          const box = worldCells(w.world);
          const open = box !== null && !Number.isFinite(box.minY);
          const stale = farCacheStale(w.farDir, m);
          const places = placed.get(name) ?? [];
          return {
            world: name,
            revision: m.revision,
            extent: box === null ? null : { min: [box.minX * M, open ? null : box.minY * M, box.minZ * M], max: [(box.maxX + 1) * M, open ? null : (box.maxY + 1) * M, (box.maxZ + 1) * M] },
            regions: m.regions.length,
            grids: m.grids.map((g) => ({ id: g.id, regions: g.regions.length, overlay: g.props?.regions.length ?? 0, place: places.find((p) => p.gridId === g.id) ?? null })),
            overlay: m.props?.regions.length ?? 0,
            bakeLevel: voxelWorldBakeLevel(scenes, name),
            far: stale === null ? { current: true } : { current: false, why: stale },
            residency: this.deps.worlds.worlds.residency(projectId, name),
          };
        }),
      );
    }
    return { ok: true, op: VOXEL_QUERY_OP, worlds };
  }
}

/**
 * A roles count asked, `{min: [x, y, z], max: [x, y, z]}` in world metres: the cells it covers (a cell whose middle
 * lies in [min, max) on each axis), at most {@link QUERY_COUNT_CELLS_MAX}, or why not.
 */
function roleBox(v: unknown): { min: [number, number, number]; max: [number, number, number] } | { error: string } {
  const b = v as { min?: unknown; max?: unknown } | null;
  const shape = `roles is {min: [x, y, z], max: [x, y, z]} (world metres), at most ${QUERY_COUNT_CELLS_MAX} cells`;
  const triple = (t: unknown): t is [number, number, number] => Array.isArray(t) && t.length === 3 && t.every(finite);
  if (typeof b !== 'object' || b === null || Object.keys(b).some((k) => k !== 'min' && k !== 'max') || !triple(b.min) || !triple(b.max)) return { error: shape };
  const lo = b.min.map((m) => Math.ceil(m / M - 0.5)) as [number, number, number];
  const hi = b.max.map((m) => Math.ceil(m / M - 0.5) - 1) as [number, number, number];
  if (hi.some((h, i) => h < lo[i]!)) return { error: `${shape}: the box holds no cell's middle` };
  if (!cellInWorld(...lo) || !cellInWorld(...hi)) return { error: `${shape}: the box leaves the world` };
  const cells = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
  if (cells > QUERY_COUNT_CELLS_MAX) return { error: `${shape}: this one is ${cells}` };
  return { min: lo, max: hi };
}

/** A grid of columns asked (`heights`, or a bulk `columns` read): its first column, step and size, or why not. */
interface ColumnGrid {
  readonly min: readonly [number, number];
  readonly step: number;
  readonly nx: number;
  readonly nz: number;
}

/**
 * A grid of columns asked: `heights` (at most the points read's cap) or `columns` (at most {@link QUERY_COLUMNS_MAX},
 * its step whole cells; past the cap `too_many_columns`), or why not.
 */
function heightGrid(v: unknown, field: 'heights' | 'columns'): ColumnGrid | { error: string; code: string } {
  const h = v as { min?: unknown; max?: unknown; step?: unknown } | null;
  const cap = field === 'heights' ? QUERY_POINTS_MAX : QUERY_COLUMNS_MAX;
  const shape = `${field} is {min: [x, z], max: [x, z], step (metres > 0${field === 'columns' ? `, a multiple of ${M}` : ''})}, at most ${cap} columns`;
  if (typeof h !== 'object' || h === null || Object.keys(h).some((k) => !['min', 'max', 'step'].includes(k)) || !pair(h.min) || !pair(h.max) || !finite(h.step) || h.step <= 0) return { error: shape, code: 'invalid_request' };
  if (field === 'columns' && !Number.isInteger(h.step / M)) return { error: `${shape}: step ${h.step} is not whole cells`, code: 'invalid_request' };
  if (h.max[0] < h.min[0] || h.max[1] < h.min[1]) return { error: `${shape}: max is not below min`, code: 'invalid_request' };
  const nx = Math.floor((h.max[0] - h.min[0]) / h.step + 1e-9) + 1;
  const nz = Math.floor((h.max[1] - h.min[1]) / h.step + 1e-9) + 1;
  if (nx * nz > cap) return { error: `${shape}: this one is ${nx} × ${nz} = ${nx * nz}`, code: field === 'columns' ? 'too_many_columns' : 'invalid_request' };
  return { min: [h.min[0], h.min[1]], step: h.step, nx, nz };
}

/**
 * The runs of a grid's axis (`count` columns from `min`, `step` apart) by the region tile they stand in: flat
 * [tile, first, last] triples (a handful an axis, never one a column).
 */
function tileRuns(min: number, step: number, count: number, tileCells: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = Math.floor(cellOf(min + i * step) / tileCells);
    if (out.length > 0 && out[out.length - 3] === t) out[out.length - 1] = i;
    else out.push(t, i, i);
  }
  return out;
}

/**
 * A bulk `columns` read: every column's top as the `[x, z]` point read answers it (its top cell, that cell's
 * material, role and shape, the role of the cell over it, the surface's height and the water's top over it), z then x,
 * each array little-endian in base64; none values where a column has no top. Walked a region tile at a time, the
 * tile's reads let go before the next. A column that meets a damaged region file holds none values and is counted.
 */
function readColumns(read: WorldRead, g: ColumnGrid): Record<string, unknown> {
  const n = g.nx * g.nz;
  const height = new Float32Array(n).fill(NaN);
  const cell = new Int16Array(n).fill(COLUMN_NO_CELL);
  const material = new Uint16Array(n);
  const role = new Uint8Array(n);
  const shape = new Uint8Array(n);
  const over = new Uint8Array(n);
  const water = new Float32Array(n).fill(NaN);
  let damaged = 0;
  const tile = read.tileCells();
  const xs = tileRuns(g.min[0], g.step, g.nx, tile);
  const zs = tileRuns(g.min[1], g.step, g.nz, tile);
  for (let a = 0; a < zs.length; a += 3)
    for (let b = 0; b < xs.length; b += 3) {
      for (let iz = zs[a + 1]!; iz <= zs[a + 2]!; iz++)
        for (let ix = xs[b + 1]!; ix <= xs[b + 2]!; ix++) {
          const k = iz * g.nx + ix;
          const x = g.min[0] + ix * g.step;
          const z = g.min[1] + iz * g.step;
          read.damaged = false;
          const top = read.topY(x, z);
          const c = top === null ? null : read.cell(x, top, z);
          const s = top === null ? null : read.surface(x, top, z, false);
          const above = top === null ? null : read.cell(x, top + M, z);
          if (read.damaged) {
            damaged++;
            continue;
          }
          if (c !== null) {
            cell[k] = c.cell[1];
            material[k] = c.material;
            role[k] = c.role;
            shape[k] = c.shape;
          }
          if (above !== null) over[k] = above.role;
          if (s !== null && s !== 'unknown') {
            height[k] = s.height;
            if (s.water !== null) water[k] = s.water.top;
          }
        }
      read.releaseTile();
    }
  return { min: g.min, step: g.step, nx: g.nx, nz: g.nz, order: 'z-then-x', height: littleEndian(height), cell: littleEndian(cell), material: littleEndian(material), role: littleEndian(role), shape: littleEndian(shape), over: littleEndian(over), water: littleEndian(water), damaged };
}

/** An array's values as little-endian bytes in base64, whatever the host's order. */
function littleEndian(a: Float32Array | Int16Array | Uint16Array | Uint8Array): string {
  const out = new Uint8Array(a.byteLength);
  const v = new DataView(out.buffer);
  if (a instanceof Float32Array) for (let i = 0; i < a.length; i++) v.setFloat32(i * 4, a[i]!, true);
  else if (a instanceof Int16Array) for (let i = 0; i < a.length; i++) v.setInt16(i * 2, a[i]!, true);
  else if (a instanceof Uint16Array) for (let i = 0; i < a.length; i++) v.setUint16(i * 2, a[i]!, true);
  else out.set(a);
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString('base64');
}

