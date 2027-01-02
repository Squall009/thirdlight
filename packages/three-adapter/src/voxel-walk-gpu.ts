/**
 * The occupancy walk's blocks on the GPU (WebGPU only): the page's mirror
 * of a world's walk table (`@thirdlight/voxel` walk-pages.ts), fed by the
 * blocks the draw batches carry, kept as two storage buffers the WGSL walk
 * reads (voxel-walk-wgsl.ts). The table's entries and pages are written as
 * they change (`queue.writeBuffer` of the changed entries and pages). The
 * pages' buffer grows beside the frames (growing-gpu-buffer.ts); the table's
 * is as large as the table (the walk reads its size from it), so a table that
 * grew, sixteen bytes a slot, is written whole into another.
 *
 * Storage buffers, not a texture: the walk reads exact u32 words (keys,
 * bits), which no filtered texture format needs, and its callers are
 * compute passes on the renderer's device. Memory is the table and every
 * page slot (8,320 bytes a mixed block: a share of the chunks drawn),
 * counted in the world's resident bytes.
 *
 * `trace` walks a batch of rays in one dispatch and reads the hits back
 * (the page's check against the CPU walk over the same table); `bench`
 * walks a fixed batch every frame as a pass of the page's GPU measurement
 * (`lighting`), to give rays a millisecond on this GPU.
 */
import { applyWalkWires, WALK_ENTRY_WORDS, WALK_PAGE_WORDS, WALK_SEGMENT_PAGES, WalkTable, walkVoxels, type WalkBatchRay, type WalkBlockWire } from '@thirdlight/voxel';

import { reportWgslErrors, type ComputePipeline, type ComputePipelineDevice } from './compute-pipelines';
import { gpuPassHides } from './gpu-pass-hides';
import { GrowingGpuBuffer, type GrowingBufferDevice } from './growing-gpu-buffer';
import { GPU_BUFFER_USAGE, GPU_MAP_READ, type GpuBuffer, type GpuEncoder } from './tracer-gpu';
import { voxelWalkWgsl, WALK_GPU_MAX_STEPS } from './voxel-walk-wgsl';

/** A world's occupancy walk as another pass binds it: its table and pages, and the coarsest level the table holds. */
export interface VoxelWalkBuffers {
  readonly table: GpuBuffer;
  readonly pages: GpuBuffer;
  readonly maxLevel: number;
}

/** The part of a `GPUDevice` the walk calls. */
interface WalkDevice extends ComputePipelineDevice, GrowingBufferDevice {
  createShaderModule(desc: { code: string; label?: string }): unknown;
  createBindGroup(desc: Record<string, unknown>): unknown;
  readonly queue: GrowingBufferDevice['queue'] & { onSubmittedWorkDone(): Promise<void> };
}

/** Bytes a page takes in its buffer. */
const PAGE_BYTES = WALK_PAGE_WORDS * 4;
/** Max unchanged hash-table entries bridged between two dirty entries (16 B each) to coalesce small writes. */
const ENTRY_GAP = 64;

/** Threads a workgroup of the trace pass. */
const WALK_WORKGROUP = 64;
/** u32 words a ray takes in the trace pass's input (cell, frac + max t, inv + stop) and a hit in its output. */
const RAY_WORDS = 12;
const HIT_WORDS = 12;

const TRACE_WGSL = /* wgsl */ `
struct Params { count: u32, max_level: u32, pad0: u32, pad1: u32 }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> rays: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read_write> hits: array<vec4<u32>>;
${voxelWalkWgsl({ group: 0, table: 3, pages: 4 })}
@compute @workgroup_size(${WALK_WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= params.count) { return; }
  let a = rays[3u * i];
  let b = bitcast<vec4<f32>>(rays[3u * i + 1u]);
  let c = rays[3u * i + 2u];
  let h = voxel_walk(bitcast<vec3<i32>>(a.xyz), b.xyz, bitcast<vec3<f32>>(c.xyz), b.w, c.w, params.max_level);
  hits[3u * i] = vec4<u32>(h.end, bitcast<u32>(h.t), h.level, bitcast<u32>(h.axis));
  hits[3u * i + 1u] = vec4<u32>(bitcast<vec3<u32>>(h.cell), h.steps);
  hits[3u * i + 2u] = vec4<u32>(bitcast<u32>(h.trans), 0u, 0u, 0u);
}
`;

/** A ray of a GPU batch: the walk's ray, how far, and what stops it. */
export type WalkGpuRay = WalkBatchRay;

