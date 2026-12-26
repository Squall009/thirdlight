/**
 * What the Scene view's distant views miss of the changes applied: the view's worker counts it by world and says so
 * whenever it changes; who shows it listens here, and asks here for a world's to be brought up to date now, before an
 * edit mode that holds it is left.
 */
import type { FarView } from '../voxel-world/range-world';
import type { SceneVoxelsIn } from '../voxel-world/scene-voxels-wire';

export class SceneFarViews {
  private readonly listeners = new Set<(world: string, view: FarView) => void>();

  constructor(private readonly post: (m: SceneVoxelsIn) => void) {}

  /** Hear of what each world's distant view misses, whenever that changes; returns the unsubscribe. */
  listen(listener: (world: string, view: FarView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A world's distant view as the worker says it stands. */
  received(world: string, view: FarView): void {
    for (const l of this.listeners) l(world, view);
  }

  /** A world's distant view follows its changes now, those an edit mode holds too. */
  now(world: string): void {
    this.post({ t: 'farNow', world });
  }
}
