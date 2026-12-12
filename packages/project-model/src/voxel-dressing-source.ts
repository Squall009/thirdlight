/**
 * The voxel source of the rule scatter core: a voxel grid's surfaces as a
 * `ScatterSurface` (scatter.ts), and from it the cover a chunk grows, the
 * species of the dressings its surface materials name, as the point sets
 * the ground-cover path draws (cover-points.ts).
 *
 * **One surface, every floor.** The surface is read from a box of cells
 * through the surface fields (`@thirdlight/voxel` surface-fields.ts): `at`
 * answers a column's highest surface, `under` each one below it in turn
 * (a storey's floor, a cave's floor), so a candidate is offered every floor
 * of its column and each floor is judged by its own fields.
 *
 * **Who grows where.** A surface grows a species when its cell's material
 * names the species' dressing (instance chains folded in, voxel-materials.ts
 * `voxelDressingIds`), no stamped object's whole cell stands on it (a trunk's
 * foot; a crown's partial cells over it close no sky, so grass grows under a
 * tree), no prop's box keeps the point clear, and the species'
 * conditions (the one arithmetic of dressing-rules.ts) give a share above 0.
 * A share under 1 keeps that share of the candidates, picked by a hash of
 * the candidate's own point and floor, so a plant's fate never depends on
 * which chunk asked. The core is told through the one condition it already
 * has for a source's own answer, the share of a material layer: layer
 * {@link GROWS_LAYER} is 1 where the species grows and 0 elsewhere.
 *
 * **A chunk's cover** ({@link voxelCoverPoints}) is made from the chunk's
 * column and the eight columns round it, whole (the box the surface fields
 * job reads, with the ring widened to a chunk): a candidate up to a cover
 * species' largest spacing outside the chunk is judged from the same cells
 * its own chunk judges it from, so neighbouring chunks agree on who keeps a
 * place and the same world gives the same points whatever order its chunks
 * are made in. A point belongs to the chunk that holds its surface's cell.
 * The work is a pure function of plain data, so it runs in a worker as it
 * runs on the page.
 *
 * The `large` class is placed from the same species fields, conditions and
 * share pick by the large-plant set (large-plants.ts), through
 * {@link voxelPointScatterSurface}: the same answers read point by point from
 * a world's cells, since a large species' spacing reaches far past a chunk.
 *
 * **Species keep clear of each other** by their `clearOthers` (dressing.ts):
 * a job grows its cover species over the chunk and that reach past it, each
 * by its own rules, then drops a plant within the larger of two species'
 * distances of a plant of the species that wins (the larger distance, then
 * the earlier species), judged against what the winner's own rules placed.
 * The large class is read from the cells: the solid cells its models' stamps
 * leave (the table's `stamps`, by voxel material), so grass keeps off a
 * trunk by the tree's distance wherever the tree was stamped.
 *
 * Nothing is stored: the point sets are derived, made again when the
 * voxels, a dressing or a material's dressing change.
 *
 * Pure: no I/O, no three.js.
 */
import { isPlainObject, seedCellHash } from '@thirdlight/shared';
import {
  clearedByProp,
  dressingRule,
  dressingShare,
  fillLevel,
  gatherSurfaceCells,
  isCoverRole,
  isFarBodyRole,
  roleBlocksAt,
  SHAPE_FULL,
  SURFACE_DISTANCE_CAP_M,
  surfaceFieldsCells,
  surfaceFieldsOf,
  surfaceNormal,
  surfacePointOut,
  surfaceRows,
  surfaceTable,
  surfaceTopDown,
  SURFACE_NO_ROW,
  valueMaterial,
  valueRole,
  valueShape,
  VOXEL_COVER_JOB,
  type DressingRule,
  type JobHandlers,
  type SurfaceCells,
  type SurfaceFieldsInput,
  type SurfacePoint,
  type SurfaceSource,
  type SurfaceTable,
} from '@thirdlight/voxel';
import { COVER_POINT_FLOATS, coverCandidates, packCoverPoints, type CoverCandidate, type CoverPointSet } from './cover-points';
import { dressingSpeciesRule, namedDressings, type DressingDef, type DressingSpecies } from './dressing';
import { scatterRuleSeed, type ScatterGround, type ScatterRect, type ScatterRule, type ScatterSurface } from './scatter';
import { voxelDressingIds, type BindableMaterial } from './voxel-materials';

