/**
 * Scenes prepared ahead of their load (a scene read ahead, a transition's
 * target): their models parsed and instance buffers decoded, their textures
 * decoded and their saved lighting read, so the frame the scene arrives in
 * draws it whole. Each scene's preparation is held until the scene is
 * realized (its objects then hold what it held) or let go; assets a game page
 * holds by name (its loading screen's) are held the same way.
 */
import { modelRefsOf, tiledSetsOf } from './entity-refs';
import type { MaterialLibrary } from './material-library';
import type { ModelsRealization } from './models';
import { instancePaintDigests, modelPaintDigests } from './vertex-paint-models';

type Handle = { readonly ready: Promise<void>; release(): void };

export interface ScenePreparationDeps {
  disposed(): boolean;
  realization(): ModelsRealization | null;
  materialLibrary: MaterialLibrary | null;
  /** Read a scene's saved lighting and keep it (null: none is drawn here). */
  light(sceneId: string): Handle | null;
}

export interface ScenePreparations {
  /** Prepare a scene's objects (`textures`: the texture assets it names). */
  prepare(sceneId: string, entities: readonly { readonly id: string; readonly parentId?: string | null; readonly components: unknown }[], textures?: readonly string[]): Handle;
  /** Hold models and textures by asset id. */
  hold(models: readonly string[], textures: readonly string[]): Handle;
  /** The scene was realized: its preparation is let go. */
  realized(sceneId: string): void;
  clear(): void;
}

export function createScenePreparations(d: ScenePreparationDeps): ScenePreparations {
  const holds = new Map<string, { release(): void }>();
  const none: Handle = { ready: Promise.resolve(), release: () => undefined };
  const hold = (models: Iterable<string> | null, buffers: Iterable<string>, textures: readonly string[] | undefined): { ready: Promise<void>; release(): void } => {
    const held = models === null ? null : (d.realization()?.hold?.(models, buffers) ?? null);
    const decoded = textures !== undefined && textures.length > 0 && d.materialLibrary?.preloadTextures !== undefined ? d.materialLibrary.preloadTextures(textures) : null;
    let released = false;
    return {
      ready: Promise.all([held?.ready ?? Promise.resolve(), decoded?.ready.catch(() => undefined)]).then(() => undefined),
      release: (): void => {
        if (released) return;
        released = true;
        held?.release();
        decoded?.release();
      },
    };
  };
  return {
    prepare(sceneId, entities, textures) {
      holds.get(sceneId)?.release();
      holds.delete(sceneId);
      if (d.disposed()) return none;
      // Sets loaded by tile are read when the eye comes near them, not with their scene.
      const tiled = tiledSetsOf(entities);
      const refs = modelRefsOf(entities.filter((e) => !tiled.has(e.id)));
      // Instance buffers and vertex paint blobs: read before the scene arrives, so it is drawn painted from its first frame.
      const buffers = [...[...refs.instances.values()].flatMap((r) => [r.buffer, ...instancePaintDigests(r.paint)]), ...[...refs.paints.values()].flatMap((p) => modelPaintDigests(p))];
      const assets = hold(new Set([...refs.models.values(), ...[...refs.instances.values()].map((r) => r.assetId)]), buffers, textures);
      const light = d.light(sceneId);
      const handle = {
        release: (): void => {
          assets.release();
          if (holds.get(sceneId) !== handle) return;
          // A later preparation of the scene has the same light.
          light?.release();
          holds.delete(sceneId);
        },
      };
      holds.set(sceneId, handle);
      return { ready: Promise.all([assets.ready, light?.ready]).then(() => undefined), release: handle.release };
    },
    hold(models, textures) {
      if (d.disposed()) return none;
      return hold(models.length > 0 ? new Set(models) : null, [], textures);
    },
    realized(sceneId) {
      holds.get(sceneId)?.release();
      holds.delete(sceneId);
    },
    clear() {
      holds.clear();
    },
  };
}