/** The bench's rays (`@thirdlight/voxel` walk-bench.ts), for the page's hooks. */
export { walkBenchRays, type WalkBenchKind } from '@thirdlight/voxel';

/** A GPU hit read back: how the walk ended (0 distance, 1 hit, 2 world, 3 steps) and where. */
export interface WalkGpuHit {
  readonly end: number;
  readonly t: number;
  readonly cell: readonly [number, number, number];
  readonly axis: number;
  readonly level: number;
  readonly steps: number;
  /** A light walk's transmittance at its end (what partly covered cells let on). */
  readonly trans: number;
}

/** The GPU's hits against the CPU walk's over the same table, ray by ray. */
export interface WalkGpuCheck {
  readonly rays: number;
  readonly hits: number;
  readonly misses: number;
  /** Rays whose end, cell, axis, level, distance or transmittance differ (each the first few listed). */
  readonly mismatches: number;
  /** Rays the CPU walk found partly covered cells on (transmittance under 1). */
  readonly partial: number;
  readonly examples: ReadonlyArray<{ readonly i: number; readonly gpu: WalkGpuHit; readonly cpu: WalkGpuHit }>;
  readonly blocks: number;
  readonly pages: number;
  readonly ms: number;
}

/** What a bench pass walks every frame. */
export interface WalkBenchSpec {
  readonly rays: readonly WalkGpuRay[];
}

/** Runs of neighbours in a sorted list of numbers, none across a multiple of `within`: each by its first and how many. */
function forRuns(list: readonly number[], within: number, run: (first: number, n: number) => void): void {
  for (let k = 0; k < list.length; ) {
    const first = list[k]!;
    let n = 1;
    while (k + n < list.length && list[k + n] === first + n && (first + n) % within !== 0) n++;
    run(first, n);
    k += n;
  }
}

/** Sorted indices coalesced into spans bridging gaps of at most `maxGap` unchanged entries. */
function forRunsGapped(list: readonly number[], maxGap: number, run: (first: number, n: number) => void): void {
  const len = list.length;
  for (let k = 0; k < len; ) {
    const first = list[k]!;
    let last = first;
    k += 1;
    while (k < len && list[k]! - last <= maxGap + 1) {
      last = list[k]!;
      k += 1;
    }
    run(first, last - first + 1);
  }
}

/** Packs rays into the trace pass's input words. */
function packRays(rays: readonly WalkGpuRay[]): Uint32Array {
  const out = new Uint32Array(Math.max(1, rays.length) * RAY_WORDS);
  const f = new Float32Array(out.buffer);
  const i = new Int32Array(out.buffer);
  rays.forEach((r, k) => {
    const at = k * RAY_WORDS;
    for (let a = 0; a < 3; a++) {
      i[at + a] = r.ray.cell[a]!;
      f[at + 4 + a] = r.ray.frac[a]!;
      f[at + 8 + a] = r.ray.inv[a]!;
    }
    f[at + 7] = r.maxT;
    out[at + 11] = r.stop === 'solid' ? 0 : 1;
  });
  return out;
}

/** The CPU walk's answer in the GPU's terms (end codes as the GPU numbers them). */
function cpuHit(table: WalkTable, r: WalkGpuRay): WalkGpuHit {
  const w = walkVoxels(table.source(), r.ray, r.maxT, { stop: r.stop, far: false, maxSteps: WALK_GPU_MAX_STEPS });
  const end = w.end === 'distance' ? 0 : w.end === 'hit' ? 1 : w.end === 'world' ? 2 : 3;
  if (w.hit === null) return { end, t: 0, cell: [0, 0, 0], axis: 0, level: 0, steps: w.steps, trans: w.trans };
  const axis = w.hit.normal.findIndex((n) => n !== 0);
  return { end, t: w.hit.t, cell: w.hit.cell, axis, level: w.hit.level, steps: w.steps, trans: w.trans };
}

export class VoxelWalkGpu {
  readonly table = new WalkTable();
  private tableBuf: GpuBuffer | null = null;
  private readonly pages: GrowingGpuBuffer;
  /** The trace pass's pipeline, made for the first rays walked here (a check's or the bench's: a game's rays are walked by the passes that bind {@link buffers}). */
  private tracePipeline: ComputePipeline | null = null;
  private readonly params: GpuBuffer;
  private bench: { readonly rays: GpuBuffer; readonly hits: GpuBuffer; readonly count: number; bind: unknown; bindFor: readonly [GpuBuffer | null, GpuBuffer | null] } | null = null;
  private benchHidden = false;
  private raf: number | null = null;
  private readonly unregister: () => void;
  /** Uploads made, their bytes, tables written whole, and bench frames walked. */
  readonly counters = { uploads: 0, uploadBytes: 0, wholeTables: 0, benchFrames: 0 };

