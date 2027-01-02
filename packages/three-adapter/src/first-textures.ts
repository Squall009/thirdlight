/**
 * The textures of what is drawn for the first time: a few a frame.
 *
 * three sends a texture whole in the frame that first draws with it: all those a draw wears, of every draw that is new
 * in that frame. A quick turn towards a street nobody had looked at yet sent what all its houses wear, and the frame
 * stood for it. While a game's frames are shown, a draw's textures go ahead of it here, as many a frame as the
 * arbiter's `firstTextures` slice holds, and the draw waits until it has them (`first-draws.ts`): a few frames late,
 * never at the cost of one. A program built ahead has its draw's sent the same way first (`node-builds.ts`).
 *
 * A texture is the least that goes at a time, whatever its size: one larger than a frame has room for goes in a frame
 * that sent nothing before it. Where no frame is at stake (a start, a picture that stands still, a page far behind its
 * rate, a view that draws when asked) nothing waits, and three sends them itself.
 *
 * Private API of the pinned three version (`_textures`), guarded: missing, nothing waits.
 */
import { frameArbiter } from '@thirdlight/shared';
import type * as THREE from 'three';

import { texturesOf } from './material-textures';
import { noteFrameTextureUpload } from './region-texture';
import { textureByteSize } from './resource-bytes';

/**
 * The bytes a millisecond of the slice stands for: what the floor machine's page copies in one, the rate its voxel
 * textures are written at too. Not measured: much of a texture's way is the work of other threads and of the GPU, which
 * the page's clock does not show.
 */
export const FIRST_TEXTURE_BYTES_PER_MS = 2 * 1024 * 1024;

const FRAME_MS = 1000 / 60;

interface SendingRenderer {
  initTexture(t: THREE.Texture): void;
  readonly _textures?: { has(t: THREE.Texture): boolean; get(t: THREE.Texture): { readonly initialized?: boolean } } | null;
}

/** The bytes each renderer may still send in the frame it is in. */
const frames = new WeakMap<object, { readonly frame: number; left: number }>();

/**
 * Whether what draws with `material` has its textures: those that `renderer` never sent go now, as far as this frame
 * has room for them (false: for some it has not).
 */
export function texturesThere(renderer: object, material: THREE.Material): boolean {
  const r = renderer as SendingRenderer;
  const sent = r._textures;
  if (frameArbiter.sharedMs === null || sent === undefined || sent === null) return true;
  const missing = new Set<THREE.Texture>();
  for (const t of texturesOf(material)) if (t.version > 0 && !(sent.has(t) && sent.get(t).initialized === true)) missing.add(t);
  if (missing.size === 0) return true;
  const interval = frameArbiter.intervalMs ?? FRAME_MS;
  const whole = frameArbiter.sliceMs('firstTextures', interval) * FIRST_TEXTURE_BYTES_PER_MS;
  let of = frames.get(renderer);
  if (of?.frame !== frameArbiter.frames) frames.set(renderer, (of = { frame: frameArbiter.frames, left: whole }));
  if (of.left <= 0) return false;
  let room = Math.min(of.left, frameArbiter.grant('firstTextures', interval) * FIRST_TEXTURE_BYTES_PER_MS);
  const from = performance.now();
  let uploaded = 0;
  for (const t of missing) {
    if (room <= 0) break;
    // (One with no data behind it is filled from another on the GPU as three makes it: `texture-stages.ts`.)
    const bytes = t.source.dataReady ? textureByteSize(t) : 0;
    if (bytes > whole && of.left < whole) continue;
    r.initTexture(t);
    missing.delete(t);
    uploaded += bytes;
    room -= bytes;
    of.left -= bytes;
  }
  if (uploaded > 0) noteFrameTextureUpload(renderer, 'first', uploaded);
  frameArbiter.took('firstTextures', performance.now() - from);
  return missing.size === 0;
}
