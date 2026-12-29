/**
 * A city's buildings from its maps: which building stands on each 0.5 m
 * column (its number, 0 none) and how high its roof lies over its ground
 * floor, with a style a building, made into the cells of walls, storeys,
 * windows, flat roofs, and in an open building its floors, stairs and main
 * door. One building at a time ({@link planCityBuilding}), read a column at a
 * time ({@link cityBuildingColumn}), so the caller keeps no building whole.
 *
 * What stands where (rows over the building's floor row, the first row over
 * its level ground):
 * - **foundation**: under the floor row down to below the lowest ground beside
 *   the building, so no gap shows where a street falls away; its top is the
 *   ground floor's slab;
 * - **outside wall**: a column one of whose eight neighbours is another
 *   building's, no building's, or lower than the row. A setback's upper wall
 *   and a courtyard's walls come from the roof heights alone. A closed
 *   building is solid behind it, an open one empty;
 * - **windows**: whole bays in the middle of every straight stretch of
 *   outside wall that looks onto open air (never onto a touching building),
 *   each storey's rows from the sill up; a ground floor window the main door
 *   would cut or touch is wall;
 * - **floors** (open): a slab in each upper storey's first row;
 * - **roof**: the top cell of every column;
 * - **stairs** (open): flights of one row a cell, two cells wide, back and
 *   forth in two lanes beside each other in the building's tallest part, one
 *   to each upper storey ({@link CityBuildingPlan.stairs} false: no part of it
 *   is wide enough);
 * - **door** (open): an opening of the structure mode's single door through
 *   the outside wall, where the maps put it or else in the side nearest a road.
 */
import { recordValue, SHAPE_FULL, VOXEL_ROLE } from '../record';
import { STAIR_WIDTH_CELLS } from './definition';
import { OPENING_SIZES } from './openings';

/** A style, in cells and voxel material ids. */
export interface CityStyle {
  readonly groundFloor: number;
  readonly storey: number;
  readonly bay: number;
  readonly window: { readonly width: number; readonly height: number; readonly sill: number };
  readonly wall: number;
  readonly glass: number;
  readonly roof: number;
}

export interface CityBuilding {
  readonly id: number;
  readonly style: CityStyle;
  /** Floors one can walk on (else solid behind its walls). */
  readonly open: boolean;
  /** The column (of the maps) of the outside wall its main door stands in; null: the side nearest a road. */
  readonly door: readonly [number, number] | null;
}

/** The maps as the buildings read them, a value a 0.5 m column (row by row, x fastest). */
export interface CityMaps {
  readonly width: number;
  readonly height: number;
  /** The building on a column (0: none). */
  readonly ids: Uint16Array;
  /** A building column's roof over its floor row, in rows (0: no building). */
  readonly roofs: Uint16Array;
  /** Each building's floor row, by number. */
  readonly floors: Int32Array;
  /** The row its foundation starts at, by number. */
  readonly foundations: Int32Array;
  /** Whether a column without a building is road (a door left out faces the nearest). */
  road(k: number): boolean;
}

