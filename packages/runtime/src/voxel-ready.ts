/**
 * Whether a voxel world is ready round where a scene is played: what `ctx.scenes.ready` reads of each world its
 * scene's objects name, from the world's own signals on the simulation's side.
 *
 * - **Drawn round the focus**: the near field draws the chunk the focus is in (a drawn level covers it, the level-0
 *   ring among the first swap's nodes: `nearFieldDraws`); the draws are sent to the page with the swap, which draws
 *   them in its next frames.
 * - **Colliding round the players**: every character's column has its collision in place (`collisionReadyAt`: the
 *   chunks' bodies, or the coarse floor; structure grids' too).
 * - **The far field in view**: its first nodes are drawn (none when the world has no far field). A far cache still
 *   being built holds this until it lands.
 *
 * The light volume's settle is not waited for: a ready world may still be lighting up.
 */
import { nearFieldDraws, VOXEL_SIZE_M } from '@thirdlight/voxel';

import type { VoxelWorldHost } from './voxel-world-host';

/** Whether a world is ready round `focus` (world metres) and the players at `bodies` (their feet, world metres). */
export function worldReadyAround(host: VoxelWorldHost, focus: readonly number[], bodies: readonly (readonly number[])[]): boolean {
  const s = host.stream;
  if (s === null) return false;
  const sh = s.grid.shift;
  const cell = (m: number): number => Math.floor(m / VOXEL_SIZE_M);
  if (!nearFieldDraws(s, cell(focus[0]!) >> sh, cell(focus[1]!) >> sh, cell(focus[2]!) >> sh)) return false;
  for (const b of bodies) if (!host.collisionReadyAt(b[0]!, b[2]!, b[1]!)) return false;
  const far = s.far;
  return far === null || far.firsts.drawn !== null;
}
