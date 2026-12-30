/**
 * A city's maps written as cells: the region files of a city layer.
 *
 * The four images are read whole (7 bytes a pixel: a wall's windows are
 * placed along the whole straight stretch it lies in, which any tile's edge
 * may cut) and checked against the table; then the region tiles are written
 * one at a time, a chunk column of cells held at once.
 *
 * A column's cells, bottom up: the ground to its surface (its top cell
 * filled to its share), then its building. A building stands on one level,
 * the highest ground under it, a foundation filling what lies lower. Its
 * outside is one cell of wall wherever a neighbouring column's part of it is
 * lower, with a window every bay, centred on the straight stretch; its top
 * cell is the roof, with a parapet along the edges; inside it is solid wall,
 * or floors and air in an open one, which gets a door and stairs from floor to
 * floor (city-stairs.ts) where its tallest part has the room.
 */
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { chunkGrid, chunksPerRegionSide, cityStairs, fillShapeAt, HEIGHTMAP_STEP_M, packRegionChunk, recordValue, regionFileName, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WORLD_CELL_MAX_XZ, WORLD_CELL_MAX_Y, WORLD_CELL_MIN_XZ, WORLD_CELL_MIN_Y, WORLD_GRID_ID, writeRegion, type CellBox, type CityStairColumn, type RegionEntry } from '@thirdlight/voxel';
import { CITY_IMAGES, CITY_TABLE_FILE, type CityImage, type CityPlan, type CityStyle } from './city-maps';
import { fileSha256 } from './heightmap-layer';
import { HEIGHTMAP_MATERIALS_FORMATS, HEIGHTMAP_PASS_ROWS, HeightmapUnreadable, type HeightmapOpen, type HeightSource } from './heightmap-source';
import { HEIGHTMAP_CHUNKS_BELOW, type HeightmapGrid } from './heightmap-write';
import { ChunkCodec } from './voxel-layer-column';
import { refuse, type VoxelWorldError } from './voxel-world-answers';
import { zstdCompress } from './voxel-world-files';

/** The longest side of a city's images: 4 km. */
export const CITY_PIXELS_MAX = 8192;
/** Cells of a surface's material from the ground's top down, where the city names a material under it. */
const SURFACE_DEPTH_CELLS = 2;
/** A parapet's height, and its thickness (as thick as the 1 m bricks it is drawn from farther away). */
const PARAPET_CELLS = 2;
/** Cells a ground floor's wall keeps over its windows. */
const SHOP_HEAD_CELLS = 2;
/** A door's opening: 2 m wide, 2.5 m high. */
const DOOR_WIDTH_CELLS = 4;
const DOOR_HEIGHT_CELLS = 5;
/** How far from a wall a door looks for a road. */
const DOOR_ROAD_CELLS = 128;
/** Buildings a warning names. */
const WARNING_EXAMPLES = 5;
/** How far a number read from an image may lie from the whole cell it means (its unit's rounding). */
const CELL_SLACK = 0.05;

/** Steps a cell the ground's level is snapped to. */
const LEVEL_STEPS = VOXEL_SIZE_M / HEIGHTMAP_STEP_M;

/** Something the maps hold that was written all the same, but likely not as meant. */
export interface CityWarning {
  readonly code: 'building_listed_absent' | 'building_without_roof' | 'roof_without_building' | 'building_in_pieces' | 'roof_not_whole_storeys' | 'ground_uneven' | 'footprint_off_metres' | 'door_not_on_wall' | 'no_room_for_stairs';
  readonly message: string;
  readonly count: number;
  /** The first buildings it is about (none: it is about pixels of no building). */
  readonly buildings: readonly number[];
}

/** What an import read and wrote. */
export interface CityReport {
  /** The images' size in pixels. */
  readonly width: number;
  readonly height: number;
  readonly buildings: number;
  /** Of them, the ones with floors inside. */
  readonly open: number;
  /** The highest roof over its building's ground floor, metres. */
  readonly highest: number;
  readonly warnings: readonly CityWarning[];
}

type Refused = { readonly ok: false; readonly error: VoxelWorldError };

