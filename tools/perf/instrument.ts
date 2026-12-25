/**
 * Page instrumentation, installed with `addInitScript` in every
 * frame before any page script runs. It counts at the graphics API — so it
 * measures WebGPURenderer on WebGL 2 and on WebGPU alike, and needs no hook
 * in the product:
 *
 * - draw calls and (approximate) triangles per rendered frame,
 * - live programs/pipelines, textures, buffers and vertex arrays,
 * - an estimate of GPU memory (buffer bytes as uploaded, texture level-0
 *   texels × 4 bytes, ×4/3 with mipmaps),
 * - rendered-frame intervals (requestAnimationFrame timestamps of the frames
 *   that drew something) while recording,
 * - when the first draw call happened (performance.now and epoch ms).
 *
 * The function is serialized into the page: it must not close over anything.
 */

export interface PerfPageState {
  draws: number;
  tris: number;
  recording: boolean;
  frames: number[];
  /** When (page ms) each recorded frame that missed a 60 Hz refresh ended (a flight lines them up with the engine's marks). */
  missedAt: number[];
  frameDraws: number[];
  frameTris: number[];
  /**
   * Indirect draws (WebGPU `drawIndirect` / `drawIndexedIndirect`): the GPU writes their counts, so their triangles are
   * unknown here and not in `tris` / `frameTris`; these say how many draws the triangle counts leave out.
   */
  indirectDraws: number;
  frameIndirectDraws: number[];
  firstDrawAt: number | null;
  firstDrawEpoch: number | null;
  /** `uniformBuffers`: live buffers used as uniform buffers (WebGPU UNIFORM usage; WebGL 2 bound to UNIFORM_BUFFER). */
  live: { programs: number; pipelines: number; textures: number; buffers: number; vaos: number; uniformBuffers: number };
  bytes: { buffers: number; textures: number };
  apis: string[];
  /** WebSocket messages the page received (by `type`), and when each `mutation.applied` arrived. */
  ws: { byType: Record<string, { n: number; bytes: number; max: number }>; applied: number[]; appliedFrame: number[] };
  /** Long tasks (≥ 50 ms main-thread blocks) as [start, duration]. */
  longTasks: [number, number][];
  /** The heavy GPU-side calls (uploads, allocations, program builds) of the frame being drawn, by name: count and bytes. */
  frameCalls: Record<string, number>;
  /** While recording: each frame that made heavy calls or missed a 60 Hz refresh, with those calls (at most 2,000). */
  frameEvents: FrameEvent[];
  /**
   * The same live counts per WebGL context / WebGPU device (held
   * weakly, so the instrumentation never keeps a released canvas alive). A
   * context that was lost or collected, or a destroyed device, frees its
   * resources without delete calls: `readGpuLive` leaves it out.
   */
  contexts: GpuContextRecord[];
  /** Workers created and terminated by this frame's scripts. */
  workers: { created: number; terminated: number };
  /**
   * The frame's `fetch` responses (Resource Timing): how many, how many the
   * browser's HTTP cache answered (nothing transferred), and the bytes that
   * crossed the network and that the bodies held.
   */
  fetches: { n: number; cached: number; networkBytes: number; bodyBytes: number };
  /** WebGPU calls while recording (the frame's GPU work as the API sees it: passes, binds, uploads). */
  gpuCalls: GpuCalls;
  /** WebGPU shader modules made, by their code (the programs' sizes; `__tlPerf.shaders` keeps the code for a look). */
  shaders: Map<string, number>;
  /** WebGL programs linked (their texture units are counted when the sample is read, not while drawing). */
  glPrograms: { gl: WebGL2RenderingContext; program: WebGLProgram }[];
  /** The WebGPU device's sampled textures a stage may bind (null: no device seen). */
  gpuTextureLimit: number | null;
}

/** One drawn frame's heavy calls: when it ended (page ms), how long it took, and the calls by name (`name` count, `name:bytes`). */
export interface FrameEvent {
  at: number;
  dt: number;
  calls: Record<string, number>;
}

/** WebGPU calls counted over the recording window. */
export interface GpuCalls {
  renderPasses: number;
  computePasses: number;
  dispatches: number;
  setPipeline: number;
  setBindGroup: number;
  createBindGroup: number;
  writeBuffer: number;
  writeBufferBytes: number;
  /** Texture uploads (`writeTexture`, `copyExternalImageToTexture`) and their bytes. */
  textureUploads: number;
  textureUploadBytes: number;
  submits: number;
}

/** One WebGL context or WebGPU device and what it holds now. */
export interface GpuContextRecord {
  kind: 'webgl' | 'webgpu';
  ref: { deref(): object | undefined };
  destroyed: boolean;
  live: { programs: number; textures: number; buffers: number; vaos: number };
}

