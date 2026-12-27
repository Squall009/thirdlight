/**
 * Where what breaks out of a wall comes to lie.
 *
 * Rubble is ground: cells of the terrain role, filled by fifteenths, which
 * the mesher draws as one slope. It falls a grain at a time, a grain being
 * one fifteenth of a cell: what breaks throws them out to its open sides,
 * they go straight down a column to what bears it, then on to the lowest
 * column beside it for as long as that one lies lower by more than a heap's
 * slope. That is enough for rubble to heap on both sides of a wall, lean on
 * what still stands, run off a ledge and stay out of a closed room, and
 * nothing of it is simulated: a hit's rubble lies the moment it is made.
 *
 * It falls through air, liquids and gases, and through a doorway's cells
 * without staying in them (a door stands there). An object's cells and a
 * barrier take none: what would lie on them would float over what is drawn.
 * Where the world is not loaded, or nothing bears it within reach, it is
 * gone.
 *
 * Every grid of a world is met in its own cells: what falls out of a turned
 * house lies on the house's floors in the house's cells, and past them on the
 * world's ground in the world's.
 */
import { isFillRole, isIntegrityRole, isMediumRole, isPortalRole, recordValue, SHAPE_FULL, shapeDensity, SURFACE_ISO, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_ROLE, WORLD_CELL_MIN_XZ, WORLD_CELL_MIN_Y } from '@thirdlight/voxel';

/** What a grid answers for a cell it has no value of: it holds nothing there and never can (past a structure's files), or it is not loaded. */
export const NO_CELL = Object.freeze({ outside: -1, unloaded: -2 });

/** A grid of cells as a hit reads it: the world's own, or a structure's. */
export interface HitGrid {
  /** 0: the world's own, else the structure's grid id. */
  readonly id: number;
  /** A cell's value as the record packs it (0: air), or one of {@link NO_CELL}. */
  value(x: number, y: number, z: number): number;
  /** A point of the grid in the world and back, both in cells (the middle of a cell is its corner + 0.5). Grids turn about the vertical alone. */
  toWorld(x: number, y: number, z: number): readonly [number, number, number];
  toGrid(x: number, y: number, z: number): readonly [number, number, number];
}

const SPAN_XZ = -2 * WORLD_CELL_MIN_XZ;
const SPAN_Y = -2 * WORLD_CELL_MIN_Y;
/** A cell as one number (exact: a world has fewer than 2^53 cells). */
const cellKey = (x: number, y: number, z: number): number => ((x - WORLD_CELL_MIN_XZ) * SPAN_XZ + (z - WORLD_CELL_MIN_XZ)) * SPAN_Y + (y - WORLD_CELL_MIN_Y);
const cellOfKey = (k: number): readonly [number, number, number] => {
  const column = Math.floor(k / SPAN_Y);
  return [Math.floor(column / SPAN_XZ) + WORLD_CELL_MIN_XZ, k - column * SPAN_Y + WORLD_CELL_MIN_Y, (column % SPAN_XZ) + WORLD_CELL_MIN_XZ];
};

/** Cells of a grid and the value each takes. */
export interface GridWrites {
  readonly grid: number;
  /** x, y, z each. */
  readonly cells: Int32Array;
  readonly values: Uint32Array;
}

/** A grid as a hit leaves it: its own cells, and over them what the hit wrote. */
export class GridAfter {
  private readonly written = new Map<number, number>();
  private readonly rubble = new Set<number>();
  /** Where a grain in a cell comes to lie, for every cell one passed. */
  readonly rests = new Map<number, Rest | null>();
  /** The height of its row 0 in the world, in cells: grids stand at any height. */
  readonly base: number;

  constructor(readonly grid: HitGrid) {
    this.base = grid.toWorld(0, 0, 0)[1];
  }

  at(x: number, y: number, z: number): number {
    return this.written.get(cellKey(x, y, z)) ?? this.grid.value(x, y, z);
  }

  /** Whether the hit wrote the cell already. */
  changed(x: number, y: number, z: number): boolean {
    return this.written.has(cellKey(x, y, z));
  }

  set(x: number, y: number, z: number, value: number, rubble = false): void {
    const k = cellKey(x, y, z);
    this.written.set(k, value);
    if (rubble) this.rubble.add(k);
  }

  /** What was written: the rubble's cells, or all the others. */
  writes(rubble: boolean): GridWrites {
    const keys = rubble ? [...this.rubble] : [...this.written.keys()].filter((k) => !this.rubble.has(k));
    return { grid: this.grid.id, cells: Int32Array.from(keys.flatMap((k) => cellOfKey(k))), values: Uint32Array.from(keys, (k) => this.written.get(k)!) };
  }
}