/** Columns of the maps, inclusive. */
export interface CityBuildingBox {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

/** Rows y0 … y1 (inclusive) over which the same columns hold windows (1), indexed as the box. */
interface GlassBand {
  readonly y0: number;
  readonly y1: number;
  readonly columns: Uint8Array;
}

export interface CityBuildingPlan {
  readonly building: CityBuilding;
  readonly box: CityBuildingBox;
  readonly floor: number;
  readonly foundation: number;
  /** The rows over its floor row at its highest. */
  readonly rows: number;
  /** Whether it has a stair to every storey of its tallest part (closed, or a single storey: none is needed, true). */
  readonly stairs: boolean;
  /** An open building's main door: its two columns (none: closed, or no wall to put it in). */
  readonly door: readonly number[];
  /** Per box column: the row its outside wall starts at (the box's columns of other buildings hold nothing). */
  readonly wallFrom: Int32Array;
  readonly glass: readonly GlassBand[];
  /** Box columns whose ground floor windows are left out for the door. */
  readonly blind: ReadonlySet<number>;
  /** Stair cells and the slab cells left open over them, by box column: rows over the floor row. */
  readonly steps: ReadonlyMap<number, readonly number[]>;
  readonly holes: ReadonlyMap<number, readonly number[]>;
}

/** The single door of the structure mode's list: the size a main door has. */
const DOOR = OPENING_SIZES.find((o) => o.kind === 'door')!;
/** How far a wall looks for the nearest road, in columns (64 m: across a wide forecourt). */
const ROAD_LOOK_CELLS = 128;
/** Columns kept free at each end of a stair well: where a flight is stepped onto and off. */
const LANDING_CELLS = 2;
/** How near the inside of the door a stair well may stand, in columns. */
const DOOR_CLEAR_CELLS = 3;
/** Under every row: outside wall from the ground up. */
const FROM_BELOW = -0x40000000;

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** The first row over a map column's roof (a column with no building: under every row). */
function topOf(m: CityMaps, x: number, z: number): number {
  if (x < 0 || z < 0 || x >= m.width || z >= m.height) return FROM_BELOW;
  const k = z * m.width + x;
  const id = m.ids[k]!;
  return id === 0 ? FROM_BELOW : m.floors[id]! + m.roofs[k]!;
}

const idAt = (m: CityMaps, x: number, z: number): number => (x < 0 || z < 0 || x >= m.width || z >= m.height ? 0 : m.ids[z * m.width + x]!);

/** Whether a storey row (over the floor row) lies in a window's rows. */
function windowRow(s: CityStyle, up: number): boolean {
  const r = up < s.groundFloor ? up : (up - s.groundFloor) % s.storey;
  return r >= s.window.sill && r < s.window.sill + s.window.height;
}

/** Whether a row (over the floor row) is an upper storey's slab. */
const slabRow = (s: CityStyle, up: number): boolean => up >= s.groundFloor && (up - s.groundFloor) % s.storey === 0;

/** The columns holding windows at row `y`: whole bays in the middle of every stretch of open outside wall. */
function glassAt(m: CityMaps, b: CityBuilding, box: CityBuildingBox, y: number): Uint8Array | null {
  const w = box.x1 - box.x0 + 1;
  const d = box.z1 - box.z0 + 1;
  const out = new Uint8Array(w * d);
  const { bay, window } = b.style;
  const lead = (bay - window.width) >> 1;
  let any = false;
  for (const [ox, oz] of SIDES) {
    // The wall looking along (ox, oz) runs across it.
    const alongX = oz !== 0;
    const lines = alongX ? d : w;
    const long = alongX ? w : d;
    for (let l = 0; l < lines; l++) {
      let start = -1;
      for (let i = 0; i <= long; i++) {
        const x = box.x0 + (alongX ? i : l);
        const z = box.z0 + (alongX ? l : i);
        const open = i < long && idAt(m, x, z) === b.id && topOf(m, x, z) - 1 > y && topOf(m, x + ox, z + oz) <= y;
        if (open) {
          if (start < 0) start = i;
          continue;
        }
        if (start < 0) continue;
        const bays = Math.floor((i - start) / bay);
        const first = start + ((i - start - bays * bay) >> 1);
        for (let k = 0; k < bays; k++) {
          for (let c = 0; c < window.width; c++) {
            const at = first + k * bay + lead + c;
            out[alongX ? l * w + at : at * w + l] = 1;
            any = true;
          }
        }
        start = -1;
      }
    }
  }
  return any ? out : null;
}

/** The bands of rows a building's windows stay the same over: they change where a roof of it or beside it ends. */
function glassBands(m: CityMaps, b: CityBuilding, box: CityBuildingBox, floor: number, top: number): GlassBand[] {
  const cuts = new Set<number>([floor]);
  for (let z = box.z0; z <= box.z1; z++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (idAt(m, x, z) !== b.id) continue;
      const t = topOf(m, x, z);
      cuts.add(t - 1);
      for (const [ox, oz] of SIDES) {
        const n = topOf(m, x + ox, z + oz);
        if (n !== t && n > floor) cuts.add(n);
      }
    }
  }
  const rows = [...cuts].filter((y) => y >= floor && y < top - 1).sort((p, q) => p - q);
  const out: GlassBand[] = [];
  rows.forEach((y0, i) => {
    const columns = glassAt(m, b, box, y0);
    if (columns !== null) out.push({ y0, y1: (rows[i + 1] ?? top - 1) - 1, columns });
  });
  return out;
}

