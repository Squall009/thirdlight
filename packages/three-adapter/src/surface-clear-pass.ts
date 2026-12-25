/**
 * Clears blocks of the surface cache's atlas, and the colours kept beside them, for the tiles they were handed to:
 * their texels read as not lit until their light is written, never as another tile's.
 *
 * Done on the GPU from a list of the blocks' cells: a zone that comes in has hundreds of blocks handed out in a
 * frame, and zeros written into each from the page are megabytes and thousands of calls.
 */
import { compileCompute, type ComputePipeline } from './compute-pipelines';
import { SURFACE_BLOCK_MIN, SURFACE_PAGE_TEXELS, type AtlasBlock } from './surface-cache-atlas';
import { ALBEDO_CELLS, ALBEDO_PAGE_STEP } from './surface-cache-lookup';
import { GPU_BUFFER_USAGE as USAGE, grownGpuBuffer, type GpuBuffer, type GpuTexture, type TracerDevice } from './tracer-gpu';

/** Cells along a page's side: every block is made of whole ones. */
const SIDE_CELLS = SURFACE_PAGE_TEXELS / SURFACE_BLOCK_MIN;
/** Cells a row of the dispatch clears (a dispatch takes 65,535 groups along an axis: fewer than a full cache has cells). */
const ROW = 256;
/** An entry that names no cell (the last row's rest). */
const NONE = 0xffffffff;

const CLEAR_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> cells: array<u32>;
@group(0) @binding(1) var atlas: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var<storage, read_write> colours: array<u32>;

@compute @workgroup_size(${SURFACE_BLOCK_MIN}, ${SURFACE_BLOCK_MIN})
fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_id) l: vec3u) {
  let c = cells[w.y * ${ROW}u + w.x];
  if (c == ${NONE}u) { return; }
  let page = c / ${SIDE_CELLS * SIDE_CELLS}u;
  let xy = vec2u((c / ${SIDE_CELLS}u) % ${SIDE_CELLS}u, c % ${SIDE_CELLS}u) * ${SURFACE_BLOCK_MIN}u + l.xy;
  textureStore(atlas, xy, page, vec4f());
  if (any(xy % ${ALBEDO_PAGE_STEP}u != vec2u())) { return; }
  let at = xy / ${ALBEDO_PAGE_STEP}u;
  let i = page * ${ALBEDO_CELLS}u + at.y * ${SURFACE_PAGE_TEXELS / ALBEDO_PAGE_STEP}u + at.x;
  if (i < arrayLength(&colours)) { colours[i] = 0u; }
}
`;

/** The cells of `blocks`, whole rows of the dispatch. */
export function cellsOf(blocks: readonly AtlasBlock[]): Uint32Array {
  let n = 0;
  for (const { side } of blocks) n += (side / SURFACE_BLOCK_MIN) ** 2;
  const out = new Uint32Array(Math.ceil(n / ROW) * ROW).fill(NONE);
  let at = 0;
  for (const { page, x, y, side } of blocks) {
    const cells = side / SURFACE_BLOCK_MIN;
    const first = (page * SIDE_CELLS + x / SURFACE_BLOCK_MIN) * SIDE_CELLS + y / SURFACE_BLOCK_MIN;
    for (let i = 0; i < cells; i += 1) for (let k = 0; k < cells; k += 1) out[at++] = first + i * SIDE_CELLS + k;
  }
  return out;
}

export class SurfaceClearPass {
  private list: GpuBuffer | null = null;

  private constructor(
    private readonly device: TracerDevice,
    private readonly pipeline: ComputePipeline,
  ) {}

  static async create(device: TracerDevice): Promise<SurfaceClearPass> {
    return new SurfaceClearPass(device, await compileCompute(device, CLEAR_WGSL, 'surface clear'));
  }

  /** `blocks` of `atlas` are not lit from here on, and `colours` holds none for them. */
  run(blocks: readonly AtlasBlock[], atlas: GpuTexture, colours: GpuBuffer): void {
    if (blocks.length === 0) return;
    const d = this.device;
    const cells = cellsOf(blocks);
    this.list = grownGpuBuffer(d, this.list, cells.byteLength, USAGE.STORAGE | USAGE.COPY_DST, 'surface clear cells');
    d.queue.writeBuffer(this.list, 0, cells);
    const enc = d.createCommandEncoder();
    const p = enc.beginComputePass();
    p.setPipeline(this.pipeline);
    p.setBindGroup(
      0,
      d.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.list } },
          { binding: 1, resource: atlas.createView({ dimension: '2d-array' }) },
          { binding: 2, resource: { buffer: colours } },
        ],
      }),
    );
    p.dispatchWorkgroups(ROW, cells.length / ROW);
    p.end();
    d.queue.submit([enc.finish()]);
  }

  dispose(): void {
    this.list?.destroy();
    this.list = null;
  }
}
