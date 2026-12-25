/**
 * The pages of saved light on the GPU: one array texture, a page a layer,
 * that the bakes drawn share.
 *
 * A bake's pages are written into layers of their own and stay in them while
 * other bakes come and go: what is drawn from them keeps its light. Where the
 * layers run out a texture with more takes this one's place, what it held
 * copied there on the GPU. The texture has no copy on the CPU: on another
 * device (a lost one) every page is written again.
 */
import * as THREE from 'three/webgpu';

import { copyTextureInto, freshTexture, uploadTextureRegion, type RegionTextureRenderer } from './region-texture';
import { SURFACE_PAGE_TEXELS, SURFACE_TEXEL_BYTES } from './surface-cache-atlas';

/** Half floats of a page. */
export const SURFACE_PAGE_HALVES = SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS * 4;
/** Layers of an array texture where the device does not say: the least WebGPU gives. */
const USUAL_LAYERS = 256;
/** How many times its layers a texture that runs out of them has next, at least: bakes come one by one. */
const GROWTH = 1.5;
/** Frames a replaced texture is kept for draws that still have it bound. */
const RETIRED_FRAMES = 2;

function pagesTexture(layers: number): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(null, SURFACE_PAGE_TEXELS, SURFACE_PAGE_TEXELS, layers);
  tex.type = THREE.HalfFloatType;
  tex.format = THREE.RGBAFormat;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.name = 'saved light pages';
  // Made on the GPU without data: the pages are written there one by one.
  tex.source.dataReady = false;
  return freshTexture(tex);
}

export class SavedPages {
  /** What the pages are in now (another one once it ran out of layers). */
  texture = pagesTexture(1);
  /** The layers no page has, the lowest last. */
  private free = [0];
  /** One past the highest layer a page had so far: what a larger texture takes over. */
  private held = 0;
  private readonly retired: { readonly texture: THREE.Texture; frames: number }[] = [];
  /** The renderer they are written with. */
  private on: unknown = null;

  /** Layers there are, taken or not. */
  get layers(): number {
    return this.texture.image.depth;
  }

  /** Whether `renderer` is another one than the pages were written with: it has none of them. */
  lost(renderer: unknown): boolean {
    const lost = this.on !== null && this.on !== renderer;
    this.on = renderer;
    return lost;
  }

  /** Layers for `count` pages, all of one bake (null: the device has no room for so many). */
  take(renderer: RegionTextureRenderer, count: number): number[] | null {
    const missing = count - this.free.length;
    if (missing > 0 && !this.grow(renderer, this.layers + missing)) return null;
    const taken = this.free.splice(this.free.length - count, count).reverse();
    this.held = Math.max(this.held, 1 + (taken.at(-1) ?? -1));
    return taken;
  }

  /** `layers` hold pages no more: what comes next is written over them. */
  give(layers: readonly number[]): void {
    this.free = [...this.free, ...layers].sort((a, b) => b - a);
  }

  /** Page `page` of `texels` into `layer`. */
  write(renderer: RegionTextureRenderer, layer: number, texels: Uint16Array, page: number): void {
    const data = texels.subarray(page * SURFACE_PAGE_HALVES, (page + 1) * SURFACE_PAGE_HALVES);
    uploadTextureRegion(renderer, this.texture, data, { x: 0, y: 0, z: layer, width: SURFACE_PAGE_TEXELS, height: SURFACE_PAGE_TEXELS, depth: 1 }, SURFACE_TEXEL_BYTES);
  }

  /** A texture of `least` layers or more in place of this one (false: more than the device has). */
  private grow(renderer: RegionTextureRenderer, least: number): boolean {
    const { limits } = (renderer.backend.device ?? {}) as { limits?: { maxTextureArrayLayers?: number } };
    const most = limits?.maxTextureArrayLayers ?? USUAL_LAYERS;
    if (least > most) return false;
    const was = this.texture;
    const had = this.layers;
    const next = pagesTexture(Math.min(most, Math.max(least, Math.ceil(had * GROWTH))));
    if (this.held > 0) copyTextureInto(renderer, was, next, { width: SURFACE_PAGE_TEXELS, height: SURFACE_PAGE_TEXELS, depth: this.held });
    this.retired.push({ texture: was, frames: RETIRED_FRAMES });
    this.texture = next;
    this.give(Array.from({ length: this.layers - had }, (_, i) => had + i));
    return true;
  }

  /** Once a frame: the textures replaced that no draw has bound any more are let go. */
  frame(): void {
    while (this.retired.length > 0 && this.retired[0]!.frames <= 0) this.retired.shift()!.texture.dispose();
    for (const r of this.retired) r.frames -= 1;
  }

  dispose(): void {
    for (const r of this.retired.splice(0)) r.texture.dispose();
    this.texture.dispose();
  }
}
