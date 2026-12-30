/**
 * The stairs of a city's open building: where they stand, from its roof
 * heights alone.
 *
 * A stair well is two lanes side by side, each as wide as a structure's
 * stair, in the building's tallest part: flights of one row a column climb
 * them in turn, there and back, one from each floor to the next. A flight's
 * last step lies one row under the floor it leads to, and that floor is left
 * open over the whole flight, so a walker keeps the room over their head. Columns
 * stay free at both ends, where a flight is stepped onto and off.
 */
import { STAIR_WIDTH_CELLS } from './definition';

/** Columns kept free at each end of a stair well. */
const LANDING_CELLS = 2;
/** How near a door's wall columns a stair well may stand, in columns. */
const DOOR_CLEAR_CELLS = 4;

export interface CityStairsBuilding {
  /** The building's columns' box, inclusive. */
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  /** Rows of its ground floor and of each storey over it, the floor's own included. */
  readonly groundFloor: number;
  readonly storey: number;
  /** Its door's columns in the outside wall. */
  readonly door: readonly (readonly [number, number])[];
  /** The rows its roof lies over its ground floor at a column (0: none of the building). */
  roof(x: number, z: number): number;
}

/** A column of a stair well: rows over the ground floor. */
export interface CityStairColumn {
  readonly x: number;
  readonly z: number;
  /** Rows holding a step. */
  readonly steps: readonly number[];
  /** Rows of floors left open over a flight. */
  readonly open: readonly number[];
}

/** The flights from floor to floor: the row each starts at and its steps. The ground floor lies under row 0, every other floor fills a row. */
function flightsOf(rows: number, groundFloor: number, storey: number): { readonly from: number; readonly steps: number }[] {
  const out: { from: number; steps: number }[] = [];
  if (groundFloor < rows - 1) out.push({ from: 0, steps: groundFloor });
  for (let floor = groundFloor; floor + storey < rows - 1; floor += storey) out.push({ from: floor + 1, steps: storey - 1 });
  return out;
}

/**
 * The stair well's columns: none when the building has one storey; null when no part of it has the room (the first
 * place found from its north-west corner is taken, along x before along z).
 */
export function cityStairs(b: CityStairsBuilding): readonly CityStairColumn[] | null {
  const w = b.x1 - b.x0 + 1;
  const d = b.z1 - b.z0 + 1;
  let rows = 0;
  for (let z = b.z0; z <= b.z1; z++) for (let x = b.x0; x <= b.x1; x++) rows = Math.max(rows, b.roof(x, z));
  const flights = flightsOf(rows, b.groundFloor, b.storey);
  if (flights.length === 0) return [];
  const long = Math.max(...flights.map((f) => f.steps)) + 2 * LANDING_CELLS;
  const wide = 2 * STAIR_WIDTH_CELLS;
  // Free columns summed, so a rectangle is asked in four reads.
  const sum = new Int32Array((w + 1) * (d + 1));
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      const [mx, mz] = [b.x0 + x, b.z0 + z];
      let free = !b.door.some(([px, pz]) => Math.abs(px - mx) < DOOR_CLEAR_CELLS && Math.abs(pz - mz) < DOOR_CLEAR_CELLS);
      for (let dx = -1; dx <= 1 && free; dx++) for (let dz = -1; dz <= 1; dz++) free &&= b.roof(mx + dx, mz + dz) === rows;
      sum[(z + 1) * (w + 1) + x + 1] = (free ? 1 : 0) + sum[z * (w + 1) + x + 1]! + sum[(z + 1) * (w + 1) + x]! - sum[z * (w + 1) + x]!;
    }
  }
  const whole = (x: number, z: number, sx: number, sz: number): boolean => x + sx <= w && z + sz <= d && sum[(z + sz) * (w + 1) + x + sx]! - sum[z * (w + 1) + x + sx]! - sum[(z + sz) * (w + 1) + x]! + sum[z * (w + 1) + x]! === sx * sz;
  for (let z = 0; z < d; z++) {
    for (let x = 0; x < w; x++) {
      const alongX = whole(x, z, long, wide);
      if (alongX || whole(x, z, wide, long)) return wellAt(b.x0 + x, b.z0 + z, alongX, long, flights);
    }
  }
  return null;
}

/** The columns of the well whose north-west corner is (x, z). */
function wellAt(x: number, z: number, alongX: boolean, long: number, flights: readonly { readonly from: number; readonly steps: number }[]): CityStairColumn[] {
  const columns = new Map<string, { x: number; z: number; steps: number[]; open: number[] }>();
  flights.forEach((f, n) => {
    for (let i = 0; i < f.steps; i++) {
      // Every other flight comes back along the other lane.
      const along = n % 2 === 0 ? LANDING_CELLS + i : long - 1 - LANDING_CELLS - i;
      for (let a = 0; a < STAIR_WIDTH_CELLS; a++) {
        const across = (n % 2) * STAIR_WIDTH_CELLS + a;
        const [cx, cz] = alongX ? [x + along, z + across] : [x + across, z + along];
        const key = `${cx},${cz}`;
        const c = columns.get(key) ?? { x: cx, z: cz, steps: [], open: [] };
        columns.set(key, c);
        c.steps.push(f.from + i);
        c.open.push(f.from + f.steps);
      }
    }
  });
  return [...columns.values()];
}
