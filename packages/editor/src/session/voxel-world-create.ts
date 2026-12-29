/**
 * The Inspector's **New world…** for a voxel world object: the form (a name,
 * an empty or flat start, the flat ground's height, terrain material and
 * size) read into the `createVoxelWorld` command MCP sends too, and the two
 * commands it takes: the world made, then the object's `voxelWorld` pointed
 * at it. The ground is a square of the size centred on the world's origin.
 *
 * Pure but for the host it is given.
 */
import { VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';
import type { CityView } from './city-import';
import type { BiomeMapView } from './heightmap-import';

/** What the form holds. */
export interface NewWorldForm {
  readonly name: string;
  readonly start: 'empty' | 'flat';
  /** Metres: the flat ground's surface. */
  readonly height: number;
  /** The flat ground's voxel material id (a terrain one; null: none chosen). */
  readonly material: number | null;
  /** Metres: the side of the flat ground's square. */
  readonly size: number;
}

/** The form as it opens: flat ground 256 m a side at height 0 in the first terrain material (empty when there is none). */
export function newWorldForm(terrain: readonly { readonly id: number }[], taken: readonly string[] = []): NewWorldForm {
  let n = 1;
  while (taken.includes(`world-${n}`)) n++;
  const first = [...terrain].sort((a, b) => a.id - b.id)[0];
  return { name: `world-${n}`, start: first === undefined ? 'empty' : 'flat', height: 0, material: first?.id ?? null, size: 256 };
}

/** The command's args from the form, or why the form cannot be sent. */
export function newWorldArgs(f: NewWorldForm): { ok: true; args: { world: string; start?: Record<string, unknown> } } | { ok: false; why: string } {
  if (!VOXEL_WORLD_NAME_RE.test(f.name)) return { ok: false, why: 'A world name is lower-case letters, digits, - and _ (up to 64), starting with a letter or digit.' };
  if (f.start === 'empty') return { ok: true, args: { world: f.name } };
  if (f.material === null) return { ok: false, why: 'Flat ground needs a terrain voxel material: give a material a voxel part with use "terrain" first.' };
  if (!Number.isFinite(f.height) || !Number.isInteger(f.height / VOXEL_SIZE_M)) return { ok: false, why: `The height is metres in steps of ${VOXEL_SIZE_M} m.` };
  if (!Number.isInteger(f.size) || f.size < 1) return { ok: false, why: 'The size is whole metres, at least 1.' };
  const h = f.size / 2;
  return { ok: true, args: { world: f.name, start: { kind: 'flat', height: f.height, material: f.material, min: [-h, -h], max: [h, h] } } };
}

/** What sending takes: one command at a time (the editor's client), its refusal's code and message when refused. */
export interface NewWorldHost {
  /** A command sent; a biome map's import answers its colour report, a city's what it made. */
  command(op: string, args: Record<string, unknown>): Promise<{ ok: true; biomeMap?: BiomeMapView; city?: CityView } | { ok: false; code?: string; message?: string }>;
}

/**
 * Makes the world and sets the object's `voxelWorld.world` to it (its other settings kept): one `createVoxelWorld`,
 * then one `setComponent`. Answers why not (null: both applied); a refused create sends nothing more.
 */
export async function makeNewWorld(host: NewWorldHost, entityId: string, component: Readonly<Record<string, unknown>>, form: NewWorldForm): Promise<string | null> {
  const a = newWorldArgs(form);
  if (!a.ok) return a.why;
  const made = await host.command('createVoxelWorld', a.args);
  if (!made.ok) return made.code === 'world_exists' ? `A world named ${form.name} is there already: choose another name.` : `New world: ${made.message ?? made.code ?? 'refused'}`;
  const set = await host.command('setComponent', { entityId, component: 'voxelWorld', value: { ...component, world: form.name } });
  return set.ok ? null : `World ${form.name} made, but the object was not pointed at it: ${set.message ?? set.code ?? 'refused'}`;
}
