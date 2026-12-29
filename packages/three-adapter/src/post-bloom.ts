/**
 * Three's bloom with a material of its own for every blur.
 *
 * Three blurs each of the glow's five sizes across and then down with one material, whose direction and texture it
 * changes in between: the number is written to the buffer the first pass has just been recorded with, so the two can
 * never go to the graphics card together, and ten buffers are written in every frame. Here each pass has its material,
 * its direction and its texture for good. Nothing of a pass changes from frame to frame but the size of the picture,
 * and the picture is three's.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import BloomNode from 'three/examples/jsm/tsl/display/BloomNode.js';

import type { N } from './effects-tsl';
import { drawIntoOwnTarget } from './own-target-draw';

const TSL: N = TSLTyped;

/** What three's blur material carries (its uniforms and the texture it reads). */
interface BlurMaterial extends THREE.NodeMaterial {
  readonly colorTexture: { value: THREE.Texture };
  readonly direction: { value: THREE.Vector2 };
  readonly invSize: { value: THREE.Vector2 };
}

/** The radii three's blurs reach, by size (`BloomNode.setup`). */
const BLUR_RADII = [6, 10, 14, 18, 22] as const;

const Base = BloomNode as unknown as new (input: N, strength: number, radius: number, threshold: number) => {
  _renderTargetBright: THREE.RenderTarget;
  _renderTargetsHorizontal: THREE.RenderTarget[];
  _renderTargetsVertical: THREE.RenderTarget[];
  _separableBlurMaterials: BlurMaterial[];
  _highPassFilterMaterial: THREE.NodeMaterial;
  _compositeMaterial: THREE.NodeMaterial;
  _getSeparableBlurMaterial(context: N, radius: number): BlurMaterial;
  setSize(width: number, height: number): void;
  setup(builder: N): N;
  dispose(): void;
};

class GlowNode extends Base {
  /** The blurs down; three's own are the ones across. */
  private readonly down: BlurMaterial[] = [];
  private readonly quad = new THREE.QuadMesh(new THREE.NodeMaterial());
  private readonly size = new THREE.Vector2();
  private state: unknown;

  override setup(builder: N): N {
    const out = super.setup(builder);
    if (this.down.length > 0) return out;
    const shared = TSL.context(builder.getSharedContext());
    BLUR_RADII.forEach((radius, i) => {
      const across = this._separableBlurMaterials[i]!;
      const down = this._getSeparableBlurMaterial(shared, radius);
      across.direction.value = new THREE.Vector2(1, 0);
      across.colorTexture.value = (i === 0 ? this._renderTargetBright : this._renderTargetsVertical[i - 1]!).texture;
      down.direction.value = new THREE.Vector2(0, 1);
      down.colorTexture.value = this._renderTargetsHorizontal[i]!.texture;
      this.down.push(down);
    });
    return out;
  }

  override setSize(width: number, height: number): void {
    super.setSize(width, height);
    this.down.forEach((m, i) => m.invSize.value.copy(this._separableBlurMaterials[i]!.invSize.value));
  }

  updateBefore({ renderer }: { renderer: THREE.WebGPURenderer }): void {
    this.state = THREE.RendererUtils.resetRendererState(renderer, this.state as never);
    const { x, y } = renderer.getDrawingBufferSize(this.size);
    this.setSize(x, y);
    this.draw(renderer, this._renderTargetBright, this._highPassFilterMaterial, 'Bloom [ High Pass ]');
    this.down.forEach((down, i) => {
      this.draw(renderer, this._renderTargetsHorizontal[i]!, this._separableBlurMaterials[i]!, `Bloom [ Blur Horizontal - ${i} ]`);
      this.draw(renderer, this._renderTargetsVertical[i]!, down, `Bloom [ Blur Vertical - ${i} ]`);
    });
    this.draw(renderer, this._renderTargetsHorizontal[0]!, this._compositeMaterial, 'Bloom [ Composite ]');
    THREE.RendererUtils.restoreRendererState(renderer, this.state as never);
  }

  private draw(renderer: THREE.WebGPURenderer, target: THREE.RenderTarget, material: THREE.NodeMaterial, name: string): void {
    this.quad.material = material;
    this.quad.name = name;
    drawIntoOwnTarget(renderer, target, () => this.quad.render(renderer));
  }

  override dispose(): void {
    super.dispose();
    for (const m of this.down) m.dispose();
  }
}

/** The glow of `input` (three's `bloom`). */
export function buildBloom(input: N, strength: number, radius: number, threshold: number): N {
  return TSL.nodeObject(new GlowNode(TSL.nodeObject(input), strength, radius, threshold));
}
