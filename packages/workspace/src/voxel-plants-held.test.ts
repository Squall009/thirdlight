/**
 * The plants' decoded tile lists are held between steps only while their project is open: a project closing lets go
 * of its worlds' lists (even once its registry no longer names its folder), a world moved aside or renamed lets go of
 * its own, and nothing else's. Counted by the world folders held.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { StageInspector } from './index';
import { openWorkspaceService } from './service';
import { UndoTimeline } from './undo-timeline';
import { dropPlantLists, heldPlantListFolders, PLANTS_FOLDER, readPlantLists } from './voxel-plants';
import { VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'plants-held-'));
  dropPlantLists();
});
afterEach(() => {
  dropPlantLists();
  rmSync(root, { recursive: true, force: true });
});

/** A project folder with `worlds`, each with a plants folder; their lists read once (held). */
function project(name: string, worlds: readonly string[]): string {
  const dir = join(root, name);
  for (const w of worlds) {
    mkdirSync(join(dir, VOXEL_WORLDS_FOLDER, w, PLANTS_FOLDER), { recursive: true });
    readPlantLists(join(dir, VOXEL_WORLDS_FOLDER, w));
  }
  return dir;
}

describe('the held plant lists', () => {
  it("go with their project when it closes, and only that project's", async () => {
    const dirs = new Map([['a', project('a', ['w1', 'w2'])], ['b', project('b', ['w1'])]]);
    // A prefix of another project's folder is not its parent.
    const ab = project('a-b', ['w1']);
    expect(heldPlantListFolders()).toBe(4);
    const registered = new Set(['a', 'b']);
    const worlds = new VoxelWorlds({ projectDir: (id) => (registered.has(id) ? dirs.get(id)! : null) });
    // A world of each read (their folders known from then on), then b unregistered before it is closed.
    await worlds.worlds.load('a', 'w1');
    await worlds.worlds.load('b', 'w1');
    registered.delete('b');
    worlds.close('a');
    expect(heldPlantListFolders()).toBe(2);
    worlds.close('b');
    expect(heldPlantListFolders()).toBe(1);
    expect(readPlantLists(join(ab, VOXEL_WORLDS_FOLDER, 'w1')).size).toBe(0);
    worlds.close();
    expect(heldPlantListFolders()).toBe(0);
  });

  it('let go of a world deleted by its command (moved aside), not of its neighbours', async () => {
    const stub: StageInspector = () => {
      throw new Error('not used');
    };
    const service = openWorkspaceService({ root: join(root, 'data'), assetInspector: stub });
    expect(service.createProjectInFolder(join(root, 'game'), 'game', 'Game').ok).toBe(true);
    const dir = service.projectDir('game')!;
    const s = createWorldStore(chunkGrid(32));
    for (let x = 0; x < 8; x++) for (let z = 0; z < 8; z++) s.setVoxel(x, 0, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    writeVoxelWorld(join(dir, VOXEL_WORLDS_FOLDER, 'w'), { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
    for (const w of ['w', 'w2']) {
      mkdirSync(join(dir, VOXEL_WORLDS_FOLDER, w, PLANTS_FOLDER), { recursive: true });
      readPlantLists(join(dir, VOXEL_WORLDS_FOLDER, w));
    }
    expect(heldPlantListFolders()).toBe(2);
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'game' ? dir : null) });
    const line = new UndoTimeline(service, worlds);
    const r = await line.voxelCommand('game', { op: 'deleteVoxelWorld', projectId: 'game', requestId: `req-${'7'.repeat(32)}`, origin: { kind: 'mcp', clientId: 'vitest' }, args: { world: 'w' } });
    expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(heldPlantListFolders()).toBe(1);
    worlds.close();
  });
});