/** A column's top where grains come to lie. */
interface Rest {
  readonly on: GridAfter;
  readonly x: number;
  readonly z: number;
  /** The cell the top is in and the grains that cell holds: now, and before anything fell. */
  y: number;
  grains: number;
  readonly y0: number;
  readonly grains0: number;
  /** A built cell bears it, not ground. */
  readonly bare: boolean;
  /** It takes no more: a ceiling is over it, or its cell is a doorway's. */
  full: boolean;
  material: number;
}

/** What a cell is to a grain: it falls through it (`gap`: and cannot stay there), lies in it, lies on it, or neither. */
type Meets = 'open' | 'gap' | 'ground' | 'bears' | 'taken';

function meets(v: number): Meets {
  if (v === 0) return 'open';
  if (v < 0) return v === NO_CELL.outside ? 'gap' : 'taken';
  const role = valueRole(v);
  if (isFillRole(role)) return valueShape(v) === 0 ? 'open' : valueShape(v) < SHAPE_FULL ? 'ground' : 'bears';
  if (isIntegrityRole(role)) return 'bears';
  if (isMediumRole(role)) return 'open';
  return isPortalRole(role) ? 'gap' : 'taken';
}

/** How much lower the column beside must lie for a grain to roll there, in grains: masonry that is blown out of a wall spreads as it lands, to a heap of some 28 degrees. */
const SLOPE = 8;
const SLOPE_ACROSS = Math.round(SLOPE * Math.SQRT2);
/** The least a column holds on a built floor: the mesher draws ground from where a cell is half full, and only ground under it makes less of it seen. */
const LAYER_MIN = Array.from({ length: SHAPE_FULL }, (_, i) => i + 1).find((shape) => shapeDensity(shape) >= SURFACE_ISO)!;
/** How far rubble falls (cells): from the top of a tower of ten storeys to its foot. */
export const FALL_MAX = 64;
/** Columns a grain rolls over at most. */
export const ROLL_MAX = 24;
const SIDES: readonly (readonly [number, number])[] = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

const heightOf = (r: Rest): number => (r.on.base + r.y) * SHAPE_FULL + r.grains;

/** Rubble falling into a world's grids as a hit left them. */
export class RubbleFall {
  private readonly laid = new Set<Rest>();
  /** Grains laid ahead of the fall to make a layer thick enough to be seen: the next ones to fall are those. */
  private ahead = 0;
  /** Which side the next grain looks to first, and which column the next one thrown falls down. */
  private look = 0;
  private toss = 0;

  constructor(private readonly grids: readonly GridAfter[]) {}

  /**
   * Grains fall from a cell of a grid. `thrown`: out of what breaks, so by turns in its own column and in those beside
   * it that were open before the hit: both sides of a wall get their part, however far down the ground lies on one.
   */
  drop(on: GridAfter, x: number, y: number, z: number, material: number, grains: number, thrown: boolean): void {
    const from = [this.rest(on, x, y, z)];
    if (thrown) for (const [dx, dz] of SIDES.slice(0, 4)) {
      const beside = on.changed(x + dx, y, z + dz) ? null : this.rest(on, x + dx, y, z + dz);
      if (beside !== null) from.push(beside);
    }
    for (let n = 0; n < grains; n += 1) {
      if (this.ahead > 0) {
        this.ahead -= 1;
        continue;
      }
      let at = from[this.toss++ % from.length] ?? null;
      for (let rolled = 0; at !== null && rolled < ROLL_MAX; rolled += 1) {
        const next = this.lower(at);
        if (next === null) break;
        at = next;
      }
      if (at !== null && !at.full) this.lay(at, material);
    }
  }

  /**
   * What fell is written into its cells as ground; ground it lies in turns to rubble and keeps its wetness, and so does
   * the cell of ground right under it: a layer thinner than half a cell is drawn mostly in the material it lies on, so
   * over other ground it would not look like rubble.
   */
  settle(): void {
    for (const r of this.laid) {
      const under = r.on.at(r.x, r.y0 - 1, r.z);
      if (under > 0 && isFillRole(valueRole(under)) && valueMaterial(under) !== r.material) this.turn(r, r.y0 - 1, valueShape(under), under);
      for (let y = r.y0; y <= r.y; y += 1) {
        const shape = y < r.y ? SHAPE_FULL : r.grains;
        if (shape > 0) this.turn(r, y, shape, r.on.at(r.x, y, r.z));
      }
    }
    this.laid.clear();
  }

