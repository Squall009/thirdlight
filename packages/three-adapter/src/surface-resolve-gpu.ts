/**
 * The resolve pass on one device (`surface-resolve-wgsl.ts`): after a
 * tracer pass, each hit's texel, in a buffer the next pass reads (probes
 * and reflections gather the cache's light from it). Its table is kept in
 * `table` by whoever writes it (`SurfaceResolveTable`).
 */
import { compileCompute, type ComputePipeline } from './compute-pipelines';
import { GrowingGpuBuffer } from './growing-gpu-buffer';
import { RESOLVE_WGSL, RESOLVE_WORKGROUP } from './surface-resolve-wgsl';
import { TEXEL_WORDS } from './surface-resolve';
import { GPU_BUFFER_USAGE as USAGE, type GpuBuffer, type GpuEncoder, type TracerDevice } from './tracer-gpu';


export class GpuResolve {
  private readonly params: GpuBuffer;
  private readonly paramWords = new Uint32Array(4);
  readonly table: GrowingGpuBuffer;
  private out: GpuBuffer | null = null;
  private bind: { group: unknown; table: GpuBuffer; hits: GpuBuffer; out: GpuBuffer } | null = null;

  private constructor(private readonly device: TracerDevice, private readonly pipeline: ComputePipeline) {
    this.params = device.createBuffer({ size: 16, usage: USAGE.UNIFORM | USAGE.COPY_DST, label: 'resolve params' });
    this.table = new GrowingGpuBuffer(device, 16, 'resolve table');
  }

  static async create(device: TracerDevice): Promise<GpuResolve> {
    return new GpuResolve(device, await compileCompute(device, RESOLVE_WGSL, 'surface resolve'));
  }

  /** The texels of the last pass (`TEXEL_WORDS` per hit). */
  get texels(): GpuBuffer | null {
    return this.out;
  }

  /** Encode the pass over `count` hits (the tracer's hits buffer). */
  encode(encoder: GpuEncoder, hits: GpuBuffer, count: number, pass: Record<string, unknown> = {}): void {
    const table = this.table.buffer;
    if (table === null) throw new Error('surface resolve: no table');
    const bytes = Math.max(1, count) * TEXEL_WORDS * 4;
    if (this.out === null || this.out.size < bytes) {
      this.out?.destroy();
      this.out = this.device.createBuffer({ size: bytes, usage: USAGE.STORAGE | USAGE.COPY_SRC, label: 'resolve texels' });
    }
    this.paramWords[0] = count;
    this.device.queue.writeBuffer(this.params, 0, this.paramWords);
    if (this.bind === null || this.bind.table !== table || this.bind.hits !== hits || this.bind.out !== this.out) {
      this.bind = {
        table,
        hits,
        out: this.out,
        group: this.device.createBindGroup({
          layout: this.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.params } },
            { binding: 1, resource: { buffer: table } },
            { binding: 2, resource: { buffer: hits } },
            { binding: 3, resource: { buffer: this.out } },
          ],
        }),
      };
    }
    const p = encoder.beginComputePass(pass);
    p.setPipeline(this.pipeline);
    p.setBindGroup(0, this.bind.group);
    p.dispatchWorkgroups(Math.ceil(count / RESOLVE_WORKGROUP));
    p.end();
  }

  /** Resolve `count` hits and read the texels back (the checks). */
  async resolve(hits: GpuBuffer, count: number): Promise<Uint32Array> {
    const encoder = this.device.createCommandEncoder();
    this.encode(encoder, hits, count);
    const bytes = count * TEXEL_WORDS * 4;
    const read = this.device.createBuffer({ size: Math.max(16, bytes), usage: USAGE.MAP_READ | USAGE.COPY_DST, label: 'resolve readback' });
    encoder.copyBufferToBuffer(this.out!, 0, read, 0, bytes);
    this.device.queue.submit([encoder.finish()]);
    await read.mapAsync(USAGE.MAP_READ);
    const out = new Uint32Array(read.getMappedRange().slice(0, bytes));
    read.unmap();
    read.destroy();
    return out;
  }

  dispose(): void {
    this.params.destroy();
    this.table.dispose();
    this.out?.destroy();
    this.out = null;
    this.bind = null;
  }
}
