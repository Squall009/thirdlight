/**
 * Fog bodies through the commands: a project command that makes, changes,
 * moves or deletes a `fogBody` object writes its gas in the backend, after
 * the structures', the splines' and the water's (ground, buildings, water,
 * then fog), as one stroke a world attached to the command's project entry
 * (one undo step with the scene edit). The boxes of bodies the command left
 * alone are written again where the command's other writes met them, and in
 * a structure grid the command's structures wrote.
 *
 * A body is compared with before by its record and where it is placed (its
 * lattice and its place there: voxel-fog.ts, each side by the structure
 * grids as they stood then, so a house moved under a body that is not its
 * child places the body again; its child keeps its place in the grid, so
 * nothing is written for it). A pasted structure's grid holds its source's
 * cells, its bodies' gas with them: the source grid's bodies are cleared
 * from the copy as bodies it left, and the copy's own (its pasted children)
 * written as bodies it holds, in the same stroke. One
 * whose scene holds no `voxelWorld` object naming its world is refused
 * (`reference_missing`) and the command taken back, as a water body is.
 */
import { fogBodyGrids, sceneFogBodies } from '@thirdlight/project-model';
import type { CellBox } from '@thirdlight/voxel';
import { placeFogBody, type FogChange } from './voxel-fog';
import { sceneNamesWorld } from './voxel-world-answers';
import type { VoxelCommandApplied, VoxelWorldError, VoxelWorlds } from './voxel-worlds';

/** Whether a project's scenes hold a fog body. */
export function scenesHoldFogBodies(scenes: readonly unknown[]): boolean {
  return sceneFogBodies(scenes).length > 0;
}

/**
 * The command's fog, a stroke a world in world name order: each body it made, changed, moved or deleted, and the
 * bodies' boxes where `edits` (by world: the cells its structures, splines and water wrote) or `gridEdits` (by
 * world and structure grid: the grid's chunks its structures wrote) meet them; `copies` the structure grids it filled
 * with another's cells (a paste: the source's bodies cleared from the copy). A refusal takes back the strokes it made
 * and answers why.
 */
export async function writeFogChanges(worlds: VoxelWorlds, projectId: string, scenesBefore: readonly unknown[], scenes: readonly unknown[], edits: ReadonlyMap<string, readonly CellBox[]>, gridEdits: ReadonlyMap<string, ReadonlyMap<number, ReadonlyArray<readonly [number, number, number]>>> = new Map(), copies: ReadonlyMap<string, { readonly world: string; readonly grid: number; readonly from: number }> = new Map()): Promise<{ ok: true; voxels: VoxelCommandApplied[] } | { ok: false; error: VoxelWorldError }> {
  const was = new Map(sceneFogBodies(scenesBefore).map((b) => [b.entityId, b]));
  const now = new Map(sceneFogBodies(scenes).map((b) => [b.entityId, b]));
  if (was.size === 0 && now.size === 0) return { ok: true, voxels: [] };
  const gridsWas = fogBodyGrids(scenesBefore, worlds.generator);
  const gridsNow = fogBodyGrids(scenes, worlds.generator);
  const changes = new Map<string, FogChange[]>();
  const add = (world: string, ch: FogChange): void => void (changes.get(world) ?? changes.set(world, []).get(world)!).push(ch);
  // A copy's grid holds its source's bodies' gas: each is a body that left the copy's lattice (its spec is the
  // grid's own cells, the same in both).
  for (const c of copies.values()) {
    for (const b of was.values()) {
      if (b.body.world !== c.world) continue;
      const p = placeFogBody(b, gridsWas.get(c.world) ?? new Map());
      if (p === null || p.lattice !== c.from) continue;
      add(c.world, { before: { ...p, lattice: c.grid, key: JSON.stringify([c.grid, p.spec]) }, after: null });
    }
  }
  for (const id of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const a = was.get(id) ?? null;
    const b = now.get(id) ?? null;
    const pa = a === null ? null : placeFogBody(a, gridsWas.get(a.body.world) ?? new Map());
    const pb = b === null ? null : placeFogBody(b, gridsNow.get(b.body.world) ?? new Map());
    if (a !== null && b !== null && a.body.world === b.body.world && pa?.key === pb?.key) continue;
    if (b !== null && !sceneNamesWorld(scenes, b.sceneId, b.body.world)) {
      return { ok: false, error: { code: 'reference_missing', cls: 'validation', message: `fog body ${b.entityId} names voxel world "${b.body.world}", which no voxelWorld object of its scene names: a body stands in the scene of its world`, path: '/components/fogBody/world' } };
    }
    for (const world of new Set([a?.body.world, b?.body.world].filter((x): x is string => x !== undefined))) add(world, { before: pa, after: pb });
  }
  const held = (world: string): boolean => [...now.values()].some((b) => b.body.world === world);
  const voxels: VoxelCommandApplied[] = [];
  for (const world of [...new Set([...changes.keys(), ...edits.keys(), ...gridEdits.keys()])].sort()) {
    const ch = changes.get(world) ?? [];
    const bx = held(world) ? [...(edits.get(world) ?? [])] : [];
    const gbx = held(world) ? (gridEdits.get(world) ?? new Map<number, ReadonlyArray<readonly [number, number, number]>>()) : new Map<number, ReadonlyArray<readonly [number, number, number]>>();
    if (ch.length === 0 && bx.length === 0 && gbx.size === 0) continue;
    const r = await worlds.writeFog(projectId, world, ch, bx, gbx, null);
    if (r.ok) {
      voxels.push(r);
      continue;
    }
    if (r.error.code === 'no_change') continue;
    for (const done of voxels.reverse()) await worlds.step(projectId, done.world, 'undo', done.stroke, null);
    return { ok: false, error: r.error };
  }
  return { ok: true, voxels };
}
