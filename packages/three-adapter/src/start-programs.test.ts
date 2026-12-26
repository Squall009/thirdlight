/**
 * The first picture of a scene has the programs that were built for it: three keys every lit one by the scene's
 * lights, its fog and the light of its sky, so all of these are there before the first is built. A whole adapter on
 * three's own renderer, with only the GPU device absent: what it asks to have built is taken down, nothing is drawn.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createSimulationRegistry, instantiateRuntime, type RuntimeSnapshot } from '@thirdlight/runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnvironmentLike } from './environment';
import { createSceneAdapter } from './index';
import { setInputRefresh } from './node-inputs';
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

/** The start of a scene with this look: the lit programs' key as each build was asked for, and in each picture drawn. */
async function start(value: EnvironmentLike): Promise<{ built: unknown[]; pictures: unknown[] }> {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const doc = cloneJson(baseScene());
  doc.entities.push(SUN);
  const snapshot = snapshotOf(doc) as RuntimeSnapshot;
  const made = instantiateRuntime({ snapshot, registry: createSimulationRegistry(), driver: { kind: 'manual' }, clock: () => 0 });
  if (!made.ok) throw new Error('instantiate failed');
  const { runtime } = made;
  runtime.start();
  runtime.tick(0);
  const canvas = { width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, getContext: () => ({}), addEventListener() {}, removeEventListener() {}, setAttribute() {} };
  const built: unknown[] = [];
  const pictures: unknown[] = [];
  let scene: THREE.Scene | null = null;
  let renderer: WebGPURenderer | null = null;
  const createNode = (): never => {
    const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
    Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 }, destroy() {} } });
    Object.assign(r, {
      render: () => undefined,
      compileAsync: async (_objects: THREE.Object3D, _camera: THREE.Camera, of: THREE.Scene) => {
        scene = of;
        built.push(litKey(r, of));
      },
    });
    renderer = r;
    return r as never;
  };
  const device = { lost: new Promise(() => undefined), destroy() {} };
  const adapter = createSceneAdapter(canvas, {
    runtime,
    snapshot,
    environment: { value, loadTexture: async () => null },
    renderer: { preference: 'webgpu', source: 'url', deps: { gpu: () => ({}) as never, secureContext: () => true, probe: async () => ({ ok: true, device, info: {} }) as never, createNode } },
    onFrameDrawn: () => void pictures.push(litKey(renderer!, scene!)),
  });
  for (let i = 0; i < 40 && pictures.length < 3; i += 1) {
    expect(adapter.renderFrame()).toEqual({ ok: true });
    await new Promise((go) => setTimeout(go, 0));
  }
  adapter.dispose();
  runtime.dispose();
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
