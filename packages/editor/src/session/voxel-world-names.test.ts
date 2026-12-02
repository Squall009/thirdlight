/**
 * The Inspector's Rename world… and Delete a world… with a fake host: a
 * rename sends the one `renameVoxelWorld` (nothing for a bad or unchanged
 * name), a delete the one `deleteVoxelWorld`, the backend's refusals read
 * into a line naming what to do; the delete offers the project's other
 * worlds, never the one the object names.
 */
import { describe, expect, it } from 'vitest';
import { deletableWorlds, deleteQuestion, deleteWorld, renameProblem, renameWorld } from './voxel-world-names';
import type { NewWorldHost } from './voxel-world-create';

function fakeHost(answers: Record<string, { ok: true } | { ok: false; code?: string; message?: string }> = {}): NewWorldHost & { sent: Array<{ op: string; args: Record<string, unknown> }> } {
  const sent: Array<{ op: string; args: Record<string, unknown> }> = [];
  return {
    sent,
    command: (op, args) => {
      sent.push({ op, args });
      return Promise.resolve(answers[op] ?? { ok: true });
    },
  };
}

describe('Rename world…', () => {
  it('sends one renameVoxelWorld from the world the object names to the new name', async () => {
    const host = fakeHost();
    expect(await renameWorld(host, 'moor', 'heath')).toBeNull();
    expect(host.sent).toEqual([{ op: 'renameVoxelWorld', args: { world: 'moor', to: 'heath' } }]);
  });

  it('sends nothing for a bad or unchanged name, and reads a taken name into a line', async () => {
    const host = fakeHost({ renameVoxelWorld: { ok: false, code: 'world_exists', message: 'voxels/heath/ is there already' } });
    expect(renameProblem('moor', 'Bad Name')).toMatch(/lower-case/);
    expect(await renameWorld(host, 'moor', 'moor')).toMatch(/named moor already/);
    expect(host.sent).toEqual([]);
    expect(await renameWorld(host, 'moor', 'heath')).toMatch(/heath is taken/);
    expect(host.sent).toHaveLength(1);
  });
});

describe('Delete a world…', () => {
  it("offers the project's other worlds, sorted, never the one the object names", () => {
    expect(deletableWorlds(['moor', 'fen', 'bog', 'fen'], 'moor')).toEqual(['bog', 'fen']);
    expect(deletableWorlds(['moor'], 'moor')).toEqual([]);
    expect(deleteQuestion('fen')).toMatch(/Delete world fen\?.*Undo/);
  });

  it('sends one deleteVoxelWorld; a world objects name is answered with the backend message', async () => {
    const host = fakeHost();
    expect(await deleteWorld(host, 'fen')).toBeNull();
    expect(host.sent).toEqual([{ op: 'deleteVoxelWorld', args: { world: 'fen' } }]);
    const named = fakeHost({ deleteVoxelWorld: { ok: false, code: 'world_in_use', message: 'voxel world fen is named by scene two (e1 voxelWorld)' } });
    expect(await deleteWorld(named, 'fen')).toBe('World fen is still in use: voxel world fen is named by scene two (e1 voxelWorld)');
  });
});
