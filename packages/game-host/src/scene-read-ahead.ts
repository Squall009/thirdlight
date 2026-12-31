/**
 * The scenes a game page reads ahead, so they load at once when the game
 * asks: the next entry of the shell's scene list and the targets of the
 * loaded scenes' transitions. Named again whenever the scene set or the
 * listed scene changes.
 */
import type { Runtime, SceneSetView } from '@thirdlight/runtime';

import { readOnce } from './read-once';
import type { ScenePreloader } from './scene-preload';

type MayLead = { readonly components?: { readonly trigger?: { readonly sceneTransition?: { readonly scene?: unknown } } } };

/** The scenes these objects lead to. */
const leadTo = (entities: readonly MayLead[]): unknown[] => entities.flatMap((e) => e.components?.trigger?.sceneTransition?.scene ?? []);
const sceneLeadsTo = readOnce(leadTo);

/** The scenes worth reading ahead: the listed scene's next, then the transitions' targets. */
export function scenesToReadAhead(set: SceneSetView, listed: readonly { readonly scene: string }[] | undefined, listedIndex: number): string[] {
  const out: string[] = [];
  const add = (id: unknown): void => {
    if (typeof id === 'string' && set.status[id] === 'unloaded' && !out.includes(id)) out.push(id);
  };
  if (listed !== undefined && listed.length > 0) add(listed[Math.max(0, listedIndex + 1)]?.scene);
  for (const b of set.batches) for (const scene of sceneLeadsTo(b.entities as readonly MayLead[])) add(scene);
  for (const scene of leadTo(set.spawned as readonly MayLead[])) add(scene);
  return out;
}

/** What a page's read-ahead looks at once a frame (`service`). */
export function createReadAhead(preload: ScenePreloader | undefined, listed: readonly { readonly scene: string }[] | undefined): { service(rt: Runtime): void } {
  let readSet: unknown = null;
  let readListed = -2;
  return {
    service(rt) {
      if (preload === undefined) return;
      const set = rt.sceneSet?.();
      if (set === undefined) return;
      const listedIndex = rt.listedSceneIndex?.() ?? -1;
      if (set === readSet && listedIndex === readListed) return;
      readSet = set;
      readListed = listedIndex;
      preload.want(scenesToReadAhead(set, listed, listedIndex), set.status);
    },
  };
}
