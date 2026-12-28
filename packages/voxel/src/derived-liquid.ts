/**
 * The liquid part: a derive unit's liquid surfaces, the sides and bottoms
 * that can be seen, each with per-vertex data (depth to the bed, distance
 * to the shore, flow), and its liquid as runs up its columns. What the page
 * draws near the eye and what the eye-in-liquid test reads; derived like
 * every other part, never stored.
 *
 * Every other derived output reads a liquid cell as the air it stands in
 * (the mesh, collision, navigation, light, occupancy, regions and shader
 * data alike), so a cell changing only between air and liquid, or a
 * liquid's fill level or material, makes this part stale and nothing else
 * (record.ts `changeFeeds`). A ground change beside water feeds every part,
 * this one with it: it reaches no further than the derive's own pad, which
 * is this part's reach ({@link LIQUID_REACH_CELLS}).
 *
 * **Cells.** Each cell is one of: liquid of fill h (1 … 15; a liquid of fill
 * 0 holds nothing and is open), **open** (air, an opening, a medium of
 * another kind), **ground under the surface** (ground filled below the
 * surface: open to the liquid, as the media read it, but ground) or
 * **closed** (ground filled to the surface, any built role:
 * derived-medium.ts `closesMedium`).
 *
 * **Faces** of a liquid cell of fill h:
 * - **top**: at h when h < 15, else at the cell's top where the cell over it
 *   is open or ground under the surface (a pool under a roof or under more
 *   liquid has none);
 * - **bottom**: at the cell's floor where the cell under it is open (water
 *   seen from below: an overhang, a fall's lip over a cave), never over
 *   ground under the surface (a lake's bed);
 * - **side** toward a liquid neighbour of a lower fill: the step from the
 *   neighbour's level to h (a fall's terraces, a settling surface);
 * - **side** toward an open neighbour only where the liquid pours: the
 *   neighbour's column has no ground under it as high as the liquid's own
 *   (the first cell of ground, closed or under the surface, under the
 *   neighbour lies lower than the first under the liquid, each looked for
 *   within the reach). A fall cut into a slope shows its face; a pool beside
 *   air standing on ground as high as its own bed (a bank dug away to the
 *   bed) shows no wall, nor does liquid beside ground under the surface (a
 *   shore): water never stands as a vertical wall against air at its own
 *   level.
 * - nothing toward a closed cell;
 * - **bank tops**: a top carried flat over the natural ground beside it in
 *   its row until the ground drawn there stands over it, so the waterline is
 *   where the soft ground crosses the surface (derived-liquid-bank.ts; their
 *   quads' spare byte 1).
 * - **the slope**: a top's corners are drawn at the mean of the surfaces
 *   of the columns meeting there that join it (derived-liquid-smooth.ts),
 *   so a surface stepping down from column to column (a river along its
 *   course) is a ramp, not terraces; no step is drawn between joined
 *   columns, and a strip closes a seam where their corners disagree. A
 *   surface of one level stays flat at it.
 * Positions are exact: x and z on cell faces, y on cell faces and fill
 * levels, in {@link LIQUID_STEPS_PER_CELL} steps a cell; a vertex's rise
 * moves it off its quad's corner by whole steps.
 *
 * **Vertex data** ({@link LIQUID_VERTEX_BYTES} a vertex, four a quad, in the
 * order (u0, v0), (u1, v0), (u1, v1), (u0, v1) of the quad's two axes in
 * its plane: x and z for a top or a bottom, z and y for an x side, x and y
 * for a z side):
 * - **depth** (u16, steps): the height of the vertex over the bed, the first
 *   closed cell's top under it down its column through liquid and open
 *   cells, capped at {@link LIQUID_DEPTH_CAP} (no bed within the reach). A
 *   top's or a bottom's corner takes the mean of the columns that meet there
 *   and show the same face in its layer (rounded half up), a side's the
 *   column of its own cell.
 * - **shore** (u8, {@link LIQUID_SHORE_STEPS_PER_CELL} a cell): the distance
 *   in the vertex's layer from its corner to the nearest cell that is no
 *   water (0 on the waterline), capped at {@link LIQUID_SHORE_CAP}. An open
 *   cell right over liquid is water yet: the surface goes on there a row
 *   lower (a flood's slope, a river's), and no shore lies between.
 * - **flow** (3 × i8, x, y and z, eighths of a metre a second,
 *   liquid-kind.ts): the flow function's (water/flow.ts) answer at the
 *   vertex: a top's or a bottom's corner its surface flow (guides, then the
 *   slope; a still surface 0), a side's the fall's (out over the lip, down
 *   by its drop under the side's top). The world's flow guides reach the
 *   unit with its place in the world ({@link UnitFlow}); without them a
 *   surface's flow is its slope's alone.
 * - **rise** (i8, steps): how far the vertex is drawn over its quad's
 *   corner (the surface's slope; 0 on a flat surface). Depth counts it.
 * Both caps are the reach: the part reads nothing past the derive's pad, so
 * every value is the same whichever chunks are resident.
 *
 * **Merging.** A top or a bottom of cells whose four corners carry one
 * value and no rise (a lake's middle) merges with its like into rectangles of one
 * height, material and value within a layer (the media's shared merge,
 * derived-medium.ts); any other top or bottom is a quad a cell, and a side
 * a quad a cell face, so every vertex says its own corner's values. A quad
 * never crosses the unit's border (a derive section, inside one storage
 * chunk).
 *
 * **Runs.** Each column's liquid as runs of touching liquid cells of one
 * material, their value the top cell's fill (derived-medium.ts): what says
 * a point lies in the liquid where no face shows it (a pool closed under a
 * roof, the eye under the surface), {@link liquidEyeAt}.
 *
 * **Bytes**: the media's quads (derived-medium.ts, their spare byte 0, a
 * bank top's 1), the vertices in quad order, the media's runs. A unit with
 * no liquid cell in it or its reach has no part (null) and costs one look at
 * those cells; a unit whose liquid shows no face keeps its runs, and one
 * with none of its own but a neighbour's surface carried under its bank has
 * those tops and no run.
 */
