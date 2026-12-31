/**
 * The live probes' update on the GPU (`surface-probe-wgsl.ts`, its CPU twin
 * `surface-probe-cpu.ts`): the stale probes `LiveProbes.plan` hands out cast
 * their rays (held to their rooms), the tracer finds the closest hits, the
 * resolve pass their cache texels (`surface-resolve-gpu.ts`), and the
 * gather reads the cache's light there, the probes' own light and the sky,
 * into each probe's record. All probes' records stay on the GPU (the gather
 * reads neighbours at its hits); the updated ones are read back a frame or
 * so later for the probe lighting and the scheduler.
 *
 * Only the few WebGPU calls this uses are typed (`tracer-gpu.ts`'s types).
 */
import { grownCapacity } from '@thirdlight/shared';
import { compileCompute, type ComputePipeline } from './compute-pipelines';
import { EXACT_TRACE } from './tracer-cpu-math';
import { GPU_BUFFER_USAGE as USAGE, grownGpuBuffer, type GpuBuffer, type GpuTexture, type GpuTracer, type TracerDevice } from './tracer-gpu';
import { RAY_FLOATS } from './tracer-scene';
import { GpuResolve } from './surface-resolve-gpu';
import { BOUNCE_ALBEDO, PROBE_BLEND_MIN, PROBE_FLOATS, PROBE_HIT_LIFT, PROBE_RAYS, NO_BRICK_WORD, type LiveProbes, type ProbeLayoutWords } from './surface-probes';
import { PROBE_COMMIT_WGSL, PROBE_GATHER_WGSL, PROBE_RAYS_WGSL, PROBE_SLOT_WORDS, PROBE_VEC4S, PROBE_WORKGROUP, SKY_WORDS, SUN_COLOUR_WORDS } from './surface-probe-wgsl';


interface QueryDevice extends TracerDevice {
  readonly features?: { has(f: string): boolean };
  createQuerySet?(desc: { type: 'timestamp'; count: number }): unknown;
}

/** Timestamps an update writes: the start and end of making rays, tracing, resolving, and gathering through the commit. */
const PROBE_STAMPS = 8;

/** One update's inputs. */
export interface ProbePassInput {
  readonly probes: LiveProbes;
  readonly slots: Uint32Array;
  /** The sky's four RGB coefficients. */
  readonly sky: Float32Array;
  /** The colour of the suns a texel's alpha holds its share of (`sunLight`). */
  readonly sun: ArrayLike<number>;
  /** Packed rooms (null: none). */
  readonly rooms: Uint32Array | null;
  /** The cache's textures (the light runtime's). */
  readonly atlas: GpuTexture;
  readonly rings: GpuTexture;
  /** The surfaces' colours the materials drawing the cache put there (`albedoWords`; alpha 0: none yet), and where the rings' start. */
  readonly albedo: GpuBuffer;
  readonly albedoRingsAt: number;
}

/**
 * The words an update's passes read after the probes' layout (which starts
 * them, `LiveProbes.layoutWords`): its probes, the sky, the suns' colour and
 * the rooms, with where each starts (counted from the start of the whole,
 * layout included).
 */
export function packProbeWords(input: Pick<ProbePassInput, 'probes' | 'slots' | 'sky' | 'sun' | 'rooms'>): { layout: ProbeLayoutWords; tail: Uint32Array; slotsAt: number; skyAt: number; roomsAt: number } {
  const { probes, slots } = input;
  const layout = probes.layoutWords();
  const slotsAt = layout.words.length;
  const skyAt = slotsAt + slots.length * PROBE_SLOT_WORDS;
  const end = skyAt + SKY_WORDS + SUN_COLOUR_WORDS;
  const roomsAt = input.rooms === null ? 0 : end;
  const tail = new Uint32Array(end + (input.rooms?.length ?? 0) - slotsAt);
  const f = new Float32Array(tail.buffer);
  slots.forEach((p, s) => {
    const at = s * PROBE_SLOT_WORDS;
    tail[at] = p;
    tail[at + 1] = probes.rooms[p]!;
    f.set(probes.positions.subarray(p * 3, p * 3 + 3), at + 2);
    f[at + 5] = probes.reach[p]!;
  });
  f.set(input.sky.subarray(0, SKY_WORDS), skyAt - slotsAt);
  f.set(input.sun, skyAt + SKY_WORDS - slotsAt);
  if (input.rooms !== null) tail.set(input.rooms, roomsAt - slotsAt);
  return { layout, tail, slotsAt, skyAt, roomsAt };
}

