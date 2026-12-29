/**
 * A city as maps (`importCity`): a folder of the game holding four images of
 * one size, 0.5 m a pixel, the first row north, and the table that says what
 * their numbers mean:
 *
 * - `ground.png`: the ground's height;
 * - `buildings.png`: the number of the building standing there (0: none);
 * - `roofs.png`: the roof's height there over its building's ground floor;
 * - `surface.png`: the number of the ground's surface (road, pavement, …);
 * - `city.json`: `{format, metresPerPixel, origin, ground, roofs, surfaces,
 *   styles, buildings}`.
 *
 * This module reads and checks the table, turns its metres into cells, and
 * finds the voxel material each of its names takes; city-write.ts reads the
 * images and writes the cells. A number in the building and surface images is
 * a name, never a shade, so only lossless integer images are taken.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { resolvedVoxelParts, voxelUseTakesKit, type MaterialDef } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { MATERIAL_ID_MAX, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { projectPath } from './heightmap-source';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** The table's file, and the images beside it. */
export const CITY_TABLE_FILE = 'city.json';
export const CITY_IMAGES = Object.freeze({ ground: 'ground.png', buildings: 'buildings.png', roofs: 'roofs.png', surface: 'surface.png' } as const);
export type CityImage = keyof typeof CITY_IMAGES;

/** The table's format this reads. */
export const CITY_FORMAT = 1;
/** The largest building and surface numbers their images hold (16 and 8 bits). */
const BUILDING_NUMBER_MAX = 0xffff;
const SURFACE_NUMBER_MAX = 0xff;
/** The largest table read (a row a building, 65,535 of them, is a few megabytes). */
const CITY_TABLE_BYTES_MAX = 16 * 1024 * 1024;
/** The lowest storey: a floor and the 2 m a player stands in. */
const STOREY_MIN_CELLS = 5;
/** The tallest storey and widest bay. */
const STYLE_CELLS_MAX = 128;

/** A style in cells, its materials the voxel ids its names took. */
export interface CityStyle {
  readonly groundFloor: number;
  readonly storey: number;
  /** A window repeats every so many cells along a wall. */
  readonly bay: number;
  readonly window: { readonly width: number; readonly height: number; readonly sill: number };
  readonly wall: number;
  readonly glass: number;
  readonly roof: number;
}

/** A building of the table. */
export interface CityBuilding {
  readonly id: number;
  readonly style: string;
  /** Floors and air behind its walls, and a door; else it is solid. */
  readonly open: boolean;
  /** The pixel of its outside wall its door stands at (absent: found, beside the nearest road). */
  readonly door?: readonly [number, number];
}

/** What a name of the table is for: the ground's surfaces take terrain materials, a building's parts construction or terrain ones. */
export type CityMaterialUse = 'surface' | 'building';

/** The table as read: metres in cells, names still names. */
export interface CityTable {
  readonly origin: readonly [number, number];
  readonly ground: { readonly metresPerUnit: number; readonly offset: number };
  readonly roofs: { readonly metresPerUnit: number };
  readonly surfaces: ReadonlyMap<number, string>;
  readonly styles: ReadonlyMap<string, Omit<CityStyle, 'wall' | 'glass' | 'roof'> & { readonly wall: string; readonly glass: string; readonly roof: string }>;
  readonly buildings: readonly CityBuilding[];
}

/** A city ready to be written: plain data, for the thread that writes it. */
export interface CityPlan {
  readonly folder: string;
  readonly origin: readonly [number, number];
  readonly ground: { readonly metresPerUnit: number; readonly offset: number };
  readonly roofs: { readonly metresPerUnit: number };
  /** Surface number → voxel material id. */
  readonly surfaces: ReadonlyMap<number, number>;
  /** The surface numbers named as roads (a door looks for the nearest). */
  readonly roads: readonly number[];
  readonly styles: ReadonlyMap<string, CityStyle>;
  readonly buildings: readonly CityBuilding[];
  /** The material under the ground's top cells (null: each column's own surface). */
  readonly under: number | null;
}

type Refused = { readonly ok: false; readonly error: VoxelWorldError };
type Json = Record<string, unknown>;