import type { Neighbourhood } from './assembly';
import { joinMediumQuads, joinMediumRuns, MEDIUM_FACE, MEDIUM_FACE_NORMALS, MEDIUM_QUAD_BYTES, mediumQuad, MediumQuadWriter, mediumRunAt, MediumRunWriter, mergeLayerRects, type MediumQuads } from './derived-medium';
import { bankTops, LIQUID_BANK } from './derived-liquid-bank';
import { LIQUID_JOIN, LiquidSurface, NO_TOP } from './derived-liquid-smooth';
import { LIQUID_CLOSED, LIQUID_GROUND, LIQUID_OPEN, liquidCellKind } from './liquid-kind';
import { DENSITY_FULL, MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT } from './record';
import { isFillRole, isLiquidRole, roleBitmask } from './role-traits';
import { cornerFlow, fallFlow, type FlowCells, type FlowField } from './water/flow';


/** Steps a cell along each axis in the liquid part's positions: a fill level is a whole step. */
export const LIQUID_STEPS_PER_CELL = SHAPE_FULL;

/**
 * Cells round a unit the liquid part reads: its faces look at the six
 * neighbours, a bed and a shore are looked for this far. It is the full
 * derive's own pad (the world rules' job radius), so the part costs no
 * wider apron than every derive already reads and a ground edit's own
 * reach derives it again.
 */
export const LIQUID_REACH_CELLS = 3;

/** The greatest depth a vertex says (steps): no bed within the reach. */
export const LIQUID_DEPTH_CAP = LIQUID_REACH_CELLS * LIQUID_STEPS_PER_CELL;

/** Steps a cell of a vertex's shore distance. */
export const LIQUID_SHORE_STEPS_PER_CELL = 16;

/** The greatest shore distance a vertex says: no shore within the reach. */
export const LIQUID_SHORE_CAP = LIQUID_REACH_CELLS * LIQUID_SHORE_STEPS_PER_CELL;

/** Bytes of one vertex's data: depth u16, shore u8, flow x, y, z i8, rise i8. */
export const LIQUID_VERTEX_BYTES = 7;

/** Bytes of one quad. */
export const LIQUID_QUAD_BYTES = MEDIUM_QUAD_BYTES;

/** A quad's face: the direction its outward normal points. */
export const LIQUID_FACE = MEDIUM_FACE;