  /** Cell `y` of a column takes `shape` of its rubble, as wet as the ground that was there. */
  private turn(r: Rest, y: number, shape: number, was: number): void {
    r.on.set(r.x, y, r.z, recordValue(r.material, VOXEL_ROLE.terrain, shape, was > 0 && isFillRole(valueRole(was)) ? valueWetness(was) : 0), true);
  }

  private lay(at: Rest, material: number): void {
    this.laid.add(at);
    at.material = material;
    if (at.bare && at.y === at.y0 && at.grains === 0) {
      at.grains = LAYER_MIN;
      this.ahead += LAYER_MIN - 1;
      return;
    }
    at.grains += 1;
    if (at.grains < SHAPE_FULL) return;
    if (meets(at.on.at(at.x, at.y + 1, at.z)) === 'open' && this.elsewhere(at.on, at.x, at.y + 1, at.z) === undefined) {
      at.y += 1;
      at.grains = 0;
    } else at.full = true;
  }

  /** The column beside `at` a grain rolls on to (null: it stays): the lowest past the slope, or, where `at` takes none, the lowest there is. */
  private lower(at: Rest): Rest | null {
    // On a bare floor it is a whole layer that would stay, so a ledge keeps none while what is beside it lies far lower.
    const height = heightOf(at) + (at.bare && at.y === at.y0 && at.grains === 0 ? LAYER_MIN - 1 : 0);
    let best: Rest | null = null;
    let most = 0;
    // Each grain looks round from another side, so a heap grows evenly.
    const first = this.look++;
    for (let k = 0; k < SIDES.length; k += 1) {
      const [dx, dz] = SIDES[(first + k) % SIDES.length]!;
      const beside = this.rest(at.on, at.x + dx, at.y, at.z + dz);
      if (beside === null || beside.full) continue;
      const across = dx !== 0 && dz !== 0;
      const past = height - heightOf(beside) - (at.full ? -SHAPE_FULL : across ? SLOPE_ACROSS : SLOPE);
      if (past <= most) continue;
      // Past a wall's corner only where both ways round are free: a step across is longer than the wall of a turned house is thick.
      if (across && (this.rest(at.on, at.x + dx, at.y, at.z) === null || this.rest(at.on, at.x, at.y, at.z + dz) === null)) continue;
      best = beside;
      most = past;
    }
    return best;
  }

  /** Where a grain in a cell of `on` comes to lie in its column (null: something is in that cell, or nothing in reach bears it). `passed`: how many grids it fell out of on its way. */
  private rest(on: GridAfter, x: number, y: number, z: number, passed = 0): Rest | null {
    const fallen: number[] = [];
    let found: Rest | null = null;
    let above: Meets = 'taken';
    for (let at = y; at > y - FALL_MAX; at -= 1) {
      const k = cellKey(x, at, z);
      const known = on.rests.get(k);
      if (known !== undefined) {
        found = known;
        break;
      }
      const v = on.at(x, at, z);
      const here = meets(v);
      if (here === 'taken') break;
      if (here === 'bears') {
        if (at < y) found = restOn(on, x, at + 1, z, 0, isIntegrityRole(valueRole(v)), above === 'gap');
        break;
      }
      fallen.push(k);
      if (here === 'ground') {
        found = restOn(on, x, at, z, valueShape(v), false, false);
        break;
      }
      const there = this.elsewhere(on, x, at, z);
      if (there !== undefined) {
        // Another grid's cell is in the way: it lies there, in that grid.
        const [other, cx, cy, cz] = there;
        const what = meets(other.at(cx, cy, cz));
        if (passed < this.grids.length && (what === 'ground' || (what === 'bears' && at < y))) found = this.rest(other, cx, what === 'ground' ? cy : cy + 1, cz, passed + 1);
        break;
      }
      above = here;
    }
    for (const k of fallen) on.rests.set(k, found);
    return found;
  }

  /** The other grid whose cell at the middle of a cell of `on` is not open, and that cell. */
  private elsewhere(on: GridAfter, x: number, y: number, z: number): readonly [GridAfter, number, number, number] | undefined {
    if (this.grids.length === 1) return undefined;
    const w = on.grid.toWorld(x + 0.5, y + 0.5, z + 0.5);
    for (const other of this.grids) {
      if (other === on) continue;
      const [cx, cy, cz] = other.grid.toGrid(w[0], w[1], w[2]).map(Math.floor) as [number, number, number];
      const what = meets(other.at(cx, cy, cz));
      if (what !== 'open' && what !== 'gap') return [other, cx, cy, cz];
    }
    return undefined;
  }
}

const restOn = (on: GridAfter, x: number, y: number, z: number, grains: number, bare: boolean, full: boolean): Rest => ({ on, x, z, y, grains, y0: y, grains0: grains, bare, full, material: 0 });
