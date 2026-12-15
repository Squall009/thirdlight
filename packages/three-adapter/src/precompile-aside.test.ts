/**
 * A frame drawn while a precompile holds the renderer's target draws through the compile's `aside`, and the draw
 * itself can let the compile go: a post stack rebuilt inside the frame (its passes changed) disposes the old stack,
 * which releases the compile into the old scene pass. The renderer is three's own (never initialised: its target
 * and outputs are plain state); only `compileAsync` stands in, a compile that has not settled.
 */
import * as THREE from 'three';
import { mrt, output, normalView } from 'three/tsl';
import { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { compileIntoTarget } from './environment-nodes';
import { buildOnly } from './test-wgsl';

function renderer(): WebGPURenderer {
  const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
  const r = buildOnly(new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, forceWebGL: true }));
  // A compile that never settles here: the hold lasts until it is released.
  (r as unknown as { compileAsync: () => Promise<void> }).compileAsync = () => new Promise<void>(() => undefined);
  return r;
}

describe('a precompile drawn aside', () => {
  it('binds its pass target again after a draw only while it still holds', () => {
    const r = renderer();
    const scene = new THREE.Scene();
    const pass = new THREE.RenderTarget(4, 4, { count: 2 });
    const outputs = mrt({ output, normal: normalView });
    const job = compileIntoTarget(r, scene, new THREE.PerspectiveCamera(), pass, outputs);
    expect(r.getRenderTarget(), 'the compile holds the pass target').toBe(pass);
    expect(r.getMRT()).toBe(outputs);

    // A frame while it holds: drawn with the renderer's own target, the pass's bound again after.
    job.aside(() => {
      expect(r.getRenderTarget()).toBe(null);
      expect(r.getMRT()).toBe(null);
    });
    expect(r.getRenderTarget()).toBe(pass);
    expect(r.getMRT()).toBe(outputs);

    // A frame whose draw rebuilt the post stack: the old stack's compile is released inside the draw.
    job.aside(() => job.release());
    expect(r.getRenderTarget(), 'the next frame draws to the screen, not into the gone pass').toBe(null);
    expect(r.getMRT()).toBe(null);

    // Released, a later aside draws as it is.
    job.aside(() => expect(r.getRenderTarget()).toBe(null));
    expect(r.getRenderTarget()).toBe(null);
    pass.dispose();
  });
});
