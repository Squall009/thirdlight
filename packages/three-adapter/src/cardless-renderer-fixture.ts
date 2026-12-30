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
    createRenderPipeline: (o: { pipeline: object; getVertexBuffers(): readonly object[] }) => void (backend.get(o.pipeline)['pipeline'] = { reads: o.getVertexBuffers().length } satisfies NotedPipeline),
    draw: (o: Record3) => void out.drawn.push(o),
  });
  await r.init();
  return out;
}

/** A pipeline of the card's: from how many vertex buffers it draws, the first of those that are set. */
interface NotedPipeline {
  readonly reads: number;
}

/** A buffer of the card's that a recording names: what was written into it. */
export interface NotedBuffer {
  readonly label: string;
  readonly data: Uint32Array;
  gone: boolean;
  destroy(): void;
}

/** A recording: each of its draws, where its numbers are and the vertex buffers that were set for it. */
export interface RecordedBundle {
  readonly draws: readonly { readonly numbers: NotedBuffer; readonly at: number; readonly indexed: boolean; readonly vertices: readonly NotedBuffer[] }[];
}

/** A recording that was executed, and what three had drawn by then. */
export interface ExecutedBundle extends RecordedBundle {
  readonly after: readonly THREE.Object3D[];
}

/** A draw made straight into a pass, past three: its numbers, the vertex buffers that were set for it and from which byte of each it reads, and what three had drawn by then. */
export interface PassedDraw {
  readonly numbers: readonly number[];
  readonly indexed: boolean;
  readonly vertices: readonly NotedBuffer[];
  readonly from: readonly number[];
  readonly after: readonly THREE.Object3D[];
}

/** Have the card of a {@link rendererWithoutCard} take recordings, and draw from a first copy on. Returns those executed, in their order; `passed`: the draws made straight into a pass (the caller empties the lists). */
export function recordsBundles({ r, drawn }: { readonly r: WebGPURenderer; readonly drawn: readonly Record3[] }, passed: PassedDraw[] = []): ExecutedBundle[] {
  const executed: ExecutedBundle[] = [];
  const objects = (): readonly THREE.Object3D[] => drawn.map((d) => d.object);
  const nothing = (): void => undefined;
  /** What a draw reads that is made now: what was set and is not read stays set, as on a card. */
  const setting = () => {
    const vertices: NotedBuffer[] = [];
    const from: number[] = [];
    let reads = 0;
    return {
      read: (): NotedBuffer[] => vertices.slice(0, reads),
      from: (): number[] => from.slice(0, reads),
      calls: { setPipeline: (p: NotedPipeline) => void (reads = p.reads), setBindGroup: nothing, setIndexBuffer: nothing, setVertexBuffer: (i: number, b: NotedBuffer, at = 0) => ((vertices[i] = b), void (from[i] = at)) },
    };
  };
  /** A pass that is under way: what is drawn in it with nothing told to three. */
  const pass = (): object => {
    const { read, from, calls } = setting();
    const draw = (indexed: boolean) => (...numbers: number[]): void => void passed.push({ numbers, indexed, vertices: read(), from: from(), after: objects() });
    return { ...calls, executeBundles: (b: readonly RecordedBundle[]) => void executed.push(...b.map((one) => ({ ...one, after: objects() }))), drawIndexed: draw(true), draw: draw(false) };
  };
  const backend = r.backend as unknown as { get(o: object): Record<string, unknown> };
  const bufferOf = (label: string, bytes: number): NotedBuffer => {
    const b: NotedBuffer = { label, data: new Uint32Array(bytes / 4), gone: false, destroy: () => void (b.gone = true) };
    return b;
  };
  const attribute = (a: object): void => void Object.assign(backend.get(a), { buffer: bufferOf('attribute', 4) });
  // (Its frames are the test's: no loop of its own.)
  (r as unknown as { _animation: { _requestId: number } })._animation._requestId = 0;
  Object.assign(r.backend, {
    isWebGPUBackend: true,
    createAttribute: attribute, createIndexAttribute: attribute, createStorageAttribute: attribute,
    destroyAttribute: (a: object) => (backend.get(a)['buffer'] as NotedBuffer).destroy(),
    createBindings: (g: object) => void (backend.get(g)['group'] = {}),
    beginRender: (context: object) => void (backend.get(context)['currentPass'] = pass()),
    finishRender: nothing, updateTimeStampUID: nothing, getTimestampUID: () => '', updateViewport: nothing, clear: nothing,
    device: {
      limits: { maxUniformBufferBindingSize: 65536 },
      features: new Set(['indirect-first-instance']),
      createBuffer: ({ label, size }: { label: string; size: number }) => bufferOf(label, size),
      queue: {
        writeBuffer: (b: NotedBuffer, at: number, from: Uint32Array | Float32Array, first: number, n: number) => b.data.set(new Uint32Array(from.buffer, from.byteOffset + first * 4, n), at / 4),
      },
    },
    pipelineUtils: {
      createBundleEncoder: () => {
        const draws: RecordedBundle['draws'][number][] = [];
        const { read, calls } = setting();
        const draw = (indexed: boolean) => (numbers: NotedBuffer, at: number): void => void draws.push({ numbers, at, indexed, vertices: read() });
        return { ...calls, drawIndexedIndirect: draw(true), drawIndirect: draw(false), finish: () => ({ draws }) };
      },
    },
  });
  return executed;
}