/**
 * A pass's word buffer holding the probes' layout and an update's words
 * after it: the layout (tens of kilobytes in a large scene) is written only
 * when it changed or the buffer grew.
 */
export class ProbeWordsBuffer {
  private buf: GpuBuffer | null = null;
  private written: ProbeLayoutWords | null = null;

  constructor(private readonly device: TracerDevice, private readonly label: string) {}

  /** The buffer with `packed` in it. */
  write(packed: ReturnType<typeof packProbeWords>): GpuBuffer {
    const bytes = (packed.slotsAt + packed.tail.length) * 4;
    if (this.buf === null || this.buf.size < bytes) {
      this.buf?.destroy();
      const size = grownCapacity(256, bytes);
      this.buf = this.device.createBuffer({ size, usage: USAGE.STORAGE | USAGE.COPY_DST, label: this.label });
      this.written = null;
    }
    if (this.written !== packed.layout && packed.layout.words.length > 0) this.device.queue.writeBuffer(this.buf, 0, packed.layout.words);
    this.written = packed.layout;
    if (packed.tail.length > 0) this.device.queue.writeBuffer(this.buf, packed.slotsAt * 4, packed.tail);
    return this.buf;
  }

  dispose(): void {
    this.buf?.destroy();
    this.buf = null;
  }
}

/** The parameters (`PROBE_COMMON_WGSL`'s `Params`) for an update or a gather of `rays`, the probes laid out as `packed`. */
export function probeParams(probes: LiveProbes, packed: ReturnType<typeof packProbeWords>, slots: number, rays: number, seed: number, albedoRingsAt: number, withProbes = true): Uint32Array {
  const p = new Uint32Array(16);
  const pf = new Float32Array(p.buffer);
  p.set([slots, rays, withProbes ? probes.roomGrids : 0, 0, packed.skyAt, packed.roomsAt, seed, probes.count]);
  pf.set([0, BOUNCE_ALBEDO, PROBE_HIT_LIFT, PROBE_BLEND_MIN], 8);
  p[12] = albedoRingsAt;
  p[13] = packed.layout.latticeAt;
  // No probes: no map.
  p[14] = withProbes ? packed.layout.mapAt : NO_BRICK_WORD;
  p[15] = packed.slotsAt;
  return p;
}

export class SurfaceProbePass {
  private readonly params: GpuBuffer;
  private readonly words: ProbeWordsBuffer;
  private recordsBuf: GpuBuffer | null = null;
  private raysBuf: GpuBuffer | null = null;
  private heldBuf: GpuBuffer | null = null;
  private outBuf: GpuBuffer | null = null;
  private layout = -1;
  private seed = 7;
  private readonly query: unknown;
  private readonly resolveTs: GpuBuffer | null;
  private readTs: GpuBuffer | null = null;
  private disposed = false;
  private atlasView: { tex: GpuTexture; view: unknown } | null = null;
  private ringsView: { tex: GpuTexture; view: unknown } | null = null;
  private raysBind: { group: unknown; key: readonly unknown[] } | null = null;
  private gatherBind: { group: unknown; key: readonly unknown[] } | null = null;
  private commitBind: { group: unknown; key: readonly unknown[] } | null = null;
  /** An update is on the GPU or being read back: the next waits (the scheduler hands out what it read). */
  busy = false;

  private constructor(private readonly device: QueryDevice, private readonly tracer: GpuTracer, readonly resolve: GpuResolve, private readonly rays: ComputePipeline, private readonly gather: ComputePipeline, private readonly commit: ComputePipeline) {
    this.params = device.createBuffer({ size: 64, usage: USAGE.UNIFORM | USAGE.COPY_DST, label: 'probe params' });
    this.words = new ProbeWordsBuffer(device, 'probe words');
    const timed = device.features?.has('timestamp-query') === true && device.createQuerySet !== undefined;
    this.query = timed ? device.createQuerySet!({ type: 'timestamp', count: PROBE_STAMPS }) : null;
    this.resolveTs = timed ? device.createBuffer({ size: PROBE_STAMPS * 8, usage: USAGE.QUERY_RESOLVE | USAGE.COPY_SRC, label: 'probe timestamps' }) : null;
  }