/** The maps held whole, by pixel (row by row). */
interface Maps {
  readonly width: number;
  readonly height: number;
  readonly ids: Uint16Array;
  /** Roof heights in cells over the ground floor. */
  readonly roofs: Uint16Array;
  /** The ground's samples (its level in cells: {@link levelOf}). */
  readonly ground: Uint16Array;
  readonly surface: Uint8Array;
}

/** Counts of one kind of fault, with the first buildings it met. */
class Faults {
  count = 0;
  readonly buildings: number[] = [];
  add(building?: number): void {
    this.count++;
    if (building !== undefined && this.buildings.length < WARNING_EXAMPLES && !this.buildings.includes(building)) this.buildings.push(building);
  }
}

/** The images read whole into numbers. */
async function readMaps(gameDir: string, plan: CityPlan, open: HeightmapOpen, at: string): Promise<{ ok: true; maps: Maps; offRoofs: Faults } | Refused> {
  const held: Partial<Record<CityImage, Uint16Array>> = {};
  let size: { width: number; height: number } | null = null;
  const offRoofs = new Faults();
  for (const image of Object.keys(CITY_IMAGES) as CityImage[]) {
    const path = `${plan.folder}/${CITY_IMAGES[image]}`;
    let source: HeightSource;
    try {
      source = await open(gameDir, { image: path });
    } catch (e) {
      if (e instanceof HeightmapUnreadable) return refuse('city_unreadable', 'validation', e.message, at);
      throw e;
    }
    try {
      const { width, height } = source;
      if (!HEIGHTMAP_MATERIALS_FORMATS.includes(source.format) || source.unitMax === 1) return refuse('city_unreadable', 'validation', `${path} is a ${source.format} image: a city's maps are lossless integer images (grey PNG, 16 bits; the surface 8)`, at);
      if (width > CITY_PIXELS_MAX || height > CITY_PIXELS_MAX) return refuse('city_size', 'validation', `${path} is ${width} × ${height} pixels: a city's maps are at most ${CITY_PIXELS_MAX} a side`, at);
      if (size !== null && (size.width !== width || size.height !== height)) return refuse('city_size', 'validation', `${path} is ${width} × ${height} pixels, the maps before it ${size.width} × ${size.height}: a city's maps are all one size`, at);
      size = { width, height };
      const out = new Uint16Array(width * height);
      for (let y = 0; y < height; y += HEIGHTMAP_PASS_ROWS) out.set(await source.rows(y, Math.min(HEIGHTMAP_PASS_ROWS, height - y)), y * width);
      held[image] = out;
    } finally {
      await source.close();
    }
  }
  const roofs = held.roofs!;
  const perCell = plan.roofs.metresPerUnit / VOXEL_SIZE_M;
  for (let i = 0; i < roofs.length; i++) {
    const v = roofs[i]!;
    if (v === 0) continue;
    const c = Math.round(v * perCell);
    if (Math.abs(v * perCell - c) > CELL_SLACK && held.buildings![i] !== 0) offRoofs.add(held.buildings![i]);
    roofs[i] = c;
  }
  return { ok: true, maps: { ...size!, ids: held.buildings!, roofs, ground: held.ground!, surface: Uint8Array.from(held.surface!) }, offRoofs };
}

/** The buildings as the maps hold them: the level each stands on, by number. */
interface Standing {
  /** The world row of each building's ground floor. */
  readonly base: Int32Array;
  readonly lowest: number;
  readonly highestRow: number;
}

