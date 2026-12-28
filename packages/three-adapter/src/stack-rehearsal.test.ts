/**
 * A picture stack goes through its frame without drawing it, to have the programs its passes lack made. three's own
 * renderer and node builder, with only the GPU device absent: what is built is what three builds, and what reaches the
 * GPU is counted at three's backend.
 */
import * as THREE from 'three';
import { NodeMaterial, WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';

import { installProgramKeys } from './node-builds';
import { inRehearsal, OwnPrograms, rehearse } from './stack-rehearsal';

interface Inner {
  _objects: { get(...a: unknown[]): object };
  _nodes: { getForRender(ro: object): object; _createNodeBuilder(...a: unknown[]): object };
  _renderContexts: { get(t: null): object };
  _currentRenderContext: object | null;
  _handleObjectFunction: (...a: never[]) => void;
  lighting: { getNode(s: THREE.Scene): object };
  renderObject(...a: unknown[]): void;
  backend: Record<string, unknown>;
}

async function stage() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const sent: string[] = [];
  // `draw` its own, the others its kind's: both are to be there again after a rehearsal.
  const kind = Object.getPrototypeOf(r.backend) as Record<string, unknown>;
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } }, draw: () => void sent.push('draw') });
  await r.init();
  installProgramKeys(r);
  const inner = r as unknown as Inner;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  inner._currentRenderContext = Object.assign(inner._renderContexts.get(null), { width: 1, height: 1, camera });
  const lights = inner.lighting.getNode(scene);
  let builds = 0;
  const create = inner._nodes._createNodeBuilder.bind(inner._nodes);
  inner._nodes._createNodeBuilder = (...a) => ((builds += 1), create(...a));
  inner._handleObjectFunction = ((object: THREE.Object3D, material: THREE.Material, s: THREE.Scene, c: THREE.Camera, l: unknown, _g: unknown, clip: unknown, pass: unknown) => {
    inner._nodes.getForRender(inner._objects.get(object, material, s, c, l, inner._currentRenderContext, clip, pass));
    (inner.backend['draw'] as () => void)();
  }) as never;
  const passes = Array.from({ length: 5 }, (_, i) => {
    const material = new NodeMaterial();
    material.customProgramCacheKey = () => `pass ${i}`;
    return new THREE.Mesh(new THREE.PlaneGeometry(), material);
  });
  /** A frame of the stack: each of its passes, between the backend's own steps. */
  const during: boolean[] = [];
  const frame = (): void => {
    for (const m of passes) {
      during.push(inRehearsal());
      inner.renderObject(m, scene, camera, m.geometry, m.material, null, lights);
    }
  };
  const counted = (run: () => void): number => {
    const before = builds;
    run();
    return builds - before;
  };
  return { r, inner, kind, sent, frame, counted, during, passes };
}

describe("a stack's frame gone through without drawing it", () => {
  let s: Awaited<ReturnType<typeof stage>>;
  beforeEach(async () => {
    s = await stage();
  });

  it('makes the programs its passes lack as long as there is time, one at least, and says when none is left out', () => {
    // Each program takes 2 ms.
    let at = 0;
    const now = (): number => at;
    const { _createNodeBuilder: create } = s.inner._nodes;
    s.inner._nodes._createNodeBuilder = (...a) => ((at += 2), create.apply(s.inner._nodes, a));
    const made: [boolean, number][] = [];
    for (let i = 0; i < 4; i += 1) {
      let there = false;
      const n = s.counted(() => void (there = rehearse(s.r, s.frame, 3, [], now)));
      made.push([there, n]);
    }
    expect(made).toEqual([
      [false, 2],
      [false, 2],
      [true, 1],
      [true, 0],
    ]);
    // The frame that draws them builds nothing.
    expect(s.counted(s.frame)).toBe(0);
    expect(s.sent).toHaveLength(5);
  });

  it('sends nothing to the GPU, and leaves the renderer as it was', () => {
    const { renderObject } = s.inner;
    const own = s.inner.backend['draw'];
    const before = Object.keys(s.inner.backend).sort();
    let meanwhile: unknown[] = [];
    rehearse(s.r, () => {
      s.frame();
      meanwhile = ['beginRender', 'clear', 'copyTextureToTexture'].map((step) => (s.inner.backend[step] as (...a: unknown[]) => unknown)());
    }, 100, []);
    expect(s.sent).toEqual([]);
    expect(meanwhile).toEqual([undefined, undefined, undefined]);
    expect(s.inner.renderObject).toBe(renderObject);
    expect(s.inner.backend['draw']).toBe(own);
    expect(s.inner.backend['beginRender']).toBe(s.kind['beginRender']);
    expect(Object.keys(s.inner.backend).sort()).toEqual(before);
  });

  it('is told apart from a drawn frame while it runs, and only then', () => {
    rehearse(s.r, s.frame, 100, []);
    expect(s.during).toEqual([true, true, true, true, true]);
    s.during.length = 0;
    s.frame();
    expect(s.during).toEqual([false, false, false, false, false]);
  });

  it('that throws is no reason to keep the renderer in it', () => {
    const { renderObject } = s.inner;
    expect(() =>
      rehearse(s.r, () => {
        throw new Error('a pass failed');
      }, 100, []),
    ).toThrow('a pass failed');
    expect(inRehearsal()).toBe(false);
    expect(s.inner.renderObject).toBe(renderObject);
    s.frame();
    expect(s.sent).toHaveLength(5);
  });
});

describe("a stack's own programs", () => {
  it('are there once the last of its passes has its pipeline too, and are not gone through again', async () => {
    const s = await stage();
    let frames = 0;
    const own = new OwnPrograms(s.r as never, new THREE.Scene(), () => {
      frames += 1;
      s.frame();
    });
    expect([own.make(1e9), own.made]).toEqual([false, true]);
    await Promise.resolve();
    await Promise.resolve();
    expect([own.make(1e9), frames]).toEqual([true, 1]);
  });

  it('are made all at once where no frame waits for them, and by a frame that drew them', async () => {
    const s = await stage();
    let frames = 0;
    const stack = (): OwnPrograms =>
      new OwnPrograms(s.r as never, new THREE.Scene(), () => {
        frames += 1;
        s.frame();
      });
    const own = stack();
    let left: readonly Promise<void>[] = [];
    expect([s.counted(() => void (left = own.makeAll())), own.made]).toEqual([5, true]);
    expect(own.makeAll(), 'what the driver was asked for, until it is there').toBe(left);
    await Promise.resolve();
    await Promise.resolve();
    expect([own.make(0), frames]).toEqual([true, 1]);
    const drawn = stack();
    drawn.drew();
    expect([drawn.makeAll(), drawn.make(0), frames]).toEqual([[], true, 1]);
  });

  it('of one whose frame throws are left to the frame that draws it, with the renderer put back', async () => {
    const s = await stage();
    const pass = new THREE.RenderTarget(4, 4);
    s.r.toneMapping = THREE.ACESFilmicToneMapping;
    s.r.outputColorSpace = THREE.SRGBColorSpace;
    const own = new OwnPrograms(s.r as never, new THREE.Scene(), () => {
      s.r.toneMapping = THREE.NoToneMapping;
      s.r.outputColorSpace = THREE.LinearSRGBColorSpace;
      s.r.setRenderTarget(pass as never);
      throw new Error('a pass failed');
    });
    expect(own.make(100)).toBe(true);
    expect([s.r.toneMapping, s.r.outputColorSpace, s.r.getRenderTarget()]).toEqual([THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace, null]);
  });
});