  static async create(device: TracerDevice, tracer: GpuTracer): Promise<SurfaceProbePass> {
    const [resolve, rays, gather, commit] = await Promise.all([GpuResolve.create(device), compileCompute(device, PROBE_RAYS_WGSL, 'probe rays'), compileCompute(device, PROBE_GATHER_WGSL, 'probe gather'), compileCompute(device, PROBE_COMMIT_WGSL, 'probe commit')]);
    return new SurfaceProbePass(device as QueryDevice, tracer, resolve, rays, gather, commit);
  }

  /** The seed the last update turned its rays with (the CPU twin takes it). */
  get lastSeed(): number {
    return this.seed;
  }

  /** The probes' records on the GPU, if they are laid out as `probes` now (null: not yet, or placed again since). */
  recordsFor(probes: LiveProbes): GpuBuffer | null {
    return probes.layout === this.layout ? this.recordsBuf : null;
  }

  /** The next update puts the probes' records on the GPU again from the CPU's copy (a check starting both from one state). */
  reload(): void {
    this.layout = -1;
  }

  /** The probes' records on the GPU, put there again when the grids were placed again. */
  private syncLayout(probes: LiveProbes): void {
    if (probes.layout === this.layout && this.recordsBuf !== null) return;
    this.layout = probes.layout;
    this.recordsBuf?.destroy();
    this.recordsBuf = this.device.createBuffer({ size: Math.max(256, probes.state.byteLength), usage: USAGE.STORAGE | USAGE.COPY_DST, label: 'probe records' });
    this.device.queue.writeBuffer(this.recordsBuf, 0, probes.state);
  }