/** Outward normals by {@link LIQUID_FACE}. */
export const LIQUID_FACE_NORMALS = MEDIUM_FACE_NORMALS;

/** A unit's (or a joined chunk's) liquid: its quads, four vertices' data a quad, and its runs. */
export interface LiquidPart extends MediumQuads {
  /** {@link LIQUID_VERTEX_BYTES} a vertex, four a quad, in quad order. */
  readonly vertices: Uint8Array;
  readonly runCount: number;
  /** The media's runs (derived-medium.ts), their value the top cell's fill. */
  readonly runs: Uint8Array;
}

/** The flow records a unit's vertices read and the unit's corner in world cells (where its guides are measured from). */
export interface UnitFlow {
  readonly field: FlowField | null;
  readonly origin: readonly [number, number, number];
}

/**
 * One vertex's data: depth (steps), shore distance (sixteenths of a cell), flow (eighths of a metre a second) and
 * rise (steps the vertex is drawn over its quad's corner: a top's slope toward its neighbours, derived-liquid-smooth.ts).
 */
export interface LiquidVertex {
  depth: number;
  shore: number;
  flow: [number, number, number];
  rise: number;
}

/** A cell as the liquid part sees it: open, closed, ground under the surface, or liquid of its fill (1 … 15). */
const OPEN = LIQUID_OPEN;
const CLOSED = LIQUID_CLOSED;
const GROUND = LIQUID_GROUND;
const kindOf = liquidCellKind;

/**
 * Whether any cell of a neighbourhood's own cells or of the reach round them
 * is liquid: a unit with none of its own may still carry a neighbour's
 * surface under its bank (derived-liquid-bank.ts).
 */
const LIQUID_ROLE_MASK = roleBitmask((t) => t.medium === 'liquid');

function reachesLiquid(n: Neighbourhood): boolean {
  if (n.roleMask !== undefined && (n.roleMask & LIQUID_ROLE_MASK) === 0) return false;
  const { edge: e, pad: p, side: s, values } = n;
  const r = Math.min(p, LIQUID_REACH_CELLS);
  for (let x = -r; x < e + r; x++) for (let z = -r; z < e + r; z++) {
    const row = ((x + p) * s + (z + p)) * s + p;
    for (let y = -r; y < e + r; y++) {
      const v = values[row + y]!;
      if (v === 0) continue;
      if (isLiquidRole((v >>> ROLE_SHIFT) & ROLE_MASK) && (v & MATERIAL_ID_MAX) !== 0 && ((v >>> SHAPE_SHIFT) & SHAPE_FULL) !== 0) return true;
    }
  }
  return false;
}

/** Grows a vertex list four vertices a quad. */
export class VertexWriter {
  private bytes = new Uint8Array(LIQUID_VERTEX_BYTES * 4 * 64);
  private view = new DataView(this.bytes.buffer);
  private count = 0;

  add(depth: number, shore: number, flow: readonly number[], rise = 0): void {
    const at = this.count * LIQUID_VERTEX_BYTES;
    if (at + LIQUID_VERTEX_BYTES > this.bytes.length) {
      const grown = new Uint8Array(this.bytes.length * 2);
      grown.set(this.bytes);
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    this.view.setUint16(at, depth, true);
    this.bytes[at + 2] = shore;
    this.bytes[at + 3] = flow[0]! & 0xff;
    this.bytes[at + 4] = flow[1]! & 0xff;
    this.bytes[at + 5] = flow[2]! & 0xff;
    this.bytes[at + 6] = rise & 0xff;
    this.count++;
  }

  vertices(): Uint8Array {
    return this.bytes.slice(0, this.count * LIQUID_VERTEX_BYTES);
  }
}

/**
 * The cells of a unit and {@link LIQUID_REACH_CELLS} round it as the part
 * sees them, with the questions every face asks of them.
 */
export class LiquidCells {
  readonly r = LIQUID_REACH_CELLS;
  readonly ks: number;
  readonly kinds: Int8Array;
  readonly mats: Uint16Array;
  /**
   * What each cell adds to its column's ground height as the terrain mesher draws it (0 … DENSITY_FULL): a fill
   * role's density, a closed body of any other role whole, nothing for the open and the media. The bank's reach
   * (derived-liquid-bank.ts) reads it.
   */
  readonly solid: Uint8Array;
  /** 1 where a cell is natural ground (a fill role holding ground, filled to the surface or below it). */
  readonly fill: Uint8Array;

