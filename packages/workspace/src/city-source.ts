/**
 * A city's folder read (`importCity`): four grey images of one size over the
 * same ground and a table, a pixel each 0.5 m column of the world, the first
 * row north (−z), the first column west (−x).
 *
 * | file | samples | a pixel says |
 * | --- | --- | --- |
 * | `ground.png` | 16-bit | the ground's height, `ground.metresPerUnit` a unit over `ground.offset` |
 * | `buildings.png` | 16-bit | the building that stands there, 0 none |
 * | `roofs.png` | 16-bit | the roof over the building's ground floor, `roofs.metresPerUnit` a unit; 0 where none stands |
 * | `surface.png` | 8-bit | the surface's number |
 * | `city.json` | | what the numbers mean: format 1 ({@link CityTable}) |
 *
 * The table names materials by their id in the project, or by their name.
 * Everything is checked before anything is written, against the maps
 * themselves: each number of the maps in the table and the other way round, a
 * roof wherever a building stands and only there, roofs at whole storeys,
 * level ground under each building, whole cells for every measure of a style.
 * A refusal says what is wrong, where it is first found and how often.
 *
 * Memory: the maps are held whole (7 bytes a column: 30 MB for 1 km, 470 MB
 * for the 4 km a map may cover at most), since a facade's windows are laid out
 * along its whole length; the import runs on a thread of its own.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvedVoxelParts, type MaterialDef } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { VOXEL_SIZE_M, type CityStyle } from '@thirdlight/voxel';
import { fileSha256 } from './heightmap-layer';
import { HEIGHTMAP_PASS_ROWS, HeightmapUnreadable, type HeightmapOpen, type HeightSource } from './heightmap-source';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** The table's file in the folder, and the format this engine reads. */
export const CITY_TABLE_FILE = 'city.json';
export const CITY_FORMAT = 1;
/** The maps' files in the folder, each with the largest sample its format holds. */
export const CITY_MAPS = Object.freeze({
  ground: { file: 'ground.png', unitMax: 65535 },
  buildings: { file: 'buildings.png', unitMax: 65535 },
  roofs: { file: 'roofs.png', unitMax: 65535 },
  surface: { file: 'surface.png', unitMax: 255 },
} as const);
type CityMapName = keyof typeof CITY_MAPS;
/** The most pixels a map has on a side: 4 km, what the maps' memory is bounded by (see above). */
export const CITY_MAP_SIDE_MAX = 8192;

type Refused = { readonly ok: false; readonly error: VoxelWorldError };

/** A building as the table lists it. */
export interface CityTableBuilding {
  readonly id: number;
  /** Its style's name. */
  readonly style: string;
  readonly open: boolean;
  readonly door: readonly [number, number] | null;
}

/** The table read: names resolved to voxel material ids, metres to cells. */
export interface CityTable {
  /** Cells: the first pixel's column. */
  readonly originX: number;
  readonly originZ: number;
  readonly ground: { readonly metresPerUnit: number; readonly offset: number };
  readonly roofMetresPerUnit: number;
  /** Each surface number's voxel material. */
  readonly surfaces: ReadonlyMap<number, number>;
  /** The surface numbers that are road: what a door left out faces. */
  readonly roads: ReadonlySet<number>;
  readonly styles: ReadonlyMap<string, CityStyle>;
  readonly buildings: ReadonlyMap<number, CityTableBuilding>;
}

/** A city read and checked. */
export interface CitySource {
  readonly table: CityTable;
  readonly width: number;
  readonly height: number;
  /** Samples of the ground map. */
  readonly ground: Uint16Array;
  readonly ids: Uint16Array;
  /** Rows over the building's floor row. */
  readonly roofs: Uint16Array;
  readonly surface: Uint8Array;
  /** The ground's sample under each building, by number. */
  readonly under: Int32Array;
  /** The columns each building stands on, by number. */
  readonly columns: Uint32Array;
  /** The digest of the five files. */
  readonly digest: string;
}

const invalid = (message: string, path = '/args/folder'): Refused => refuse('city_invalid', 'validation', message, path);

/** Thrown inside the table's reading; its message names the field. */
class TableError extends Error {}

function fields(v: unknown, at: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!isPlainObject(v)) throw new TableError(`${at} is an object`);
  for (const k of required) if (!(k in v)) throw new TableError(`${at}.${k} is missing`);
  for (const k of Object.keys(v)) if (!required.includes(k) && !optional.includes(k)) throw new TableError(`${at}: unknown field ${k}`);
  return v;
}