class TableFault extends Error {}
const fault = (why: string): never => {
  throw new TableFault(why);
};

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const object = (v: unknown, at: string): Json => (isPlainObject(v) ? v : fault(`${at} is an object`));
const name = (v: unknown, at: string): string => (typeof v === 'string' && v.trim().length > 0 && v.length <= 128 ? v : fault(`${at} is a name`));
const above0 = (v: unknown, at: string): number => (finite(v) && v > 0 ? v : fault(`${at} is above 0`));

/** Metres as whole cells between `min` and `max`. */
function cells(v: unknown, at: string, min: number, max: number): number {
  const n = finite(v) ? v / VOXEL_SIZE_M : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : fault(`${at} is ${min * VOXEL_SIZE_M} … ${max * VOXEL_SIZE_M} m in steps of ${VOXEL_SIZE_M} m`);
}

/** Whether both are whole cells: a map's corner lies on the world's cells. */
const onCells = (o: readonly unknown[]): boolean => o.length === 2 && o.every((v) => finite(v) && Number.isInteger(v / VOXEL_SIZE_M));

function readStyle(v: unknown, at: string): CityTable['styles'] extends ReadonlyMap<string, infer S> ? S : never {
  const s = object(v, at);
  const w = object(s.window, `${at}.window`);
  const storey = cells(s.storey, `${at}.storey`, STOREY_MIN_CELLS, STYLE_CELLS_MAX);
  const bay = cells(s.bay, `${at}.bay`, 1, STYLE_CELLS_MAX);
  const sill = cells(w.sill, `${at}.window.sill`, 0, storey - 1);
  return {
    groundFloor: cells(s.groundFloor, `${at}.groundFloor`, STOREY_MIN_CELLS, STYLE_CELLS_MAX),
    storey,
    bay,
    window: { width: cells(w.width, `${at}.window.width`, 1, bay), height: cells(w.height, `${at}.window.height`, 1, storey - sill), sill },
    wall: name(s.wall, `${at}.wall`),
    glass: name(s.glass, `${at}.glass`),
    roof: name(s.roof, `${at}.roof`),
  };
}

/** The table's checks; throws a {@link TableFault} saying the field and what it takes. Fields it does not know are left alone: a later format's extras do not stop an import. */
function readTable(v: unknown): CityTable {
  const t = object(v, 'the table');
  if (t.format !== CITY_FORMAT) fault(`format is ${CITY_FORMAT} (not ${JSON.stringify(t.format)})`);
  if (t.metresPerPixel !== VOXEL_SIZE_M) fault(`metresPerPixel is ${VOXEL_SIZE_M}: a pixel is a voxel column`);
  const origin = t.origin ?? [0, 0];
  if (!Array.isArray(origin) || !onCells(origin)) fault(`origin is [x, z] metres in steps of ${VOXEL_SIZE_M}`);
  const g = object(t.ground, 'ground');
  if (g.offset !== undefined && !finite(g.offset)) fault('ground.offset is metres');
  const surfaces = new Map<number, string>();
  for (const [k, n] of Object.entries(object(t.surfaces, 'surfaces'))) {
    const id = Number(k);
    if (!Number.isInteger(id) || id < 0 || id > SURFACE_NUMBER_MAX || String(id) !== k) fault(`surfaces.${k}: a surface number is 0 … ${SURFACE_NUMBER_MAX}`);
    surfaces.set(id, name(n, `surfaces.${k}`));
  }
  const styles = new Map(Object.entries(object(t.styles, 'styles')).map(([k, s]) => [k, readStyle(s, `styles.${k}`)] as const));
  if (!Array.isArray(t.buildings)) fault('buildings is a list');
  const seen = new Set<number>();
  const buildings = (t.buildings as unknown[]).map((e, i): CityBuilding => {
    const at = `buildings[${i}]`;
    const b = object(e, at);
    const id = b.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || id > BUILDING_NUMBER_MAX) return fault(`${at}.id is 1 … ${BUILDING_NUMBER_MAX}`);
    if (seen.has(id)) fault(`${at}: building ${id} is listed twice`);
    seen.add(id);
    const style = name(b.style, `${at}.style`);
    if (!styles.has(style)) fault(`${at}.style: the table has no style ${style}`);
    if (b.interior !== undefined && b.interior !== 'closed' && b.interior !== 'open') fault(`${at}.interior is closed or open`);
    const d = b.door;
    if (d !== undefined && (!Array.isArray(d) || d.length !== 2 || !d.every((n) => Number.isInteger(n) && n >= 0))) fault(`${at}.door is the [column, row] of a pixel`);
    return { id, style, open: b.interior === 'open', ...(d !== undefined ? { door: [(d as number[])[0]!, (d as number[])[1]!] as const } : {}) };
  });
  return {
    origin: [(origin as number[])[0]!, (origin as number[])[1]!],
    ground: { metresPerUnit: above0(g.metresPerUnit, 'ground.metresPerUnit'), offset: (g.offset as number | undefined) ?? 0 },
    roofs: { metresPerUnit: above0(object(t.roofs, 'roofs').metresPerUnit, 'roofs.metresPerUnit') },
    surfaces,
    styles,
    buildings,
  };
}

