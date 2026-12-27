/**
 * Several pictures from one renderer: each keeps its own values on it, a compile goes on in its own picture's seat, and
 * the renderer rests with the first. three's own renderer and compile, with only the GPU absent.
 */
import * as THREE from 'three';
import { mrt, output } from 'three/tsl';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPacerOf } from './build-pacer';
import { installBuildMarks, installPrecompileTargets } from './node-builds';
import { installPrecompileTurns } from './precompile-turns';
import { addSeat, inSeat, removeSeat, seatNow, takesSeats } from './renderer-seats';

interface Inner {
  _textures: unknown;
  _background: { update(...a: unknown[]): void };
  _geometries: { updateForRender(ro: unknown): void };
  _bindings: { updateForRender(ro: unknown): void };
  _pipelines: { getForRender(ro: { object: THREE.Object3D }): void };
  _destroyCanvasTarget(t: unknown): void;
  contextNode: { value: Record<string, unknown> };
}

const canvasOf = (name: string) => ({ name, width: 640, height: 360, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} });

async function renderer() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const first = canvasOf('first');
  const r = new WebGPURenderer({ canvas: first as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, updateSize: () => undefined, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  const inner = r as unknown as Inner;
  const targets = new WeakMap<THREE.RenderTarget, object>();
  const attached = (t: THREE.RenderTarget): object => {
    if (!targets.has(t)) targets.set(t, { textures: t.textures, depthTexture: null, width: 8, height: 8 });
    return targets.get(t)!;
  };
  inner._textures = { updateRenderTarget() {}, get: attached };
  inner._background.update = () => undefined;
  inner._geometries.updateForRender = () => undefined;
  inner._bindings.updateForRender = () => undefined;
  /** What the renderer had when it made each draw's pipeline, by the draw's name. */
  const made: Record<string, unknown[]> = {};
  inner._pipelines.getForRender = (ro) => void (made[ro.object.name] = [r.domElement, r.getRenderTarget(), r.getMRT(), r.toneMappingExposure]);
  installBuildMarks(r);
  installPrecompileTargets(r);
  installPrecompileTurns(r);
  return { r, inner, made, first, second: canvasOf('second') };
}

/** What of the renderer is its picture's, as a frame finds it. */
const found = (r: WebGPURenderer): unknown[] => [r.toneMapping, r.toneMappingExposure, r.getPixelRatio(), r.getSize(new THREE.Vector2()).toArray(), r.getRenderTarget(), r.getMRT(), r.domElement];

describe('two pictures from one renderer', () => {
  it('each find what they left on it, and the renderer rests with the first', async () => {
    const { r, first, second } = await renderer();
    expect(takesSeats(r)).toBe(true);
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1.5;
    r.setPixelRatio(2);
    const mine = found(r);
    addSeat(r, second);
    expect(found(r)).toEqual(mine);

    const target = new THREE.RenderTarget(8, 8);
    const outputs = mrt({ output });
    const left = inSeat(r, second, () => {
      expect(r.domElement).toBe(second);
      expect(r.getRenderTarget()).toBeNull();
      r.toneMapping = THREE.NoToneMapping;
      r.toneMappingExposure = 0.25;
      r.setPixelRatio(1);
      r.setSize(320, 360, false);
      // As a compile under way leaves them, over several frames.
      r.setRenderTarget(target);
      r.setMRT(outputs);
      return found(r);
    });
    expect(found(r)).toEqual(mine);
    expect(seatNow(r)).toBe(first);
    expect(inSeat(r, second, () => found(r))).toEqual(left);
    expect([second.width, second.height]).toEqual([320, 360]);
  });

  it('build their programs with a context of their own (a see-through of one is not in the other)', async () => {
    const { r, inner, second } = await renderer();
    addSeat(r, second);
    inSeat(r, second, () => void (inner.contextNode.value['mask'] = 'second'));
    expect(inner.contextNode.value['mask']).toBeUndefined();
    inner.contextNode.value['mask'] = 'first';
    expect(inSeat(r, second, () => inner.contextNode.value['mask'])).toBe('second');
  });

  it('of one scene: a further one is drawn as the first is, onto its own canvas and as bright as it is itself', async () => {
    const { r, inner, second } = await renderer();
    addSeat(r, second, new THREE.PerspectiveCamera());
    inner.contextNode.value['mask'] = 'first';
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1.5;
    r.setRenderTarget(new THREE.RenderTarget(8, 8));
    const mine = found(r);
    inSeat(r, second, () => {
      expect([r.toneMapping, inner.contextNode.value['mask'], r.getRenderTarget(), r.domElement]).toEqual([THREE.AgXToneMapping, 'first', null, second]);
      r.toneMappingExposure = 0.5;
    });
    expect(found(r)).toEqual(mine);
    r.toneMapping = THREE.NeutralToneMapping;
    expect(inSeat(r, second, () => [r.toneMapping, r.toneMappingExposure])).toEqual([THREE.NeutralToneMapping, 0.5]);
  });

  it('of one scene: three keeps what it knows of an object once for each camera, with one program for both', async () => {
    const { r, second } = await renderer();
    const camera = new THREE.PerspectiveCamera();
    addSeat(r, second, camera);
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new MeshBasicNodeMaterial());
    const inside = r as unknown as { _objects: { get(...a: unknown[]): { getCacheKey(): number; dispose(): void; material: THREE.Material; version: number; initialCacheKey: number } }; _renderContexts: { get(...a: unknown[]): unknown }; lighting: { getNode(s: THREE.Scene): unknown } };
    const lights = inside.lighting.getNode(scene);
    const context = inside._renderContexts.get();
    const of = (c: THREE.Camera, pass?: string | null) => inside._objects.get(mesh, mesh.material, scene, c, lights, context, null, pass);
    const [first, further] = [of(new THREE.PerspectiveCamera()), of(camera)];
    expect(further).not.toBe(first);
    expect(further.getCacheKey()).toBe(first.getCacheKey());
    // The same again for each, whichever of the first's cameras (a shadow's) draws; a pass by name is another record.
    expect([of(new THREE.OrthographicCamera()) === first, of(camera) === further, of(camera, null) === further, of(camera, 'backSide') === further]).toEqual([true, true, true, false]);
    // One that has to be made anew is found where it was asked for.
    further.initialCacheKey += 1;
    mesh.material.needsUpdate = true;
    const anew = of(camera);
    expect([anew === further, of(camera) === anew]).toEqual([false, true]);
  });

  it('give the renderer back when a frame throws, also from within the other\'s', async () => {
    const { r, first, second } = await renderer();
    addSeat(r, second);
    expect(() => inSeat(r, second, () => { throw new Error('a bad draw'); })).toThrow('a bad draw');
    expect(seatNow(r)).toBe(first);
    inSeat(r, second, () => {
      expect(inSeat(r, first, () => r.domElement)).toBe(first);
      expect(r.domElement).toBe(second);
    });
  });

  it('that goes takes what the graphics card holds for its canvas along', async () => {
    const { r, inner, first, second } = await renderer();
    const gone: unknown[] = [];
    inner._destroyCanvasTarget = (t) => void gone.push((t as { domElement: unknown }).domElement);
    addSeat(r, second);
    inSeat(r, second, () => r.setSize(100, 100, false));
    removeSeat(r, second);
    removeSeat(r, first);
    expect(gone).toEqual([second]);
    // A late caller of the picture that went draws nowhere new.
    expect(inSeat(r, second, () => r.domElement)).toBe(first);
  });

  it('a renderer that draws one picture, or none that takes seats, is left alone', async () => {
    const { r } = await renderer();
    expect(seatNow(r)).toBeNull();
    expect(inSeat(r, 'anything', () => 7)).toBe(7);
    expect(takesSeats({ backend: { isWebGPUBackend: true } })).toBe(false);
    expect(takesSeats(Object.assign(Object.create(r) as object, { backend: {} }))).toBe(false);
  });
});

