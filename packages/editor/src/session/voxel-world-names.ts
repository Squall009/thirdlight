/**
 * The Inspector's **Rename world…** and **Delete a world…** for a voxel world
 * object: the commands MCP sends too (`renameVoxelWorld`, `deleteVoxelWorld`,
 * each one undo step), the forms read into them, and the backend's refusals
 * read into a line the person can act on. A rename points every object naming
 * the world at the new name itself; a delete is refused while any object of
 * any scene names the world, so the worlds offered for it are the project's
 * others (the backend's list, without the one this object names).
 *
 * Pure but for the host it is given.
 */
import { VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';

import type { NewWorldHost } from './voxel-world-create';

/** What the world menu sends and reads: one command at a time, and the project's world names. */
export interface WorldNamesHost extends NewWorldHost {
  /** The project's voxel worlds by name (its `voxels/` folders holding a world). */
  worlds(): Promise<readonly string[]>;
}

/** Why a new name cannot be sent (null: it can). */
export function renameProblem(current: string, name: string): string | null {
  if (!VOXEL_WORLD_NAME_RE.test(name)) return 'A world name is lower-case letters, digits, - and _ (up to 64), starting with a letter or digit.';
  if (name === current) return `The world is named ${current} already.`;
  return null;
}

/** Renames the world the object names (every object naming it follows): why not, or null when done. */
export async function renameWorld(host: NewWorldHost, current: string, name: string): Promise<string | null> {
  const problem = renameProblem(current, name);
  if (problem !== null) return problem;
  const r = await host.command('renameVoxelWorld', { world: current, to: name });
  if (r.ok) return null;
  return r.code === 'world_exists' ? `The name ${name} is taken (a world, or objects naming one): choose another.` : `Rename: ${r.message ?? r.code ?? 'refused'}`;
}

/** The worlds the delete offers: the project's, without the one this object names (it is named, so it cannot go), sorted. */
export function deletableWorlds(all: readonly string[], current: string): string[] {
  return [...new Set(all)].filter((w) => w !== current).sort();
}

/** The confirm's question for a world about to be deleted. */
export function deleteQuestion(world: string): string {
  return `Delete world ${world}? Its folder and far cache go; Undo brings them back as they were.`;
}

/** Deletes a world (sent only after the confirm): why not, or null when done. */
export async function deleteWorld(host: NewWorldHost, world: string): Promise<string | null> {
  const r = await host.command('deleteVoxelWorld', { world });
  if (r.ok) return null;
  return r.code === 'world_in_use' ? `World ${world} is still in use: ${r.message ?? 'objects name it'}` : `Delete: ${r.message ?? r.code ?? 'refused'}`;
}
