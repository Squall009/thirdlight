/**
 * Whether a voxel world is ready round where a scene is played: what `ctx.scenes.ready` reads of each world its
 * scene's objects name, from the world's own signals on the simulation's side and what the page said it drew.
 *
 * - **Drawn round the focus**: every chunk of the world's box within `SCENE_READY_NEAR_M` of the focus (the focus's
 *   chunk and those beside it), inside the load ring, is drawn at level 0 by the near field (the level-0 ring, never
 *   past its radius; while level 0 is held back at speed, any drawn level), and shown by the page: its draw reported
 *   drawn back (a chunk with nothing to draw has none to wait for, nor one whose file cannot be read: it stays
 *   missing, and Problems says so). A world no page answers for (no `pageDrew`)
 *   counts a draw sent as drawn. Only chunks of the world's box are ever drawn: a focus outside it asks the box's
 *   chunk nearest to it, and nothing when even that lies past the load ring round the focus (the far field is the
 *   view).
 * - **Colliding round the players**: every character's column inside the world has its collision in place
 *   (`collisionReadyAt`: the chunks' bodies, or the coarse floor; structure grids' too); a column outside the world
 *   has none to wait for.
 * - **The far field in view**: its first nodes are drawn (`FarField.holdsReady`). Nothing to wait for when the world
 *   has no far field, the far field is off, its cache could not be read or holds no node, or the backend is still
 *   building the cache (a build takes minutes: the scene is ready without it, past the rings empty until it lands, and
 *   the world's host says so once in Problems). A cache that lands while the scene still waits holds it again until
 *   its first nodes are drawn; a pending index on a cache not being built (a shipped one being read) holds.
 *
 * A world that could not be opened (its host warned why) holds nothing up: it is ready with nothing in it.
 *
 * The light round the focus and the page's programs are the scene's other waits (`voxel-worlds.ts` `readyFor`, from
 * the page's reported stats: no program wanted or building, far draws' left out while the far cache is being built):
 * they are asked only of worlds a page draws. The near field, the far field, the light and the programs are waited
 * for only until the scene is first ready after its load (or reload): an edit or a lamp change near the camera
 * unsettles the light again, a far cache landing after ready has its first nodes still to draw, and a loading screen
 * bound to the flag would flash. Collision is asked every time.
 */
import { inLoadRing, nearFieldDraws, VOXEL_SIZE_M, type VoxelStreamer } from '@thirdlight/voxel';

import type { VoxelWorldHost } from './voxel-world-host';

/**
 * How far round the focus the near field must be drawn before a scene is ready (metres, box distance): a room's
 * width, so a loading screen lifts on the place the camera stands in, not on its own chunk alone. A chunk of 32 cells
 * is 16 m: the focus's chunk and the ring of chunks beside it.
 */
export const SCENE_READY_NEAR_M = 16;

/** What a world not ready round a scene's players still waits for (a scene's `scene_ready_timeout` names it). */
export type WorldReadyWait = 'the world opening' | 'near chunks drawn round the focus' | 'collision under a player' | 'the far field';

/** Whether a world is ready round each of `views` (world metres) and the players at `bodies` (their feet, world metres). */
export function worldReadyAround(host: VoxelWorldHost, views: readonly (readonly number[])[], bodies: readonly (readonly number[])[]): boolean {
  return worldWaitAround(host, views, bodies) === null;
}

/**
 * What a world still waits for round the views and `bodies` (null: ready). `first` false leaves the near and far fields
 * out: a scene that was ready once since its load does not wait for them again (a dig or a fast move redraws round a
 * view, a far cache lands after a build, and a loading screen bound to the flag would flash).
 */
export function worldWaitAround(host: VoxelWorldHost, views: readonly (readonly number[])[], bodies: readonly (readonly number[])[], first = true): WorldReadyWait | null {
  const s = host.stream;
  if (s === null) return host.opening ? 'the world opening' : null;
  if (first && !views.every((v) => nearDrawnAround(s, v, host.drawnByPage))) return 'near chunks drawn round the focus';
  const g = s.grid;
  const sh = g.shift;
  const inside = (m: number): boolean => {
    const c = Math.floor(m / VOXEL_SIZE_M) >> sh;
    return c >= g.chunkMinXZ && c < g.chunkMinXZ + g.chunkSpanXZ;
  };
  for (const b of bodies) if (inside(b[0]!) && inside(b[2]!) && !host.collisionReadyAt(b[0]!, b[2]!, b[1]!)) return 'collision under a player';
  return first && s.far !== null && s.far.holdsReady ? 'the far field' : null;
}

/**
 * Whether the near field round `focus` (world metres) is drawn and, where a page answers (`pageDrew`), shown: every
 * chunk of the world's box within the near reach (the box's nearest chunk alone when none is), inside the load ring.
 */
export function nearDrawnAround(s: VoxelStreamer, focus: readonly number[], pageDrew: ((cx: number, cy: number, cz: number) => boolean) | null): boolean {
  const g = s.grid;
  const sh = g.shift;
  const cell = (m: number): number => Math.floor(m / VOXEL_SIZE_M);
  const at = { x: cell(focus[0]!), y: cell(focus[1]!), z: cell(focus[2]!) };
  const lod = s.mips?.lod ?? null;
  // Level 0 is what is drawn near the focus, within its ring; held back at speed, whatever level stands in.
  const level0 = lod !== null && lod.detailRound(at);
  const reach = Math.min(SCENE_READY_NEAR_M / VOXEL_SIZE_M, lod !== null ? lod.levelRings.radii[0]! : Infinity);
  const shown = (cx: number, cy: number, cz: number): boolean => {
    if (!inLoadRing(g, s.ring, at, cx, cy, cz) || s.isUnreadable(cx, cy, cz)) return true;
    const drawn = level0 ? lod.drawn.drawn(0, cx, cy, cz) : nearFieldDraws(s, cx, cy, cz);
    return drawn && (pageDrew === null || pageDrew(cx, cy, cz));
  };
  // The chunks whose box comes within the reach (cells) of the focus, on each axis, clipped to the world's box.
  const span = (f: number, min: number, n: number): [number, number] => [Math.max(min, (f - reach) >> sh), Math.min(min + n - 1, (f + reach - 1) >> sh)];
  const [x0, x1] = span(at.x, g.chunkMinXZ, g.chunkSpanXZ);
  const [y0, y1] = span(at.y, g.chunkMinY, g.chunkSpanY);
  const [z0, z1] = span(at.z, g.chunkMinXZ, g.chunkSpanXZ);
  if (x0 > x1 || y0 > y1 || z0 > z1) {
    // Outside the box's reach: its chunk nearest the focus, if the load ring holds it.
    const clamp = (c: number, min: number, n: number): number => Math.min(min + n - 1, Math.max(min, c));
    return shown(clamp(at.x >> sh, g.chunkMinXZ, g.chunkSpanXZ), clamp(at.y >> sh, g.chunkMinY, g.chunkSpanY), clamp(at.z >> sh, g.chunkMinXZ, g.chunkSpanXZ));
  }
  for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) for (let cz = z0; cz <= z1; cz++) if (!shown(cx, cy, cz)) return false;
  return true;
}