/** A place for a door: two columns of the wall side by side, the way they look, how far a road is, how long their wall. */
interface DoorPlace {
  readonly columns: readonly [number, number];
  /** The columns just inside it, on the maps. */
  readonly inside: readonly [readonly [number, number], readonly [number, number]];
  readonly road: number;
  readonly wall: number;
}

/**
 * Where the main door stands: at the maps' column (the nearest place of the wall it lies in), else in the middle of the
 * side with a road nearest in front of it (the longest of equally near ones). Null: no stretch of wall takes a door.
 */
function doorPlace(m: CityMaps, b: CityBuilding, box: CityBuildingBox): DoorPlace | null {
  const w = box.x1 - box.x0 + 1;
  let best: DoorPlace | null = null;
  let bestOff = Infinity;
  for (const [ox, oz] of SIDES) {
    const alongX = oz !== 0;
    const lines = alongX ? box.z1 - box.z0 + 1 : w;
    const long = alongX ? w : box.z1 - box.z0 + 1;
    const place = (l: number, i: number): [number, number] => (alongX ? [box.x0 + i, box.z0 + l] : [box.x0 + l, box.z0 + i]);
    const takes = (l: number, i: number): boolean => {
      if (i < 0 || i >= long) return false;
      const [x, z] = place(l, i);
      // Open ground in front, and a room (not a wall) behind.
      return idAt(m, x, z) === b.id && idAt(m, x + ox, z + oz) === 0 && x + ox >= 0 && z + oz >= 0 && x + ox < m.width && z + oz < m.height && inside(m, b.id, x - ox, z - oz);
    };
    for (let l = 0; l < lines; l++) {
      for (let i = 0; i < long; i++) {
        if (!takes(l, i)) continue;
        const start = i;
        while (takes(l, i + 1)) i++;
        if (i - start + 1 < DOOR.width) continue;
        let at = start + ((i - start + 1 - DOOR.width) >> 1);
        let off = 0;
        if (b.door !== null) {
          // The wall the maps' column lies in, or the nearest to it.
          const across = alongX ? Math.abs(b.door[1] - (box.z0 + l)) : Math.abs(b.door[0] - (box.x0 + l));
          const wanted = alongX ? b.door[0] - box.x0 : b.door[1] - box.z0;
          at = Math.min(Math.max(wanted, start), i - DOOR.width + 1);
          off = across + Math.abs(at - wanted);
        }
        const [x, z] = place(l, at);
        const [nx, nz] = place(l, at + 1);
        let road = ROAD_LOOK_CELLS;
        for (let s = 1; s < road; s++) {
          const [rx, rz] = [x + ox * s, z + oz * s];
          if (rx < 0 || rz < 0 || rx >= m.width || rz >= m.height || idAt(m, rx, rz) !== 0) break;
          if (m.road(rz * m.width + rx)) road = s;
        }
        const wall = i - start + 1;
        const nearer = off !== bestOff ? off < bestOff : best === null || road < best.road || (road === best.road && wall > best.wall);
        if (!nearer) continue;
        bestOff = off;
        best = { columns: [(z - box.z0) * w + x - box.x0, (nz - box.z0) * w + nx - box.x0], inside: [[x - ox, z - oz], [nx - ox, nz - oz]], road, wall };
      }
    }
  }
  return best;
}

