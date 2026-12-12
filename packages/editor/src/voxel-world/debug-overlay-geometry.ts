/**
 * The voxel debug overlays' geometry, made where the world streams (the voxel world page's thread, the Scene view's
 * worker) and drawn where its scene is (debug-overlay-mesh.ts): plain arrays, no three.js, so one module makes the
 * same faces for every view that shows them.
 *
 * - **Regions** (open-region-stitch.ts `tintFaces`): the surfaces round each enclosed region in a hue of its own,
 *   those round a region that is not complete and not under sky in grey, the faces of each portal (door and window
 *   openings) in cyan; outdoors is not tinted. Drawn slightly inside the open cells.
 * - **Walk graph** (walk-graph.ts): each standing cell as a small square on its floor in its piece's hue (a cell too
 *   low for the default walker in grey), each exit between two pieces as a tick across the chunk face.
 * - **Roles**: each face of a cell whose role is drawn as a body near (the role traits table's `nearBody`) against a
 *   cell whose role is not, tinted by its cell's role ({@link roleTints}, one colour a row of the table). An unlit
 *   debug tint: nothing of a game draws it.
 * - **Barriers**: the same faces round the cells a game never draws but its walkers and bodies meet (a row drawn
 *   neither near nor far that blocks walkers: the barrier), in one tint ({@link BARRIER_TINT}). The world editor shows
 *   it while it is open, so a designer sees the bounds they mark.
 *
 * Positions are metres less `origin` (cells; a page's floating origin, or none), three floats a vertex, six vertices a
 * square; colours three floats a vertex.
 */
import { createDenseChunk, localIndex, NO_WALK_PIECE, ROLE_TRAITS, VOXEL_SIZE_M, type ChunkGrid, type DenseChunk, type OpenRegionStitch, type RoleTraits, type WalkGraph } from '@thirdlight/voxel';

/** Cells as x y z. */
export interface OverlayCells {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Faces (or squares) to draw: positions and colours, three floats a vertex; `lines` two vertices a tick (no colour). */
export interface OverlayGeometry {
  readonly positions: Float32Array;
  readonly colours: Float32Array;
  readonly lines?: Float32Array;
}

/** The chunks round a centre an overlay covers: `across` each way horizontally, `up` each way vertically. */
export interface OverlayReach {
  readonly across: number;
  readonly up: number;
}

/** The reach the voxel world page has always drawn (3 chunks each way, half that up and down). */
export const PAGE_OVERLAY_REACH: OverlayReach = Object.freeze({ across: 3, up: 1 });

/** The least ms between two builds of an overlay (they read every chunk of their reach). */
export const OVERLAY_REBUILD_MS = 500;

/** How far inside the open cell a tinted face is drawn (metres), so it sits in front of the surface it tints. */
const OVERLAY_INSET_M = 0.02;
/** How far over a cell's floor its square and the exits' ticks are drawn (metres), so they sit on the surface. */
const FLOOR_LIFT_M = 0.04;
export const PATH_LIFT_M = 0.12;

/** Unit quads per face direction (−x, +x, −y, +y, −z, +z): four corners in the cell's [0, 1]³. */
const FACE_QUADS: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>> = [
  [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]],
  [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]],
  [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]],
  [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
  [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
  [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]],
];
const FACE_DIRS: ReadonlyArray<readonly [number, number, number]> = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];

