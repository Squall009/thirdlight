import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { expect, it, vi } from 'vitest';

import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import { buildingAhead, drawWithAsyncPipelines, installBuildMarks, installBuildReuse, programRefused } from './node-builds';

interface Draw {
  camera: THREE.Camera;
  scene: THREE.Scene;
  material: { name: string; isShadowPassMaterial?: boolean };
  pipeline?: object;
  getNodeBuilderState(): { vertexShader: string; fragmentShader: string };
}

// Use three's actual pipeline cache, updateForRender and isReady. Only the
// device boundary is substituted so a compile can be held across frames.
async function setup() {
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const backend = renderer.backend as unknown as {
    get(pipeline: object): { pipeline?: object };
  };
  const sync: string[] = [];
  const asyncBuilds: string[] = [];
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => { finish = resolve; });
  Object.assign(backend, {
    init: async () => undefined,
    renderer,
    createProgram() {},
    getRenderCacheKey: (ro: Draw) => ro.material.name,
    needsRenderUpdate: () => false,
    createRenderPipeline(ro: Draw, promises: Promise<void>[] | null) {
      const data = backend.get(ro.pipeline!);
      const build = (): void => { data.pipeline = {}; };
      if (promises === null) {
        sync.push(ro.material.name);
        build();
      } else {
        asyncBuilds.push(ro.material.name);
        promises.push(ready.then(build));
      }
    },
  });
  await renderer.init();
  expect(installBuildMarks(renderer)).toBe(true);
  installBuildReuse(renderer, 0);
  const { _pipelines: pipelines } = renderer as unknown as { _pipelines: {
    updateForRender(ro: Draw): void;
    getForRender(ro: Draw, promises: Promise<void>[]): void;
    isReady(ro: Draw): boolean;
  } };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const pending: Promise<void>[] = [];
  const frame = (draw: () => void) => drawWithAsyncPipelines(renderer, scene, camera, pending, draw);
  const mesh = (name: string): Draw => ({
    material: { name }, scene, camera,
    getNodeBuilderState: () => ({ vertexShader: 'v', fragmentShader: 'f' }),
  });
  return { frame, pending, mesh, pipelines, asyncBuilds, sync, finish, scene, camera, renderer };
}

it('shares a late colour pipeline across frames and keeps already compiled geometry drawable', async () => {
  const { frame, pending, mesh, pipelines, asyncBuilds, sync, finish } = await setup();
  const existing = mesh('visible');
  pipelines.updateForRender(existing);
  const late = [mesh('surface'), mesh('surface'), mesh('piece'), mesh('skinned')];
  const draw = () => frame(() => {
    for (const ro of [existing, ...late]) pipelines.updateForRender(ro);
  });
  draw();
  draw();
  expect(pipelines.isReady(existing)).toBe(true);
  expect(late.some((ro) => pipelines.isReady(ro))).toBe(false);
  expect(late[0]!.pipeline).toBe(late[1]!.pipeline);
  finish();
  await Promise.all(pending);
  draw();
  expect(late.every((ro) => pipelines.isReady(ro))).toBe(true);
  expect(asyncBuilds).toEqual(['surface', 'piece', 'skinned']);
  expect(sync).toEqual(['visible']);
});