/** Checks the maps against the table; what cannot be written is refused, the rest warned of. */
function check(plan: CityPlan, m: Maps, level: (i: number) => number, offRoofs: Faults, at: string): { ok: true; standing: Standing; warnings: CityWarning[]; highest: number } | Refused {
  const { width, height, ids, roofs, surface } = m;
  const styles = new Map(plan.buildings.map((b) => [b.id, plan.styles.get(b.style)!]));
  const lo = new Float64Array(0x10000).fill(Infinity);
  const hi = new Float64Array(0x10000).fill(-Infinity);
  const noRoof = new Faults();
  const strayRoof = new Faults();
  const offMetres = new Faults();
  let lowest = Infinity;
  let top = -Infinity;
  const unknownSurface = new Set<number>();
  for (let z = 0, i = 0; z < height; z++)
    for (let x = 0; x < width; x++, i++) {
      const id = ids[i]!;
      const g = level(i);
      if (g < lowest) lowest = g;
      if (g > top) top = g;
      if (!plan.surfaces.has(surface[i]!)) unknownSurface.add(surface[i]!);
      if ((x & 1) === 0 && (z & 1) === 0 && x + 1 < width && z + 1 < height) {
        const same = ids[i + 1] === id && ids[i + width] === id && ids[i + width + 1] === id;
        if (!same) offMetres.add([id, ids[i + 1]!, ids[i + width]!, ids[i + width + 1]!].find((n) => n !== 0));
      }
      if (id === 0) {
        if (roofs[i] !== 0) strayRoof.add();
        continue;
      }
      if (!styles.has(id)) return refuse('city_unreadable', 'validation', `${plan.folder}/${CITY_IMAGES.buildings} holds building ${id} (pixel ${x}, ${z}), which ${CITY_TABLE_FILE} does not list`, at);
      if (roofs[i] === 0) {
        noRoof.add(id);
        ids[i] = 0;
        continue;
      }
      if (g < lo[id]!) lo[id] = g;
      if (g > hi[id]!) hi[id] = g;
    }
  if (unknownSurface.size > 0) return refuse('city_unreadable', 'validation', `${plan.folder}/${CITY_IMAGES.surface} holds surface ${[...unknownSurface].sort((a, b) => a - b).slice(0, WARNING_EXAMPLES).join(', ')}, which ${CITY_TABLE_FILE} does not name`, at);
  // Whole storeys, each building's distinct roofs once; and the pieces each is in.
  const roofSeen = new Set<number>();
  let highest = 0;
  let highestRow = Math.ceil(top) - 1;
  const base = new Int32Array(0x10000);
  const uneven = new Faults();
  const absent = new Faults();
  for (const b of plan.buildings) {
    if (hi[b.id] === -Infinity) absent.add(b.id);
    else {
      base[b.id] = Math.round(hi[b.id]!);
      if (hi[b.id]! - lo[b.id]! > CELL_SLACK) uneven.add(b.id);
    }
  }
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    if (id === 0) continue;
    const key = id * 0x10000 + roofs[i]!;
    if (roofSeen.has(key)) continue;
    roofSeen.add(key);
    const h = roofs[i]!;
    const s = styles.get(id)!;
    highest = Math.max(highest, h);
    highestRow = Math.max(highestRow, base[id]! + h + PARAPET_CELLS - 1);
    if (h < s.groundFloor || (h - s.groundFloor) % s.storey !== 0) offRoofs.add(id);
  }
  const pieces = piecesOf(m);
  const split = new Faults();
  for (const b of plan.buildings) if (pieces[b.id]! > 1) split.add(b.id);
  const warnings: CityWarning[] = [];
  const warn = (code: CityWarning['code'], f: Faults, message: string): void => {
    if (f.count > 0) warnings.push({ code, message, count: f.count, buildings: f.buildings });
  };
  warn('building_listed_absent', absent, 'buildings the table lists that the maps do not hold: not built');
  warn('building_without_roof', noRoof, 'pixels with a building number and no roof height: left as ground');
  warn('roof_without_building', strayRoof, 'pixels with a roof height and no building number: left as ground');
  warn('building_in_pieces', split, 'buildings in more than one piece: each piece built');
  warn('roof_not_whole_storeys', offRoofs, "roof heights that are not the ground floor and whole storeys of their building's style: the top storey is cut or stretched");
  warn('ground_uneven', uneven, 'buildings on uneven ground: stood on its highest point, a foundation under the rest');
  warn('footprint_off_metres', offMetres, 'corners off the whole metre: ragged when seen from far');
  return { ok: true, standing: { base, lowest, highestRow }, warnings, highest };
}

/** The connected pieces of each building, by number: runs along each row joined to the runs they touch in the row before. */
function piecesOf({ width, height, ids }: Maps): Int32Array {
  const pieces = new Int32Array(0x10000);
  const parent: number[] = [];
  const root = (a: number): number => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]!]!;
    return a;
  };
  let before = new Int32Array(width).fill(-1);
  let now = new Int32Array(width);
  for (let z = 0; z < height; z++) {
    let run = -1;
    for (let x = 0; x < width; x++) {
      const i = z * width + x;
      const id = ids[i]!;
      if (id === 0) {
        now[x] = run = -1;
        continue;
      }
      if (run < 0 || ids[i - 1] !== id) {
        run = parent.push(parent.length) - 1;
        pieces[id]!++;
      }
      now[x] = run;
      if (z === 0 || ids[i - width] !== id) continue;
      const a = root(before[x]!);
      const b = root(run);
      if (a === b) continue;
      parent[b] = a;
      pieces[id]!--;
    }
    [before, now] = [now, before];
  }
  return pieces;
}

