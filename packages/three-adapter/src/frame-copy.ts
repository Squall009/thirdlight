/**
 * The frame as drawn so far, read by a draw of it: its depth (soft particles, the scene behind a surface, a liquid's
 * thickness) and its colour (what a liquid bends). three's viewport texture nodes, but for a target whose picture takes
 * part of its texture (`picture-part.ts`): theirs copy as many pixels as the picture has, and WebGPU copies a depth
 * texture only whole. Here the copy is the texture's size, which also stays while the render scale steps, and a place
 * over the picture is moved into the part the picture takes.
 *
 * The depth is also copied once for all that read it, where three's nodes each make a copy of their own: a street with
 * five kinds of smoke and sparks copied the depth of the whole picture five times, and each time the pass it is drawn in
 * was ended and begun again. See {@link FrameDepthCopies}.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { partOf, textureSizeOf } from './picture-part';

const TSL: N = TSLTyped;
const { min, nodeObject, renderGroup, uniform } = TSL;

interface Frame {
  readonly renderer: { getRenderTarget(): THREE.RenderTarget | null; copyFramebufferToTexture(texture: THREE.Texture): void };
}

const WHOLE = new THREE.Vector4(1, 1, 1, 1);
/** `PicturePart.share` of the target drawn now (a target without a part: all of it). */
const shareNow: N = uniform(new THREE.Vector4(1, 1, 1, 1))
  .setGroup(renderGroup)
  .onRenderUpdate((frame: Frame) => partOf(frame.renderer.getRenderTarget())?.share.value ?? WHOLE);

type ViewportNode = new (uvNode?: N) => {
  setupUV(builder: N, uvNode: N): N;
  updateBefore(frame: Frame): void;
  getTextureForReference(reference: unknown): THREE.Texture;
};

const inPart = (Base: ViewportNode): ViewportNode =>
  class extends Base {
    override setupUV(builder: N, uvNode: N): N {
      return min(super.setupUV(builder, uvNode).mul(shareNow.xy), shareNow.zw);
    }

    override updateBefore(frame: Frame): void {
      const target = frame.renderer.getRenderTarget();
      if (target === null || partOf(target) === null) return super.updateBefore(frame);
      const copy = this.getTextureForReference(target);
      const { width, height } = textureSizeOf(target);
      const image = copy.image as { width: number; height: number };
      if (image.width !== width || image.height !== height) {
        image.width = width;
        image.height = height;
        copy.needsUpdate = true;
      }
      frame.renderer.copyFramebufferToTexture(copy);
    }
  };

/**
 * The copies of the depth: one texture a target, whoever reads it, and one copy for the draws from one that reads the
 * depth to the next that writes it. A see-through draw writes none as a rule (water does, and a net), so a picture has
 * one copy where nothing of the kind is in view. Only whoever draws a picture knows what each draw writes: it draws
 * {@link during} and tells what {@link wrote}. Outside of that a reader has a copy at its first draw of each render.
 */
export class FrameDepthCopies {
  private readonly textures = new WeakMap<THREE.RenderTarget, THREE.Texture>();
  private told = false;
  /** The target whose depth its copy holds as it is now. */
  private current: THREE.RenderTarget | null = null;

  /** `draw`, of whose draws {@link wrote} is told each that writes depth. */
  during(draw: () => void): void {
    this.told = true;
    this.current = null;
    try {
      draw();
    } finally {
      this.told = false;
      this.current = null;
    }
  }

  /** The draw just made wrote depth (or may have): the next reader has a copy of its own. */
  wrote(): void {
    this.current = null;
  }

  /** The texture `target`'s depth is copied into (`make`: the first time it is). */
  textureOf(target: THREE.RenderTarget, make: () => THREE.Texture): THREE.Texture {
    let texture = this.textures.get(target);
    if (texture === undefined) this.textures.set(target, (texture = make()));
    return texture;
  }

  /** `copy` the depth of `target` for a draw that reads it, unless the last copy still holds it. */
  read(target: THREE.RenderTarget | null, copy: () => void): void {
    if (target !== null && target === this.current) return;
    copy();
    this.current = this.told ? target : null;
  }
}

/** The page's copies of the depth. */
export const frameDepthCopies = new FrameDepthCopies();

class FrameDepthNode extends inPart(THREE.ViewportDepthTextureNode as unknown as ViewportNode) {
  override getTextureForReference(reference: unknown): THREE.Texture {
    const make = (): THREE.Texture => super.getTextureForReference(reference);
    return (reference as THREE.RenderTarget | null)?.isRenderTarget === true ? frameDepthCopies.textureOf(reference as THREE.RenderTarget, make) : make();
  }

  override updateBefore(frame: Frame): void {
    frameDepthCopies.read(frame.renderer.getRenderTarget(), () => super.updateBefore(frame));
  }
}
const FrameColorNode = inPart(THREE.ViewportTextureNode as unknown as ViewportNode);

/** The frame's depth before the draw that reads it, at `at` over the picture (absent: at the pixel), as the depth buffer holds it (x). */
export const frameDepth = (at?: N): N => nodeObject(new FrameDepthNode(at));
/** The frame's colour before the draw that reads it, at `at` over the picture (absent: at the pixel). */
export const frameColor = (at?: N): N => nodeObject(new FrameColorNode(at));
