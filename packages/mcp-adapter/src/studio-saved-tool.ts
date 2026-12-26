/**
 * The part of `tl_studio` that is about what is saved in Studio, whether the
 * project has it or not: a short list of it, narrowed by words or by family,
 * and bringing one of it in, set up as it is meant to be used. What is built
 * or strewn with, or marks a surface, is used by commands of its own; an
 * agent is told which.
 */
import { savedMatching, type StudioAddReport, type StudioShelf } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import { isAborted, type BackendClient, type BackendResponse } from './backend-client';
import { cutLists, LISTED_MAX } from './short-lists';
import type { StudioToolAnswer } from './studio-answers';

/** The arguments that say what of it is listed, and those that say where one goes. */
export const STUDIO_SAVED_ARGUMENTS = ['search', 'family'] as const;
export const STUDIO_ADD_ARGUMENTS = ['folder', 'place'] as const;

/** What is saved in Studio, the newest first. */
export async function savedInStudio(client: BackendClient, projectId: string, { search = '', family }: Record<string, unknown>): Promise<StudioToolAnswer> {
  if (typeof search !== 'string' || (family !== undefined && typeof family !== 'string')) return { refused: 'search is a text of words, and family one of the families action "saved" counts' };
  const r = await client.studioSaved(projectId);
  if (!isPlainObject(r.body) || r.body['ok'] !== true) return { backend: r };
  const { families, game, assets } = r.body['shelf'] as StudioShelf;
  const wanted = family?.toLowerCase();
  if (wanted !== undefined && !families.some((f) => f.toLowerCase() === wanted)) return { refused: `nothing is saved in a family "${family!.slice(0, 64)}"; there is: ${families.join(', ') || 'nothing at all yet'}` };
  const fitting = savedMatching(assets, search).filter((a) => wanted === undefined || a.family.toLowerCase() === wanted);
  return {
    said: cutLists({
      ok: true,
      savedInStudio: assets.length,
      families: Object.fromEntries(families.map((f) => [f, assets.filter((a) => a.family === f).length])),
      thisGame: game,
      assets: fitting.map((a) => ({ name: a.name, sort: a.label, family: a.family, version: a.version, ...(a.game !== null ? { game: a.game } : {}), ...(a.here !== null ? { inThisProject: a.here } : {}) })),
      note: `${fitting.length > LISTED_MAX ? 'These are the newest of them; search (words of the name, the sort, the family or the game) and family narrow the list. ' : ''}action "add" with assets: ["<name>"] brings one in.`,
    }) as Record<string, unknown>,
  };
}

/** How what has come is used, beyond the object that was placed. */
function howToUse(a: StudioAddReport): string[] {
  const uses = (use: 'build' | 'mark'): boolean => a.materials.some((m) => m.use === use);
  return [
    ...(a.prefabId !== null ? ['More of it: op instantiatePrefab with this prefabId.'] : []),
    ...(uses('build') ? ['Its materials with use "build" are voxel materials: build with them (op editVoxels), and the kit draws edges, corners and roofs by itself.'] : []),
    ...(a.dressings.length > 0 ? ['A dressing grows wherever a ground\'s voxel material names it (op setMaterial, voxel.dressing).'] : []),
    ...(uses('mark') ? ['Its materials with use "mark" are for decals (component decal, field material).'] : []),
  ];
}

/** Bring one of it into the project. */
export async function addFromStudio(client: BackendClient, projectId: string, name: string, { folder, place }: Record<string, unknown>): Promise<StudioToolAnswer> {
  let r: BackendResponse;
  try {
    r = await client.studioAdd(projectId, { name, ...(folder !== undefined ? { folder } : {}), ...(place !== undefined ? { place } : {}) });
  } catch (e) {
    if (!isAborted(e)) throw e;
    return { refused: 'the backend is still working on this, and goes on with it: action "saved" says when it is in the project', code: 'still_working' };
  }
  if (!isPlainObject(r.body) || r.body['ok'] !== true) return { backend: r };
  const added = r.body['added'] as StudioAddReport;
  const { path, assetIds, prefabId, materials, voxelKits, dressings, placed, notes, revision } = added;
  return {
    said: cutLists({
      ok: true,
      added: name,
      receipt: path,
      assetIds,
      ...(prefabId !== null ? { prefabId } : {}),
      ...(placed !== null ? { placed } : {}),
      ...(materials.length > 0 ? { materials: materials.map(({ use, ...m }) => ({ ...m, ...(use !== null ? { use } : {}) })) } : {}),
      ...(voxelKits.length > 0 ? { voxelKits } : {}),
      ...(dressings.length > 0 ? { dressings } : {}),
      ...(notes.length > 0 ? { notes } : {}),
      revision,
      nextExpectedRevision: revision,
      note: ['One undo takes all of it back, its files too.', ...howToUse(added)].join(' '),
    }) as Record<string, unknown>,
  };
}