/** The material layer whose share the voxel surface answers with whether a species grows (1) or not (0). */
const GROWS_LAYER = 0;

/** The hash lane of the share's pick, apart from the lanes the scatter core draws a candidate's jitter, size and turn from. */
const SHARE_LANE = 0x5eed;

/** Steps a metre a candidate's point is told apart by in the share's pick (two candidates of one species are never this close). */
const SHARE_POINT_STEPS = 1024;

/** One dressing as a cover job reads it: its id and its species, as stored. */
export interface VoxelCoverDressing {
  readonly dressingId: string;
  readonly species: readonly DressingSpecies[];
}

/**
 * What a cover job is told of the project: the dressings some voxel
 * material names, and which one each voxel material id grows (pairs of a
 * voxel material id and an index into `dressings`). Plain data: it is sent
 * to a worker as it is.
 */
export interface VoxelCoverTable {
  readonly dressings: readonly VoxelCoverDressing[];
  readonly materials: readonly (readonly [number, number])[];
  /**
   * Where the large species stand in the cells: pairs of the voxel material a large species' model's stamp gives its
   * solid cells and the metres that species keeps other plants off (the most of the species placing that model).
   * Listed only when some species keeps others clear (absent: none).
   */
  readonly stamps?: readonly (readonly [number, number])[];
}

/** What the table reads of an asset record: a model's stamp materials (`voxelStamp`). */
interface StampedAssetLike {
  readonly assetId?: unknown;
  readonly kind?: unknown;
  readonly voxelStamp?: unknown;
}

/** The cover table of a content block: every dressing a voxel material names, its own or its instance chain's; with `assets`, where its large species stand. */
export function voxelCoverTable(content: { readonly materials?: readonly BindableMaterial[]; readonly dressings?: readonly DressingDef[]; readonly assets?: readonly StampedAssetLike[] } | null | undefined): VoxelCoverTable {
  const dressings = namedDressings(content).map((d) => ({ dressingId: d.dressingId, species: d.species }));
  const index = new Map(dressings.map((d, i) => [d.dressingId, i]));
  const materials: [number, number][] = [];
  for (const [id, dressing] of voxelDressingIds(content?.materials ?? [])) {
    const i = index.get(dressing);
    if (i !== undefined) materials.push([id, i]);
  }
  materials.sort((a, b) => a[0] - b[0]);
  const stamps = stampClears(dressings, content?.assets ?? []);
  return { dressings, materials, ...(stamps.length > 0 ? { stamps } : {}) };
}

/**
 * The large species' models' solid stamp materials and the metres each keeps other plants off (none when no species
 * keeps any clear: nothing reads them then). A model placed by several large species keeps the most of theirs.
 */
function stampClears(dressings: readonly VoxelCoverDressing[], assets: readonly StampedAssetLike[]): [number, number][] {
  if (!dressings.some((d) => d.species.some((s) => (s.clearOthers ?? 0) > 0))) return [];
  const solidOf = new Map<string, number>();
  for (const a of assets) {
    const stamp = isPlainObject(a) ? a.voxelStamp : undefined;
    const solid = isPlainObject(stamp) ? stamp['solid'] : undefined;
    if (typeof a?.assetId === 'string' && typeof solid === 'number') solidOf.set(a.assetId, solid);
  }
  const out = new Map<number, number>();
  for (const d of dressings) for (const s of d.species) {
    const m = s.class === 'large' ? solidOf.get(s.model) : undefined;
    if (m !== undefined) out.set(m, Math.max(out.get(m) ?? 0, s.clearOthers ?? 0));
  }
  return [...out].sort((a, b) => a[0] - b[0]);
}

