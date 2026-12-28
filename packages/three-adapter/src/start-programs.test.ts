/**
 * The first picture of a scene has the programs that were built for it: three keys every lit one by the scene's
 * lights, its fog and the light of its sky, so all of these are there before the first is built. Until they can be,
 * the page's time is the models' that come in. A whole adapter on three's own renderer, with only the GPU device
 * absent: what it asks to have built is taken down, nothing is drawn.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createSimulationRegistry, instantiateRuntime, type Runtime, type RuntimeSnapshot } from '@thirdlight/runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnvironmentLike } from './environment';
import { createGltfLoaderPort } from './gltf-loader';
import { createSceneAdapter, type SceneAdapter, type SceneAdapterOptions } from './index';
import { setInputRefresh } from './node-inputs';
import { buildGlb } from './test-glb';
import { baseScene, cloneJson, snapshotOf } from './test-scene';

// A renderer made here installs the page's refresh rules; the files run after this one build with three's own.
afterAll(() => setInputRefresh(false));
// Three's compile pauses for a frame; Node draws none.
beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0)));
afterEach(() => void vi.unstubAllGlobals());

const SUN = {
  id: 'sun',
  components: {
    transform: { position: [0, 5, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true },
  },
};

/** What three keys the lit programs of `scene` by as it stands. */
function litKey(r: WebGPURenderer, scene: THREE.Scene): unknown {
  const lights: THREE.Light[] = [];
  scene.traverseVisible((o) => void ((o as THREE.Light).isLight === true && lights.push(o as THREE.Light)));
  const { _nodes: nodes, lighting } = r as unknown as { _nodes: { getCacheKey(scene: THREE.Scene, lights: object): unknown }; lighting: { createNode(lights: THREE.Light[]): object } };
  return nodes.getCacheKey(scene, lighting.createNode(lights));
}

/** What a start is told of its scene, beside the scene itself. */
interface Start extends Partial<Pick<SceneAdapterOptions, 'models' | 'modelsLoader' | 'onFrameDrawn'>> {
  readonly value: EnvironmentLike;
  /** An entity beside the sun. */
  readonly entity?: unknown;
  readonly built?: (renderer: WebGPURenderer, scene: THREE.Scene) => void;
  /** The runtime as the page hears it. */
  readonly heard?: (runtime: Runtime) => Runtime;
}

/** The page of a scene on such a renderer. */
function page({ value, entity, built, heard = (r) => r, ...rest }: Start): { adapter: SceneAdapter; dispose(): void } {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const doc = cloneJson(baseScene());
  doc.entities.push(SUN, ...(entity === undefined ? [] : [entity as typeof SUN]));
  const snapshot = snapshotOf(doc) as RuntimeSnapshot;
  const made = instantiateRuntime({ snapshot, registry: createSimulationRegistry(), driver: { kind: 'manual' }, clock: () => 0 });
  if (!made.ok) throw new Error('instantiate failed');
  const { runtime } = made;
  runtime.start();
  runtime.tick(0);
  const canvas = { width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, getContext: () => ({}), addEventListener() {}, removeEventListener() {}, setAttribute() {} };
  const createNode = (): never => {
    const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
    Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 }, destroy() {} } });
    Object.assign(r, {
      render: () => undefined,
      compileAsync: async (_objects: THREE.Object3D, _camera: THREE.Camera, of: THREE.Scene) => void built?.(r, of),
    });
    return r as never;
  };
  const device = { lost: new Promise(() => undefined), destroy() {} };
  const adapter = createSceneAdapter(canvas, {
    runtime: heard(runtime),
    snapshot,
    environment: { value, loadTexture: async () => null },
    renderer: { preference: 'webgpu', source: 'url', deps: { gpu: () => ({}) as never, secureContext: () => true, probe: async () => ({ ok: true, device, info: {} }) as never, createNode } },
    ...rest,
  });
  return { adapter, dispose: () => (adapter.dispose(), runtime.dispose()) };
}

/** Let what waits for a turn of the page's go on. */
const later = (): Promise<void> => new Promise((go) => void setTimeout(go, 0));

/** The start of a scene with this look: the lit programs' key as each build was asked for, and in each picture drawn. */
async function start(value: EnvironmentLike): Promise<{ built: unknown[]; pictures: unknown[] }> {
  const built: unknown[] = [];
  const pictures: unknown[] = [];
  let now: (() => unknown) | null = null;
  const { adapter, dispose } = page({
    value,
    built: (r, scene) => void built.push((now = () => litKey(r, scene))()),
    onFrameDrawn: () => void pictures.push(now!()),
  });
  for (let i = 0; i < 40 && pictures.length < 3; i += 1) {
    expect(adapter.renderFrame()).toEqual({ ok: true });
    await later();
  }
  dispose();
  return { built, pictures };
}

describe('the programs built for the first picture of a scene', () => {
  it.each<[string, EnvironmentLike]>([
    ['a sky that gives light', { sky: { mode: 'gradient', topColor: '#4080ff' } }],
    ['a physical sky and fog', { sky: { mode: 'procedural' }, fog: { mode: 'exp2', color: '#8090a0', density: 0.01 } }],
    ['a sky whose picture is still to come', { sky: { mode: 'texture', texture: 'pano' } }],
    ['a sky of one colour, which gives none', { sky: { mode: 'color', color: '#4080ff' } }],
  ])('are those it is drawn with: %s', async (_name, look) => {
    const { built, pictures } = await start(look);
    expect(built.length).toBeGreaterThan(0);
    expect(pictures).toHaveLength(3);
    expect(new Set([...built, ...pictures]).size).toBe(1);
  });
});

describe('the page while the models of a start come in', () => {
  it('is theirs: a frame does its work now and then, and every one of them once they are there', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    let arrive: (bytes: ArrayBuffer) => void = () => undefined;
    let worked = 0;
    let drawn = 0;
    const { adapter, dispose } = page({
      value: { sky: { mode: 'color', color: '#4080ff' } },
      entity: { id: 'rock', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, model: { asset: { assetId: 'asset-rock' } } } },
      models: { assets: [{ assetId: 'asset-rock', version: 1, sourceDigest: 'd'.repeat(64) }], animation: [], resolveBytes: () => new Promise((go) => void (arrive = go)) },
      modelsLoader: createGltfLoaderPort(),
      onFrameDrawn: () => void (drawn += 1),
      // A frame that does its work reads where everything stands; in a big level it takes long.
      heard: (runtime) =>
        new Proxy(runtime, {
          get: (of, key) => {
            if (key === 'getInterpolatedState' || key === 'forEachInterpolated') {
              worked += 1;
              now += 10;
            }
            const v = Reflect.get(of, key) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(of) : v;
          },
        }),
    });
    const frames = async (n: number): Promise<number> => {
      const before = worked;
      for (let i = 0; i < n; i += 1) {
        now += 5;
        expect(adapter.renderFrame()).toEqual({ ok: true });
        await later();
      }
      return worked - before;
    };
    await frames(4);
    const waiting = await frames(200);
    expect(waiting).toBeGreaterThan(5);
    expect(waiting).toBeLessThan(25);
    expect(drawn).toBe(0);
    arrive(buildGlb({ clip: false }).slice().buffer);
    for (let i = 0; i < 40 && drawn === 0; i += 1) await frames(1);
    expect(drawn).toBeGreaterThan(0);
    expect(await frames(10)).toBeGreaterThanOrEqual(10);
    dispose();
    vi.restoreAllMocks();
  });
});
