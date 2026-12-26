/**
 * The distant view of the voxel world an edit mode edits.
 *
 * Past the chunks near the camera a world is drawn from its far cache, which
 * the backend makes again over every edit. While a mode edits the world
 * that waits, so strokes cost only the ground under them: the backend is
 * told which world is edited, and the far cache follows once, over
 * everything changed, when the mode is left or the user asks for it. The
 * ground near the camera (all a brush reaches) is always as it is now.
 */
import { useCallback, useEffect, useState } from 'react';

import type { FarView } from '../../voxel-world/range-world';
import type { ClientRef, ViewportRef } from './commands';

export interface HeldFarView {
  /** What the distant view misses of the edits. */
  readonly view: FarView;
  /** The distant view follows the edits made so far, with the mode still open. */
  readonly update: () => void;
}

/** `world`: the voxel world whose distant view waits (null: none waits). */
export function useHeldFarView({ clientRef, viewportRef, world }: { clientRef: ClientRef; viewportRef: ViewportRef; world: string | null }): HeldFarView {
  const [view, setView] = useState<FarView>('current');
  useEffect(() => {
    const client = clientRef.current;
    const worlds = viewportRef.current?.voxelWorlds;
    if (world === null || client === null || worlds === undefined) return undefined;
    client.setEditedVoxelWorld(world);
    const unlisten = worlds.listenFar((name, now) => {
      if (name === world) setView(now);
    });
    return () => {
      unlisten();
      setView('current');
      client.setEditedVoxelWorld(null);
      worlds.farNow(world);
    };
  }, [clientRef, viewportRef, world]);
  const update = useCallback(() => {
    if (world !== null) viewportRef.current?.voxelWorlds.farNow(world);
  }, [viewportRef, world]);
  return { view, update };
}