/** A box's surfaces with what was read of them so far: each surface's fields once, whichever species asks. */
export interface VoxelSurfaceReader {
  readonly table: SurfaceTable;
  /** A surface's fields (box column and row); `distances`: with the two distance fields. The object is the reader's: read it before the next call. */
  fields(x: number, z: number, row: number, distances: boolean): SurfacePoint;
  /** A surface's unit normal, into `out`. */
  normal(x: number, z: number, row: number, out: number[]): void;
}

/** A reader over a box of cells (its table made once). */
export function voxelSurfaceReader(cells: SurfaceCells): VoxelSurfaceReader {
  const table = surfaceTable(cells);
  const { sy, sz } = cells;
  const known = new Map<number, SurfacePoint>();
  const normals = new Map<number, [number, number, number]>();
  const scratch: number[] = [0, 0, 0];
  return {
    table,
    fields(x, z, row, distances) {
      const key = (x * sz + z) * sy + row;
      let p = known.get(key);
      if (p === undefined) {
        p = surfaceFieldsOf(table, x, z, row, distances, surfacePointOut());
        known.set(key, p);
      } else if (distances && Number.isNaN(p.materialEdge)) surfaceFieldsOf(table, x, z, row, true, p);
      return p;
    },
    normal(x, z, row, out) {
      const key = (x * sz + z) * sy + row;
      let n = normals.get(key);
      if (n === undefined) {
        surfaceNormal(table, x, z, row, scratch);
        n = [scratch[0]!, scratch[1]!, scratch[2]!];
        normals.set(key, n);
      }
      out[0] = n[0];
      out[1] = n[1];
      out[2] = n[2];
    },
  };
}

/** What makes a voxel surface one species' surface. */
export interface VoxelSpeciesSurface {
  /** The species' conditions, ready to check. */
  readonly rule: DressingRule;
  /** The seed of the species' share pick (the scatter rule's own seed: `scatterRuleSeed`). */
  readonly seed: number;
  /** Whether a surface cell's voxel material grows this species' dressing. */
  grows(material: number): boolean;
  /** Props' boxes rule plants keep clear of (`@thirdlight/voxel` `propClearances`; absent: none). */
  readonly clear?: Float32Array;
  /** A plant stands on the liquid's surface over its ground where there is one, level (a dressing's `float`). */
  readonly float?: boolean;
}

/**
 * A box of voxel cells as one species' scatter surface, in the grid's own
 * metres: every surface of a column in turn, layer {@link GROWS_LAYER}
 * saying whether the species grows on it.
 */