  constructor(n: Neighbourhood) {
    const { edge: e, pad: p, side: s, values, shapes } = n;
    const r = this.r;
    const ks = (this.ks = e + 2 * r);
    this.kinds = new Int8Array(ks * ks * ks);
    this.mats = new Uint16Array(ks * ks * ks);
    this.solid = new Uint8Array(ks * ks * ks);
    this.fill = new Uint8Array(ks * ks * ks);
    for (let x = 0; x < ks; x++) for (let z = 0; z < ks; z++) {
      const src = ((x + p - r) * s + (z + p - r)) * s + (p - r);
      const dst = (x * ks + z) * ks;
      for (let y = 0; y < ks; y++) {
        const v = values[src + y]!;
        const d = shapes[src + y]!;
        const k = kindOf(v, d);
        this.kinds[dst + y] = k;
        if (k > 0) this.mats[dst + y] = v & MATERIAL_ID_MAX;
        else if (k === CLOSED || k === GROUND) {
          const isFill = isFillRole((v >>> ROLE_SHIFT) & ROLE_MASK);
          this.solid[dst + y] = isFill ? d : DENSITY_FULL;
          if (isFill) this.fill[dst + y] = 1;
        }
      }
    }
  }

  /** The cells as the flow reads them, in world cells (the unit's corner at `origin`). */
  flowCells(origin: readonly [number, number, number]): FlowCells {
    const [ox, oy, oz] = origin;
    return { kind: (x, y, z) => this.kind(x - ox, y - oy, z - oz), material: (x, y, z) => this.mats[this.at(x - ox, y - oy, z - oz)]! };
  }

  /** Index of cell (x, y, z), unit cells from 0, the reach round them from −r. */
  at(x: number, y: number, z: number): number {
    const r = this.r;
    return ((x + r) * this.ks + (z + r)) * this.ks + y + r;
  }

  kind(x: number, y: number, z: number): number {
    return this.kinds[this.at(x, y, z)]!;
  }

  /** The row of the first closed cell under (x, y, z) within the reach, or y − r − 1: none there. */
  bedRow(x: number, y: number, z: number): number {
    const i = this.at(x, y, z);
    for (let d = 1; d <= this.r; d++) if (this.kinds[i - d] === CLOSED) return y - d;
    return y - this.r - 1;
  }

  /** The row of the first cell of ground (closed or under the surface) under (x, y, z) within the reach, or y − r − 1: none there. */
  groundRow(x: number, y: number, z: number): number {
    const i = this.at(x, y, z);
    for (let d = 1; d <= this.r; d++) {
      const k = this.kinds[i - d];
      if (k === CLOSED || k === GROUND) return y - d;
    }
    return y - this.r - 1;
  }

  /** The depth (steps, capped) of a point `height` steps over the unit's floor in column (x, z) of a cell at row y. */
  depth(x: number, y: number, z: number, height: number): number {
    const bed = this.bedRow(x, y, z);
    if (bed < y - this.r) return LIQUID_DEPTH_CAP;
    return Math.min(LIQUID_DEPTH_CAP, height - (bed + 1) * LIQUID_STEPS_PER_CELL);
  }

  /** The top's height (steps from the unit's floor, below 0 in the rows under it) of liquid cell (x, y, z), or {@link NO_TOP}. */
  top(x: number, y: number, z: number): number {
    const h = this.kind(x, y, z);
    if (h <= 0) return NO_TOP;
    if (h < LIQUID_STEPS_PER_CELL) return y * LIQUID_STEPS_PER_CELL + h;
    const over = this.kind(x, y + 1, z);
    return over === OPEN || over === GROUND ? (y + 1) * LIQUID_STEPS_PER_CELL : NO_TOP;
  }

  /** Whether liquid cell (x, y, z) shows its bottom. */
  bottom(x: number, y: number, z: number): boolean {
    return this.kind(x, y, z) > 0 && this.kind(x, y - 1, z) === OPEN;
  }

