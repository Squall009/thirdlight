/**
 * The ground of the loaded voxel worlds as what stands on it asks for it.
 *
 * Its collision is loaded round the players and the views only. Whoever and
 * whatever is over ground that is not there waits for it; and where the fine
 * ground replaces a world's coarse floor, a body on that floor is put on it.
 */
import type { VoxelWorldHost } from './voxel-world-host';

/** What of a world's host its ground is read from. */
type Host = Pick<VoxelWorldHost, 'collisionReadyAt' | 'collisionReach' | 'handsOver' | 'riseAt'>;

export class VoxelGround {
  /** `awaited`: a world whose changes are still on their way from the server of an online game; nothing stands on it yet. */
  constructor(private readonly worlds: ReadonlyMap<string, { readonly host: Host; readonly awaited?: boolean }>) {}

  /** Whether any world is loaded (bodies then wait for its collision: body-suspension.ts). */
  get active(): boolean {
    return this.worlds.size > 0;
  }

  /**
   * m: how far along the ground from a player or a view it is worth asking {@link loadedAt}. Farther away collision is
   * loaded only for a moment, ahead of a fast player, who is near by the time it matters.
   */
  get collisionReach(): number {
    let least = Infinity;
    for (const { host } of this.worlds.values()) least = Math.min(least, host.collisionReach);
    return least;
  }

  /** Whether every loaded world's collision under a point (world metres; `y`: the body's height, when known) is in place. */
  loadedAt(x: number, z: number, y?: number): boolean {
    for (const { host, awaited } of this.worlds.values()) if (awaited === true || !host.collisionReadyAt(x, z, y)) return false;
    return true;
  }

  /** Whether the fine ground replaced a coarse floor anywhere in this step ({@link riseAt} answers null everywhere else). */
  get handsOver(): boolean {
    for (const { host } of this.worlds.values()) if (host.handsOver) return true;
    return false;
  }

  /**
   * Where a body at (x, y, z) (world metres, its feet) is lifted to this step: onto the fine ground that replaced a
   * world's coarse floor under it and holds it inside (the highest such; null: none).
   */
  riseAt(x: number, y: number, z: number): number | null {
    let top: number | null = null;
    for (const { host } of this.worlds.values()) {
      const r = host.riseAt(x, y, z);
      if (r !== null && (top === null || r > top)) top = r;
    }
    return top;
  }
}
