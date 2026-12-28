/**
 * A node drawn into a target by a pass of its own, once a frame, for other passes to sample (three's `rtt`).
 *
 * Three marks that pass's material as changed each time a program that samples the picture is built. A picture read by
 * several programs was so built again in the frame after the last of them, and the passes it samples itself with it.
 * Its second program does the same as its first in other words (three writes a program's functions in the order it
 * comes upon them, which is another one then), so the driver compiled it again too: a fog's march for half a second,
 * within a frame. What such a pass draws is given by its node, whoever samples it: it is built once.
 */
import type * as THREE from 'three';
import { nodeObject } from 'three/tsl';
import { RTTNode, TextureNode } from 'three/webgpu';

import type { N } from './effects-tsl';

/** What the target is made as, and its share of the screen's size. */
export interface DrawnTextureOptions extends THREE.RenderTargetOptions {
  readonly resolutionScale?: number;
}

class DrawnTexture extends RTTNode {
  /** Its pass knows what it draws. */
  private begun = false;

  setup(builder: N): N {
    const sampled = (this.begun ? TextureNode : RTTNode).prototype as { setup(this: unknown, builder: N): N };
    this.begun = true;
    return sampled.setup.call(this, builder);
  }
}

/** `node` drawn into a target of its own, as a texture node: at the screen's size times `resolutionScale`. Its `dispose` frees the target. */
export function drawnTexture(node: N, options: DrawnTextureOptions = {}): N {
  return new DrawnTexture(nodeObject(node), null, null, options as never);
}