/** A city's table read from its folder in the game folder, or why not (`at`: where the folder sits in the arguments). */
export function readCityTable(gameDir: string, folder: unknown, at: string): { ok: true; folder: string; table: CityTable } | Refused {
  if (!projectPath(folder)) return refuse('invalid_request', 'validation', "folder is the maps' folder in the game folder (relative, `/` between names, no `..` or hidden name)", at);
  const file = `${folder}/${CITY_TABLE_FILE}`;
  let text: string;
  try {
    const path = realpathSync(join(gameDir, ...folder.split('/'), CITY_TABLE_FILE));
    if (!path.startsWith(realpathSync(gameDir) + sep)) return refuse('city_unreadable', 'validation', `${file} is not inside the game folder`, at);
    if (statSync(path).size > CITY_TABLE_BYTES_MAX) return refuse('city_unreadable', 'validation', `${file} is over ${CITY_TABLE_BYTES_MAX} bytes`, at);
    text = readFileSync(path, 'utf8');
  } catch {
    return refuse('city_unreadable', 'validation', `${file} is not in the game folder`, at);
  }
  try {
    return { ok: true, folder, table: readTable(JSON.parse(text)) };
  } catch (e) {
    if (e instanceof TableFault || e instanceof SyntaxError) return refuse('city_unreadable', 'validation', `${file}: ${e.message}`, at);
    throw e;
  }
}

/** Every material name of a table with what it is for (a name both a surface and a building's part take is a surface's). */
export function cityMaterialNames(t: CityTable): Map<string, CityMaterialUse> {
  const out = new Map<string, CityMaterialUse>();
  for (const s of t.styles.values()) for (const n of [s.wall, s.glass, s.roof]) out.set(n, 'building');
  for (const n of t.surfaces.values()) out.set(n, 'surface');
  return out;
}

/** A name as it is compared: letters and digits only, lower case (`Office wall`, `office_wall` and `office-wall` are one). */
const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The project's solid voxel materials a city's names can take. */
interface SolidMaterial {
  readonly id: number;
  readonly terrain: boolean;
  readonly names: readonly string[];
}
function solidMaterials(materials: readonly MaterialDef[]): SolidMaterial[] {
  const parts = resolvedVoxelParts(materials);
  return materials.flatMap((m) => {
    const v = parts.get(m.materialId);
    return v === undefined || v.use === undefined || !voxelUseTakesKit(v.use) ? [] : [{ id: v.id, terrain: v.use === 'terrain', names: [plain(m.materialId), plain(m.name)] }];
  });
}

/** The voxel material each name takes: the one given, else the project's material of that name (null: none fits). */
export function matchCityMaterials(names: ReadonlyMap<string, CityMaterialUse>, materials: readonly MaterialDef[], given: Readonly<Record<string, number>> = {}): Map<string, number | null> {
  const solid = solidMaterials(materials);
  const out = new Map<string, number | null>();
  for (const [n, use] of names) {
    const own = Object.hasOwn(given, n) ? given[n]! : undefined;
    const fits = (m: SolidMaterial): boolean => use === 'building' || m.terrain;
    out.set(n, own ?? solid.find((m) => fits(m) && m.names.includes(plain(n)))?.id ?? null);
  }
  return out;
}

/** What a command says of the materials. */
export interface CityMaterialArgs {
  readonly materials: Readonly<Record<string, number>>;
  readonly under: number | null;
}

