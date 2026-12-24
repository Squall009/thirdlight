/**
 * What the voxel worlds follow of a project change: a scene's voxel world
 * asking another bake level starts (or stops) its fine bake now, not at its
 * next far read; a biome's change recompiles the regions of open worlds whose
 * biome grids hold it.
 */
import type { VoxelWorlds } from '@thirdlight/workspace';

export function followVoxelContent(voxelWorlds: Pick<VoxelWorlds, 'scenesChanged' | 'layers'>, projectId: string, change: unknown, log: (line: string) => void): void {
  const c = change as { type?: unknown; biomeId?: unknown } | null;
  // These hold asset records only, thousands of them: no world is named there.
  if (c?.type !== 'importAssets' && c?.type !== 'updateAssets' && JSON.stringify(change ?? null).includes('voxelWorld')) voxelWorlds.scenesChanged(projectId);
  if (c?.type !== 'setBiome' || typeof c.biomeId !== 'string') return;
  void voxelWorlds.layers.biomesChanged(projectId, [c.biomeId]).catch((e: unknown) => log(`biome layers after a biome change: ${e instanceof Error ? e.message : String(e)}`));
}