/** The four sides a wall can face: the step to the column outside it, and the step along it. */
const SIDES = [
  [1, 0, 0, 1],
  [-1, 0, 0, 1],
  [0, 1, 1, 0],
  [0, -1, 1, 0],
] as const;

/** The straight stretch of outside wall a column lies in, over the storeys it keeps one shape. */
interface Stretch {
  /** The column's place along it, and its length. */
  readonly at: number;
  readonly length: number;
  /** The first row over the ground floor it is no longer the same at. */
  readonly until: number;
}

/** Writes the cells of the city's columns. */
class CityColumns {
  private readonly styles: ReadonlyMap<number, CityStyle>;
  private readonly open: ReadonlySet<number>;
  /** The pixels of outside wall a door opens, by index. */
  private readonly doors = new Set<number>();
  /** Each open building's door, its pixels as [column, row]. */
  private readonly doorOf = new Map<number, readonly (readonly [number, number])[]>();
  readonly doorFaults = new Faults();
  /** The ground floor's window pixels a door cuts or touches: wall. */
  private readonly blind = new Set<number>();
  /** The stairs' columns, by pixel. */
  private readonly stairs = new Map<number, CityStairColumn>();
  readonly stairFaults = new Faults();

  constructor(
    private readonly plan: CityPlan,
    private readonly m: Maps,
    private readonly standing: Standing,
    private readonly level: (i: number) => number,
  ) {
    this.styles = new Map(plan.buildings.map((b) => [b.id, plan.styles.get(b.style)!]));
    this.open = new Set(plan.buildings.filter((b) => b.open).map((b) => b.id));
    this.placeDoors();
    this.placeStairs();
  }

  /** The roof (cells over the ground floor) building `id` has at a pixel: 0 outside it. */
  private roofAt(x: number, z: number, id: number): number {
    const { width, height, ids, roofs } = this.m;
    if (x < 0 || z < 0 || x >= width || z >= height) return 0;
    const i = z * width + x;
    return ids[i] === id ? roofs[i]! : 0;
  }

  /** The stretch of outside wall facing side `side` that a pixel lies in at row `v` over its ground floor. */
  private stretch(x: number, z: number, id: number, side: number, v: number): Stretch {
    const [nx, nz, tx, tz] = SIDES[side]!;
    let until = Infinity;
    /** Whether the wall goes on at `k` along, and until which row that stays so. */
    const wall = (k: number): boolean => {
      const own = this.roofAt(x + tx * k, z + tz * k, id);
      const beside = this.roofAt(x + tx * k + nx, z + tz * k + nz, id);
      const on = own > v && beside <= v;
      if (on) until = Math.min(until, own);
      else if (own > v) until = Math.min(until, beside);
      return on;
    };
    let from = 0;
    let to = 0;
    wall(0);
    while (wall(from - 1)) from--;
    while (wall(to + 1)) to++;
    return { at: -from, length: to - from + 1, until };
  }