  /** The shore distance of corner (cx, cz) (cells) in row y: to the nearest cell of the row that holds no liquid and is not open right over some. */
  shore(cx: number, y: number, cz: number): number {
    const r = this.r;
    let best = Infinity;
    for (let i = cx - r; i < cx + r; i++) {
      const dx = i >= cx ? i - cx : cx - i - 1;
      for (let k = cz - r; k < cz + r; k++) {
        const kind = this.kind(i, y, k);
        if (kind > 0 || (kind === OPEN && this.kind(i, y - 1, k) > 0)) continue;
        const dz = k >= cz ? k - cz : cz - k - 1;
        const d2 = dx * dx + dz * dz;
        if (d2 < best) best = d2;
      }
    }
    return best === Infinity ? LIQUID_SHORE_CAP : Math.min(LIQUID_SHORE_CAP, Math.round(Math.sqrt(best) * LIQUID_SHORE_STEPS_PER_CELL));
  }
}

/** Rounds sum / n half up, in integers. */
function meanOf(sum: number, n: number): number {
  return Math.floor((2 * sum + n) / (2 * n));
}

/** A depth moved by a vertex's rise, kept within 0 … the cap. */
export const risenDepth = (depth: number, rise: number): number => Math.max(0, Math.min(LIQUID_DEPTH_CAP, depth + rise));

/** A cell of a layer's tops or bottoms: its height (steps), material, and its four corners' (depth, shore, flow, rise). */
interface Flat {
  height: number;
  material: number;
  depth: [number, number, number, number];
  shore: [number, number, number, number];
  flow: number[][];
  rise: [number, number, number, number];
}

/** What the flow of a unit's vertices reads: its cells in world cells and the field (null: no guides). */
export interface FlowOf {
  readonly cells: FlowCells;
  readonly field: FlowField | null;
  readonly origin: readonly [number, number, number];
}

/**
 * Tops (`surface` given) or bottoms of a unit's cells, layer by layer, merged where a cell's four corners agree; a
 * top's corners rise or fall to the surface's slope there.
 */
function flats(c: LiquidCells, e: number, surface: LiquidSurface | null, out: MediumQuadWriter, verts: VertexWriter, fl: FlowOf): void {
  const up = surface !== null;
  const [ox, oy, oz] = fl.origin;
  const S = LIQUID_STEPS_PER_CELL;
  const face = up ? LIQUID_FACE.py : LIQUID_FACE.ny;
  const key = new Int32Array(e * e);
  const used = new Uint8Array(e * e);
  // Heights of the face in a layer and one cell round it (below 0: none), for the corners' means.
  const hs = new Int32Array((e + 2) * (e + 2));
  const hAt = (x: number, z: number): number => hs[(x + 1) * (e + 2) + z + 1]!;
  for (let y = 0; y < e; y++) {
    let any = false;
    for (let x = -1; x <= e; x++) for (let z = -1; z <= e; z++) {
      const h = up ? c.top(x, y, z) : c.bottom(x, y, z) ? y * S : -1;
      hs[(x + 1) * (e + 2) + z + 1] = h;
      if (h >= 0 && x >= 0 && x < e && z >= 0 && z < e) any = true;
    }
    if (!any) continue;
    const cornerDepth = (cx: number, cz: number): number => {
      let sum = 0;
      let k = 0;
      for (let i = cx - 1; i <= cx; i++) for (let j = cz - 1; j <= cz; j++) {
        const h = hAt(i, j);
        if (h < 0) continue;
        sum += c.depth(i, y, j, h);
        k++;
      }
      return meanOf(sum, k);
    };
    const cells: Flat[] = [];
    const ids = new Map<string, number>();
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const h = hAt(x, z);
      if (h < 0) {
        key[x * e + z] = -1;
        continue;
      }
      const corners: ReadonlyArray<readonly [number, number]> = [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]];
      const f: Flat = { height: h, material: c.mats[c.at(x, y, z)]!, depth: [0, 0, 0, 0], shore: [0, 0, 0, 0], flow: [], rise: [0, 0, 0, 0] };
      corners.forEach(([cx, cz], q) => {
        const rise = surface === null ? 0 : surface.corner(cx, cz, h, x, z) - h;
        f.rise[q] = rise;
        f.depth[q] = risenDepth(cornerDepth(cx, cz), rise);
        f.shore[q] = c.shore(cx, y, cz);
        const o = [0, 0, 0];
        cornerFlow(fl.cells, fl.field, cx + ox, y + oy, cz + oz, h + oy * S, f.material, o);
        f.flow.push(o);
      });
      const fq = f.flow[0]!;
      const uniform = f.rise.every((r) => r === 0) && f.depth.every((d) => d === f.depth[0]) && f.shore.every((s) => s === f.shore[0]) && f.flow.every((o) => o[0] === fq[0] && o[1] === fq[1] && o[2] === fq[2]);
      const name = uniform ? `${h},${f.material},${f.depth[0]},${f.shore[0]},${fq.join(',')}` : null;
      let id = name === null ? undefined : ids.get(name);
      if (id === undefined) {
        id = cells.length;
        cells.push(f);
        if (name !== null) ids.set(name, id);
      }
      key[x * e + z] = id;
    }
    mergeLayerRects(e, e, key, used, (x0, z0, x1, z1, id) => {
      const f = cells[id]!;
      out.add(face, f.material, x0 * S, f.height, z0 * S, x1 * S, f.height, z1 * S);
      for (let q = 0; q < 4; q++) verts.add(f.depth[q]!, f.shore[q]!, f.flow[q]!, f.rise[q]!);
    });
  }
}