/** Whether a column stands inside a building: none of its neighbours is anything but the building. */
function inside(m: CityMaps, id: number, x: number, z: number): boolean {
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (idAt(m, x + dx, z + dz) !== id) return false;
  return true;
}

/**
 * The stair well: two lanes of flights in a free rectangle of the building's tallest part (nothing of it an outside
 * wall at any row), the first found from the maps' first row that keeps clear of the door. Flights climb the lanes in
 * turn, there and back. Null: the building has no such rectangle.
 */
function stairWell(m: CityMaps, b: CityBuilding, box: CityBuildingBox, floor: number, top: number, door: DoorPlace | null): { steps: Map<number, number[]>; holes: Map<number, number[]> } | null {
  const w = box.x1 - box.x0 + 1;
  const d = box.z1 - box.z0 + 1;
  const s = b.style;
  // A flight stands on a slab: the ground floor's is under the floor row, so its flight has one step more than rows between slabs.
  const flights: { from: number; steps: number }[] = [{ from: 0, steps: s.groundFloor }];
  for (let slab = s.groundFloor; slab + s.storey < top - floor; slab += s.storey) flights.push({ from: slab + 1, steps: s.storey - 1 });
  const long = Math.max(...flights.map((f) => f.steps)) + 2 * LANDING_CELLS;
  const wide = 2 * STAIR_WIDTH_CELLS;
  // Free columns summed, so a rectangle is asked in four reads.
  const sum = new Int32Array((w + 1) * (d + 1));
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      const [mx, mz] = [box.x0 + x, box.z0 + z];
      let free = inside(m, b.id, mx, mz);
      for (let dx = -1; dx <= 1 && free; dx++) for (let dz = -1; dz <= 1; dz++) free &&= topOf(m, mx + dx, mz + dz) === top;
      if (free && door !== null) free = !door.inside.some(([px, pz]) => Math.abs(px - mx) < DOOR_CLEAR_CELLS && Math.abs(pz - mz) < DOOR_CLEAR_CELLS);
      sum[(z + 1) * (w + 1) + x + 1] = (free ? 1 : 0) + sum[z * (w + 1) + x + 1]! + sum[(z + 1) * (w + 1) + x]! - sum[z * (w + 1) + x]!;
    }
  }
  const whole = (x: number, z: number, sx: number, sz: number): boolean => x + sx <= w && z + sz <= d && sum[(z + sz) * (w + 1) + x + sx]! - sum[z * (w + 1) + x + sx]! - sum[(z + sz) * (w + 1) + x]! + sum[z * (w + 1) + x]! === sx * sz;
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      const alongX = whole(x, z, long, wide);
      if (!alongX && !whole(x, z, wide, long)) continue;
      const steps = new Map<number, number[]>();
      const holes = new Map<number, number[]>();
      const add = (to: Map<number, number[]>, k: number, row: number): void => void to.set(k, [...(to.get(k) ?? []), row]);
      flights.forEach((f, n) => {
        for (let i = 0; i < f.steps; i++) {
          // Every other flight comes back along the other lane.
          const along = n % 2 === 0 ? LANDING_CELLS + i : long - 1 - LANDING_CELLS - i;
          for (let a = 0; a < STAIR_WIDTH_CELLS; a++) {
            const across = (n % 2) * STAIR_WIDTH_CELLS + a;
            const k = alongX ? (z + across) * w + x + along : (z + along) * w + x + across;
            add(steps, k, f.from + i);
            add(holes, k, f.from + f.steps);
          }
        }
      });
      return { steps, holes };
    }
  }
  return null;
}

/** The columns of the ground floor windows a door cuts or touches (`columns` two of the wall side by side, `glass` that floor's, at most `width` columns to each side: a wall all of glass keeps the rest). */
function blindAt(columns: readonly number[], glass: Uint8Array | undefined, width: number): Set<number> {
  const out = new Set<number>();
  if (glass === undefined || columns.length !== 2) return out;
  const step = columns[1]! - columns[0]!;
  for (const k of columns) if (glass[k] === 1) out.add(k);
  for (let k = columns[0]! - step, n = 0; n < width && glass[k] === 1; k -= step, n++) out.add(k);
  for (let k = columns[1]! + step, n = 0; n < width && glass[k] === 1; k += step, n++) out.add(k);
  return out;
}