describe('a compile for one of two pictures', () => {
  // three goes on with a compile in the next animation frame once a step took long.
  beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => setTimeout(() => f(0), 0)));
  afterEach(() => void vi.unstubAllGlobals());

  it('builds each of its draws in its own seat, and leaves the renderer as the first picture has it', async () => {
    const { r, made, first, second } = await renderer();
    addSeat(r, second);

    const camera = new THREE.PerspectiveCamera();
    const compile = (name: string) => {
      const scene = new THREE.Scene();
      for (const n of ['one', 'two']) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(), new MeshBasicNodeMaterial());
        m.name = `${name} ${n}`;
        m.frustumCulled = false;
        scene.add(m);
      }
      const target = new THREE.RenderTarget(8, 8);
      target.textures[0]!.name = 'output';
      const outputs = mrt({ output });
      // As the scene pass is compiled: its target stays bound until the last draw is built.
      r.setRenderTarget(target);
      r.setMRT(outputs);
      return { target, outputs, job: r.compileAsync(scene, camera) };
    };
    r.toneMappingExposure = 1;
    const a = compile('first');
    const b = inSeat(r, second, () => {
      r.toneMappingExposure = 2;
      return compile('second');
    });
    // The frames drawn meanwhile leave the builds a little time each, and find the renderer as the first picture has it.
    const rests: unknown[][] = [];
    let done = false;
    const jobs = Promise.all([a.job, b.job]).then(() => (done = true));
    while (!done) {
      rests.push([r.domElement, r.getRenderTarget(), r.getMRT()]);
      buildPacerOf(r).frameDrawn(performance.now(), 1000 / 60);
      await new Promise((go) => setTimeout(go, 0));
    }
    await jobs;
    const ofFirst = [first, a.target, a.outputs, 1];
    const ofSecond = [second, b.target, b.outputs, 2];
    expect(made).toEqual({ 'first one': ofFirst, 'first two': ofFirst, 'second one': ofSecond, 'second two': ofSecond });
    expect(rests.length).toBeGreaterThan(2);
    for (const rest of rests) expect(rest.map((x, i) => x === [first, a.target, a.outputs][i])).toEqual([true, true, true]);
    expect([r.domElement, r.getRenderTarget(), r.getMRT()]).toEqual([first, a.target, a.outputs]);
    expect(inSeat(r, second, () => [r.domElement, r.getRenderTarget(), r.getMRT()])).toEqual([second, b.target, b.outputs]);
  });
});