  /** Opens a door in each open building: where the table says, else in the middle of the wall nearest a road. */
  private placeDoors(): void {
    if (this.open.size === 0) return;
    const { width, height, ids } = this.m;
    const best = new Map<number, { x: number; z: number; side: number; road: number; length: number }>();
    for (let z = 0; z < height; z++)
      for (let x = 0; x < width; x++) {
        const id = ids[z * width + x]!;
        if (id === 0 || !this.open.has(id)) continue;
        for (let side = 0; side < SIDES.length; side++) {
          const [nx, nz, tx, tz] = SIDES[side]!;
          // Each stretch is met first at its start.
          if (this.roofAt(x + nx, z + nz, id) > 0 || (this.roofAt(x - tx, z - tz, id) > 0 && this.roofAt(x - tx + nx, z - tz + nz, id) === 0)) continue;
          const { length } = this.stretch(x, z, id, side, 0);
          if (length < DOOR_WIDTH_CELLS + 2) continue;
          const mid = length >> 1;
          const road = this.roadFrom(x + tx * mid, z + tz * mid, nx, nz);
          const b = best.get(id);
          if (b === undefined || road < b.road || (road === b.road && length > b.length)) best.set(id, { x, z, side, road, length });
        }
      }
    for (const b of this.plan.buildings) {
      if (!b.open) continue;
      if (b.door !== undefined) {
        const [x, z] = b.door;
        const side = this.roofAt(x, z, b.id) === 0 ? -1 : SIDES.findIndex(([nx, nz]) => this.roofAt(x + nx, z + nz, b.id) === 0);
        const s = side < 0 ? null : this.stretch(x, z, b.id, side, 0);
        if (s !== null && s.length >= DOOR_WIDTH_CELLS + 2) {
          this.cutDoor(x, z, side, s);
          continue;
        }
        this.doorFaults.add(b.id);
      }
      const found = best.get(b.id);
      if (found === undefined) continue;
      const [, , tx, tz] = SIDES[found.side]!;
      const at = found.length >> 1;
      this.cutDoor(found.x + tx * at, found.z + tz * at, found.side, { at, length: found.length, until: 0 });
    }
  }

  private cutDoor(x: number, z: number, side: number, s: Stretch): void {
    const [, , tx, tz] = SIDES[side]!;
    const first = Math.min(s.length - 1 - DOOR_WIDTH_CELLS, Math.max(1, s.at - (DOOR_WIDTH_CELLS >> 1)));
    const id = this.m.ids[z * this.m.width + x]!;
    const style = this.styles.get(id)!;
    const pixel = (k: number): number => (z + tz * (k - s.at)) * this.m.width + x + tx * (k - s.at);
    const sill = Math.min(1, style.window.sill);
    const glass = (k: number): boolean => k >= 0 && k < s.length && this.isWindow(style, { ...s, at: k }, sill);
    const door: [number, number][] = [];
    for (let k = first; k < first + DOOR_WIDTH_CELLS; k++) {
      this.doors.add(pixel(k));
      door.push([pixel(k) % this.m.width, Math.floor(pixel(k) / this.m.width)]);
      if (glass(k)) this.blind.add(pixel(k));
    }
    this.doorOf.set(id, door);
    // What is left of a window the door cuts is wall too, at most a window's width to each side: a wall all of glass keeps the rest.
    for (const [from, step] of [[first - 1, -1], [first + DOOR_WIDTH_CELLS, 1]] as const) {
      for (let n = 0, k = from; n < style.window.width && glass(k); n++, k += step) this.blind.add(pixel(k));
    }
  }