export function voxelScatterSurface(reader: VoxelSurfaceReader, species: VoxelSpeciesSurface): ScatterSurface {
  const t = reader.table;
  const { sx, sy, sz, ox, oy, oz, cellM, values } = t.cells;
  const n: number[] = [0, 1, 0];
  let grows = 0;
  // The last answer's own surface height: a floating plant stands over it, and the next floor down lies under it.
  let bed = 0;
  const ground: ScatterGround = { x: 0, y: 0, z: 0, slope: 0, wall: false, nx: 0, ny: 1, nz: 0, cavity: () => 0, layer: (layer) => (layer === GROWS_LAYER ? grows : 0) };
  const heightOf = (c: number, row: number): number => {
    const v = values[c * sy + row]!;
    return (oy + row + fillLevel(valueRole(v), valueShape(v)) / SHAPE_FULL) * cellM;
  };
  /**
   * Whether a stamped object's whole cell stands on the surface (box column c, row): a trunk's foot, a rock. Its
   * partial cells (a crown) close nothing over the ground, so plants grow under them; nor does a cell drawn nowhere
   * (a barrier: it blocks walkers only).
   */
  const wholeCoverOver = (c: number, row: number): boolean => {
    if (row + 1 >= sy) return false;
    const v = values[c * sy + row + 1]!;
    const role = valueRole(v);
    return v !== 0 && isCoverRole(role) && isFarBodyRole(role) && roleBlocksAt(role, valueShape(v) === SHAPE_FULL);
  };
  /** The ground of box surface (cx, cz, row) for the point (x, z). */
  const answer = (x: number, z: number, cx: number, cz: number, row: number): ScatterGround => {
    const c = cx * sz + cz;
    ground.x = x;
    ground.z = z;
    ground.y = heightOf(c, row);
    bed = ground.y;
    ground.slope = 0;
    ground.nx = 0;
    ground.ny = 1;
    ground.nz = 0;
    grows = 0;
    if (!species.grows(valueMaterial(values[c * sy + row]!)) || wholeCoverOver(c, row) || clearedByProp(species.clear, x, ground.y, z)) return ground;
    const p = reader.fields(cx, cz, row, species.rule.distances);
    // A share of the candidates, each picked by its own point and floor: the same pick from whichever chunk asks.
    if (!shareKeeps(species.seed, oy + row, x, z, dressingShare(species.rule, p, x, z))) return ground;
    grows = 1;
    ground.slope = p.slope;
    if (species.float === true && p.waterDepth > 0) {
      // On the water: at its top, level (the conditions were the bed's).
      ground.y = p.waterTop;
      return ground;
    }
    reader.normal(cx, cz, row, n);
    ground.nx = n[0]!;
    ground.ny = n[1]!;
    ground.nz = n[2]!;
    return ground;
  };
  const column = (x: number, z: number): [number, number] | null => {
    const cx = Math.floor(x / cellM) - ox;
    const cz = Math.floor(z / cellM) - oz;
    return cx < 0 || cz < 0 || cx >= sx || cz >= sz ? null : [cx, cz];
  };
  return {
    at(x, z) {
      const col = column(x, z);
      if (col === null) return null;
      const rows = surfaceRows(t, col[0], col[1]);
      return rows.length === 0 ? null : answer(x, z, col[0], col[1], rows[rows.length - 1]!);
    },
    under(x, z, y) {
      const col = column(x, z);
      if (col === null) return null;
      const rows = surfaceRows(t, col[0], col[1]);
      const c = col[0] * sz + col[1];
      // Under the floor last answered here (a floating plant's height is its water's, over its own floor).
      const below = ground.x === x && ground.z === z && ground.y === y ? Math.min(y, bed) : y;
      for (let i = rows.length - 1; i >= 0; i--) if (heightOf(c, rows[i]!) < below) return answer(x, z, col[0], col[1], rows[i]!);
      return null;
    },
  };
}

/** Whether a species' share keeps a candidate at its point (x, z) on the surface of cell row `row`: picked by the candidate's own point and floor, the same from whichever chunk or tile asks. */
function shareKeeps(seed: number, row: number, x: number, z: number, share: number): boolean {
  return share >= 1 || (share > 0 && seedCellHash(seed ^ Math.imul(row, 0x9e3779b1), Math.round(x * SHARE_POINT_STEPS), Math.round(z * SHARE_POINT_STEPS), SHARE_LANE) / 4294967296 < share);
}

/** A world's cells read point by point, with the lowest row of a column that can hold anything (nothing is read under it). */
export interface PointSurfaceSource extends SurfaceSource {
  bottom(x: number, z: number): number;
}

/**
 * A world's cells, read point by point, as one species' scatter surface (the
 * grid's own metres): a column's highest surface, judged as
 * {@link voxelScatterSurface} judges it (the material's dressing, no whole
 * stamped cell standing on it, the share of its conditions picked by the
 * candidate's own point and floor), its fields by the per-point form
 * (`gatherSurfaceCells`: only the cells the kernel reads for it). For a
 * species whose spacing reaches far past a chunk: no box of the reach is
 * held, the source reads its cells as asked.
 */
