/**
 * How Play opens a project's voxel worlds: the preview origin's voxel
 * routes under the play's locator (`<root><world>` for the world's manifest
 * and region files, `<root><world>/regions/<file>` read by range, its far
 * cache under `<root><world>/far`, with the
 * streamer's batched reads), and a pool of module workers a world (the voxel
 * worker script, decoding and deriving). The simulation worker opens them
 * from inside itself (Chrome and Edge start workers from workers), or the
 * page does in single-thread mode. Play reads the files as the backend has
 * them now; an exported game reads its own copies (not through here). The
 * page reads a world's large plants from `<root><world>/plants`.
 */
import type { VoxelWorldConnection, VoxelWorldPorts } from '@thirdlight/runtime';
import type { ShippedPlant } from '@thirdlight/voxel';
import { RangeWorld } from '../voxel-world/range-world';

/** `root`: the absolute URL the worlds are under (ends in `/`); `workerUrl`: the voxel worker script. */
export function playVoxelPorts(root: string, workerUrl: string): VoxelWorldPorts {
  return {
    open: async (world: string): Promise<VoxelWorldConnection> => {
      const w = await RangeWorld.open({ url: `${root}${encodeURIComponent(world)}`, workerUrl, workerName: `thirdlight-voxels ${world}` });
      // The structure grids stand where the project's structure objects placed them when Play opened the world.
      return { grid: w.grid, worldId: w.worldId, source: w.source, pool: w.pool, far: w.far, openGrid: (id) => w.openGrid(id), placements: w.placements };
    },
  };
}

/** A world's large plants as Play draws them: the backend's plants route under the play's locator, every tile, read once when the world's draws first arrive. */
export async function playVoxelPlants(root: string, world: string): Promise<readonly ShippedPlant[]> {
  const r = await fetch(`${root}${encodeURIComponent(world)}/plants`);
  if (!r.ok) throw new Error(`plants route answered ${r.status}`);
  const a = (await r.json()) as { tiles?: ReadonlyArray<{ plants: readonly ShippedPlant[] }> };
  return (a.tiles ?? []).flatMap((t) => t.plants);
}