/** An HSL colour (each 0 … 1) as RGB into `out`. */
export function hslColour(h: number, s: number, l: number, out: number[] = [0, 0, 0]): number[] {
  const k = (n: number): number => (n + h * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  for (let i = 0; i < 3; i++) {
    const n = [0, 8, 4][i]!;
    out[i] = l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  }
  return out;
}

/** An enclosed region's colour: warm hues apart by id (a golden-ratio step), so neighbouring rooms differ. */
function regionColour(id: number, out: number[]): number[] {
  return hslColour((0.02 + ((id * 0.618034) % 1) * 0.3) % 1, 0.85, 0.5, out);
}

/** A walk piece's colour: hues apart by chunk and piece (a golden-ratio step), so neighbouring pieces differ. */
function pieceColour(key: number, piece: number, out: number[]): number[] {
  return hslColour(((key * 0.381966 + piece * 0.618034) % 1 + 1) % 1, 0.8, 0.55, out);
}

/**
 * The Roles view's tint of each row of a role traits table, by its index (the role's value): a colour for each row
 * drawn as a body near, hues apart by row (a golden-ratio step); null for a row that is not (air, media, openings, a
 * stamped object's cells, a value no role is assigned to), whose cells are never tinted.
 */
export function roleTints(table: readonly RoleTraits[] = ROLE_TRAITS): readonly (readonly [number, number, number] | null)[] {
  return table.map((t, i) => (t.name !== null && t.nearBody ? (hslColour((i * 0.618034) % 1, 0.75, 0.55) as [number, number, number]) : null));
}

/** The Barriers view's tint: a magenta no surface of the world is likely to carry. */
export const BARRIER_TINT: readonly [number, number, number] = Object.freeze([0.95, 0.2, 0.85]) as readonly [number, number, number];

/**
 * The Barriers view's tint of each row of a role traits table: {@link BARRIER_TINT} for a row drawn nowhere (not near,
 * not far) whose cells block walkers, null for every other row.
 */
export function barrierTints(table: readonly RoleTraits[] = ROLE_TRAITS): readonly (readonly [number, number, number] | null)[] {
  return table.map((t) => (t.name !== null && !t.nearBody && !t.farBody && t.blocksWalkers !== false ? BARRIER_TINT : null));
}

/** The roles the Roles view tints, by name, with their colours (the view's legend). */
export function roleTintLegend(table: readonly RoleTraits[] = ROLE_TRAITS): readonly { readonly name: string; readonly colour: readonly [number, number, number] }[] {
  const tints = roleTints(table);
  return table.flatMap((t, i) => (tints[i] !== null && t.name !== null ? [{ name: t.name, colour: tints[i]! }] : []));
}

/** Pushes a cell face's square (`face` the neighbour's direction) moved `inset` metres back into the cell. */
function pushFace(pos: number[], col: number[], x: number, y: number, z: number, face: number, inset: number, o: OverlayCells, c: readonly number[], place?: (p: number[]) => void): void {
  const d = FACE_DIRS[face]!;
  const quad = FACE_QUADS[face]!;
  for (const k of [0, 1, 2, 0, 2, 3]) {
    const q = quad[k]!;
    const p = [(x - o.x + q[0]) * VOXEL_SIZE_M - d[0] * inset, (y - o.y + q[1]) * VOXEL_SIZE_M - d[1] * inset, (z - o.z + q[2]) * VOXEL_SIZE_M - d[2] * inset];
    place?.(p);
    pos.push(p[0]!, p[1]!, p[2]!);
    col.push(c[0]!, c[1]!, c[2]!);
  }
}

/** The chunk box round `centre` (cells) that `reach` covers. */
function reachBox(grid: ChunkGrid, centre: OverlayCells, reach: OverlayReach): { min: [number, number, number]; max: [number, number, number] } {
  const c = [centre.x >> grid.shift, centre.y >> grid.shift, centre.z >> grid.shift] as const;
  return { min: [c[0] - reach.across, c[1] - reach.up, c[2] - reach.across], max: [c[0] + reach.across, c[1] + reach.up, c[2] + reach.across] };
}

/** The Regions overlay over the chunks `reach` covers round `centre`, and what it holds. */
export function regionOverlayGeometry(stitch: OpenRegionStitch, grid: ChunkGrid, centre: OverlayCells, reach: OverlayReach, origin: OverlayCells): OverlayGeometry & { readonly counts: { enclosed: number; unknown: number; portal: number; regions: number } } {
  const box = reachBox(grid, centre, reach);
  const pos: number[] = [];
  const col: number[] = [];
  const ids = new Set<number>();
  const counts = { enclosed: 0, unknown: 0, portal: 0, regions: 0 };
  const colour = [0, 0, 0];
  stitch.tintFaces(box.min, box.max, (x, y, z, face, id, kind) => {
    counts[kind]++;
    ids.add(id);
    if (kind === 'portal') colour.splice(0, 3, 0.1, 0.95, 1);
    else if (kind === 'unknown') colour.splice(0, 3, 0.55, 0.55, 0.55);
    else regionColour(id, colour);
    pushFace(pos, col, x, y, z, face, OVERLAY_INSET_M, origin, colour);
  });
  counts.regions = ids.size;
  return { positions: new Float32Array(pos), colours: new Float32Array(col), counts };
}

/** The Walk graph overlay over the chunks `reach` covers round `centre`, and what it holds. */
export function walkOverlayGeometry(graph: WalkGraph, grid: ChunkGrid, centre: OverlayCells, reach: OverlayReach, origin: OverlayCells): OverlayGeometry & { readonly lines: Float32Array; readonly counts: { pieces: number; chunks: number } } {
  const box = reachBox(grid, centre, reach);
  const pos: number[] = [];
  const col: number[] = [];
  const lines: number[] = [];
  const o = origin;
  const s = VOXEL_SIZE_M;
  const e = grid.edge;
  const inset = 0.1;
  const colour = [0, 0, 0];
  let pieces = 0;
  let chunks = 0;
  for (let cx = box.min[0]; cx <= box.max[0]; cx++) for (let cz = box.min[2]; cz <= box.max[2]; cz++) for (let cy = box.min[1]; cy <= box.max[1]; cy++) {
    const part = graph.chunkAt(cx, cy, cz);
    if (part === null || part.ys.length === 0) continue;
    chunks++;
    pieces += part.pieces.length;
    for (let i = 0; i < part.ys.length; i++) {
      const lx = (part.col[i]! / e) | 0;
      const lz = part.col[i]! % e;
      const x0 = (cx * e + lx - o.x) * s;
      const z0 = (cz * e + lz - o.z) * s;
      const y = (cy * e + part.ys[i]! - o.y) * s + FLOOR_LIFT_M;
      const p = part.piece[i]!;
      if (p === NO_WALK_PIECE) colour.splice(0, 3, 0.45, 0.45, 0.45);
      else pieceColour(part.key, p, colour);
      const a = [x0 + inset, z0 + inset];
      const b = [x0 + s - inset, z0 + s - inset];
      for (const [qx, qz] of [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], a[1]], [b[0], b[1]], [a[0], b[1]]] as const) {
        pos.push(qx!, y, qz!);
        col.push(colour[0]!, colour[1]!, colour[2]!);
      }
    }
    for (let p = 0; p < part.pieces.length; p++) {
      for (const x of graph.exitsOf(part, p)) {
        for (const [ch, cell] of [[x.from, x.a], [x.to, x.b]] as const) {
          const k = ch.col[cell]!;
          lines.push((ch.cx * e + ((k / e) | 0) + 0.5 - o.x) * s, (ch.cy * e + ch.ys[cell]! - o.y) * s + PATH_LIFT_M, (ch.cz * e + (k % e) + 0.5 - o.z) * s);
        }
      }
    }
  }
  return { positions: new Float32Array(pos), colours: new Float32Array(col), lines: new Float32Array(lines), counts: { pieces, chunks } };
}

