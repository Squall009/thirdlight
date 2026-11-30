/**
 * Fog bodies through the commands: a project command that makes, changes,
 * moves or deletes a `fogBody` object writes its gas in the backend, after
 * the structures', the splines' and the water's (ground, buildings, water,
 * then fog), as one stroke a world attached to the command's project entry
 * (one undo step with the scene edit). The boxes of bodies the command left
 * alone are written again where the command's other writes met them.
 *
 * A body is compared with before by its record and where it stands; one
 * whose scene holds no `voxelWorld` object naming its world is refused
 * (`reference_missing`) and the command taken back, as a water body is.
 */
import { sceneFogBodies, type SceneFogBody } from '@thirdlight/project-model';
import type { CellBox } from '@thirdlight/voxel';
import type { FogChange } from './voxel-fog';
import { sceneNamesWorld } from './voxel-world-answers';
import type { VoxelCommandApplied, VoxelWorldError, VoxelWorlds } from './voxel-worlds';

/** Whether a project's scenes hold a fog body. */
export function scenesHoldFogBodies(scenes: readonly unknown[]): boolean {
  return sceneFogBodies(scenes).length > 0;
}

/**
 * The command's fog, a stroke a world in world name order: each body it made, changed, moved or deleted, and the
 * bodies' boxes where `edits` (by world: the cells its structures, splines and water wrote) meet them. A refusal
 * takes back the strokes it made and answers why.
 */
export async function writeFogChanges(worlds: VoxelWorlds, projectId: string, scenesBefore: readonly unknown[], scenes: readonly unknown[], edits: ReadonlyMap<string, readonly CellBox[]>): Promise<{ ok: true; voxels: VoxelCommandApplied[] } | { ok: false; error: VoxelWorldError }> {
  const was = new Map(sceneFogBodies(scenesBefore).map((b) => [b.entityId, b]));
  const now = new Map(sceneFogBodies(scenes).map((b) => [b.entityId, b]));
  const same = (a: SceneFogBody, b: SceneFogBody): boolean => JSON.stringify([a.body, a.at]) === JSON.stringify([b.body, b.at]);
  const changes = new Map<string, FogChange[]>();
  const add = (world: string, ch: FogChange): void => void (changes.get(world) ?? changes.set(world, []).get(world)!).push(ch);
  for (const id of [...new Set([...was.keys(), ...now.keys()])].sort()) {
    const a = was.get(id) ?? null;
    const b = now.get(id) ?? null;
    if (a !== null && b !== null && same(a, b)) continue;
    if (b !== null && !sceneNamesWorld(scenes, b.sceneId, b.body.world)) {
      return { ok: false, error: { code: 'reference_missing', cls: 'validation', message: `fog body ${b.entityId} names voxel world "${b.body.world}", which no voxelWorld object of its scene names: a body stands in the scene of its world`, path: '/components/fogBody/world' } };
    }
    for (const world of new Set([a?.body.world, b?.body.world].filter((x): x is string => x !== undefined))) add(world, { before: a, after: b });
  }
  const held = (world: string): boolean => [...now.values()].some((b) => b.body.world === world);
  const voxels: VoxelCommandApplied[] = [];
  for (const world of [...new Set([...changes.keys(), ...edits.keys()])].sort()) {
    const ch = changes.get(world) ?? [];
    const bx = held(world) ? [...(edits.get(world) ?? [])] : [];
    if (ch.length === 0 && bx.length === 0) continue;
    const r = await worlds.writeFog(projectId, world, ch, bx, null);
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
