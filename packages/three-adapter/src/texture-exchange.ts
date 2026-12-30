/**
 * Another GPU texture for a texture that is drawn, with none of its draws made anew.
 *
 * WebGPU binds a texture by a bind group, which names it for good, and a texture has one size for good: one that comes
 * sharper is another, and three makes the bind group of every draw that wears it again, and the draw with it. A town's
 * atlas is worn by two thousand draws and comes in five sizes, each of its three pictures by itself: that was as many
 * frames of several times their length as the player walks towards something.
 *
 * But draws of one material share their bind groups (`shared-bind-groups.ts`). So those few are made again here, for
 * all who hold them, and the recordings that name the old texture are recorded again with the draws they have
 * (`recorded-draw.ts`). three is told that it has sent the version the texture has now, and the draws' own watchers that
 * this version is nothing to them (`texture-disposals.ts`); who copies the picture elsewhere sees another version.
 *
 * Private API of the pinned three version (`_textures`, the backend's record of a texture and of its views).
 */
import type * as THREE from 'three';

import { exchangeNamed } from './recorded-draw';
import { isOnGpu, type TakeTextureRenderer } from './region-texture';
import { exchanged } from './texture-disposals';
import { groupExchangeOf } from './uniform-pages';

/** What is used of a WebGPU texture. */
interface GpuTexture {
  readonly width: number;
  readonly height: number;
  readonly depthOrArrayLayers: number;
  readonly mipLevelCount: number;
  createView(d: { dimension: string; mipLevelCount: number; baseMipLevel: number }): object;
  destroy(): void;
}

/** Whether another GPU texture can take the place of that of `texture` with its draws left as they are. */
export function exchangeable(renderer: TakeTextureRenderer, texture: THREE.Texture): boolean {
  return renderer._textures?.has(texture) === true && renderer._textures.get(texture).initialized === true && isOnGpu(renderer, texture) && groupExchangeOf(renderer) !== null;
}

/** `texture` has the GPU texture of `next` from here on, in every bind group and recording that names its own: none of its draws is made anew. Both of the others go. (false: that cannot be done, and nothing was.) */
export function exchangeGpuTexture(renderer: TakeTextureRenderer, texture: THREE.Texture, next: THREE.Texture): boolean {
  if (!exchangeable(renderer, texture)) return false;
  const own = renderer.backend.get(texture) as Record<string, unknown> & { texture?: GpuTexture };
  const made = renderer.backend.get(next) as { texture?: GpuTexture; textureDescriptorGPU?: unknown; format?: unknown };
  const was = own.texture!;
  const { texture: now } = made;
  if (now === undefined) return false;
  const layered = (texture as { isArrayTexture?: boolean }).isArrayTexture === true || (texture as { isCompressedArrayTexture?: boolean }).isCompressedArrayTexture === true;
  // (three keeps a texture's views beside it, by their size.)
  const views = Object.keys(own).filter((k) => k.startsWith('view-'));
  const seen = new Set(views.map((k) => own[k]));
  for (const k of views) own[k] = undefined;
  const view = now.createView({ dimension: layered ? '2d-array' : '2d', mipLevelCount: now.mipLevelCount, baseMipLevel: 0 });
  own[`view-${now.width}-${now.height}${now.depthOrArrayLayers > 1 ? `-${now.depthOrArrayLayers}` : ''}-${now.mipLevelCount}-0`] = view;
  own.texture = now;
  own['textureDescriptorGPU'] = made.textureDescriptorGPU;
  own['format'] = made.format;
  if (seen.size > 0) groupExchangeOf(renderer)!(seen, view);
  exchangeNamed(was, now);
  exchanged(texture);
  renderer._textures!.get(texture).version = texture.version;
  was.destroy();
  made.texture = undefined;
  next.dispose();
  return true;
}