  constructor(private readonly device: WalkDevice) {
    this.pages = new GrowingGpuBuffer(device, PAGE_BYTES, 'occupancy walk pages');
    this.params = device.createBuffer({ size: 16, usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST, label: 'occupancy walk params' });
    this.unregister = gpuPassHides.register({ category: 'lighting', name: 'occupancy walk bench', present: () => this.bench !== null, hide: (h) => (this.benchHidden = h) });
  }

  /** The table and pages as a pass binds them (null: nothing uploaded yet): another pass walks the same buffers (the light volume's update). */
  buffers(): VoxelWalkBuffers | null {
    const pages = this.pages.buffer;
    if (this.tableBuf === null || pages === null) return null;
    return { table: this.tableBuf, pages, maxLevel: this.table.maxLevel };
  }

  /** Bytes on the GPU (the table's and the pages' buffers). */
  get gpuBytes(): number {
    return (this.tableBuf?.size ?? 0) + this.pages.gpuBytes;
  }

  /** Once a frame: about `bytes` more copied of a pages' buffer that grows; the bytes copied. */
  frame(bytes: number): number {
    return this.pages.frame(bytes);
  }

  /** A batch's blocks into the table, written to the GPU at once. */
  apply(wires: readonly WalkBlockWire[]): void {
    applyWalkWires(this.table, wires);
    this.upload();
  }

  private upload(): void {
    const t = this.table;
    const d = t.takeDirty();
    const q = this.device.queue;
    // The walk reads the table's capacity from its buffer's length: the buffer is the table's size exactly.
    if (this.tableBuf === null || d.rehashed) {
      this.tableBuf?.destroy();
      this.tableBuf = this.device.createBuffer({ size: t.entries.byteLength, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST, label: 'occupancy walk table' });
      q.writeBuffer(this.tableBuf, 0, t.entries);
      this.counters.wholeTables++;
      this.counters.uploadBytes += t.entries.byteLength;
    } else {
      const E = WALK_ENTRY_WORDS;
      forRunsGapped(d.entries, ENTRY_GAP, (first, n) => {
        q.writeBuffer(this.tableBuf!, first * E * 4, t.entries, first * E, n * E);
        this.counters.uploadBytes += n * E * 4;
      });
    }
    this.pages.reserve(Math.max(1, t.pageSlots) * PAGE_BYTES);
    forRuns(d.pages, WALK_SEGMENT_PAGES, (first, n) => {
      const { words, base } = t.page(first);
      this.pages.write(first * PAGE_BYTES, words, base, n * WALK_PAGE_WORDS);
      this.counters.uploadBytes += n * PAGE_BYTES;
    });
    this.counters.uploads++;
  }