function number(v: unknown, at: string, ok: (n: number) => boolean, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !ok(v)) throw new TableError(`${at} is ${what}`);
  return v;
}

/** Metres in whole 0.5 m cells. */
function cells(v: unknown, at: string, least?: number): number {
  return number(v, at, (n) => Number.isInteger(n / VOXEL_SIZE_M) && (least === undefined || n >= least * VOXEL_SIZE_M), `metres, a multiple of ${VOXEL_SIZE_M}${least === undefined ? '' : `, ${least * VOXEL_SIZE_M} or more`}`) / VOXEL_SIZE_M;
}

/** Finds the project's voxel materials by the table's names: a material's id, else its name. */
function materialFinder(materials: readonly MaterialDef[]): (name: unknown, use: 'terrain' | 'construction', at: string) => number {
  const parts = resolvedVoxelParts(materials);
  return (name, use, at) => {
    if (typeof name !== 'string' || name.length === 0) throw new TableError(`${at} is a material's name`);
    const m = materials.find((x) => x.materialId === name) ?? materials.find((x) => x.name === name);
    if (m === undefined) throw new TableError(`${at}: the project has no material ${name}`);
    const part = parts.get(m.materialId);
    if (part === undefined) throw new TableError(`${at}: material ${name} has no voxel part`);
    if (part.use !== undefined && part.use !== use) throw new TableError(`${at}: material ${name} is for ${part.use}, not ${use}`);
    return part.id;
  };
}

/** The table checked and its names and measures resolved; throws {@link TableError}. */
function readTable(json: unknown, materials: readonly MaterialDef[]): CityTable {
  const find = materialFinder(materials);
  const t = fields(json, 'the table', ['format', 'metresPerPixel', 'origin', 'ground', 'roofs', 'surfaces', 'styles', 'buildings']);
  if (t.format !== CITY_FORMAT) throw new TableError(`format is ${CITY_FORMAT} (this engine reads no other), not ${JSON.stringify(t.format)}`);
  if (t.metresPerPixel !== VOXEL_SIZE_M) throw new TableError(`metresPerPixel is ${VOXEL_SIZE_M}: a pixel is a column of the world`);
  if (!Array.isArray(t.origin) || t.origin.length !== 2) throw new TableError('origin is [x, z] metres');
  const [originX, originZ] = t.origin.map((v: unknown, i) => cells(v, `origin[${i}]`)) as [number, number];
  const positive = (n: number): boolean => n > 0;
  const g = fields(t.ground, 'ground', ['metresPerUnit'], ['offset']);
  const ground = { metresPerUnit: number(g.metresPerUnit, 'ground.metresPerUnit', positive, 'metres, above 0'), offset: g.offset === undefined ? 0 : number(g.offset, 'ground.offset', () => true, 'metres') };
  const roofMetresPerUnit = number(fields(t.roofs, 'roofs', ['metresPerUnit']).metresPerUnit, 'roofs.metresPerUnit', positive, 'metres, above 0');
  const surfaces = new Map<number, number>();
  const roads = new Set<number>();
  if (!isPlainObject(t.surfaces)) throw new TableError('surfaces is an object: a material name for each number');
  for (const [k, name] of Object.entries(t.surfaces)) {
    const n = Number(k);
    if (!Number.isInteger(n) || String(n) !== k || n < 0 || n > CITY_MAPS.surface.unitMax) throw new TableError(`surfaces: ${k} is no number of an 8-bit map`);
    surfaces.set(n, find(name, 'terrain', `surfaces.${k}`));
    if (/road|street/i.test(name as string)) roads.add(n);
  }
  if (!isPlainObject(t.styles)) throw new TableError('styles is an object: a style for each name');
  const styles = new Map<string, CityStyle>();
  for (const [name, v] of Object.entries(t.styles)) {
    const at = `styles.${name}`;
    const s = fields(v, at, ['groundFloor', 'storey', 'bay', 'window', 'wall', 'glass', 'roof']);
    const w = fields(s.window, `${at}.window`, ['width', 'height', 'sill']);
    // A storey is a slab and at least the rows of a door over it.
    const style: CityStyle = {
      groundFloor: cells(s.groundFloor, `${at}.groundFloor`, 5),
      storey: cells(s.storey, `${at}.storey`, 5),
      bay: cells(s.bay, `${at}.bay`, 1),
      window: { width: cells(w.width, `${at}.window.width`, 1), height: cells(w.height, `${at}.window.height`, 1), sill: cells(w.sill, `${at}.window.sill`, 0) },
      wall: find(s.wall, 'construction', `${at}.wall`),
      glass: find(s.glass, 'construction', `${at}.glass`),
      roof: find(s.roof, 'construction', `${at}.roof`),
    };
    if (style.window.width > style.bay) throw new TableError(`${at}: a window is wider than its bay`);
    if (style.window.sill + style.window.height > Math.min(style.storey, style.groundFloor)) throw new TableError(`${at}: a window reaches over its storey`);
    styles.set(name, style);
  }
  if (!Array.isArray(t.buildings)) throw new TableError('buildings is a list');
  const buildings = new Map<number, CityTableBuilding>();
  for (const [i, v] of t.buildings.entries()) {
    const at = `buildings[${i}]`;
    const b = fields(v, at, ['id', 'style', 'interior'], ['door']);
    const id = number(b.id, `${at}.id`, (n) => Number.isInteger(n) && n >= 1 && n <= CITY_MAPS.buildings.unitMax, `a number 1 … ${CITY_MAPS.buildings.unitMax}`);
    if (buildings.has(id)) throw new TableError(`${at}: building ${id} is listed twice`);
    if (typeof b.style !== 'string' || !styles.has(b.style)) throw new TableError(`${at}.style: the table has no style ${JSON.stringify(b.style)}`);
    if (b.interior !== 'closed' && b.interior !== 'open') throw new TableError(`${at}.interior is "closed" or "open"`);
    const door = b.door;
    if (door !== undefined && (!Array.isArray(door) || door.length !== 2 || !door.every((n) => Number.isInteger(n) && n >= 0))) throw new TableError(`${at}.door is a pixel [x, y] of the maps`);
    buildings.set(id, { id, style: b.style, open: b.interior === 'open', door: door === undefined ? null : [door[0], door[1]] });
  }
  return { originX, originZ, ground, roofMetresPerUnit, surfaces, roads, styles, buildings };
}