  /** Lays each open building's stairs, clear of its door. */
  private placeStairs(): void {
    if (this.open.size === 0) return;
    const { width, ids } = this.m;
    const boxes = new Map<number, { x0: number; z0: number; x1: number; z1: number }>();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      if (id === 0 || !this.open.has(id)) continue;
      const [x, z] = [i % width, Math.floor(i / width)];
      const b = boxes.get(id);
      if (b === undefined) boxes.set(id, { x0: x, z0: z, x1: x, z1: z });
      else [b.x0, b.x1, b.z1] = [Math.min(b.x0, x), Math.max(b.x1, x), z];
    }
    for (const [id, box] of boxes) {
      const { groundFloor, storey } = this.styles.get(id)!;
      const columns = cityStairs({ ...box, groundFloor, storey, door: this.doorOf.get(id) ?? [], roof: (x, z) => this.roofAt(x, z, id) });
      if (columns === null) this.stairFaults.add(id);
      else for (const c of columns) this.stairs.set(c.z * width + c.x, c);
    }
  }

  /** Pixels from a wall outward to a road, with no building between (Infinity: none near). */
  private roadFrom(x: number, z: number, nx: number, nz: number): number {
    const { width, height, ids, surface } = this.m;
    for (let k = 1; k <= DOOR_ROAD_CELLS; k++) {
      const px = x + nx * k;
      const pz = z + nz * k;
      if (px < 0 || pz < 0 || px >= width || pz >= height) break;
      const i = pz * width + px;
      if (ids[i] !== 0) break;
      if (this.plan.roads.includes(surface[i]!)) return k;
    }
    return Infinity;
  }

  /** Whether an outside wall's cell at row `v` (over the ground floor) is glass. */
  private isWindow(s: CityStyle, at: Stretch, v: number): boolean {
    const ground = v < s.groundFloor;
    const f = ground ? v : (v - s.groundFloor) % s.storey;
    // A ground floor's windows reach from the lowest row a wall keeps up to its head: shop windows.
    const sill = ground ? Math.min(1, s.window.sill) : s.window.sill;
    const high = ground ? s.groundFloor - SHOP_HEAD_CELLS - sill : s.window.height;
    if (f < sill || f >= sill + high) return false;
    const bays = Math.floor(at.length / s.bay) * s.bay;
    const u = at.at - ((at.length - bays) >> 1);
    if (u < 0 || u >= bays) return false;
    const k = u % s.bay;
    const from = (s.bay - s.window.width) >> 1;
    return k >= from && k < from + s.window.width;
  }

  /** One column's cells from row `y0` (its place in `out` from `o`, `n` rows; `out` all air there). */
  write(x: number, z: number, y0: number, out: Uint32Array, o: number, n: number): void {
    const { width, ids, roofs, surface } = this.m;
    const i = z * width + x;
    const g = this.level(i);
    const own = this.plan.surfaces.get(surface[i]!)!;
    const under = this.plan.under ?? own;
    const put = (from: number, to: number, value: number): void => {
      out.fill(value, o + Math.max(0, from - y0), o + Math.max(0, Math.min(n, to - y0)));
    };
    const full = Math.floor(g);
    const soil = Math.min(full, Math.ceil(g) - SURFACE_DEPTH_CELLS);
    put(y0, soil, recordValue(under, VOXEL_ROLE.terrain, SHAPE_FULL, 0));
    put(soil, full, recordValue(own, VOXEL_ROLE.terrain, SHAPE_FULL, 0));
    const share = fillShapeAt(g, full);
    if (share > 0) put(full, full + 1, recordValue(own, VOXEL_ROLE.terrain, share, 0));
    const id = ids[i]!;
    if (id === 0) return;
    const s = this.styles.get(id)!;
    const base = this.standing.base[id]!;
    const h = roofs[i]!;
    const wall = recordValue(s.wall, VOXEL_ROLE.wall, SHAPE_FULL, 0);
    const floor = recordValue(s.wall, VOXEL_ROLE.floor, SHAPE_FULL, 0);
    const open = this.open.has(id);
    // The foundation: one cell into the ground at least, so nothing shows between the two.
    put(Math.min(full, base) - 1, base, recordValue(s.wall, VOXEL_ROLE.foundation, SHAPE_FULL, 0));
    if (open) {
      put(base - 1, base, floor);
      for (let v = s.groundFloor; v < h - 1; v += s.storey) put(base + v, base + v + 1, floor);
      const stair = this.stairs.get(i);
      if (stair !== undefined) {
        for (const v of stair.open) put(base + v, base + v + 1, 0);
        for (const v of stair.steps) put(base + v, base + v + 1, recordValue(s.wall, VOXEL_ROLE.stair, SHAPE_FULL, 0));
      }
    } else put(base, base + h - 1, wall);
    put(base + h - 1, base + h, recordValue(s.roof, VOXEL_ROLE.roof, SHAPE_FULL, 0));
    const near = SIDES.map(([nx, nz]) => this.roofAt(x + nx, z + nz, id));
    const lowest = Math.min(...near);
    if (lowest < h || SIDES.some(([nx, nz]) => this.roofAt(x + 2 * nx, z + 2 * nz, id) < h)) put(base + h, base + h + PARAPET_CELLS, wall);
    if (lowest >= h) return;
    put(base + lowest, base + h, wall);
    const glass = recordValue(s.glass, VOXEL_ROLE.wall, SHAPE_FULL, 0);
    for (let side = 0; side < SIDES.length; side++) {
      const from = near[side]!;
      let along: Stretch | null = null;
      for (let v = from; v < h; v++) {
        // A corner faces two ways and stays wall.
        if (near.some((r, k) => k !== side && r <= v)) break;
        if (along === null || v >= along.until) along = this.stretch(x, z, id, side, v);
        if (this.isWindow(s, along, v) && !(v < s.groundFloor && this.blind.has(i)) && !this.hidden(x + SIDES[side]![0], z + SIDES[side]![1], id, base + v)) put(base + v, base + v + 1, glass);
      }
    }
    if (this.doors.has(i)) put(base, base + DOOR_HEIGHT_CELLS, 0);
  }

  /** Whether another building stands against a wall's cell (world row `y`): no window looks into it. */
  private hidden(x: number, z: number, id: number, y: number): boolean {
    const { width, height, ids, roofs } = this.m;
    if (x < 0 || z < 0 || x >= width || z >= height) return false;
    const i = z * width + x;
    const other = ids[i]!;
    return other !== 0 && other !== id && y < this.standing.base[other]! + roofs[i]!;
  }

  /** The highest row (exclusive) a column writes. */
  topOf(x: number, z: number): number {
    const i = z * this.m.width + x;
    const id = this.m.ids[i]!;
    const g = Math.ceil(this.level(i));
    return id === 0 ? g : Math.max(g, this.standing.base[id]! + this.m.roofs[i]! + PARAPET_CELLS);
  }
}

