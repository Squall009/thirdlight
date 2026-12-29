import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import BloomNode from 'three/examples/jsm/tsl/display/BloomNode.js';

import { buildBloom } from './post-bloom';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

type N = any;

/** What each pass of a frame draws: its target, its program, what it reads and its numbers, as they are when it is drawn. */
function frameOf(make: (input: N) => N, frames = 1): { passes: object[]; materials: THREE.Material[]; node: N } {
  const r = wgslRenderer() as N;
  r.setSize(1280, 720, false);
  const node = make(TSL.vec4(4, 2, 1, 1));
  node.setup({ getSharedContext: () => ({}) });
  let passes: object[] = [];
  let materials: THREE.Material[] = [];
  r.render = (quad: N) => {
    const target = r.getRenderTarget() as THREE.RenderTarget;
    const m = quad.material;
    materials.push(m);
    passes.push({
      name: quad.name,
      into: [target.texture.name, target.width, target.height],
      reads: m.colorTexture?.value.name,
      direction: m.direction?.value.toArray(),
      invSize: m.invSize?.value.toArray(),
      program: m.colorTexture === undefined ? null : fragmentWgslOf(r, new THREE.Scene(), quad),
    });
  };
  for (let i = 0; i < frames; i += 1) {
    passes = [];
    materials = [];
    node.updateBefore({ renderer: r });
  }
  return { passes, materials, node };
}

const three = (input: N): N => new (BloomNode as N)(input, 1, 0.4, 0.8);
const ours = (input: N): N => buildBloom(input, 1, 0.4, 0.8);

describe('bloom', () => {
  it("draws three's passes, in their order, with their programs, textures and numbers", () => {
    const was = frameOf(three).passes;
    expect(was).toHaveLength(12);
    expect(frameOf(ours).passes).toEqual(was);
    // In a second frame as in the first.
    expect(frameOf(ours, 2).passes).toEqual(frameOf(three, 2).passes);
  });

  it('has a material for every pass, and frees each', () => {
    const { materials, node } = frameOf(ours);
    expect(new Set(materials).size).toBe(12);
    const freed = new Set<THREE.Material>();
    for (const m of materials) m.addEventListener('dispose', () => void freed.add(m));
    node.dispose();
    expect(freed.size).toBe(12);
  });
});
