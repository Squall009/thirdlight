/**
 * The Inspector's **Import city…** for a voxel world object: the form (the
 * folder of a city's maps, a new world or the object's own, a voxel material
 * for each name of the city's table, the material under the ground) read
 * into the commands MCP sends too: `createVoxelWorld` for a new world, then
 * `importCity`. The names and the project's material each would take are the
 * backend's own read of the table (`queryVoxels {city}`); only what the form
 * changes is sent, so a city imported again keeps what its layer has.
 *
 * Seen from far, a wall keeps its windows only in bricks as fine as they are,
 * so the form also sets the object's brick bake to the finest (a box to
 * leave it as it is).
 *
 * Pure but for the host it is given.
 */
import { VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';

/** What the form holds. */
export interface CityForm {
  /** A new world (named `name`), or the world the object names. */
  readonly target: 'new' | 'this';
  readonly name: string;
  /** The maps' folder in the game folder. */
  readonly folder: string;
  /** The voxel material picked for a name of the table (a name left out takes its match). */
  readonly materials: Readonly<Record<string, number>>;
  /** The terrain material under the ground's top metre (null: as the layer has it, or each column's own surface). */
  readonly under: number | null;
  /** Bake the world's far bricks as fine as its cells: distant windows. */
  readonly fine: boolean;
}

/** The backend's read of a city's table (`queryVoxels {city}`). */
export interface CityRead {
  readonly origin: readonly [number, number];
  readonly buildings: number;
  readonly open: number;
  readonly styles: readonly string[];
  readonly materials: ReadonlyArray<{ readonly name: string; readonly use: 'surface' | 'building'; readonly material: number | null }>;
}

/** An import's report as it is answered (`city`). */
export interface CityView {
  readonly width: number;
  readonly height: number;
  readonly buildings: number;
  readonly open: number;
  readonly highest: number;
  readonly warnings: ReadonlyArray<{ readonly message: string; readonly count: number; readonly buildings: readonly number[] }>;
}

/** The form as it opens: a new world of a name not taken. */
export function cityForm(taken: readonly string[] = []): CityForm {
  let n = 1;
  while (taken.includes(`city-${n}`)) n++;
  return { target: 'new', name: `city-${n}`, folder: '', materials: {}, under: null, fine: true };
}

/** The folder a picked file lies in ('' for the game folder itself, which holds no city). */
export const folderOf = (path: string): string => path.split('/').slice(0, -1).join('/');

/** The names of the table that would take no material as the form stands. */
export function unmatchedNames(f: CityForm, read: CityRead): string[] {
  return read.materials.filter((m) => m.material === null && !Object.hasOwn(f.materials, m.name)).map((m) => m.name);
}

/** The import's arguments but its world, or why the form cannot be sent (`read`: the folder's table, null while it is not read). */
export function cityFields(f: CityForm, read: CityRead | null): { ok: true; fields: Record<string, unknown> } | { ok: false; why: string } {
  if (f.target === 'new' && !VOXEL_WORLD_NAME_RE.test(f.name)) return { ok: false, why: 'A world name is lower-case letters, digits, - and _ (up to 64), starting with a letter or digit.' };
  if (f.folder.trim() === '') return { ok: false, why: "Pick the folder of the city's maps: any of its pictures." };
  if (read === null) return { ok: false, why: "The city's table has not been read yet." };
  // This world may hold the city already, and its layer the materials: the import answers then.
  const missing = f.target === 'new' ? unmatchedNames(f, read) : [];
  if (missing.length > 0) return { ok: false, why: `Pick a material for ${missing.join(', ')}.` };
  const names = new Set(read.materials.map((m) => m.name));
  const materials = Object.fromEntries(Object.entries(f.materials).filter(([n]) => names.has(n)));
  return { ok: true, fields: { folder: f.folder.trim(), ...(Object.keys(materials).length > 0 ? { materials } : {}), ...(f.under !== null ? { under: f.under } : {}) } };
}

/** The table's lines for the form. */
export function cityReadLines(r: CityRead): string[] {
  return [`${r.buildings.toLocaleString('en')} buildings in ${r.styles.length} style${r.styles.length === 1 ? '' : 's'}${r.open > 0 ? `, ${r.open} open inside` : ''}`, `its north-west corner at x ${r.origin[0]}, z ${r.origin[1]} m`];
}

/** The report's lines: what was built, then each warning with the buildings it names. */
export function cityReportLines(r: CityView): string[] {
  const size = `${r.width * VOXEL_SIZE_M} × ${r.height * VOXEL_SIZE_M} m`;
  return [
    `${r.buildings.toLocaleString('en')} buildings over ${size}, the highest ${r.highest} m`,
    ...r.warnings.map((w) => `${w.count.toLocaleString('en')} ${w.message}${w.buildings.length > 0 ? ` (building ${w.buildings.join(', ')}${w.count > w.buildings.length ? ', …' : ''})` : ''}`),
  ];
}

/** What sending takes: one command at a time, and the table's read. */
export interface CityHost {
  command(op: string, args: Record<string, unknown>): Promise<{ ok: true; city?: CityView } | { ok: false; code?: string; message?: string }>;
  readCity(folder: string): Promise<{ ok: true; read: CityRead } | { ok: false; message: string }>;
}

/**
 * Sends the form. A new world is made empty and the object pointed at it, then the city imported, so an import refused
 * leaves the object on a world the next try goes into (`into`: the world it went to). Answers why not (null: done); the
 * import's report goes to `report`.
 */
export async function sendCity(host: CityHost, entityId: string, component: Readonly<Record<string, unknown>>, world: string, form: CityForm, read: CityRead | null, report?: (r: CityView) => void): Promise<{ why: string | null; into: string }> {
  const f = cityFields(form, read);
  if (!f.ok) return { why: f.why, into: world };
  const said = (r: { code?: string; message?: string }): string => r.message ?? r.code ?? 'refused';
  const into = form.target === 'new' ? form.name : world;
  if (form.target === 'new') {
    const made = await host.command('createVoxelWorld', { world: into });
    if (!made.ok) return { why: made.code === 'world_exists' ? `A world named ${into} is there already: choose another name.` : `City: ${said(made)}`, into: world };
  }
  const { bakeLevel: was, ...rest } = component;
  const value = { ...rest, world: into, ...(form.fine ? { bakeLevel: VOXEL_SIZE_M } : was !== undefined ? { bakeLevel: was } : {}) };
  if (form.target === 'new' || (form.fine && was !== VOXEL_SIZE_M)) {
    const set = await host.command('setComponent', { entityId, component: 'voxelWorld', value });
    if (!set.ok) return { why: `${form.target === 'new' ? `World ${into} made, but the object was not pointed at it` : 'The world was not set to its finest bricks'}: ${said(set)}`, into: world };
  }
  const done = await host.command('importCity', { world: into, ...f.fields });
  if (!done.ok) return { why: `City: ${said(done)}`, into };
  if (done.city !== undefined) report?.(done.city);
  return { why: null, into };
}