/** The four side directions: face, step in x and z. */
const SIDES: ReadonlyArray<readonly [number, number, number]> = [
  [LIQUID_FACE.px, 1, 0],
  [LIQUID_FACE.nx, -1, 0],
  [LIQUID_FACE.pz, 0, 1],
  [LIQUID_FACE.nz, 0, -1],
];

/**
 * Sides of a unit's cells: the steps toward a lower liquid and the faces where the liquid pours, a quad a cell face,
 * their edges on the surface's slope where they meet a top. Toward a column whose surface joins this one's
 * (derived-liquid-smooth.ts) no step is drawn: the two tops meet; only where their corners disagree a strip closes
 * the seam from the lower corners to this top's.
 */
function sides(c: LiquidCells, e: number, surface: LiquidSurface, out: MediumQuadWriter, verts: VertexWriter, fl: FlowOf): void {
  const S = LIQUID_STEPS_PER_CELL;
  const low = [0, 0, 0];
  const high = [0, 0, 0];
  for (const [face, dx, dz] of SIDES) {
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
      const h = c.kind(x, y, z);
      if (h <= 0) continue;
      const nx = x + dx;
      const nz = z + dz;
      // The face's plane and its two corners along it (cells): x sides run along z, z sides along x.
      const px = dx > 0 ? x + 1 : x;
      const pz = dz > 0 ? z + 1 : z;
      const a: readonly [number, number] = dx !== 0 ? [px, z] : [x, pz];
      const b: readonly [number, number] = dx !== 0 ? [px, z + 1] : [x + 1, pz];
      const material = c.mats[c.at(x, y, z)]!;
      const own = c.top(x, y, z);
      // The column's surface here: this cell's top, or the top of the cell over it when this one is full.
      const surf = own >= 0 ? own : c.kind(x, y + 1, z) > 0 ? c.top(x, y + 1, z) : NO_TOP;
      const joined = surf >= 0 ? surface.near(nx, nz, surf, x, z) : NO_TOP;
      if (joined !== NO_TOP) {
        if (own < 0) continue;
        const oa = surface.corner(a[0], a[1], own, x, z);
        const ob = surface.corner(b[0], b[1], own, x, z);
        const la = Math.min(oa, surface.corner(a[0], a[1], joined, nx, nz));
        const lb = Math.min(ob, surface.corner(b[0], b[1], joined, nx, nz));
        if (la === oa && lb === ob) continue;
        const drop = Math.max(oa, ob) - Math.min(la, lb);
        // A quad's own heights start at the unit's floor: what of the strip lies under it is in its vertices' rise.
        const y0 = Math.max(0, Math.min(la, lb));
        const y1 = Math.max(0, oa, ob);
        if (dx !== 0) out.add(face, material, px * S, y0, z * S, px * S, y1, (z + 1) * S, LIQUID_JOIN);
        else out.add(face, material, x * S, y0, pz * S, (x + 1) * S, y1, pz * S, LIQUID_JOIN);
        const sa = c.shore(a[0], y, a[1]);
        const sb = c.shore(b[0], y, b[1]);
        fallFlow(fl.field, dx, dz, drop, material, low);
        fallFlow(fl.field, dx, dz, 0, material, high);
        verts.add(c.depth(x, y, z, la), sa, low, la - y0);
        verts.add(c.depth(x, y, z, lb), sb, low, lb - y0);
        verts.add(c.depth(x, y, z, ob), sb, high, ob - y1);
        verts.add(c.depth(x, y, z, oa), sa, high, oa - y1);
        continue;
      }
      const nb = c.kind(nx, y, nz);
      let lo = -1;
      if (nb > 0 && nb < h) lo = nb;
      else if (nb === OPEN && c.groundRow(nx, y, nz) < c.groundRow(x, y, z)) lo = 0;
      if (lo < 0) continue;
      const y0 = y * S + lo;
      const y1 = y * S + h;
      if (dx !== 0) out.add(face, material, px * S, y0, z * S, px * S, y1, (z + 1) * S);
      else out.add(face, material, x * S, y0, pz * S, (x + 1) * S, y1, pz * S);
      // The top edge follows this top's corners; the foot the lower top's it stands on (a fall's lip over open space stays).
      const ra = own >= 0 ? surface.corner(a[0], a[1], own, x, z) - y1 : 0;
      const rb = own >= 0 ? surface.corner(b[0], b[1], own, x, z) - y1 : 0;
      const footTop = lo > 0 && c.top(nx, y, nz) === y0;
      const fa = footTop ? surface.corner(a[0], a[1], y0, nx, nz) - y0 : 0;
      const fb = footTop ? surface.corner(b[0], b[1], y0, nx, nz) - y0 : 0;
      const sa = c.shore(a[0], y, a[1]);
      const sb = c.shore(b[0], y, b[1]);
      const d0 = c.depth(x, y, z, y0);
      const d1 = c.depth(x, y, z, y1);
      fallFlow(fl.field, dx, dz, y1 - y0, material, low);
      fallFlow(fl.field, dx, dz, 0, material, high);
      verts.add(risenDepth(d0, fa), sa, low, fa);
      verts.add(risenDepth(d0, fb), sb, low, fb);
      verts.add(risenDepth(d1, rb), sb, high, rb);
      verts.add(risenDepth(d1, ra), sa, high, ra);
    }
  }
}