/** A grid's cells as the Roles view reads them: resident chunks exported whole (false: not resident, read as unknown). */
export interface RoleCellSource {
  readonly grid: ChunkGrid;
  chunk(cx: number, cy: number, cz: number, out: DenseChunk): boolean;
}

/**
 * The Roles overlay over chunks `min`–`max` (inclusive) of a grid: each face of a cell whose role has a tint against
 * a cell whose role has none, in its cell's tint, drawn slightly outside the body (in front of its surface). A face
 * whose neighbour lies in a chunk not read is left out. `place` moves each vertex (a structure grid's frame into the
 * world; absent: the grid is the world's). Counts the faces by role name. The tints are `table`'s ({@link roleTints}).
 */
export function roleOverlayGeometry(src: RoleCellSource, min: readonly [number, number, number], max: readonly [number, number, number], origin: OverlayCells, table: readonly RoleTraits[] = ROLE_TRAITS, place?: (p: number[]) => void): OverlayGeometry & { readonly counts: Readonly<Record<string, number>> } {
  return tintedOverlayGeometry(src, min, max, origin, table, roleTints(table), place);
}

/**
 * The Barriers overlay over chunks `min`–`max` of a grid: as {@link roleOverlayGeometry}, the faces of the cells
 * {@link barrierTints} tints against every other cell, counted by role name.
 */
