/**
 * A post stack rebuilt (a pass added or dropped after the scene) keeps its scene pass's outputs when their layout is
 * the same: three keys each draw's render context, and the node program built for it, by the outputs' MRT node, so
 * a new node gave every program of the scene a new key and all of them were built again. Real post stacks on three's
 * renderer (not initialised: the quads' draws are recorded, not made).
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { buildPostPipeline, type PostPlan } from './environment-nodes';
import { wgslRenderer } from './test-wgsl';

/** The low tier's stack: the scene pass with its motion target, the temporal upscale. */
const LOW: PostPlan = { ao: null, fogVolumes: false, dof: null, bloom: null, grading: null, aa: 'taau', displayBackground: null, samples: 0, upscale: { filter: 'bilinear', scale: 0.667 } };

type Pass = { isPassNode?: boolean; getMRT(): unknown };

/** The renderer, and the MRT node of the scene pass a stack's frame draws (read from its quad's program). */
function setup() {
  const r = wgslRenderer();
  let drawn: Pass | null = null;
  (r as unknown as { render(o: THREE.Object3D): void }).render = (object) => {
    const material = (object as THREE.Mesh).material as THREE.NodeMaterial & { fragmentNode: THREE.Node };
    material.fragmentNode.traverse((n: THREE.Node) => {
      if ((n as unknown as Pass).isPassNode === true) drawn ??= n as unknown as Pass;
    });
  };
  const outputsOf = (p: { render(): void }): unknown => {
    drawn = null;
    p.render();
    return (drawn as Pass | null)?.getMRT() ?? null;
  };
  return { r, outputsOf };
}

describe('the scene pass outputs across post stacks', () => {
  it('are the same node for the same layout, so the scene keeps its programs; their contexts go with the last stack', () => {
    const { r, outputsOf } = setup();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const first = buildPostPipeline(r, scene, camera, LOW);
    const outputs = outputsOf(first);
    expect(outputs, 'the temporal upscale reads the motion: the pass has outputs').not.toBeNull();
    // A render context drawn with them (three's own keeps its MRT node; the release forgets it).
    const contexts: Record<string, { mrt: unknown }> = { 'scene-pass': { mrt: outputs } };
    (r as unknown as { _renderContexts: unknown })._renderContexts = { _renderContexts: contexts };

    // The stack built again with another pass after the scene (the grading): the old one goes first, as the environment does.
    first.dispose();
    const second = buildPostPipeline(r, scene, camera, { ...LOW, grading: { brightness: 0, contrast: 1, saturation: 1, tint: '#ffffff', lift: 0, gamma: 1, gain: 1, vignette: 0, vignetteOffset: 1, lut: null } as never });
    expect(outputsOf(second), 'same layout: the same outputs (the same render contexts and programs)').toBe(outputs);

    // A stack drawn while another holds the layout: the contexts stay while one still draws with them.
    const third = buildPostPipeline(r, scene, camera, LOW);
    expect(outputsOf(third)).toBe(outputs);
    contexts['scene-pass'] = { mrt: outputs };
    second.dispose();
    expect(Object.keys(contexts), 'still drawn by the third').toEqual(['scene-pass']);
    third.dispose();
    expect(Object.keys(contexts), 'the last stack gone: its contexts are let go').toEqual([]);

    // Another layout (no motion: an upscale without TAAU) has no outputs of that kind.
    const plain = buildPostPipeline(r, scene, camera, { ...LOW, aa: 'none' });
    expect(outputsOf(plain)).not.toBe(outputs);
    plain.dispose();
  });
});