  /**
   * Update `input.slots`. `done(values, ms, passes)` hears the probes' new
   * records (`PROBE_FLOATS` each, in slot order), the GPU time (null: not
   * timed) and its parts (making rays, tracing, resolving, gathering with
   * the commit) once they are read back.
   */
  run(input: ProbePassInput, done: (values: Float32Array, ms: number | null, passes: readonly number[]) => void): void {
    const n = input.slots.length;
    if (n === 0 || this.busy) return;
    const d = this.device;
    this.syncLayout(input.probes);
    const packed = packProbeWords(input);
    const rays = n * PROBE_RAYS;
    const wordsBuf = this.words.write(packed);
    this.raysBuf = grownGpuBuffer(this.device, this.raysBuf, rays * RAY_FLOATS * 4, USAGE.STORAGE, 'probe rays');
    this.heldBuf = grownGpuBuffer(this.device, this.heldBuf, rays * 4, USAGE.STORAGE, 'probe rays held');
    this.outBuf = grownGpuBuffer(this.device, this.outBuf, n * PROBE_FLOATS * 4, USAGE.STORAGE | USAGE.COPY_SRC, 'probe updated');
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    d.queue.writeBuffer(this.params, 0, probeParams(input.probes, packed, n, rays, this.seed, input.albedoRingsAt));
    const timed = this.query !== null;
    const stamp = (i: number): Record<string, unknown> => (timed ? { timestampWrites: { querySet: this.query, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } } : {});
    const enc = d.createCommandEncoder();
    const bindCached = (slot: 'raysBind' | 'gatherBind' | 'commitBind', pipe: ComputePipeline, key: readonly unknown[], makeEntries: () => readonly unknown[]): unknown => {
      const had = this[slot];
      if (had !== null && !had.key.some((k, i) => k !== key[i])) return had.group;
      const group = d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: makeEntries() });
      this[slot] = { group, key };
      return group;
    };
    let pass = enc.beginComputePass(stamp(0));
    pass.setPipeline(this.rays);
    pass.setBindGroup(
      0,
      bindCached('raysBind', this.rays, [wordsBuf, this.raysBuf, this.heldBuf], () => [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: wordsBuf } },
        { binding: 2, resource: { buffer: this.raysBuf } },
        { binding: 3, resource: { buffer: this.heldBuf } },
      ]),
    );
    pass.dispatchWorkgroups(Math.ceil(rays / PROBE_WORKGROUP));
    pass.end();
    this.tracer.encodeBuffer(enc, this.raysBuf, rays, stamp(1), EXACT_TRACE, null);
    this.resolve.encode(enc, this.tracer.hitsBuffer!, rays, stamp(2));
    if (this.atlasView === null || this.atlasView.tex !== input.atlas) this.atlasView = { tex: input.atlas, view: input.atlas.createView({ dimension: '2d-array' }) };
    if (this.ringsView === null || this.ringsView.tex !== input.rings) this.ringsView = { tex: input.rings, view: input.rings.createView({ dimension: '2d-array' }) };
    const atlasView = this.atlasView.view;
    const ringsView = this.ringsView.view;
    pass = enc.beginComputePass(timed ? { timestampWrites: { querySet: this.query, beginningOfPassWriteIndex: 6 } } : {});
    pass.setPipeline(this.gather);
    pass.setBindGroup(
      0,
      bindCached('gatherBind', this.gather, [wordsBuf, this.recordsBuf, this.raysBuf, this.heldBuf, this.tracer.hitsBuffer, this.resolve.texels, this.outBuf, atlasView, ringsView, input.albedo], () => [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: wordsBuf } },
        { binding: 2, resource: { buffer: this.recordsBuf } },
        { binding: 3, resource: { buffer: this.raysBuf } },
        { binding: 4, resource: { buffer: this.heldBuf } },
        { binding: 5, resource: { buffer: this.tracer.hitsBuffer } },
        { binding: 6, resource: { buffer: this.resolve.texels } },
        { binding: 7, resource: { buffer: this.outBuf } },
        { binding: 8, resource: atlasView },
        { binding: 9, resource: ringsView },
        { binding: 10, resource: { buffer: input.albedo } },
      ]),
    );
    // One workgroup a probe.
    pass.dispatchWorkgroups(n);
    pass.end();
    pass = enc.beginComputePass(timed ? { timestampWrites: { querySet: this.query, endOfPassWriteIndex: 7 } } : {});
    pass.setPipeline(this.commit);
    pass.setBindGroup(
      0,
      bindCached('commitBind', this.commit, [wordsBuf, this.recordsBuf, this.outBuf], () => [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: wordsBuf } },
        { binding: 2, resource: { buffer: this.recordsBuf } },
        { binding: 3, resource: { buffer: this.outBuf } },
      ]),
    );
    pass.dispatchWorkgroups(Math.ceil((n * PROBE_VEC4S) / PROBE_WORKGROUP));
    pass.end();
    const bytes = n * PROBE_FLOATS * 4;
    const read = d.createBuffer({ size: Math.max(16, bytes), usage: USAGE.MAP_READ | USAGE.COPY_DST, label: 'probe read' });
    enc.copyBufferToBuffer(this.outBuf, 0, read, 0, bytes);
    let ts: GpuBuffer | null = null;
    if (timed && this.resolveTs !== null) {
      ts = this.readTs ??= d.createBuffer({ size: PROBE_STAMPS * 8, usage: USAGE.MAP_READ | USAGE.COPY_DST, label: 'probe timestamps read' });
      (enc as unknown as { resolveQuerySet(q: unknown, first: number, count: number, dst: GpuBuffer, offset: number): void }).resolveQuerySet(this.query, 0, PROBE_STAMPS, this.resolveTs, 0);
      enc.copyBufferToBuffer(this.resolveTs, 0, ts, 0, PROBE_STAMPS * 8);
    }
    d.queue.submit([enc.finish()]);
    this.busy = true;
    const msOf = async (): Promise<{ ms: number | null; passes: number[] }> => {
      if (ts === null) return { ms: null, passes: [] };
      await ts.mapAsync(USAGE.MAP_READ);
      const t = new BigUint64Array(ts.getMappedRange().slice(0));
      ts.unmap();
      if (this.disposed) ts.destroy();
      const ns = Number(t[PROBE_STAMPS - 1]! - t[0]!);
      const passes = Array.from({ length: PROBE_STAMPS / 2 }, (_, i) => Number(t[i * 2 + 1]! - t[i * 2]!) / 1e6);
      return { ms: ns > 0 ? ns / 1e6 : null, passes };
    };
    Promise.all([read.mapAsync(USAGE.MAP_READ).then(() => new Float32Array(read.getMappedRange().slice(0, bytes))), msOf()]).then(
      ([values, { ms, passes }]) => {
        read.unmap();
        read.destroy();
        this.busy = false;
        if (!this.disposed) done(values, ms, passes);
      },
      () => {
        read.destroy();
        if (ts !== null) {
          ts.destroy();
          if (this.readTs === ts) this.readTs = null;
        }
        this.busy = false;
      },
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const b of [this.params, this.recordsBuf, this.raysBuf, this.heldBuf, this.outBuf, this.resolveTs]) b?.destroy();
    if (!this.busy) this.readTs?.destroy();
    this.readTs = null;
    this.raysBind = this.gatherBind = this.commitBind = null;
    this.atlasView = this.ringsView = null;
    this.words.dispose();
    (this.query as { destroy?(): void } | null)?.destroy?.();
    this.resolve.dispose();
    this.recordsBuf = null;
  }
}
