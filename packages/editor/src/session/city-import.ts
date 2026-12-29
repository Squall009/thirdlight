/**
 * The Inspector's **Import city…** for a voxel world object: the form (the
 * city's folder in the game folder, and whether it makes a new world or goes
 * into the world the object names) read into the commands MCP sends too:
 * `importCity`, after an empty `createVoxelWorld` for a new world (the object
 * then pointed at it). The import's answer, or why it was refused, is put into
 * lines for the form.
 *
 * Pure but for the host it is given.
 */
import { VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';

/** What the form holds. */
export interface CityForm {
  /** A new world (named `name`), or the world the object names. */
  readonly target: 'new' | 'this';
  readonly name: string;
  /** The city's folder: its path in the game folder. */
  readonly folder: string;
}

/** What an import made, as the backend answers it (`city`). */
export interface CityView {
  readonly width: number;
  readonly height: number;
  readonly buildings: number;
  readonly open: number;
  readonly doors: number;
  readonly stairs: number;
  readonly withoutDoor: readonly number[];
  readonly withoutStairs: readonly number[];
}

/** What sending takes: one command at a time. */
export interface CityHost {
  command(op: string, args: Record<string, unknown>): Promise<{ ok: true; city?: CityView } | { ok: false; code?: string; message?: string }>;
}

export const cityForm = (): CityForm => ({ target: 'new', name: 'city', folder: '' });

/** The folder of a file picked in it. */
export const folderOf = (path: string): string => path.split('/').slice(0, -1).join('/');

/** Why the form cannot be sent (null: it can). */
export function cityFormProblem(f: CityForm): string | null {
  if (f.target === 'new' && !VOXEL_WORLD_NAME_RE.test(f.name)) return 'A world name is lower-case letters, digits, - and _ (up to 64), starting with a letter or digit.';
  return f.folder.trim() === '' ? "Name the city's folder in the game folder." : null;
}

/** The import's lines: the ground it covers, its buildings, and the ones that lack a door or stairs. */
export function cityLines(c: CityView): string[] {
  const list = (ids: readonly number[]): string => `${ids.slice(0, 8).join(', ')}${ids.length > 8 ? ', …' : ''}`;
  return [
    `${c.width * VOXEL_SIZE_M} × ${c.height * VOXEL_SIZE_M} m, ${c.buildings} buildings, ${c.open} of them open`,
    ...(c.withoutDoor.length > 0 ? [`no wall takes a door: ${list(c.withoutDoor)}`] : []),
    ...(c.withoutStairs.length > 0 ? [`too narrow for stairs: ${list(c.withoutStairs)}`] : []),
  ];
}

/** Sends the form; answers why not (null: applied), what it made to `report`. A refused import into a new world takes the empty world away again. */
export async function sendCity(host: CityHost, entityId: string, component: Readonly<Record<string, unknown>>, world: string, f: CityForm, report?: (c: CityView) => void): Promise<string | null> {
  const problem = cityFormProblem(f);
  if (problem !== null) return problem;
  const into = f.target === 'new' ? f.name : world;
  if (f.target === 'new') {
    const made = await host.command('createVoxelWorld', { world: into });
    if (!made.ok) return made.code === 'world_exists' ? `A world named ${into} is there already: choose another name.` : `New world: ${made.message ?? made.code ?? 'refused'}`;
  }
  const done = await host.command('importCity', { world: into, folder: f.folder.trim() });
  if (!done.ok) {
    if (f.target === 'new') await host.command('deleteVoxelWorld', { world: into });
    return `City: ${done.message ?? done.code ?? 'refused'}`;
  }
  if (done.city !== undefined) report?.(done.city);
  if (f.target === 'this') return null;
  const set = await host.command('setComponent', { entityId, component: 'voxelWorld', value: { ...component, world: into } });
  return set.ok ? null : `World ${into} made, but the object was not pointed at it: ${set.message ?? set.code ?? 'refused'}`;
}