it('has a precompile wait for a pipeline another one or a frame asked for before it', async () => {
  const { frame, mesh, pipelines, asyncBuilds, finish } = await setup();
  const [first, second, third]: Promise<void>[][] = [[], [], []];
  const [a, b, c] = [mesh('one text'), mesh('one text'), mesh('drawn')];
  pipelines.getForRender(a!, first!);
  pipelines.getForRender(b!, second!);
  frame(() => pipelines.updateForRender(c!));
  pipelines.getForRender(mesh('drawn'), third!);
  expect(asyncBuilds).toEqual(['one text', 'drawn']);
  const through: string[] = [];
  void Promise.all(second!).then(() => through.push('second'));
  void Promise.all(third!).then(() => through.push('third'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect([pipelines.isReady(b!), through]).toEqual([false, []]);
  finish();
  await Promise.all([...second!, ...third!]);
  expect([pipelines.isReady(b!), pipelines.isReady(c!)]).toEqual([true, true]);
  // There: whoever asks now has nothing to wait for.
  const after: Promise<void>[] = [];
  pipelines.getForRender(mesh('one text'), after);
  expect(after).toEqual([]);
});

it('leaves precompile ownership, shadow, probe, override and out-of-frame draws intact even after an exception', async () => {
  const { frame, pending, mesh, pipelines, sync, finish, scene } = await setup();
  const warm: Promise<void>[] = [];
  expect(() => frame(() => {
    pipelines.getForRender(mesh('warm'), warm);
    pipelines.updateForRender({ ...mesh('probe'), camera: new THREE.Camera() });
    pipelines.updateForRender({ ...mesh('post'), scene: new THREE.Scene() });
    pipelines.updateForRender({ ...mesh('shadow'), material: { name: 'shadow', isShadowPassMaterial: true } });
    scene.overrideMaterial = new THREE.MeshBasicMaterial();
    pipelines.updateForRender(mesh('override'));
    scene.overrideMaterial = null;
    throw new Error('render failed');
  })).toThrow('render failed');
  pipelines.updateForRender(mesh('capture'));
  expect(sync).toEqual(['probe', 'post', 'shadow', 'override', 'capture']);
  expect(pending).toHaveLength(0);
  expect(warm).toHaveLength(1);
  finish();
  await Promise.all(warm);
});

it('has a shadow pass of a frame that says so make its pipelines like the colour pass, whatever camera it is drawn through, and keeps what it leaves out noted for a kept picture', async () => {
  const { mesh, pipelines, asyncBuilds, sync, finish, scene, renderer, camera, pending } = await setup();
  const shadow = (name: string): Draw => ({ ...mesh(name), camera: new THREE.Camera(), material: { name, isShadowPassMaterial: true } });
  const kept = new LeftOutDraws();
  const [cast, own] = [shadow('cast'), mesh('own')];
  const pass = (): void => {
    scene.overrideMaterial = new THREE.MeshBasicMaterial();
    for (const ro of [cast, own]) {
      pipelines.updateForRender(ro);
      pipelines.isReady(ro);
    }
    scene.overrideMaterial = null;
  };
  drawWithAsyncPipelines(renderer, scene, camera, pending, () => notingLeftOut(renderer, kept, pass), { shadows: true });
  // A draw of the pass that keeps its own material (a tile's wipe, the kept map's copy) is not one it can do without.
  expect([asyncBuilds, sync]).toEqual([['cast'], ['own']]);
  expect(kept.ready()).toBe(false);
  finish();
  await Promise.all(pending);
  expect(kept.ready()).toBe(true);
  kept.clear();
  expect(kept.ready()).toBe(false);
});

it('hands the pipelines of a pass drawn to build ahead to the driver when it is given a list for them, and makes them at once without', async () => {
  const { mesh, pipelines, asyncBuilds, sync, finish } = await setup();
  const shadow = (name: string): Draw => ({ ...mesh(name), material: { name, isShadowPassMaterial: true } });
  const made: Promise<void>[] = [];
  const late = shadow('late');
  buildingAhead(() => {
    pipelines.updateForRender(late);
    buildingAhead(() => pipelines.updateForRender(shadow('first picture')));
  }, made);
  expect([asyncBuilds, sync, made.length]).toEqual([['late'], ['first picture'], 1]);
  expect(pipelines.isReady(late)).toBe(false);
  finish();
  await Promise.all(made);
  expect(pipelines.isReady(late)).toBe(true);
});

it('logs and reports once when an async live colour pipeline resolves with pipelineData.error', async () => {
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const backend = renderer.backend as unknown as {
    get(pipeline: object): { pipeline?: object; error?: boolean };
  };
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => { finish = resolve; });
  Object.assign(backend, {
    init: async () => undefined,
    renderer,
    createProgram() {},
    getRenderCacheKey: (ro: Draw) => ro.material.name,
    needsRenderUpdate: () => false,
    createRenderPipeline(ro: Draw, promises: Promise<void>[] | null) {
      const data = backend.get(ro.pipeline!);
      if (promises === null) data.pipeline = {};
      else promises.push(ready.then(() => { data.error = true; }));
    },
  });
  await renderer.init();
  installBuildMarks(renderer);
  const { _pipelines: pipelines } = renderer as unknown as { _pipelines: { updateForRender(ro: Draw): void } };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const pending: Promise<void>[] = [];
  const failed: Array<{ object: string; material: string }> = [];
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const ro: Draw & { object: { name: string } } = {
      object: { name: 'broken-mesh' },
      material: { name: 'broken-mat' },
      scene,
      camera,
      getNodeBuilderState: () => ({ vertexShader: 'v', fragmentShader: 'f' }),
    };
    drawWithAsyncPipelines(renderer, scene, camera, pending, () => pipelines.updateForRender(ro), { onFailed: (info) => failed.push(info) });
    finish();
    await Promise.all(pending);
    await Promise.resolve();
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0]?.[0]).toContain('broken-mesh');
    expect(failed).toEqual([{ object: 'broken-mesh', material: 'broken-mat' }]);
    expect([programRefused(ro.material), programRefused({ name: 'broken-mat' })]).toEqual([true, false]);

    // A later draw referencing the same failed pipeline does not spam again.
    drawWithAsyncPipelines(renderer, scene, camera, pending, () => pipelines.updateForRender(ro), { onFailed: (info) => failed.push(info) });
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(failed).toHaveLength(1);
  } finally {
    errSpy.mockRestore();
  }
});