/** One map's samples, whole. */
async function readMap<A extends Uint16Array | Uint8Array>(source: HeightSource, out: A): Promise<A> {
  for (let y = 0; y < source.height; y += HEIGHTMAP_PASS_ROWS) out.set(await source.rows(y, Math.min(HEIGHTMAP_PASS_ROWS, source.height - y)), y * source.width);
  return out;
}

/** A fault of the maps: said once, with where it is first found and how many pixels or buildings have it. */
class Faults {
  private readonly found = new Map<string, { first: string; times: number }>();

  add(what: string, first: () => string): void {
    const f = this.found.get(what);
    if (f === undefined) this.found.set(what, { first: first(), times: 1 });
    else f.times++;
  }

  lines(): string[] {
    return [...this.found].map(([what, f]) => `${what}: ${f.first}${f.times > 1 ? ` (and ${f.times - 1} more)` : ''}`);
  }
}

/** The four maps and the table of a folder of the game folder, checked; nothing of the world is touched. */
export async function readCity(gameDir: string, folder: string, materials: readonly MaterialDef[], open: HeightmapOpen): Promise<{ readonly ok: true; readonly city: CitySource } | Refused> {
  const pathOf = (file: string): string => join(gameDir, ...folder.split('/'), file);
  let table: CityTable;
  const digest = createHash('sha256');
  try {
    const bytes = readFileSync(pathOf(CITY_TABLE_FILE));
    digest.update(bytes);
    table = readTable(JSON.parse(bytes.toString('utf8')) as unknown, materials);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== undefined) return refuse('city_unreadable', 'validation', `${folder}/${CITY_TABLE_FILE} is not in the game folder`, '/args/folder');
    return invalid(`${CITY_TABLE_FILE}: ${(e as Error).message}`);
  }
  const sources = new Map<CityMapName, HeightSource>();
  try {
    for (const name of Object.keys(CITY_MAPS) as CityMapName[]) {
      const { file, unitMax } = CITY_MAPS[name];
      let s: HeightSource;
      try {
        s = await open(gameDir, { image: `${folder}/${file}` });
      } catch (e) {
        if (e instanceof HeightmapUnreadable) return refuse('city_unreadable', 'validation', e.message, '/args/folder');
        throw e;
      }
      sources.set(name, s);
      if (s.format !== 'png' || s.unitMax !== unitMax) return invalid(`${file} is a grey PNG of ${unitMax === 255 ? 8 : 16} bits a pixel`);
      const first = sources.get('ground')!;
      if (s.width !== first.width || s.height !== first.height) return invalid(`${file} is ${s.width} × ${s.height} pixels, ${CITY_MAPS.ground.file} ${first.width} × ${first.height}: the four maps have one size`);
      if (Math.max(s.width, s.height) > CITY_MAP_SIDE_MAX) return invalid(`the maps are ${s.width} × ${s.height} pixels: at most ${CITY_MAP_SIDE_MAX} a side (${CITY_MAP_SIDE_MAX * VOXEL_SIZE_M} m)`);
      digest.update(fileSha256(pathOf(file)));
    }
    const { width, height } = sources.get('ground')!;
    const n = width * height;
    const ground = await readMap(sources.get('ground')!, new Uint16Array(n));
    const ids = await readMap(sources.get('buildings')!, new Uint16Array(n));
    const roofs = await readMap(sources.get('roofs')!, new Uint16Array(n));
    const surface = await readMap(sources.get('surface')!, new Uint8Array(n));
    const checked = checkMaps({ table, width, height, ground, ids, roofs, surface });
    if (!checked.ok) return checked;
    return { ok: true, city: { table, width, height, ground, ids, roofs, surface, under: checked.under, columns: checked.columns, digest: digest.digest('hex') } };
  } finally {
    for (const s of sources.values()) await s.close();
  }
}

