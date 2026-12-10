/**
 * Whether a project command's change can reach what the voxel follow-ups
 * read, decided from the objects it names rather than by comparing every
 * scene before and after it: once a project holds a structure, a stamped
 * object or a world that grows plants, every command goes through the
 * structures' path (structure-commands.ts), and most of them (a camera or a
 * light moved, a group renamed) write no voxel, no overlay and no plant.
 *
 * What the follow-ups read of the scenes: the objects holding a voxel world,
 * a structure, a water or fog body, a structure's opening prop, a spline that
 * writes voxels, and the stamped objects (their world place follows every
 * ancestor). A change of an object is quiet when neither the object nor any
 * object under it, before or after the command, is one of those; anything
 * else a command changes (the content block: materials, dressings, models; a
 * paste or a prefab) goes the whole way.
 */
import { isStampedObject } from '@thirdlight/project-model';

/** The components whose objects the voxel follow-ups read (a spline's only with its `voxels`). */
const VOXEL_COMPONENTS: readonly string[] = ['voxelWorld', 'voxelStructure', 'waterBody', 'fogBody', 'voxelPortal'];

/** The changes that name the objects they change; every other change goes the whole way. */
const OBJECT_CHANGES: ReadonlySet<string> = new Set(['setTransform', 'updateEntity', 'setComponent', 'moveEntities', 'createEntity']);

interface Ent {
  readonly id?: unknown;
  readonly parentId?: unknown;
  readonly static?: unknown;
  readonly components?: Readonly<Record<string, unknown>>;
}

/** Whether an object is one the voxel follow-ups read. */
function readsVoxels(e: Ent): boolean {
  const c = e.components;
  if (c === undefined || c === null) return false;
  if (VOXEL_COMPONENTS.some((k) => c[k] !== undefined)) return true;
  if ((c['spline'] as { voxels?: unknown } | undefined)?.voxels !== undefined) return true;
  return isStampedObject(e);
}

/** The ids of the objects the follow-ups read and of every object above one (whose change moves it). */
function voxelHolders(scenes: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  for (const sc of scenes) {
    const list = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(list)) continue;
    let parents: Map<string, string> | null = null;
    for (const e of list as Array<Ent | null>) {
      if (e === null || typeof e.id !== 'string' || !readsVoxels(e)) continue;
      parents ??= new Map((list as Array<Ent | null>).flatMap((x) => (x !== null && typeof x.id === 'string' && typeof x.parentId === 'string' ? [[x.id, x.parentId] as const] : [])));
      // Up the parents (a cycle is never stored; the bound keeps a damaged list from looping).
      let id: string | undefined = e.id;
      for (let n = 0; id !== undefined && !out.has(id) && n <= list.length; n++) {
        out.add(id);
        id = parents.get(id);
      }
    }
  }
  return out;
}

/** The object ids a change names (and its envelope's `entityId` / `entityIds`); null: a change that names none. */
function namedObjects(change: unknown, args: unknown): string[] | null {
  const c = change as { type?: unknown; id?: unknown; entity?: { id?: unknown }; children?: Array<{ id?: unknown }>; entities?: Array<{ id?: unknown }> } | null;
  if (c === null || typeof c.type !== 'string' || !OBJECT_CHANGES.has(c.type)) return null;
  const ids: unknown[] = [c.id, c.entity?.id, ...(c.children ?? []).map((x) => x.id), ...(c.entities ?? []).map((x) => x.id)];
  const a = args as { entityId?: unknown; entityIds?: unknown } | null;
  ids.push(a?.entityId, ...(Array.isArray(a?.entityIds) ? a.entityIds : []));
  const out = ids.filter((x): x is string => typeof x === 'string');
  return out.length === 0 ? null : out;
}

/**
 * Whether a command's change (its result's `change`, its envelope's `args`) leaves everything the voxel follow-ups
 * read as it was, given the scenes before and after it: then no structure, water, fog, overlay, plant or far field
 * work follows it.
 */
export function changeLeavesVoxels(change: unknown, args: unknown, before: readonly unknown[], after: readonly unknown[]): boolean {
  const ids = namedObjects(change, args);
  if (ids === null) return false;
  const was = voxelHolders(before);
  const now = voxelHolders(after);
  return ids.every((id) => !was.has(id) && !now.has(id));
}
