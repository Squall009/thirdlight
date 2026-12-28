/**
 * Test-only: three's renderer with its programs, observers and records, and no graphics card.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import type * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';

export interface Record3 {
  readonly object: THREE.Object3D;
  readonly camera: THREE.Camera;
}

/** three's renderer up to the graphics card, which only notes what it is given: the draws, the uniforms sent, the buffers written. */
export async function rendererWithoutCard(): Promise<{ r: WebGPURenderer; drawn: Record3[]; sent: object[]; written: object[]; bound: number }> {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  const out = { r, drawn: [] as Record3[], sent: [] as object[], written: [] as object[], bound: 0 };
  const backend = r.backend as unknown as { get(o: object): Record<string, unknown> };
  const nothing = (): void => undefined;
  Object.assign(r.backend, {
    init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true,
    device: { limits: { maxUniformBufferBindingSize: 65536 } },
    createAttribute: nothing, createIndexAttribute: nothing, createStorageAttribute: nothing, updateAttribute: (a: object) => void out.written.push(a), destroyAttribute: nothing,
    createUniformBuffer: nothing, destroyUniformBuffer: nothing, updateBinding: (b: object) => void out.sent.push(b),
    createBindings: () => void (out.bound += 1), updateBindings: () => void (out.bound += 1), deleteBindGroupData: nothing,
    createDefaultTexture: nothing, createTexture: nothing, updateTexture: nothing, updateSampler: () => '', generateMipmaps: nothing, destroyTexture: nothing,
    createProgram: nothing, destroyProgram: nothing, needsRenderUpdate: () => false, getRenderCacheKey: () => '', destroyPipeline: nothing,
    createRenderPipeline: (o: { pipeline: object }) => void (backend.get(o.pipeline)['pipeline'] = {}),
    draw: (o: Record3) => void out.drawn.push(o),
  });
  await r.init();
  return out;
}