/** The maps held against the table; the roofs' samples become rows on the way. */
function checkMaps(c: Pick<CitySource, 'table' | 'width' | 'height' | 'ground' | 'ids' | 'roofs' | 'surface'>): { readonly ok: true; readonly under: Int32Array; readonly columns: Uint32Array } | Refused {
  const { table, width, ground, ids, roofs, surface } = c;
  const faults = new Faults();
  const at = (k: number): string => `pixel [${k % width}, ${Math.floor(k / width)}]`;
  const under = new Int32Array(CITY_MAPS.buildings.unitMax + 1).fill(-1);
  const columns = new Uint32Array(CITY_MAPS.buildings.unitMax + 1);
  const uneven = new Set<number>();
  /** Whole rows of a roof sample over a style's ground floor (null: not a whole number of storeys). */
  const rowsOf = new Map<string, number | null>();
  for (let k = 0; k < ids.length; k++) {
    if (!table.surfaces.has(surface[k]!)) faults.add(`${CITY_MAPS.surface.file} holds numbers the table's surfaces lack`, () => `${surface[k]} at ${at(k)}`);
    const id = ids[k]!;
    const roof = roofs[k]!;
    if (id === 0) {
      if (roof !== 0) faults.add('a roof height where no building stands', () => at(k));
      continue;
    }
    columns[id]!++;
    const b = table.buildings.get(id);
    if (b === undefined) {
      if (columns[id] === 1) faults.add(`${CITY_MAPS.buildings.file} holds buildings the table lacks`, () => `${id} at ${at(k)}`);
      continue;
    }
    if (under[id] === -1) under[id] = ground[k]!;
    else if (under[id] !== ground[k] && !uneven.has(id)) {
      uneven.add(id);
      faults.add('the ground under a building is not level', () => `building ${id} at ${at(k)}`);
    }
    if (roof === 0) {
      faults.add('a building without a roof height', () => `building ${id} at ${at(k)}`);
      continue;
    }
    const key = `${b.style}:${roof}`;
    let rows = rowsOf.get(key);
    if (rows === undefined) {
      const s = table.styles.get(b.style)!;
      const storeys = ((roof * table.roofMetresPerUnit) / VOXEL_SIZE_M - s.groundFloor) / s.storey;
      const whole = Math.round(storeys);
      rowsOf.set(key, (rows = whole >= 0 && Math.abs(storeys - whole) < 1e-6 ? s.groundFloor + whole * s.storey : null));
    }
    if (rows === null) faults.add('a roof that is not at a whole storey', () => `building ${id} (${b.style}) at ${at(k)}, ${(roof * table.roofMetresPerUnit).toFixed(2)} m over its ground floor`);
    else roofs[k] = rows;
  }
  for (const id of table.buildings.keys()) if (columns[id] === 0) faults.add(`buildings of the table that ${CITY_MAPS.buildings.file} lacks`, () => String(id));
  const lines = faults.lines();
  return lines.length > 0 ? invalid(`the maps do not agree with ${CITY_TABLE_FILE}: ${lines.join('; ')}`) : { ok: true, under, columns };
}