export function voxelPointScatterSurface(src: PointSurfaceSource, species: VoxelSpeciesSurface): ScatterSurface {
  const cellM = src.cellM;
  const known = new Map<string, ScatterGround | null>();
  const out = surfacePointOut();
  const n: number[] = [0, 1, 0];
  /**
   * The highest surface row of column (cx, cz), or null: read from the top down, so a candidate learns its surface's
   * material before any row under it is read (most candidates stand on ground their species does not grow on).
   */
  const topRow = (cx: number, cz: number): number | null => {
    const lo = src.bottom(cx, cz);
    const hi = src.top(cx, cz) + 1;
    if (hi < lo) return null;
    const r = surfaceTopDown((y) => src.value(cx, y, cz), lo, hi);
    return r === SURFACE_NO_ROW ? null : r;
  };
  const answer = (x: number, z: number): ScatterGround | null => {
    const cx = Math.floor(x / cellM);
    const cz = Math.floor(z / cellM);
    const row = topRow(cx, cz);
    if (row === null) return null;
    const v = src.value(cx, row, cz);
    const above = src.value(cx, row + 1, cz);
    const aboveRole = valueRole(above);
    const whole = above !== 0 && isCoverRole(aboveRole) && isFarBodyRole(aboveRole) && roleBlocksAt(aboveRole, valueShape(above) === SHAPE_FULL);
    const y = (row + fillLevel(valueRole(v), valueShape(v)) / SHAPE_FULL) * cellM;
    const g: ScatterGround = { x, y, z, slope: 0, wall: false, nx: 0, ny: 1, nz: 0, cavity: () => 0, layer: () => 0 };
    if (!species.grows(valueMaterial(v)) || whole || clearedByProp(species.clear, x, y, z)) return g;
    const cells = gatherSurfaceCells(src, cx, cz, row, species.rule.distances);
    if (cells === null) return g;
    const t = surfaceTable(cells);
    const mid = (cells.sx - 1) / 2;
    const p = surfaceFieldsOf(t, mid, mid, row - cells.oy, species.rule.distances, out);
    if (!shareKeeps(species.seed, row, x, z, dressingShare(species.rule, p, x, z))) return g;
    surfaceNormal(t, mid, mid, row - cells.oy, n);
    g.slope = p.slope;
    g.nx = n[0]!;
    g.ny = n[1]!;
    g.nz = n[2]!;
    g.layer = (layer) => (layer === GROWS_LAYER ? 1 : 0);
    return g;
  };
  return {
    at(x, z) {
      const key = `${x},${z}`;
      let g = known.get(key);
      if (g === undefined) known.set(key, (g = answer(x, z)));
      return g;
    },
  };
}

/** The rule the core bakes a species by: its placement, and the one condition that asks the surface whether it grows. */
export function bakedSpeciesRule(rule: ScatterRule): ScatterRule {
  return { ...rule, layers: [{ layer: GROWS_LAYER, min: 1 }] };
}

/** A cover job: a chunk column's cells and the columns round it, and what grows on them. */
export interface VoxelCoverInput {
  /**
   * The chunk column and the eight round it, level 0, every chunk that holds
   * anything (the surface fields job's input: `surfaceFieldsInputOf`). A
   * column left out is read as air, so a chunk's cover is final only once
   * the columns round it are sent with it.
   */
  readonly fields: SurfaceFieldsInput;
  /** The chunk rows (cy, first and last) whose points are answered (absent: every row of the column). */
  readonly rows?: readonly [number, number];
  readonly table: VoxelCoverTable;
  /** Props' boxes rule plants keep clear of, in the grid's metres (`propClearances`; absent: none). */
  readonly clear?: Float32Array;
}

/** One species' points over a chunk column (or the rows asked of it). */
export interface VoxelCoverSet {
  /** The dressing and the species' place in its list. */
  readonly dressing: string;
  readonly species: number;
  /** The species as the ground-cover path draws it: its model, sizes, turn and lean. */
  readonly rule: ScatterRule;
  /** Its points, in the grid's own metres (the point-set path's form, cover-points.ts). */
  readonly points: CoverPointSet;
}