/** What a city's write takes. */
export interface CityWrite {
  readonly gameDir: string;
  readonly plan: CityPlan;
  readonly grid: HeightmapGrid;
  /** Where the folder sits in the command's arguments (a refusal's path). */
  readonly at: string;
}

/** A city written: its layer's region files by name, what it covers, and its report. */
export interface CityWritten {
  readonly names: readonly string[];
  readonly box: CellBox;
  readonly cells: number;
  readonly digest: string;
  readonly report: CityReport;
}

/** The digest of a city's maps and table: what its layer was made from. */
export function cityDigest(gameDir: string, folder: string): string {
  const h = createHash('sha256');
  for (const f of [CITY_TABLE_FILE, ...Object.values(CITY_IMAGES)]) h.update(`${f} ${fileSha256(join(gameDir, ...folder.split('/'), f))}\n`);
  return h.digest('hex');
}

/** Reads the maps, checks them and hands each region file to `put`. Nothing is written when they are refused. */
export async function writeCity(w: CityWrite, open: HeightmapOpen, put: (name: string, bytes: Uint8Array) => void): Promise<{ ok: true; written: CityWritten } | Refused> {
  const { plan, grid: g, at } = w;
  const read = await readMaps(w.gameDir, plan, open, at);
  if (!read.ok) return read;
  const { maps } = read;
  const [perCell, offset] = [plan.ground.metresPerUnit / VOXEL_SIZE_M, plan.ground.offset / VOXEL_SIZE_M];
  // Snapped as a heightmap's heights are: a height in whole centimetres never falls a rounding short of its cell.
  const level = (i: number): number => Math.round((maps.ground[i]! * perCell + offset) * LEVEL_STEPS) / LEVEL_STEPS;
  const checked = check(plan, maps, level, read.offRoofs, at);
  if (!checked.ok) return checked;
  const { standing, warnings } = checked;
  const E = g.grid.edge;
  const [ox, oz] = [plan.origin[0] / VOXEL_SIZE_M, plan.origin[1] / VOXEL_SIZE_M];
  const minY = (Math.floor((Math.floor(standing.lowest) - 1) / E) - HEIGHTMAP_CHUNKS_BELOW) * E;
  const box: CellBox = { minX: ox, maxX: ox + maps.width - 1, minY, maxY: standing.highestRow, minZ: oz, maxZ: oz + maps.height - 1 };
  if (box.minX < WORLD_CELL_MIN_XZ || box.maxX > WORLD_CELL_MAX_XZ || box.minZ < WORLD_CELL_MIN_XZ || box.maxZ > WORLD_CELL_MAX_XZ || box.minY < WORLD_CELL_MIN_Y || box.maxY > WORLD_CELL_MAX_Y) {
    return refuse('city_out_of_bounds', 'validation', `the city reaches from ${[box.minX, box.minY, box.minZ].map((v) => v * VOXEL_SIZE_M).join(', ')} to ${[box.maxX, box.maxY, box.maxZ].map((v) => (v + 1) * VOXEL_SIZE_M).join(', ')} m, outside the world's bounds`, at);
  }
  const columns = new CityColumns(plan, maps, standing, level);
  if (columns.doorFaults.count > 0) warnings.push({ code: 'door_not_on_wall', message: 'doors that are not on a straight outside wall of 3 m or more: the door was placed beside the nearest road', count: columns.doorFaults.count, buildings: columns.doorFaults.buildings });
  if (columns.stairFaults.count > 0) warnings.push({ code: 'no_room_for_stairs', message: 'open buildings whose tallest part is too narrow for stairs: their floors have none', count: columns.stairFaults.count, buildings: columns.stairFaults.buildings });
  const digest = cityDigest(w.gameDir, plan.folder);
  const names: string[] = [];
  let cells = 0;
  const T = chunksPerRegionSide(g.grid, g.footprint) * E;
  for (let rz = Math.floor(box.minZ / T); rz <= Math.floor(box.maxZ / T); rz++)
    for (let rx = Math.floor(box.minX / T); rx <= Math.floor(box.maxX / T); rx++) {
      const made = writeCityTile(g, columns, box, rx, rz);
      cells += made.cells;
      for (const [name, bytes] of made.files) {
        put(name, bytes);
        names.push(name);
      }
    }
  const here = new Set(maps.ids);
  const built = plan.buildings.filter((b) => here.has(b.id));
  return { ok: true, written: { names: names.sort(), box, cells, digest, report: { width: maps.width, height: maps.height, buildings: built.length, open: built.filter((b) => b.open).length, highest: checked.highest * VOXEL_SIZE_M, warnings } } };
}

