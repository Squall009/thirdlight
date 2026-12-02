/**
 * Whether a voxel world is ready round where a scene is played: what `ctx.scenes.ready` reads of each world its
 * scene's objects name, from the world's own signals on the simulation's side.
 *
 * - **Drawn round the focus**: the near field draws the chunk the focus is in (a drawn level covers it, the level-0
 *   ring among the first swap's nodes: `nearFieldDraws`); the draws are sent to the page with the swap, which draws
 *   them in its next frames. Only chunks of the world's box are ever drawn: a focus outside it asks the box's chunk
 *   nearest to it, and nothing when even that lies past the load ring round the focus (the far field is the view).
 * - **Colliding round the players**: every character's column inside the world has its collision in place
 *   (`collisionReadyAt`: the chunks' bodies, or the coarse floor; structure grids' too); a column outside the world
 *   has none to wait for.
 * - **The far field in view**: its first nodes are drawn (none when the world has no far field). A far cache still
 *   being built holds this until it lands.
 *
 * A world that could not be opened (its host warned why) holds nothing up: it is ready with nothing in it.
 *
 * The light volume's settle is not waited for: a ready world may still be lighting up.
 */
import { inLoadRing, nearFieldDraws, VOXEL_SIZE_M } from '@thirdlight/voxel';

import type { VoxelWorldHost } from './voxel-world-host';

/** Whether a world is ready round `focus` (world metres) and the players at `bodies` (their feet, world metres). */
export function worldReadyAround(host: VoxelWorldHost, focus: readonly number[], bodies: readonly (readonly number[])[]): boolean {
  const s = host.stream;
  if (s === null) return !host.opening;
  const g = s.grid;
  const sh = g.shift;
  const cell = (m: number): number => Math.floor(m / VOXEL_SIZE_M);
  const clamp = (c: number, min: number, span: number): number => Math.min(min + span - 1, Math.max(min, c));
  const at = { x: cell(focus[0]!), y: cell(focus[1]!), z: cell(focus[2]!) };
  const cx = clamp(at.x >> sh, g.chunkMinXZ, g.chunkSpanXZ);
  const cy = clamp(at.y >> sh, g.chunkMinY, g.chunkSpanY);
  const cz = clamp(at.z >> sh, g.chunkMinXZ, g.chunkSpanXZ);
  if (inLoadRing(g, s.ring, at, cx, cy, cz) && !nearFieldDraws(s, cx, cy, cz)) return false;
  const inside = (m: number): boolean => {
    const c = cell(m) >> sh;
    return c >= g.chunkMinXZ && c < g.chunkMinXZ + g.chunkSpanXZ;
  };
  for (const b of bodies) if (inside(b[0]!) && inside(b[2]!) && !host.collisionReadyAt(b[0]!, b[2]!, b[1]!)) return false;
  const far = s.far;
  return far === null || far.firsts.drawn !== null;
}