export interface VoxelCoverOutput {
  /** The species that grow something here, by dressing (the table's order), then by their place in its list. */
  readonly sets: VoxelCoverSet[];
}

/** The row of the surface a point of height `y` stands on (a surface's height lies in its row, above its floor). */
function surfaceRowOfHeight(y: number, cellM: number): number {
  return Math.ceil(y / cellM - 1e-6) - 1;
}

/** The points of a set whose surface lies in chunk rows `cy0 … cy1` (chunks of `edge` cells), in the set's order. */
function pointsInRows(set: CoverPointSet, cellM: number, edge: number, cy0: number, cy1: number): CoverPointSet {
  const kept: number[] = [];
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < set.count; i++) {
    const y = set.data[i * COVER_POINT_FLOATS + 1]!;
    const cy = Math.floor(surfaceRowOfHeight(y, cellM) / edge);
    if (cy < cy0 || cy > cy1) continue;
    kept.push(i);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  if (kept.length === set.count) return set;
  const data = new Float32Array(kept.length * COVER_POINT_FLOATS);
  kept.forEach((i, k) => data.set(set.data.subarray(i * COVER_POINT_FLOATS, (i + 1) * COVER_POINT_FLOATS), k * COVER_POINT_FLOATS));
  return { x0: set.x0, z0: set.z0, w: set.w, d: set.d, low: kept.length > 0 ? low : 0, high: kept.length > 0 ? high : 0, count: kept.length, data };
}

/**
 * The cover of a chunk column from a box of its cells: each cover species
 * of the dressings its surfaces' materials name, over `rect` (the chunk's
 * footprint in the grid's metres). The box must reach a cover species'
 * largest spacing and the surface fields' distance reach past the rect for
 * the answer to be the one the neighbouring chunks agree with.
 */
export function voxelCoverOfCells(cells: SurfaceCells, rect: ScatterRect, table: VoxelCoverTable, clear?: Float32Array): VoxelCoverOutput {
  const sets: VoxelCoverSet[] = [];
  if (table.dressings.length === 0 || table.materials.length === 0) return { sets };
  const reader = voxelSurfaceReader(cells);
  const dressingOf = new Map(table.materials);
  const grown: GrownSpecies[] = [];
  table.dressings.forEach((d, di) => {
    d.species.forEach((s, si) => {
      // The large class is placed by the editor and stamped (its cells are read below), never here.
      if (s.class !== 'cover') return;
      grown.push({ dressing: d.dressingId, index: si, species: s, rule: dressingSpeciesRule(s, si), di, clear: s.clearOthers ?? 0, kept: [], near: null });
    });
  });
  // Another species' plants are read as far past the chunk as the largest distance two of them keep.
  const reach = grown.length > 1 ? Math.max(0, ...grown.map((g) => g.clear)) : 0;
  const area: ScatterRect = [rect[0] - reach, rect[1] - reach, rect[2] + reach, rect[3] + reach];
  for (const g of grown) {
    const surface = voxelScatterSurface(reader, { rule: dressingRule(g.species.conditions), seed: scatterRuleSeed(g.rule), grows: (m) => dressingOf.get(m) === g.di, ...(clear !== undefined ? { clear } : {}), ...(g.species.float === true ? { float: true } : {}) });
    g.kept = coverCandidates(bakedSpeciesRule(g.rule), surface, reach > 0 ? area : rect);
  }
  const stamps = stampCellsNear(cells, table.stamps, rect, Math.max(0, ...grown.map((g) => g.clear)));
  grown.forEach((g, k) => {
    const kept = g.kept.filter((c) => c.x >= rect[0] && c.x < rect[2] && c.z >= rect[1] && c.z < rect[3] && !clearedByOthers(grown, k, c) && !stamps.clears(c, g.clear));
    const points = packCoverPoints(bakedSpeciesRule(g.rule), kept, rect, [0, 0, 0]);
    if (points.count > 0) sets.push({ dressing: g.dressing, species: g.index, rule: g.rule, points });
  });
  return { sets };
}