/** Each column's touching liquid cells of one material as runs, their value the top cell's fill. */
function runsOf(c: LiquidCells, e: number): MediumRunWriter {
  const runs = new MediumRunWriter();
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    let y0 = -1;
    let material = 0;
    let fill = 0;
    for (let y = 0; y <= e; y++) {
      const h = y < e ? c.kind(x, y, z) : 0;
      const m = h > 0 ? c.mats[c.at(x, y, z)]! : 0;
      if (y0 >= 0 && m !== material) {
        runs.add(x, z, y0, y, material, fill);
        y0 = -1;
      }
      if (h > 0) {
        if (y0 < 0) {
          y0 = y;
          material = m;
        }
        fill = h;
      }
    }
  }
  return runs;
}

/**
 * The liquid part of a neighbourhood's own cells (its pad at least
 * {@link LIQUID_REACH_CELLS} deep where they hold liquid), or null when
 * they hold none.
 */
export function liquidOfNeighbourhood(n: Neighbourhood, flow: UnitFlow | null = null): LiquidPart | null {
  if (!reachesLiquid(n)) return null;
  if (n.pad < LIQUID_REACH_CELLS) throw new RangeError(`liquid part: a pad of ${n.pad} does not reach the ${LIQUID_REACH_CELLS} cells round it`);
  const e = n.edge;
  const c = new LiquidCells(n);
  const out = new MediumQuadWriter();
  const verts = new VertexWriter();
  const origin = flow?.origin ?? ([0, 0, 0] as const);
  const fl: FlowOf = { cells: c.flowCells(origin), field: flow?.field ?? null, origin };
  const surface = new LiquidSurface(c, e);
  flats(c, e, surface, out, verts, fl);
  bankTops(c, e, surface, out, verts, fl);
  flats(c, e, null, out, verts, fl);
  sides(c, e, surface, out, verts, fl);
  const runs = runsOf(c, e);
  if (out.count === 0 && runs.count === 0) return null;
  return { count: out.count, quads: out.quads(), vertices: verts.vertices(), runCount: runs.count, runs: runs.runs() };
}