export function installPerfInstrumentation(): void {
  const w = window as unknown as { __tlPerf?: PerfPageState };
  if (w.__tlPerf !== undefined) return;
  const P: PerfPageState = {
    draws: 0,
    tris: 0,
    indirectDraws: 0,
    frameIndirectDraws: [],
    recording: false,
    gpuCalls: { renderPasses: 0, computePasses: 0, dispatches: 0, setPipeline: 0, setBindGroup: 0, createBindGroup: 0, writeBuffer: 0, writeBufferBytes: 0, textureUploads: 0, textureUploadBytes: 0, submits: 0 },
    shaders: new Map(),
    glPrograms: [],
    gpuTextureLimit: null,
    frames: [],
    missedAt: [],
    frameCalls: {},
    frameEvents: [],
    frameDraws: [],
    frameTris: [],
    firstDrawAt: null,
    firstDrawEpoch: null,
    live: { programs: 0, pipelines: 0, textures: 0, buffers: 0, vaos: 0, uniformBuffers: 0 },
    bytes: { buffers: 0, textures: 0 },
    apis: [],
    ws: { byType: {}, applied: [], appliedFrame: [] },
    longTasks: [],
    contexts: [],
    workers: { created: 0, terminated: 0 },
    fetches: { n: 0, cached: 0, networkBytes: 0, bodyBytes: 0 },
  };
  w.__tlPerf = P;
  // Per-context bookkeeping (WeakRef: a context is never kept alive by this map).
  const ctxOf = new WeakMap<object, GpuContextRecord>();
  const WR = (globalThis as unknown as { WeakRef?: new (o: object) => { deref(): object | undefined } }).WeakRef;
  const ctxRecord = (owner: unknown, kind: 'webgl' | 'webgpu'): GpuContextRecord | null => {
    if (owner === null || typeof owner !== 'object' || WR === undefined) return null;
    let r = ctxOf.get(owner);
    if (r === undefined) {
      r = { kind, ref: new WR(owner), destroyed: false, live: { programs: 0, textures: 0, buffers: 0, vaos: 0 } };
      ctxOf.set(owner, r);
      P.contexts.push(r);
    }
    return r;
  };
  const ctxAdd = (owner: unknown, kind: 'webgl' | 'webgpu', key: 'programs' | 'textures' | 'buffers' | 'vaos', d: number): void => {
    const r = ctxRecord(owner, kind);
    if (r !== null) r.live[key] += d;
  };
  // Workers (created / terminated) — a leak test checks none is left behind.
  const OrigWorker = (globalThis as unknown as { Worker?: typeof Worker }).Worker;
  if (typeof OrigWorker === 'function') {
    const WrappedWorker = function (url: string | URL, options?: WorkerOptions): Worker {
      const wk = new OrigWorker(url, options);
      P.workers.created += 1;
      return wk;
    } as unknown as typeof Worker;
    WrappedWorker.prototype = OrigWorker.prototype;
    (globalThis as unknown as { Worker: typeof Worker }).Worker = WrappedWorker;
    const term = OrigWorker.prototype.terminate;
    OrigWorker.prototype.terminate = function (this: Worker) {
      P.workers.terminated += 1;
      return term.call(this);
    };
  }
  // WebSocket message sizes by type, and for each `mutation.applied` the delay until the
  // second animation frame after it (the page's own work for the change — projection, React, the
  // Scene view sync — delays that frame). The wrapper adds one listener before the page's own.
  const OrigWS = window.WebSocket;
  if (typeof OrigWS === 'function') {
    const onMessage = (ev: MessageEvent): void => {
      const at = performance.now();
      const data = typeof ev.data === 'string' ? ev.data : '';
      const bytes = typeof ev.data === 'string' ? new TextEncoder().encode(ev.data).length : ((ev.data as { byteLength?: number; size?: number }).byteLength ?? (ev.data as { size?: number }).size ?? 0);
      const type = /^\{"type":"([^"]{1,64})"/.exec(data)?.[1] ?? 'other';
      const row = (P.ws.byType[type] ??= { n: 0, bytes: 0, max: 0 });
      row.n += 1;
      row.bytes += bytes;
      row.max = Math.max(row.max, bytes);
      if (type === 'mutation.applied') {
        P.ws.applied.push(at);
        requestAnimationFrame(() => requestAnimationFrame(() => P.ws.appliedFrame.push(performance.now() - at)));
      }
    };
    const Wrapped = function (url: string | URL, protocols?: string | string[]): WebSocket {
      const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      ws.addEventListener('message', onMessage);
      return ws;
    } as unknown as typeof WebSocket;
    Wrapped.prototype = OrigWS.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'] as const) Object.defineProperty(Wrapped, k, { value: OrigWS[k] });
    (window as unknown as { WebSocket: typeof WebSocket }).WebSocket = Wrapped;
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) P.longTasks.push([e.startTime, e.duration]);
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    /* long tasks are not observable here */
  }
  try {
    // Same-origin fetches report their sizes: nothing transferred is an answer from the HTTP cache.
    performance.setResourceTimingBufferSize?.(100_000);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        if (e.initiatorType !== 'fetch') continue;
        P.fetches.n += 1;
        if (e.transferSize === 0 && e.decodedBodySize > 0) P.fetches.cached += 1;
        P.fetches.networkBytes += e.transferSize;
        P.fetches.bodyBytes += e.decodedBodySize;
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {
    /* resource timing is not observable here */
  }
  const noteApi = (name: string): void => {
    if (!P.apis.includes(name)) P.apis.push(name);
  };
  const draw = (tris: number | null): void => {
    P.draws += 1;
    if (tris === null) P.indirectDraws += 1;
    else P.tris += tris;
    if (P.firstDrawAt === null) {
      P.firstDrawAt = performance.now();
      P.firstDrawEpoch = Date.now();
    }
  };
  type Fn = (...a: unknown[]) => unknown;
  const wrap = (proto: object | undefined, name: string, before: (self: unknown, a: unknown[]) => void, after?: (self: unknown, a: unknown[], r: unknown) => void): void => {
    if (proto === undefined) return;
    const p = proto as Record<string, Fn>;
    const orig = p[name];
    if (typeof orig !== 'function') return;
    p[name] = function (this: unknown, ...a: unknown[]) {
      before(this, a);
      const r = orig.apply(this, a);
      if (after !== undefined) after(this, a, r);
      return r;
    };
  };
  const TRIANGLES = 4;
  const triCount = (mode: unknown, count: unknown, instances: unknown = 1): number => (mode === TRIANGLES ? Math.floor(Number(count) / 3) * Number(instances) : 0);

  // ---- WebGL / WebGL 2 ------------------------------------------------------------
  const bufferBytes = new WeakMap<object, number>();
  const textureBytes = new WeakMap<object, Map<number, number>>();
  const bound = new WeakMap<object, { buffers: Map<number, object | null>; textures: Map<number, object | null>; unit: number; units: Map<number, Map<number, object | null>> }>();
  const state = (gl: object) => {
    let s = bound.get(gl);
    if (s === undefined) {
      s = { buffers: new Map(), textures: new Map(), unit: 0, units: new Map() };
      bound.set(gl, s);
    }
    return s;
  };
  const CUBE_X = 0x8515;
  const CUBE = 0x8513;
  const setTexBytes = (gl: object, target: number, level: number, bytes: number): void => {
    if (level !== 0) return;
    const face = target >= CUBE_X && target < CUBE_X + 6 ? target - CUBE_X : 0;
    const bindTarget = target >= CUBE_X && target < CUBE_X + 6 ? CUBE : target;
    const s = state(gl);
    const tex = s.units.get(s.unit)?.get(bindTarget) ?? null;
    if (tex === null) return;
    let faces = textureBytes.get(tex);
    if (faces === undefined) {
      faces = new Map();
      textureBytes.set(tex, faces);
    }
    P.bytes.textures -= faces.get(face) ?? 0;
    faces.set(face, bytes);
    P.bytes.textures += bytes;
  };
  // A second delete of the same object is a no-op in WebGL (three deletes a shared interleaved buffer once per attribute).
  const deletedGl = new WeakSet<object>();
  const firstDelete = (o: unknown): boolean => {
    if (o === null || typeof o !== 'object' || deletedGl.has(o)) return false;
    deletedGl.add(o);
    return true;
  };
  // A buffer counts as a uniform buffer once it is bound to UNIFORM_BUFFER (WebGL 2) or made with UNIFORM usage (WebGPU).
  const UNIFORM_BUFFER = 0x8a11;
  const GPU_UNIFORM_USAGE = 0x40;
  const uniformBuffers = new WeakSet<object>();
  const markUniform = (target: unknown, buf: unknown): void => {
    if (target !== UNIFORM_BUFFER || buf === null || typeof buf !== 'object' || uniformBuffers.has(buf)) return;
    uniformBuffers.add(buf);
    P.live.uniformBuffers += 1;
  };
  const glProtos: object[] = [];
  if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
  if (typeof WebGLRenderingContext !== 'undefined') glProtos.push(WebGLRenderingContext.prototype);
  for (const proto of glProtos) {
    const api = proto === (typeof WebGL2RenderingContext !== 'undefined' ? WebGL2RenderingContext.prototype : null) ? 'webgl2' : 'webgl';
    wrap(proto, 'drawArrays', (_g, a) => { noteApi(api); draw(triCount(a[0], a[2])); });
    wrap(proto, 'drawElements', (_g, a) => { noteApi(api); draw(triCount(a[0], a[1])); });
    wrap(proto, 'drawArraysInstanced', (_g, a) => { noteApi(api); draw(triCount(a[0], a[2], a[3])); });
    wrap(proto, 'drawElementsInstanced', (_g, a) => { noteApi(api); draw(triCount(a[0], a[1], a[4])); });
    wrap(proto, 'drawRangeElements', (_g, a) => { noteApi(api); draw(triCount(a[0], a[3])); });
    wrap(proto, 'createProgram', (gl) => { P.live.programs += 1; ctxAdd(gl, 'webgl', 'programs', 1); });
    if (api === 'webgl2') wrap(proto, 'linkProgram', (gl, a) => { P.glPrograms.push({ gl: gl as WebGL2RenderingContext, program: a[0] as WebGLProgram }); });
    wrap(proto, 'deleteProgram', (gl, a) => { if (firstDelete(a[0])) { P.live.programs -= 1; ctxAdd(gl, 'webgl', 'programs', -1); } });
    wrap(proto, 'createTexture', (gl) => { P.live.textures += 1; ctxAdd(gl, 'webgl', 'textures', 1); });
    wrap(proto, 'deleteTexture', (gl, a) => {
      if (!firstDelete(a[0])) return;
      P.live.textures -= 1;
      ctxAdd(gl, 'webgl', 'textures', -1);
      const faces = textureBytes.get(a[0] as object);
      if (faces !== undefined) for (const b of faces.values()) P.bytes.textures -= b;
      textureBytes.delete(a[0] as object);
    });
    wrap(proto, 'createBuffer', (gl) => { P.live.buffers += 1; ctxAdd(gl, 'webgl', 'buffers', 1); });
    wrap(proto, 'deleteBuffer', (gl, a) => {
      if (!firstDelete(a[0])) return;
      P.live.buffers -= 1;
      ctxAdd(gl, 'webgl', 'buffers', -1);
      if (uniformBuffers.delete(a[0] as object)) P.live.uniformBuffers -= 1;
      P.bytes.buffers -= bufferBytes.get(a[0] as object) ?? 0;
      bufferBytes.delete(a[0] as object);
    });
    wrap(proto, 'createVertexArray', (gl) => { P.live.vaos += 1; ctxAdd(gl, 'webgl', 'vaos', 1); });
    wrap(proto, 'deleteVertexArray', (gl, a) => { if (firstDelete(a[0])) { P.live.vaos -= 1; ctxAdd(gl, 'webgl', 'vaos', -1); } });
    wrap(proto, 'bindBuffer', (g, a) => {
      state(g as object).buffers.set(a[0] as number, (a[1] as object | null) ?? null);
      markUniform(a[0], a[1]);
    });
    wrap(proto, 'bindBufferBase', (_g, a) => markUniform(a[0], a[2]));
    wrap(proto, 'bindBufferRange', (_g, a) => markUniform(a[0], a[2]));
    wrap(proto, 'bufferData', (g, a) => {
      const buf = state(g as object).buffers.get(a[0] as number) ?? null;
      if (buf === null) return;
      const src = a[1];
      const bytes = typeof src === 'number' ? src : src !== null && typeof src === 'object' && 'byteLength' in (src as object) ? Number((src as { byteLength: number }).byteLength) : 0;
      P.bytes.buffers += bytes - (bufferBytes.get(buf) ?? 0);
      bufferBytes.set(buf, bytes);
    });
    wrap(proto, 'activeTexture', (g, a) => { state(g as object).unit = Number(a[0]); });
    wrap(proto, 'bindTexture', (g, a) => {
      const s = state(g as object);
      let unit = s.units.get(s.unit);
      if (unit === undefined) {
        unit = new Map();
        s.units.set(s.unit, unit);
      }
      unit.set(a[0] as number, (a[1] as object | null) ?? null);
    });
    wrap(proto, 'texStorage2D', (g, a) => setTexBytes(g as object, a[0] as number, 0, Number(a[3]) * Number(a[4]) * 4 * (Number(a[1]) > 1 ? 4 / 3 : 1)));
    wrap(proto, 'texStorage3D', (g, a) => setTexBytes(g as object, a[0] as number, 0, Number(a[3]) * Number(a[4]) * Number(a[5]) * 4 * (Number(a[1]) > 1 ? 4 / 3 : 1)));
    wrap(proto, 'texImage2D', (g, a) => {
      // (target, level, internalformat, width, height, border, format, type, source) or (target, level, internalformat, format, type, source).
      let wdt = 0;
      let hgt = 0;
      if (a.length >= 8) {
        wdt = Number(a[3]);
        hgt = Number(a[4]);
      } else {
        const src = a[5] as { width?: number; height?: number; videoWidth?: number; videoHeight?: number } | undefined;
        wdt = Number(src?.videoWidth ?? src?.width ?? 0);
        hgt = Number(src?.videoHeight ?? src?.height ?? 0);
      }
      setTexBytes(g as object, a[0] as number, Number(a[1]), wdt * hgt * 4);
    });
    wrap(proto, 'texImage3D', (g, a) => setTexBytes(g as object, a[0] as number, Number(a[1]), Number(a[3]) * Number(a[4]) * Number(a[5]) * 4));
  }

  // ---- WebGPU ---------------------------------------------------------------------
  const g = globalThis as unknown as Record<string, { prototype: object } | undefined>;
  const gpuBytes = new WeakMap<object, { kind: 'buffers' | 'textures'; bytes: number; device: unknown }>();
  const track = (obj: unknown, kind: 'buffers' | 'textures', bytes: number, device: unknown): void => {
    if (obj === null || typeof obj !== 'object') return;
    P.live[kind] += 1;
    P.bytes[kind] += bytes;
    gpuBytes.set(obj, { kind, bytes, device });
    ctxAdd(device, 'webgpu', kind, 1);
  };
  const untrack = (obj: unknown): void => {
    const t = obj !== null && typeof obj === 'object' ? gpuBytes.get(obj) : undefined;
    if (t === undefined) return;
    P.live[t.kind] -= 1;
    P.bytes[t.kind] -= t.bytes;
    gpuBytes.delete(obj as object);
    ctxAdd(t.device, 'webgpu', t.kind, -1);
  };
  const device = g['GPUDevice']?.prototype;
  if (device !== undefined) {
    wrap(device, 'createBuffer', () => undefined, (d, a, r) => {
      const desc = a[0] as { size?: number; usage?: number } | undefined;
      track(r, 'buffers', Number(desc?.size ?? 0), d);
      if (r !== null && typeof r === 'object' && ((desc?.usage ?? 0) & GPU_UNIFORM_USAGE) !== 0) {
        uniformBuffers.add(r);
        P.live.uniformBuffers += 1;
      }
    });
    wrap(device, 'destroy', (d) => {
      const r = ctxRecord(d, 'webgpu');
      if (r !== null) r.destroyed = true;
    });
    wrap(device, 'createTexture', () => undefined, (d, a, r) => {
      const desc = (a[0] ?? {}) as { size?: number[] | { width?: number; height?: number; depthOrArrayLayers?: number }; mipLevelCount?: number };
      const size = desc.size;
      const [wd, ht, dp] = Array.isArray(size) ? [size[0] ?? 1, size[1] ?? 1, size[2] ?? 1] : [size?.width ?? 1, size?.height ?? 1, size?.depthOrArrayLayers ?? 1];
      track(r, 'textures', wd * ht * dp * 4 * ((desc.mipLevelCount ?? 1) > 1 ? 4 / 3 : 1), d);
    });
    wrap(device, 'createRenderPipeline', () => { P.live.pipelines += 1; });
    wrap(device, 'createComputePipeline', () => { P.live.pipelines += 1; });
    wrap(device, 'createRenderPipelineAsync', () => { P.live.pipelines += 1; });
    wrap(device, 'createComputePipelineAsync', () => { P.live.pipelines += 1; });
  }
  // The frame's WebGPU work while recording.
  const C = P.gpuCalls;
  const on = (): boolean => P.recording;
  const sizeOf = (d: unknown): number => (typeof d === 'number' ? d : d !== null && typeof d === 'object' && 'byteLength' in (d as object) ? Number((d as { byteLength: number }).byteLength) : 0);
  if (device !== undefined) {
    wrap(device, 'createBindGroup', () => { if (on()) C.createBindGroup += 1; });
    wrap(device, 'createShaderModule', (d, a) => {
      P.gpuTextureLimit ??= (d as { limits?: { maxSampledTexturesPerShaderStage?: number } }).limits?.maxSampledTexturesPerShaderStage ?? null;
      const code = String((a[0] as { code?: string } | undefined)?.code ?? '');
      P.shaders.set(code, (P.shaders.get(code) ?? 0) + 1);
    });
  }
  const enc = g['GPUCommandEncoder']?.prototype;
  wrap(enc, 'beginRenderPass', () => { if (on()) C.renderPasses += 1; });
  wrap(enc, 'beginComputePass', () => { if (on()) C.computePasses += 1; });
  for (const name of ['GPURenderPassEncoder', 'GPUComputePassEncoder', 'GPURenderBundleEncoder']) {
    wrap(g[name]?.prototype, 'setPipeline', () => { if (on()) C.setPipeline += 1; });
    wrap(g[name]?.prototype, 'setBindGroup', () => { if (on()) C.setBindGroup += 1; });
  }
  wrap(g['GPUComputePassEncoder']?.prototype, 'dispatchWorkgroups', () => { if (on()) C.dispatches += 1; });
  wrap(g['GPUComputePassEncoder']?.prototype, 'dispatchWorkgroupsIndirect', () => { if (on()) C.dispatches += 1; });
  const queue = g['GPUQueue']?.prototype;
  wrap(queue, 'writeBuffer', (_q, a) => {
    if (!on()) return;
    C.writeBuffer += 1;
    C.writeBufferBytes += a[4] !== undefined ? Number(a[4]) * (sizeOf(a[2]) > 0 && 'BYTES_PER_ELEMENT' in (a[2] as object) ? Number((a[2] as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT) : 1) : sizeOf(a[2]) - Number(a[3] ?? 0);
  });
  wrap(queue, 'writeTexture', (_q, a) => { if (on()) { C.textureUploads += 1; C.textureUploadBytes += sizeOf(a[1]); } });
  wrap(queue, 'copyExternalImageToTexture', (_q, a) => {
    if (!on()) return;
    const sz = a[2] as number[] | { width?: number; height?: number } | undefined;
    C.textureUploads += 1;
    C.textureUploadBytes += Array.isArray(sz) ? (sz[0] ?? 0) * (sz[1] ?? 1) * 4 : (sz?.width ?? 0) * (sz?.height ?? 1) * 4;
  });
  wrap(queue, 'submit', () => { if (on()) C.submits += 1; });
  wrap(g['GPUBuffer']?.prototype, 'destroy', (b) => {
    untrack(b);
    if (b !== null && typeof b === 'object' && uniformBuffers.delete(b)) P.live.uniformBuffers -= 1;
  });
  wrap(g['GPUTexture']?.prototype, 'destroy', (t) => untrack(t));
  for (const enc of ['GPURenderPassEncoder', 'GPURenderBundleEncoder']) {
    const proto = g[enc]?.prototype;
    wrap(proto, 'draw', (_e, a) => { noteApi('webgpu'); draw(Math.floor(Number(a[0]) / 3) * Number(a[1] ?? 1)); });
    wrap(proto, 'drawIndexed', (_e, a) => { noteApi('webgpu'); draw(Math.floor(Number(a[0]) / 3) * Number(a[1] ?? 1)); });
    wrap(proto, 'drawIndirect', () => { noteApi('webgpu'); draw(null); });
    wrap(proto, 'drawIndexedIndirect', () => { noteApi('webgpu'); draw(null); });
  }

  // ---- rendered frames --------------------------------------------------------------
  let lastT: number | null = null;
  let lastDraws = 0;
  let lastTris = 0;
  let lastIndirect = 0;
  const tick = (t: number): void => {
    if (P.draws !== lastDraws) {
      if (P.recording) {
        if (lastT !== null) {
          P.frames.push(t - lastT);
          // A 60 Hz refresh missed (half a frame late: the instrumentation's own threshold for `missed`).
          if (t - lastT > 25) P.missedAt.push(Math.round(t));
          if ((t - lastT > 25 || Object.keys(P.frameCalls).length > 0) && P.frameEvents.length < 2000) P.frameEvents.push({ at: Math.round(t), dt: Math.round((t - lastT) * 10) / 10, calls: P.frameCalls });
        }
        P.frameCalls = {};
        P.frameDraws.push(P.draws - lastDraws);
        P.frameTris.push(P.tris - lastTris);
        P.frameIndirectDraws.push(P.indirectDraws - lastIndirect);
      }
      lastT = t;
      lastDraws = P.draws;
      lastTris = P.tris;
      lastIndirect = P.indirectDraws;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** In the page: start a recording window (drops earlier frames). */
export function startRecording(): void {
  const P = (window as unknown as { __tlPerf?: PerfPageState }).__tlPerf;
  if (P === undefined) return;
  P.frames = [];
  P.missedAt = [];
  P.frameEvents = [];
  P.frameCalls = {};
  P.frameDraws = [];
  P.frameTris = [];
  P.frameIndirectDraws = [];
  for (const k of Object.keys(P.gpuCalls) as (keyof GpuCalls)[]) P.gpuCalls[k] = 0;
  P.recording = true;
}

export interface PageSample {
  frames: number[];
  missedAt: number[];
  frameEvents: FrameEvent[];
  frameDraws: number[];
  frameTris: number[];
  /** Per frame: the indirect draws, whose triangles `frameTris` leaves out. */
  frameIndirectDraws: number[];
  live: PerfPageState['live'];
  bytes: PerfPageState['bytes'];
  apis: string[];
  firstDrawAt: number | null;
  firstDrawEpoch: number | null;
  heap: { usedMiB: number; totalMiB: number; source: string } | null;
  uasm: string;
  /**
   * What drew: the canvas's data-tl-renderer attributes, its rooms' (`data-tl-rooms`: rooms seen, draws hidden,
   * mesh–light pairs lit), occlusion culling's (`data-tl-occlusion`: path|occludees|tested|culled|stand-ins drawn) and
   * the light clusters' (`data-tl-clusters`: lights|packed|indices|overflow|gather, build, upload ms|upload bytes a frame)
   * and the shadow atlas's (`data-tl-shadow-atlas`: side|tiled|waiting|drawn|lights|tiles drawn a frame|their share of
   * the atlas|longest wait in frames, means over the last 60 frames|longest wait since the page began).
   */
  renderer: { requested?: string; backend?: string; state?: string; reason?: string; rooms?: string; occlusion?: string; clusters?: string; atlas?: string } | null;
  nav: { domContentLoaded: number; load: number } | null;
  fetches: PerfPageState['fetches'];
  /** WebGPU calls per drawn frame over the window (null: no WebGPU work seen). */
  gpuCallsPerFrame: GpuCalls | null;
  /** WebGPU shader modules made so far: how many distinct, and their WGSL sizes (characters). */
  shaderModules: { distinct: number; made: number; totalChars: number; maxChars: number } | null;
  /**
   * The most textures one program reads (WebGL 2: a linked program's active sampler uniforms; WebGPU: a module's
   * texture bindings), how many programs read that many, and the API's per-stage limit.
   */
  textureUnits: { max: number; atMax: number; programs: number; limit: number | null } | null;
  /** The engine's user-timing marks (`tl:…`): when (ms since the page started) and their detail. */
  marks: { name: string; at: number; detail: unknown }[];
}

/** In the page: stop recording and read everything (garbage-collected heap where `gc` is exposed). */
export async function readSample(stop: boolean): Promise<PageSample> {
  const P = (window as unknown as { __tlPerf?: PerfPageState }).__tlPerf;
  if (P === undefined) throw new Error('perf instrumentation missing');
  if (stop) P.recording = false;
  // Read inside the page (this function is sent there whole: helpers live in it).
  /** The texture units the page's programs use (in the page; WebGL programs are asked once their link is done). */
  function textureUnitsOf(P: PerfPageState): PageSample['textureUnits'] {
    const counts: number[] = [];
    let limit: number | null = null;
    if (P.glPrograms.length > 0) {
      for (const { gl, program } of P.glPrograms) {
        if (!gl.isProgram(program) || gl.getProgramParameter(program, gl.LINK_STATUS) !== true) continue;
        limit ??= gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number;
        const samplers = new Set<number>([gl.SAMPLER_2D, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW, gl.INT_SAMPLER_2D, gl.INT_SAMPLER_3D, gl.INT_SAMPLER_CUBE, gl.INT_SAMPLER_2D_ARRAY, gl.UNSIGNED_INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_3D, gl.UNSIGNED_INT_SAMPLER_CUBE, gl.UNSIGNED_INT_SAMPLER_2D_ARRAY]);
        let n = 0;
        const u = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
        for (let i = 0; i < u; i++) {
          const info = gl.getActiveUniform(program, i);
          if (info !== null && samplers.has(info.type)) n += info.size;
        }
        counts.push(n);
      }
    } else {
      // A WGSL module per stage: a fragment stage's texture bindings (sampled, depth and storage), and the device's limit.
      limit = P.gpuTextureLimit;
      for (const code of P.shaders.keys()) if (code.includes('@fragment')) counts.push((code.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length);
    }
    if (counts.length === 0) return null;
    const max = Math.max(...counts);
    return { max, atMax: counts.filter((c) => c === max).length, programs: counts.length, limit };
  }
  const gc = (globalThis as unknown as { gc?: () => void }).gc;
  if (typeof gc === 'function') gc();
  const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
  const heap = mem !== undefined ? { usedMiB: mem.usedJSHeapSize / 1048576, totalMiB: mem.totalJSHeapSize / 1048576, source: typeof gc === 'function' ? 'performance.memory after gc()' : 'performance.memory' } : null;
  // measureUserAgentSpecificMemory needs a cross-origin-isolated page.
  const uasm = typeof (performance as unknown as { measureUserAgentSpecificMemory?: unknown }).measureUserAgentSpecificMemory !== 'function'
    ? 'unavailable: not supported'
    : (globalThis as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated !== true
      ? 'unavailable: the page is not cross-origin isolated'
      : 'available';
  const canvas = [...document.querySelectorAll('canvas[data-tl-renderer]')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] as HTMLCanvasElement | undefined;
  const renderer = canvas !== undefined
    ? { requested: canvas.dataset['tlRendererRequested'], backend: canvas.dataset['tlRenderer'], state: canvas.dataset['tlRendererState'], reason: canvas.dataset['tlRendererReason'], ...(canvas.dataset['tlRooms'] !== undefined ? { rooms: canvas.dataset['tlRooms'] } : {}), ...(canvas.dataset['tlOcclusion'] !== undefined ? { occlusion: canvas.dataset['tlOcclusion'] } : {}), ...(canvas.dataset['tlClusters'] !== undefined ? { clusters: canvas.dataset['tlClusters'] } : {}), ...(canvas.dataset['tlShadowAtlas'] !== undefined ? { atlas: canvas.dataset['tlShadowAtlas'] } : {}) }
    : null;
  const navEntry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return {
    frames: P.frames.slice(),
    missedAt: P.missedAt.slice(),
    frameEvents: P.frameEvents.slice(),
    frameDraws: P.frameDraws.slice(),
    frameTris: P.frameTris.slice(),
    frameIndirectDraws: P.frameIndirectDraws.slice(),
    live: { ...P.live },
    bytes: { ...P.bytes },
    apis: P.apis.slice(),
    firstDrawAt: P.firstDrawAt,
    firstDrawEpoch: P.firstDrawEpoch,
    heap,
    uasm,
    renderer,
    nav: navEntry !== undefined ? { domContentLoaded: navEntry.domContentLoadedEventEnd, load: navEntry.loadEventEnd } : null,
    fetches: { ...P.fetches },
    gpuCallsPerFrame: P.gpuCalls.setPipeline === 0 ? null : (Object.fromEntries(Object.entries(P.gpuCalls).map(([k, v]) => [k, Math.round((v / Math.max(1, P.frameDraws.length)) * 10) / 10])) as unknown as GpuCalls),
    marks: performance
      .getEntriesByType('mark')
      .filter((m) => m.name.startsWith('tl:'))
      .map((m) => ({ name: m.name, at: Math.round(m.startTime), detail: (m as PerformanceMark).detail ?? null })),
    textureUnits: textureUnitsOf(P),
    shaderModules: P.shaders.size === 0 ? null : { distinct: P.shaders.size, made: [...P.shaders.values()].reduce((a, b) => a + b, 0), totalChars: [...P.shaders.keys()].reduce((a, c) => a + c.length, 0), maxChars: Math.max(...[...P.shaders.keys()].map((c) => c.length)) },
  };
}

export interface GpuLive {
  /** WebGL contexts that are neither lost nor collected (after a gc). */
  webglContexts: number;
  /** WebGPU devices that are neither destroyed nor collected. */
  webgpuDevices: number;
  programs: number;
  textures: number;
  buffers: number;
  vaos: number;
  workers: { created: number; terminated: number };
}

/**
 * In the page: what the live contexts hold now (contexts that are
 * lost, destroyed or collected freed their resources and are left out).
 * Call after a garbage collection for the collected ones to drop out.
 */
export function readGpuLive(): GpuLive {
  const P = (window as unknown as { __tlPerf?: PerfPageState }).__tlPerf;
  const out: GpuLive = { webglContexts: 0, webgpuDevices: 0, programs: 0, textures: 0, buffers: 0, vaos: 0, workers: { created: 0, terminated: 0 } };
  if (P === undefined) return out;
  out.workers = { ...P.workers };
  P.contexts = P.contexts.filter((r) => r.ref.deref() !== undefined);
  for (const r of P.contexts) {
    const owner = r.ref.deref() as { isContextLost?: () => boolean } | undefined;
    if (owner === undefined || r.destroyed) continue;
    if (r.kind === 'webgl' && typeof owner.isContextLost === 'function' && owner.isContextLost()) continue;
    if (r.kind === 'webgl') out.webglContexts += 1;
    else out.webgpuDevices += 1;
    out.programs += r.live.programs;
    out.textures += r.live.textures;
    out.buffers += r.live.buffers;
    out.vaos += r.live.vaos;
  }
  return out;
}

/**
 * Install with `addInitScript(installFrameCallCounts)` after {@link installPerfInstrumentation}: while recording,
 * the heavy GPU-side calls of each drawn frame (uploads, allocations, program builds, sync reads), by name with
 * their bytes, go to `__tlPerf.frameCalls` (the frame tick files them in `frameEvents`). With
 * `window.__tlStacks` set, a program link or an allocation of 1 MiB or more also records its call stack.
 * Serialized into the page: it must not close over anything.
 */
export function installFrameCallCounts(): void {
  const P = (window as unknown as { __tlPerf?: PerfPageState }).__tlPerf;
  if (P === undefined) return;
  type Fn = (...a: unknown[]) => unknown;
  const wrap = (proto: object | undefined, name: string, before: (self: unknown, a: unknown[]) => void): void => {
    if (proto === undefined) return;
    const p = proto as Record<string, Fn>;
    const orig = p[name];
    if (typeof orig !== 'function') return;
    p[name] = function (this: unknown, ...a: unknown[]) {
      before(this, a);
      return orig.apply(this, a);
    };
  };
  const glProtos: object[] = [];
  if (typeof WebGL2RenderingContext !== 'undefined') glProtos.push(WebGL2RenderingContext.prototype);
  if (typeof WebGLRenderingContext !== 'undefined') glProtos.push(WebGLRenderingContext.prototype);
  const g = globalThis as unknown as Record<string, { prototype: object } | undefined>;
  const device = g['GPUDevice']?.prototype;
  // The frame's heavy calls (what can stall the GPU process: uploads, allocations, program builds, sync reads).
  const heavy = (name: string, bytes: number): void => {
    if (!P.recording) return;
    P.frameCalls[name] = (P.frameCalls[name] ?? 0) + 1;
    if (bytes > 0) P.frameCalls[`${name}:bytes`] = (P.frameCalls[`${name}:bytes`] ?? 0) + bytes;
    if ((window as unknown as { __tlStacks?: boolean }).__tlStacks === true && (name === 'linkProgram' || bytes >= 1 << 20)) {
      const st = (new Error().stack ?? '').split('\n').slice(3, 12).map((l) => l.trim().replace(/https?:\/\/[^/]+\//, '')).join(' < ');
      P.frameCalls[`${name}@ ${st}`] = 1;
    }
  };
  const viewBytes = (v: unknown): number => (v !== null && typeof v === 'object' && 'byteLength' in (v as object) ? Number((v as { byteLength: number }).byteLength) : 0);
  const dims = (...n: unknown[]): number => n.reduce<number>((m, x) => m * Number(x), 4);
  for (const proto of glProtos) {
    wrap(proto, 'texImage2D', (_g, a) => heavy('texImage2D', a.length >= 8 ? dims(a[3], a[4]) : 0));
    wrap(proto, 'texImage3D', (_g, a) => heavy('texImage3D', dims(a[3], a[4], a[5])));
    wrap(proto, 'texSubImage2D', (_g, a) => heavy('texSubImage2D', a.length >= 8 ? dims(a[4], a[5]) : 0));
    wrap(proto, 'texSubImage3D', (_g, a) => heavy('texSubImage3D', dims(a[5], a[6], a[7])));
    wrap(proto, 'texStorage2D', (_g, a) => heavy('texStorage2D', dims(a[3], a[4])));
    wrap(proto, 'texStorage3D', (_g, a) => heavy('texStorage3D', dims(a[3], a[4], a[5])));
    wrap(proto, 'bufferData', (_g, a) => heavy('bufferData', typeof a[1] === 'number' ? a[1] : viewBytes(a[1])));
    wrap(proto, 'bufferSubData', (_g, a) => heavy('bufferSubData', viewBytes(a[2])));
    for (const name of ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'generateMipmap', 'readPixels', 'getBufferSubData', 'clientWaitSync', 'copyTexSubImage2D', 'blitFramebuffer', 'renderbufferStorageMultisample']) wrap(proto, name, () => heavy(name, 0));
  }

  if (device !== undefined) {
    for (const name of ['createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync', 'createShaderModule', 'createTexture', 'createBindGroupLayout']) wrap(device, name, () => heavy(name, 0));
    wrap(device, 'createBuffer', (_d, a) => heavy('createBuffer', Number((a[0] as { size?: number } | undefined)?.size ?? 0)));
  }
  wrap(g['GPUQueue']?.prototype, 'writeTexture', (_q, a) => heavy('writeTexture', viewBytes(a[1])));
}
