/**
 * Decoded textures held in the resource manager by who draws with them.
 *
 * A texture asset is decoded once per page (the manager's `texture` entry)
 * and shared by materials, lightmaps, lights and the environment: every
 * user that changes how it samples (colour space, wrapping, tiling, a
 * light's cookie, the sky's cube or equirect copy, the grading LUT) draws
 * with a copy of its own, so the shared texture itself is never changed. A user holds it while it
 * draws with it and lets go when it stops; the texture (its GPU copy and its
 * `ImageBitmap`) is freed when no one holds it.
 */
import type * as THREE from 'three';
import { createResourceManager, type ResourceManager } from '@thirdlight/runtime';

import { freeTexture, textureByteSize } from './resource-bytes';

export interface TextureHolds {
  /** The decoded texture, held for `holder` (null when it is not available). */
  get(assetId: string, holder: string): Promise<THREE.Texture | null>;
  /** The texture if it is decoded already, held for `holder` (undefined: `get` it): what draws with it needs no frame more. */
  now(assetId: string, holder: string): THREE.Texture | undefined;
  /** Stop holding one texture for `holder`. */
  release(assetId: string, holder: string): void;
  /** Stop holding everything `holder` holds. */
  releaseHolder(holder: string): void;
  /** The manager they are held in. */
  readonly resources: ResourceManager;
}

let holdsSerial = 0;

/**
 * Textures of one user (a material library, the lightmaps, the lights, the
 * environment) in `resources`, decoded by `load` (every user's `load` decodes
 * the same verified file the same way: whoever asks first decodes it). Holder
 * names are this user's own (several users share one manager).
 */
export function textureHolds(resources: ResourceManager | undefined, load: (assetId: string) => Promise<THREE.Texture | null>): TextureHolds {
  const kind = 'texture';
  const manager = resources ?? createResourceManager({ schedule: (run) => queueMicrotask(run) });
  holdsSerial += 1;
  const tag = `textures${holdsSerial}/`;
  const decode = (assetId: string) => async () => {
    const t = await load(assetId);
    if (t === null) throw new Error(`texture ${assetId} is not available`);
    return { value: t, bytes: textureByteSize(t), free: freeTexture };
  };
  return {
    get(assetId, holder) {
      return manager.acquire<THREE.Texture>(kind, assetId, tag + holder, decode(assetId)).catch(() => null);
    },
    now(assetId, holder) {
      const here = manager.peek<THREE.Texture>(kind, assetId);
      if (here !== undefined) manager.hold(kind, assetId, tag + holder);
      return here;
    },
    release(assetId, holder) {
      manager.release(kind, assetId, tag + holder);
    },
    releaseHolder(holder) {
      manager.releaseHolder(tag + holder);
    },
    resources: manager,
  };
}