/** A cover species as a job grows it: where it is in the table, what it keeps others off by, and its own plants over the job's area. */
interface GrownSpecies {
  readonly dressing: string;
  readonly index: number;
  readonly species: DressingSpecies;
  readonly rule: ScatterRule;
  readonly di: number;
  readonly clear: number;
  kept: CoverCandidate[];
  /** Its plants binned by square metres of {@link NEAR_CELL_M} (made when first asked). */
  near: Map<string, CoverCandidate[]> | null;
}

/** The side (m) of the squares a job bins plants and stamp cells in for the clearing's searches. */
const NEAR_CELL_M = 2;

const nearKey = (x: number, z: number): string => `${Math.floor(x / NEAR_CELL_M)},${Math.floor(z / NEAR_CELL_M)}`;

function binned<T extends { readonly x: number; readonly z: number }>(list: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const c of list) {
    const k = nearKey(c.x, c.z);
    let l = out.get(k);
    if (l === undefined) out.set(k, (l = []));
    l.push(c);
  }
  return out;
}

/** The binned items within `r` metres of (x, z) across the ground (a superset: the squares the circle meets). */
function* within<T>(bins: ReadonlyMap<string, T[]>, x: number, z: number, r: number): Generator<T> {
  for (let bx = Math.floor((x - r) / NEAR_CELL_M); bx <= Math.floor((x + r) / NEAR_CELL_M); bx++)
    for (let bz = Math.floor((z - r) / NEAR_CELL_M); bz <= Math.floor((z + r) / NEAR_CELL_M); bz++) yield* bins.get(`${bx},${bz}`) ?? [];
}

/**
 * Whether plant `c` of species `k` gives way to another species' plant: one within the larger of the two species'
 * distances, of the species that wins (the larger distance; equal, the earlier in the table).
 */
function clearedByOthers(grown: GrownSpecies[], k: number, c: CoverCandidate): boolean {
  const g = grown[k]!;
  for (let j = 0; j < grown.length; j++) {
    const h = grown[j]!;
    const r = Math.max(g.clear, h.clear);
    if (j === k || r <= 0 || !(h.clear > g.clear || (h.clear === g.clear && j < k))) continue;
    h.near ??= binned(h.kept);
    for (const o of within(h.near, c.x, c.z, r)) if ((o.x - c.x) ** 2 + (o.y - c.y) ** 2 + (o.z - c.z) ** 2 < r * r) return true;
  }
  return false;
}

/** Metres under and over a plant's ground a stamped solid cell keeps it clear within (a trunk standing on that ground). */
const STAMP_BELOW_M = 1;
const STAMP_ABOVE_M = 2;

/** A stamped solid cell: its square's least corner across the ground, its bottom and top, and the distance its species keeps. */
interface StampCell {
  readonly x: number;
  readonly z: number;
  readonly y0: number;
  readonly y1: number;
  readonly clear: number;
}

/**
 * The large species' stamped solid cells of a box within its chunk `rect` and the most any keeps past it: what clears a
 * cover plant (`clears(c, own)`: within the larger of its own distance and the stamp's of such a cell's square, across
 * the ground, the cell between a metre under the plant and two over it).
 */
