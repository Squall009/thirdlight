/**
 * Test-only: three's own renderer, node builder, textures, pipeline cache and `renderObject` with only the GPU device
 * absent, taught to leave a draw out until its program is there (`first-draws.ts`). A frame is told by what it drew and
 * the programs that built. The device makes a pipeline at once, or when the test says so where it is told to be slow.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';

import { registerFirstDraws } from './first-draws';
import { texturesOf } from './material-textures';
import { collectingDraws, drawWithAsyncPipelines, installBuildMarks } from './node-builds';

interface Inner {
  _objects: { get(...a: unknown[]): object };
  _nodes: { getForRender(ro: object): { readonly vertexShader: string }; nodeBuilderCache: Map<unknown, unknown> };
  _pipelines: { updateForRender(ro: object): void; isReady(ro: object): boolean };
  _renderContexts: { get(t: null): object };
  _currentRenderContext: object | null;
  _handleObjectFunction: (...a: never[]) => void;
  _textures: { updateTexture(t: THREE.Texture): void };
  lighting: { getNode(s: THREE.Scene): object };
  renderObject(...a: unknown[]): void;
}

/** Draws of `scene` through `camera`, one mesh a frame. */
export async function firstDrawStage(scene: THREE.Scene = new THREE.Scene(), camera: THREE.Camera = new THREE.PerspectiveCamera()) {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  /** Pipelines a slow device was asked for and has not made yet. */
  const making: (() => void)[] = [];
  let slow = false;
  Object.assign(r.backend, {
    createProgram: () => undefined,
    needsRenderUpdate: () => false,
    // A device that turns slow has made none of the pipelines it is asked for from then on.
    getRenderCacheKey: (ro: { material: THREE.Material }) => `${ro.material.side}|${slow}`,
    createRenderPipeline(ro: { pipeline: object }, promises: Promise<void>[] | null) {
      const data = (r.backend as unknown as { get(p: object): { pipeline?: object } }).get(ro.pipeline);
      if (!slow || promises === null) data.pipeline = {};
      else promises.push(new Promise<void>((resolve) => void making.push(() => ((data.pipeline = {}), resolve()))));
    },
  });
  await r.init();
  installBuildMarks(r);
  registerFirstDraws(r as never);
  const inner = r as unknown as Inner;
  const lights = inner.lighting.getNode(scene);
  inner._currentRenderContext = Object.assign(inner._renderContexts.get(null), { width: 1, height: 1, camera });
  let drawn: THREE.Object3D[] = [];
  let worn: THREE.Material[] = [];
  let vertex: string[] = [];
  let builds = 0;
  /** The textures sent, each as often as it was. */
  const sent: THREE.Texture[] = [];
  Object.assign(r.backend, { createTexture: () => undefined, createDefaultTexture: () => undefined, updateTexture: (t: THREE.Texture) => void sent.push(t) });
  inner._handleObjectFunction = ((object: THREE.Object3D, material: THREE.Material, s: THREE.Scene, c: THREE.Camera, l: object, _g: unknown, clip: unknown, pass: unknown) => {
    const before = inner._nodes.nodeBuilderCache.size;
    const ro = inner._objects.get(object, material, s, c, l, inner._currentRenderContext, clip, pass);
    const program = inner._nodes.getForRender(ro);
    builds += inner._nodes.nodeBuilderCache.size - before;
    // The draw's own bindings send what is not there.
    for (const t of texturesOf(material)) inner._textures.updateTexture(t);
    inner._pipelines.updateForRender(ro);
    if (!inner._pipelines.isReady(ro)) return;
    drawn.push(object);
    worn.push(material);
    vertex.push(program.vertexShader);
  }) as never;
  /** What a frame that draws `m` drew, and the programs it built. */
  const draw = (m: THREE.Mesh, live = true): { drawn: THREE.Object3D[]; builds: number } => drawAs(m, m.material as THREE.Material, live);
  const drawAs = (m: THREE.Mesh, material: THREE.Material, live: boolean): { drawn: THREE.Object3D[]; builds: number } => {
    drawn = [];
    worn = [];
    vertex = [];
    builds = 0;
    const pass = (): void => inner.renderObject(m, scene, camera, m.geometry, material, null, lights);
    if (live) drawWithAsyncPipelines(r, scene, camera, [], pass);
    else pass();
    return { drawn, builds };
  };
  const mesh = (material: THREE.Material = new THREE.MeshBasicMaterial()): THREE.Mesh => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    scene.add(m);
    return m;
  };
  /** What a precompile that finds `m` wearing `material` takes, and the programs it builds. */
  const precompile = (m: THREE.Mesh, material = m.material as THREE.Material): { drawn: THREE.Object3D[]; builds: number } => collectingDraws(r, () => drawAs(m, material, false));
  /** From now on the device takes its time for the pipelines a frame asks for, until it `makes` them. */
  const slowDevice = (): { makes(): void } => {
    slow = true;
    return { makes: () => void making.splice(0).forEach((make) => make()) };
  };
  return {
    renderer: r, scene, draw, drawAs, precompile, mesh, sent, slowDevice,
    /** The materials the last frame drew with. */
    worn: (): readonly THREE.Material[] => worn,
    /** The vertex programs the last frame drew with. */
    vertexPrograms: (): readonly string[] => vertex,
  };
}