  private pipeline(): ComputePipeline {
    if (this.tracePipeline !== null) return this.tracePipeline;
    const label = 'occupancy walk';
    const module = this.device.createShaderModule({ code: TRACE_WGSL, label });
    // A program that does not compile would leave the read back unanswered: said at once instead.
    reportWgslErrors(module, label);
    return (this.tracePipeline = this.device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' }, label }));
  }

  private bindGroup(rays: GpuBuffer, hits: GpuBuffer): unknown {
    if (this.tableBuf === null) this.upload();
    return this.device.createBindGroup({
      layout: this.pipeline().getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: rays } },
        { binding: 2, resource: { buffer: hits } },
        { binding: 3, resource: { buffer: this.tableBuf } },
        { binding: 4, resource: { buffer: this.pages.buffer } },
      ],
    });
  }

  private dispatch(enc: GpuEncoder, bind: unknown, count: number): void {
    this.device.queue.writeBuffer(this.params, 0, new Uint32Array([count, this.table.maxLevel, 0, 0]));
    const pass = enc.beginComputePass({ label: 'occupancy walk' });
    pass.setPipeline(this.pipeline());
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(count / WALK_WORKGROUP));
    pass.end();
  }

  /** Walks a batch of rays on the GPU and reads the hits back. */
  async trace(rays: readonly WalkGpuRay[]): Promise<WalkGpuHit[]> {
    const STORAGE = GPU_BUFFER_USAGE.STORAGE;
    const input = packRays(rays);
    const rb = this.device.createBuffer({ size: input.byteLength, usage: STORAGE | GPU_BUFFER_USAGE.COPY_DST, label: 'occupancy walk rays' });
    const bytes = Math.max(1, rays.length) * HIT_WORDS * 4;
    const hb = this.device.createBuffer({ size: bytes, usage: STORAGE | GPU_BUFFER_USAGE.COPY_SRC, label: 'occupancy walk hits' });
    const read = this.device.createBuffer({ size: bytes, usage: GPU_MAP_READ | GPU_BUFFER_USAGE.COPY_DST, label: 'occupancy walk read' });
    try {
      this.device.queue.writeBuffer(rb, 0, input);
      const enc = this.device.createCommandEncoder();
      this.dispatch(enc, this.bindGroup(rb, hb), rays.length);
      enc.copyBufferToBuffer(hb, 0, read, 0, bytes);
      this.device.queue.submit([enc.finish()]);
      await read.mapAsync(GPU_MAP_READ);
      const u = new Uint32Array(read.getMappedRange().slice(0));
      read.unmap();
      const f = new Float32Array(u.buffer);
      const i = new Int32Array(u.buffer);
      return rays.map((_, k) => {
        const at = k * HIT_WORDS;
        return { end: u[at]!, t: f[at + 1]!, level: u[at + 2]!, axis: i[at + 3]!, cell: [i[at + 4]!, i[at + 5]!, i[at + 6]!], steps: u[at + 7]!, trans: f[at + 8]! };
      });
    } finally {
      rb.destroy();
      hb.destroy();
      read.destroy();
    }
  }

  /** The GPU's walk against the CPU walk over the same table on the same rays. */
  async check(rays: readonly WalkGpuRay[]): Promise<WalkGpuCheck> {
    const t0 = performance.now();
    const gpu = await this.trace(rays);
    let hits = 0;
    let misses = 0;
    let mismatches = 0;
    let partial = 0;
    const examples: Array<{ i: number; gpu: WalkGpuHit; cpu: WalkGpuHit }> = [];
    rays.forEach((r, i) => {
      const g = gpu[i]!;
      const c = cpuHit(this.table, r);
      if (c.end === 1) hits++;
      else misses++;
      if (c.trans < 1) partial++;
      // The transmittance is a product of the same steps in f32 on the GPU, f64 here: equal within f32's rounding.
      const same = g.end === c.end && Math.abs(g.trans - c.trans) <= 1e-5 && (c.end !== 1 || (g.t === c.t && g.level === c.level && g.axis === c.axis && g.cell.every((v, a) => v === c.cell[a])));
      if (same) return;
      mismatches++;
      if (examples.length < 8) examples.push({ i, gpu: g, cpu: c });
    });
    return { rays: rays.length, hits, misses, mismatches, partial, examples, blocks: this.table.size, pages: this.table.pagesUsed, ms: performance.now() - t0 };
  }

  /** Walks `spec.rays` every frame from now on as a pass of the page's GPU measurement (null: stop). */
  setBench(spec: WalkBenchSpec | null): void {
    if (this.bench !== null) {
      this.bench.rays.destroy();
      this.bench.hits.destroy();
      this.bench = null;
    }
    if (spec === null) return;
    const input = packRays(spec.rays);
    const rays = this.device.createBuffer({ size: input.byteLength, usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST, label: 'occupancy walk bench rays' });
    this.device.queue.writeBuffer(rays, 0, input);
    const hits = this.device.createBuffer({ size: Math.max(1, spec.rays.length) * HIT_WORDS * 4, usage: GPU_BUFFER_USAGE.STORAGE, label: 'occupancy walk bench hits' });
    this.bench = { rays, hits, count: spec.rays.length, bind: null, bindFor: [null, null] };
    this.loop();
  }

  private loop(): void {
    if (this.raf !== null || this.bench === null || typeof requestAnimationFrame !== 'function') return;
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      this.benchFrame();
      this.loop();
    });
  }

  private benchFrame(): void {
    const b = this.bench;
    if (b === null || this.benchHidden || b.count === 0) return;
    if (b.bind === null || b.bindFor[0] !== this.tableBuf || b.bindFor[1] !== this.pages.buffer) {
      b.bind = this.bindGroup(b.rays, b.hits);
      b.bindFor = [this.tableBuf, this.pages.buffer];
    }
    const enc = this.device.createCommandEncoder();
    this.dispatch(enc, b.bind, b.count);
    this.device.queue.submit([enc.finish()]);
    this.counters.benchFrames++;
  }

  dispose(): void {
    this.setBench(null);
    if (this.raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf);
    this.unregister();
    this.tableBuf?.destroy();
    this.tableBuf = null;
    this.pages.dispose();
    this.params.destroy();
  }
}

