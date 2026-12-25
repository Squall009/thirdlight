/**
 * The frame as drawn so far, read by a draw of it: its depth (soft particles, the scene behind a surface, a liquid's
 * thickness) and its colour (what a liquid bends). three's viewport texture nodes, but for a target whose picture takes
 * part of its texture (`picture-part.ts`): theirs copy as many pixels as the picture has, and WebGPU copies a depth
 * texture only whole. Here the copy is the texture's size, which also stays while the render scale steps, and a place
 * over the picture is moved into the part the picture takes.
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

const FrameDepthNode = inPart(THREE.ViewportDepthTextureNode as unknown as ViewportNode);
const FrameColorNode = inPart(THREE.ViewportTextureNode as unknown as ViewportNode);

/** The frame's depth before the draw that reads it, at `at` over the picture (absent: at the pixel), as the depth buffer holds it (x). */
export const frameDepth = (at?: N): N => nodeObject(new FrameDepthNode(at));
/** The frame's colour before the draw that reads it, at `at` over the picture (absent: at the pixel). */
export const frameColor = (at?: N): N => nodeObject(new FrameColorNode(at));