/** Bytes a liquid part holds. */
export function liquidBytes(l: LiquidPart | null | undefined): number {
  return l == null ? 0 : l.quads.byteLength + l.vertices.byteLength + l.runs.byteLength;
}

/** A liquid part's buffers (a transfer list's). */
export function liquidBuffers(l: LiquidPart | null | undefined): Uint8Array[] {
  return l == null ? [] : [l.quads, l.vertices, l.runs];
}

/** A liquid part with each buffer passed through `own` (a copy, or the same). */
export function ownLiquid(l: LiquidPart, own: (a: Uint8Array) => Uint8Array): LiquidPart {
  return { count: l.count, quads: own(l.quads), vertices: own(l.vertices), runCount: l.runCount, runs: own(l.runs) };
}

/** One vertex's data (`v` of quad `k`, 0 … 3). */
export function liquidVertex(l: LiquidPart, k: number, v: number): LiquidVertex {
  const at = (k * 4 + v) * LIQUID_VERTEX_BYTES;
  const b = l.vertices;
  const i8 = (x: number): number => (x << 24) >> 24;
  return { depth: b[at]! | (b[at + 1]! << 8), shore: b[at + 2]!, flow: [i8(b[at + 3]!), i8(b[at + 4]!), i8(b[at + 5]!)], rise: i8(b[at + 6]!) };
}

/**
 * One quad's fields, whether it is a top carried under a bank or a strip closing a seam between joined tops, and its
 * four vertices' data (tests, the renderer's unpack).
 */
export function liquidQuad(l: LiquidPart, k: number): { face: number; material: number; bank: boolean; join: boolean; min: [number, number, number]; max: [number, number, number]; vertices: LiquidVertex[] } {
  const { face, material, extra, min, max } = mediumQuad(l, k);
  return { face, material, bank: extra === LIQUID_BANK, join: extra === LIQUID_JOIN, min, max, vertices: [0, 1, 2, 3].map((v) => liquidVertex(l, k, v)) };
}

/** The liquid the eye stands in: its column's run (rows from the part's corner), its material and its surface (rows, the top cell's fill). */
export interface LiquidEye {
  readonly y0: number;
  readonly y1: number;
  readonly material: number;
  readonly surface: number;
}

/**
 * The liquid holding point (x, y, z) of a part (cells from its corner, y a
 * fraction of rows), or null: the point is not under a liquid's surface.
 * The point's column run is found by its cell; it is in the liquid below
 * the run's top cell's fill.
 */
export function liquidEyeAt(l: LiquidPart | null | undefined, x: number, y: number, z: number): LiquidEye | null {
  if (l == null) return null;
  const r = mediumRunAt(l.runs, l.runCount, Math.floor(x), Math.floor(y), Math.floor(z));
  if (r === null) return null;
  const surface = r.y1 - 1 + r.value / LIQUID_STEPS_PER_CELL;
  return y < surface ? { y0: r.y0, y1: r.y1, material: r.material, surface } : null;
}

/**
 * The liquid parts of a chunk's sections (by section id; null: none) as one
 * part of the chunk, positions moved from each section's corner to the
 * chunk's (`origin(id)`, cells); null when no section holds liquid.
 */
export function joinLiquid(parts: ReadonlyArray<LiquidPart | null | undefined>, origin: (id: number) => readonly [number, number, number]): LiquidPart | null {
  const { runCount, runs } = joinMediumRuns(parts, origin);
  const quads = joinMediumQuads(parts, origin, LIQUID_STEPS_PER_CELL);
  if (runCount === 0 && (quads?.count ?? 0) === 0) return null;
  let bytes = 0;
  for (const l of parts) if (l != null && l.count > 0) bytes += l.vertices.byteLength;
  const vertices = new Uint8Array(bytes);
  let at = 0;
  for (const l of parts) {
    if (l == null || l.count === 0) continue;
    vertices.set(l.vertices, at);
    at += l.vertices.byteLength;
  }
  return { count: quads?.count ?? 0, quads: quads?.quads ?? new Uint8Array(0), vertices, runCount, runs };
}