function stampCellsNear(cells: SurfaceCells, stamps: VoxelCoverTable['stamps'], rect: ScatterRect, ownMost: number): { clears(c: CoverCandidate, own: number): boolean } {
  const none = { clears: () => false };
  if (stamps === undefined || stamps.length === 0) return none;
  const clearOf = new Map(stamps);
  const most = Math.max(ownMost, ...stamps.map((s) => s[1]));
  if (most <= 0) return none;
  const { sx, sy, sz, ox, oy, oz, cellM, values } = cells;
  const found: StampCell[] = [];
  const x0 = Math.max(0, Math.floor((rect[0] - most) / cellM) - ox);
  const x1 = Math.min(sx - 1, Math.floor((rect[2] + most) / cellM) - ox);
  const z0 = Math.max(0, Math.floor((rect[1] - most) / cellM) - oz);
  const z1 = Math.min(sz - 1, Math.floor((rect[3] + most) / cellM) - oz);
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const c = (x * sz + z) * sy;
    for (let y = 0; y < sy; y++) {
      const v = values[c + y]!;
      if (v === 0) continue;
      const clear = clearOf.get(valueMaterial(v));
      if (clear !== undefined) found.push({ x: (ox + x) * cellM, z: (oz + z) * cellM, y0: (oy + y) * cellM, y1: (oy + y + 1) * cellM, clear });
    }
  }
  if (found.length === 0) return none;
  const bins = binned(found);
  return {
    clears(c, own) {
      for (const s of within(bins, c.x, c.z, most + cellM)) {
        const r = Math.max(own, s.clear);
        if (r <= 0 || s.y0 > c.y + STAMP_ABOVE_M || s.y1 < c.y - STAMP_BELOW_M) continue;
        const dx = Math.max(s.x - c.x, 0, c.x - (s.x + cellM));
        const dz = Math.max(s.z - c.z, 0, c.z - (s.z + cellM));
        if (dx * dx + dz * dz < r * r) return true;
      }
      return false;
    },
  };
}

/**
 * The reach (m) past its chunk within which a cover job's answer is exact: a cover species' largest spacing and the
 * distance fields' search. Chunks of 32 cells hold it in the columns beside; on chunks of 16 cells a species with
 * both a spacing and a distance condition judges a neighbour across a chunk border from a shorter search.
 */
export const VOXEL_COVER_REACH_M = 2 * SURFACE_DISTANCE_CAP_M;

/**
 * A cover job: the cover points of the chunk column `input.fields` names
 * (the rows asked), from its cells and the eight columns round it. The same
 * bytes in a worker and in the calling thread.
 */
export function voxelCoverPoints(input: VoxelCoverInput, decompress: (b: Uint8Array) => Uint8Array = (b) => b): VoxelCoverOutput {
  const f = input.fields;
  if (f.level !== 0) throw new RangeError('voxel cover: cover is made from level-0 chunks');
  const e = f.edge;
  // The whole columns beside: a candidate a spacing outside the chunk has its own distance reach inside the box.
  const cells = surfaceFieldsCells(f, decompress, e);
  const side = e * cells.cellM;
  const out = voxelCoverOfCells(cells, [f.cx * side, f.cz * side, (f.cx + 1) * side, (f.cz + 1) * side], input.table, input.clear);
  if (input.rows === undefined) return out;
  const [cy0, cy1] = input.rows;
  const sets: VoxelCoverSet[] = [];
  for (const s of out.sets) {
    const points = pointsInRows(s.points, cells.cellM, e, cy0, cy1);
    if (points.count > 0) sets.push({ ...s, points });
  }
  return { sets };
}

/** The buffers of a cover job's answer, to hand it over from a worker. */
export function voxelCoverTransfer(out: VoxelCoverOutput): ArrayBuffer[] {
  return out.sets.map((s) => s.points.data.buffer as ArrayBuffer);
}


/**
 * The cover job as a worker entry serves it, beside the stream jobs (the
 * voxel package's handlers know nothing of dressings, so an entry adds
 * these to them).
 */
export function voxelCoverJobHandlers(opts: { readonly decompress: (b: Uint8Array) => Uint8Array }): JobHandlers {
  return {
    [VOXEL_COVER_JOB]: (input) => {
      const output = voxelCoverPoints(input as VoxelCoverInput, opts.decompress);
      return { output, transfer: voxelCoverTransfer(output) };
    },
  };
}

export { VOXEL_COVER_JOB };