/** One region tile column's files: its chunk columns written and packed one after another. */
function writeCityTile(g: HeightmapGrid, columns: CityColumns, box: CellBox, rx: number, rz: number): { files: Map<string, Uint8Array>; cells: number } {
  const grid = chunkGrid(g.grid.edge);
  const E = grid.edge;
  const side = chunksPerRegionSide(grid, g.footprint);
  const codec = new ChunkCodec(grid);
  const stacks = new Map<number, RegionEntry[]>();
  let cells = 0;
  const chunk = new Uint32Array(grid.cellsPerChunk);
  for (let cx = rx * side; cx < rx * side + side; cx++)
    for (let cz = rz * side; cz < rz * side + side; cz++) {
      const [x0, x1, z0, z1] = [Math.max(box.minX, cx * E), Math.min(box.maxX, cx * E + E - 1), Math.max(box.minZ, cz * E), Math.min(box.maxZ, cz * E + E - 1)];
      if (x0 > x1 || z0 > z1) continue;
      let top = box.minY;
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) top = Math.max(top, columns.topOf(x - box.minX, z - box.minZ));
      const rows = Math.ceil((top - box.minY) / E) * E;
      // Column by column, bottom up: a chunk's cells are the same order, a run of rows at a time.
      const values = new Uint32Array(E * E * rows);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) columns.write(x - box.minX, z - box.minZ, box.minY, values, ((x - cx * E) * E + (z - cz * E)) * rows, rows);
      for (let r = 0; r < rows; r += E) {
        const cy = (box.minY + r) / E;
        for (let c = 0; c < E * E; c++) chunk.set(values.subarray(c * rows + r, c * rows + r + E), c * E);
        const first = chunk[0]!;
        const uniform = chunk.every((v) => v === first);
        if (uniform && first === 0) continue;
        for (const v of chunk) if (v !== 0) cells++;
        const ry = g.layout === 'stacked' ? Math.floor(cy / side) : 0;
        const entries = stacks.get(ry) ?? [];
        stacks.set(ry, entries);
        entries.push(uniform ? { cx, cy, cz, uniform: first } : packRegionChunk(grid, cx, cy, cz, codec.bytes(cx, cy, cz, chunk)!, 'zstd', zstdCompress));
      }
    }
  const files = new Map<string, Uint8Array>();
  for (const [ry, entries] of stacks) files.set(regionFileName(g.layout, rx, ry, rz), writeRegion({ worldId: g.worldId, gridId: WORLD_GRID_ID, layout: g.layout, grid, footprint: g.footprint, rx, ry, rz, compressor: 'zstd' }, entries));
  return { files, cells };
}