/** The materials' fields of a command read, or why not. */
export function parseCityMaterials(o: Json, at: string): { ok: true; args: Partial<CityMaterialArgs> } | Refused {
  const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MATERIAL_ID_MAX;
  if (o.materials !== undefined) {
    if (!isPlainObject(o.materials)) return refuse('invalid_request', 'validation', 'materials is { <a name of the table>: voxel material id }', `${at}/materials`);
    for (const [k, v] of Object.entries(o.materials)) if (!isId(v)) return refuse('invalid_request', 'validation', `materials.${k} is a voxel material id 1 … ${MATERIAL_ID_MAX}`, `${at}/materials/${k}`);
  }
  if (o.under !== undefined && o.under !== null && !isId(o.under)) return refuse('invalid_request', 'validation', `under is a voxel material id 1 … ${MATERIAL_ID_MAX}, or null (each column's own surface)`, `${at}/under`);
  return { ok: true, args: { ...(o.materials !== undefined ? { materials: o.materials as Record<string, number> } : {}), ...(o.under !== undefined ? { under: o.under as number | null } : {}) } };
}

/**
 * The plan the maps are written from: every name bound to a voxel material (all that take none are named at once),
 * each checked to be the project's and of a use its cells can have.
 */
export function cityPlan(folder: string, t: CityTable, origin: readonly [number, number], given: CityMaterialArgs, materials: readonly MaterialDef[], at: string): { ok: true; plan: CityPlan; materials: Record<string, number> } | Refused {
  const names = cityMaterialNames(t);
  const stray = Object.keys(given.materials).find((n) => !names.has(n));
  if (stray !== undefined) return refuse('invalid_request', 'validation', `the city names no material ${stray} (it names ${[...names.keys()].join(', ')})`, `${at}/materials/${stray}`);
  const bound = matchCityMaterials(names, materials, given.materials);
  const missing = [...bound].filter(([, id]) => id === null).map(([n]) => n);
  if (missing.length > 0) return refuse('material_not_found', 'validation', `no voxel material for ${missing.join(', ')}: name each one's voxel id in materials, or give the project a material of that name (a surface's use is terrain)`, `${at}/materials`);
  const solid = new Map(solidMaterials(materials).map((m) => [m.id, m]));
  const wrong = (id: number, terrain: boolean, path: string): Refused | null => {
    const m = solid.get(id);
    if (m === undefined) return refuse('material_not_found', 'validation', `the project has no solid voxel material ${id}`, path);
    return terrain && !m.terrain ? refuse('material_not_terrain', 'validation', `voxel material ${id} is not terrain: the ground takes a material whose voxel use is terrain`, path) : null;
  };
  for (const [n, id] of bound) {
    const no = wrong(id!, names.get(n) === 'surface', `${at}/materials/${n}`);
    if (no !== null) return no;
  }
  if (given.under !== null) {
    const no = wrong(given.under, true, `${at}/under`);
    if (no !== null) return no;
  }
  const id = (n: string): number => bound.get(n)!;
  const plan: CityPlan = {
    folder,
    origin,
    ground: t.ground,
    roofs: t.roofs,
    surfaces: new Map([...t.surfaces].map(([k, n]) => [k, id(n)])),
    roads: [...t.surfaces].filter(([, n]) => /road|street/i.test(n)).map(([k]) => k),
    styles: new Map([...t.styles].map(([k, s]) => [k, { ...s, wall: id(s.wall), glass: id(s.glass), roof: id(s.roof) }])),
    buildings: t.buildings,
    under: given.under,
  };
  return { ok: true, plan, materials: Object.fromEntries([...bound].map(([n, v]) => [n, v!])) };
}

/** An origin given with the command, checked (absent: the table's). */
export function parseCityOrigin(v: unknown, at: string): { ok: true; origin: readonly [number, number] | null } | Refused {
  if (v === undefined) return { ok: true, origin: null };
  return Array.isArray(v) && onCells(v) ? { ok: true, origin: [v[0] as number, v[1] as number] } : refuse('invalid_request', 'validation', `origin is [x, z] metres in steps of ${VOXEL_SIZE_M}: where the maps' north-west corner lies`, `${at}/origin`);
}