export function barrierOverlayGeometry(src: RoleCellSource, min: readonly [number, number, number], max: readonly [number, number, number], origin: OverlayCells, table: readonly RoleTraits[] = ROLE_TRAITS, place?: (p: number[]) => void): OverlayGeometry & { readonly counts: Readonly<Record<string, number>> } {
  return tintedOverlayGeometry(src, min, max, origin, table, barrierTints(table), place);
}

/** Each face of a cell whose role has a tint against a cell whose role has none, in its cell's tint (both views' builder). */
function tintedOverlayGeometry(src: RoleCellSource, min: readonly [number, number, number], max: readonly [number, number, number], origin: OverlayCells, table: readonly RoleTraits[], tints: readonly (readonly [number, number, number] | null)[], place?: (p: number[]) => void): OverlayGeometry & { readonly counts: Readonly<Record<string, number>> } {
  const g = src.grid;
  const E = g.edge;
  const nx = max[0] - min[0] + 1;
  const ny = max[1] - min[1] + 1;
  const nz = max[2] - min[2] + 1;
  // Each chunk's roles read once (null: not resident), so a face across a chunk edge reads its neighbour's.
  const roles: (Uint8Array | null)[] = new Array<Uint8Array | null>(nx * ny * nz).fill(null);
  const dense = createDenseChunk(g);
  for (let cx = 0; cx < nx; cx++) for (let cy = 0; cy < ny; cy++) for (let cz = 0; cz < nz; cz++) {
    if (!src.chunk(min[0] + cx, min[1] + cy, min[2] + cz, dense)) continue;
    const r = new Uint8Array(E * E * E);
    for (let i = 0; i < r.length; i++) r[i] = dense.role[i]!;
    roles[(cx * ny + cy) * nz + cz] = r;
  }
  const roleAt = (x: number, y: number, z: number): number => {
    const cx = (x >> g.shift) - min[0];
    const cy = (y >> g.shift) - min[1];
    const cz = (z >> g.shift) - min[2];
    if (cx < 0 || cy < 0 || cz < 0 || cx >= nx || cy >= ny || cz >= nz) return -1;
    const r = roles[(cx * ny + cy) * nz + cz];
    return r === null || r === undefined ? -1 : r[localIndex(g, x & (E - 1), y & (E - 1), z & (E - 1))]!;
  };
  const pos: number[] = [];
  const col: number[] = [];
  const counts: Record<string, number> = {};
  for (let cx = 0; cx < nx; cx++) for (let cy = 0; cy < ny; cy++) for (let cz = 0; cz < nz; cz++) {
    const r = roles[(cx * ny + cy) * nz + cz];
    if (r === null || r === undefined) continue;
    const ox = (min[0] + cx) * E;
    const oy = (min[1] + cy) * E;
    const oz = (min[2] + cz) * E;
    for (let x = 0; x < E; x++) for (let y = 0; y < E; y++) for (let z = 0; z < E; z++) {
      const role = r[localIndex(g, x, y, z)]!;
      const tint = tints[role] ?? null;
      if (tint === null) continue;
      for (let f = 0; f < 6; f++) {
        const d = FACE_DIRS[f]!;
        const other = roleAt(ox + x + d[0], oy + y + d[1], oz + z + d[2]);
        if (other < 0 || (tints[other] ?? null) !== null) continue;
        pushFace(pos, col, ox + x, oy + y, oz + z, f, -OVERLAY_INSET_M, origin, tint, place);
        const name = table[role]?.name ?? String(role);
        counts[name] = (counts[name] ?? 0) + 1;
      }
    }
  }
  return { positions: new Float32Array(pos), colours: new Float32Array(col), counts };
}
