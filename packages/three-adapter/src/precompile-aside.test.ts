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

import { settled } from './compute-device-fixture';
import { compileIntoTarget, SETTLED_PRECOMPILE, withPipelines } from './environment-nodes';
import { pipelinesLeft, setPrecompileSyncBuild } from './node-builds';
import { OWN_PASS_KEY, type OwnPass } from './own-target-draw';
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

describe('a precompile of an object that draws a pass of its own', () => {
  /** What each compile was asked for, on what the renderer draws into at the time, ended by hand. */
  function recording() {
    const r = renderer();
    const asked: { draws: readonly THREE.Object3D[]; scene: unknown; target: unknown; outputs: unknown; end(): void; fail(): void }[] = [];
    (r as unknown as { compileAsync(root: THREE.Object3D, camera: THREE.Camera, scene: unknown): Promise<void> }).compileAsync = (root, _camera, scene) =>
      new Promise((end, fail) => void asked.push({ draws: [...root.children], scene, target: r.getRenderTarget(), outputs: r.getMRT(), end, fail: () => fail(new Error('refused')) }));
    return { r, asked };
  }

  it('builds that pass\'s draws with it, for their scene and target, and is through once all are, whatever becomes of one', async () => {
    const { r, asked } = recording();
    const [scene, ownScene] = [new THREE.Scene(), new THREE.Scene()];
    const [shade, march] = [new THREE.Mesh(), new THREE.Mesh()];
    const ownTarget = new THREE.RenderTarget(4, 4);
    let draws: THREE.Object3D[] = [march];
    shade.userData[OWN_PASS_KEY] = { scene: ownScene, target: ownTarget, draws: (frame) => (frame === scene ? draws : []) } satisfies OwnPass;
    const pass = new THREE.RenderTarget(4, 4, { count: 2 });
    const outputs = mrt({ output, normal: normalView });
    const job = compileIntoTarget(r, scene, new THREE.PerspectiveCamera(), pass, outputs, [shade]);
    expect(asked.map(({ draws: d, scene: s, target: t, outputs: o }) => [d, s, t, o])).toEqual([
      [[march], ownScene, ownTarget, null],
      [[shade], scene, pass, outputs],
    ]);
    expect(r.getRenderTarget(), 'the frame\'s compile holds its pass').toBe(pass);
    let end = 'under way';
    job.done.then(
      () => void (end = 'built'),
      () => void (end = 'failed'),
    );
    asked[0]!.fail();
    await settled();
    expect([end, r.getRenderTarget()]).toEqual(['under way', pass]);
    asked[1]!.end();
    await settled();
    expect([end, r.getRenderTarget(), r.getMRT()]).toEqual(['failed', null, null]);
    // Nothing of its own to draw now: compiled like any other.
    draws = [];
    compileIntoTarget(r, scene, new THREE.PerspectiveCamera(), pass, outputs, [shade]).release();
    expect(asked).toHaveLength(3);
    pass.dispose();
    ownTarget.dispose();
  });

  it('says when the pipelines it left to the device are there, and that they move; none are left while frames are drawn', async () => {
    const { r, asked } = recording();
    const scene = new THREE.Scene();
    setPrecompileSyncBuild(r, true);
    const job = compileIntoTarget(r, scene, new THREE.PerspectiveCamera(), null, null);
    const made: (() => void)[] = [];
    const left = pipelinesLeft(r) as Promise<void>[];
    for (let n = 0; n < 2; n += 1) left.push(new Promise((there) => void made.push(there)));
    setPrecompileSyncBuild(r, false);
    let there = false;
    void job.pipelines!.then(() => void (there = true));
    asked[0]!.end();
    await job.done;
    await settled();
    expect(there).toBe(false);
    const before = job.lastProgressAt();
    made[0]!();
    await settled();
    expect(job.lastProgressAt()).toBeGreaterThan(before);
    expect(there).toBe(false);
    made[1]!();
    await settled();
    expect(there).toBe(true);
    expect(compileIntoTarget(r, scene, new THREE.PerspectiveCamera(), null, null).pipelines).toBeUndefined();
  });

  it('is through once what it was given beside it is there too, and moves with that; one that fails says so alone', async () => {
    const made: (() => void)[] = [];
    const beside = Array.from({ length: 2 }, () => new Promise<void>((there) => void made.push(there)));
    expect(withPipelines(SETTLED_PRECOMPILE, [])).toBe(SETTLED_PRECOMPILE);
    const job = withPipelines({ ...SETTLED_PRECOMPILE, lastProgressAt: () => 1 }, beside);
    let there = false;
    void job.pipelines!.then(() => void (there = true));
    await settled();
    expect([job.lastProgressAt(), there]).toEqual([1, false]);
    made[0]!();
    await settled();
    expect(job.lastProgressAt()).toBeGreaterThan(1);
    expect(there).toBe(false);
    made[1]!();
    await settled();
    expect(there).toBe(true);
    const refused = withPipelines({ ...SETTLED_PRECOMPILE, done: Promise.reject(new Error('refused')) }, [Promise.resolve()]);
    await expect(refused.done).rejects.toThrow('refused');
    await refused.pipelines;
  });
});