/** A building laid out from the maps, `box` its columns' box. */
export function planCityBuilding(m: CityMaps, b: CityBuilding, box: CityBuildingBox): CityBuildingPlan {
  const w = box.x1 - box.x0 + 1;
  const floor = m.floors[b.id]!;
  const wallFrom = new Int32Array(w * (box.z1 - box.z0 + 1)).fill(FROM_BELOW);
  let top = floor;
  for (let z = box.z0; z <= box.z1; z++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (idAt(m, x, z) !== b.id) continue;
      top = Math.max(top, topOf(m, x, z));
      let from = 0x40000000;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) from = Math.min(from, idAt(m, x + dx, z + dz) === b.id ? topOf(m, x + dx, z + dz) : FROM_BELOW);
      wallFrom[(z - box.z0) * w + x - box.x0] = from;
    }
  }
  const door = b.open ? doorPlace(m, b, box) : null;
  const storeys = top - floor > b.style.groundFloor;
  const well = b.open && storeys ? stairWell(m, b, box, floor, top, door) : null;
  const glass = glassBands(m, b, box, floor, top);
  return {
    building: b,
    box,
    floor,
    foundation: m.foundations[b.id]!,
    rows: top - floor,
    stairs: !b.open || !storeys || well !== null,
    door: door?.columns ?? [],
    wallFrom,
    glass,
    blind: blindAt(door?.columns ?? [], glass.find((g) => g.y0 === floor)?.columns, b.style.window.width),
    steps: well?.steps ?? new Map(),
    holes: well?.holes ?? new Map(),
  };
}

const cell = (material: number, role: number): number => recordValue(material, role, SHAPE_FULL, 0);

/**
 * A building's cells in the column (x, z) of the maps (one of its own), rows `y0` … `y0 + n − 1`, written into `out`
 * from index `at` up (0 where it has none: the rows over its roof, an open building's rooms). Returns the cells it holds.
 */
export function cityBuildingColumn(m: CityMaps, p: CityBuildingPlan, x: number, z: number, y0: number, n: number, out: Uint32Array, at: number): number {
  const s = p.building.style;
  const k = (z - p.box.z0) * (p.box.x1 - p.box.x0 + 1) + x - p.box.x0;
  const top = topOf(m, x, z);
  const from = p.wallFrom[k]!;
  const wall = cell(s.wall, VOXEL_ROLE.wall);
  const steps = p.steps.get(k);
  const holes = p.holes.get(k);
  const doorTop = p.door.includes(k) ? Math.min(DOOR.height, s.groundFloor - 1) : 0;
  let held = 0;
  for (let i = 0; i < n; i++) {
    const y = y0 + i;
    const up = y - p.floor;
    let v = 0;
    if (y < p.foundation || y >= top) v = 0;
    else if (up < 0) v = cell(s.wall, VOXEL_ROLE.foundation);
    else if (y === top - 1) v = cell(s.roof, VOXEL_ROLE.roof);
    else if (up < doorTop) v = cell(s.wall, VOXEL_ROLE.opening);
    else if (y >= from) v = windowRow(s, up) && !(up < s.groundFloor && p.blind.has(k)) && p.glass.some((g) => y >= g.y0 && y <= g.y1 && g.columns[k] === 1) ? cell(s.glass, VOXEL_ROLE.wall) : wall;
    else if (!p.building.open) v = wall;
    else if (steps?.includes(up) === true) v = cell(s.wall, VOXEL_ROLE.stair);
    else if (slabRow(s, up) && holes?.includes(up) !== true) v = cell(s.wall, VOXEL_ROLE.floor);
    out[at + i] = v;
    if (v !== 0) held++;
  }
  return held;
}
