/**
 * The page's GPU textures counted at the WebGPU device (`headroom --memory-tally`):
 * an init script wraps `GPUDevice.createTexture` and `GPUTexture.destroy` and
 * keeps the bytes each live texture's levels take, as its format, size,
 * layers, levels and samples say. It counts what the page asked the device
 * for, whatever made it (the voxel arrays, streamed textures, render
 * targets), so the voxel material arrays are read beside every other texture
 * without the engine keeping a count of its own. A driver's padding and
 * alignment are not in it: the GPU process's DRM count is the other side.
 *
 * The script also samples the page's JS heap every 250 ms and keeps its peak.
 */

/** One live texture as the tally lists it. */
export interface TalliedTexture {
  readonly format: string;
  readonly width: number;
  readonly height: number;
  readonly layers: number;
  readonly levels: number;
  readonly dimension: string;
  readonly label: string;
  readonly bytes: number;
}

/** The tally read from a frame. */
export interface TextureTally {
  readonly liveBytes: number;
  readonly peakLiveBytes: number;
  readonly live: number;
  /** Formats the script has no size for (their textures counted at 0 bytes). */
  readonly unknownFormats: readonly string[];
  readonly peakHeapBytes: number;
  readonly textures: readonly TalliedTexture[];
}

/** The init script (runs in every frame before the page's own scripts). */
export function textureTallyScript(): void {
  // Bytes a block, and the block's side (1: an uncompressed texel).
  const sizes: Record<string, [number, number]> = {};
  const put = (bytes: number, block: number, names: string[]): void => {
    for (const n of names) sizes[n] = [bytes, block];
  };
  put(1, 1, ['r8unorm', 'r8snorm', 'r8uint', 'r8sint', 'stencil8']);
  put(2, 1, ['r16uint', 'r16sint', 'r16float', 'rg8unorm', 'rg8snorm', 'rg8uint', 'rg8sint', 'depth16unorm', 'r16unorm']);
  put(4, 1, ['r32uint', 'r32sint', 'r32float', 'rg16uint', 'rg16sint', 'rg16float', 'rgba8unorm', 'rgba8unorm-srgb', 'rgba8snorm', 'rgba8uint', 'rgba8sint', 'bgra8unorm', 'bgra8unorm-srgb', 'rgb9e5ufloat', 'rgb10a2uint', 'rgb10a2unorm', 'rg11b10ufloat', 'depth24plus', 'depth24plus-stencil8', 'depth32float']);
  put(5, 1, ['depth32float-stencil8']);
  put(8, 1, ['rg32uint', 'rg32sint', 'rg32float', 'rgba16uint', 'rgba16sint', 'rgba16float']);
  put(16, 1, ['rgba32uint', 'rgba32sint', 'rgba32float']);
  put(8, 4, ['bc1-rgba-unorm', 'bc1-rgba-unorm-srgb', 'bc4-r-unorm', 'bc4-r-snorm', 'etc2-rgb8unorm', 'etc2-rgb8unorm-srgb', 'etc2-rgb8a1unorm', 'etc2-rgb8a1unorm-srgb', 'eac-r11unorm', 'eac-r11snorm']);
  put(16, 4, ['bc2-rgba-unorm', 'bc2-rgba-unorm-srgb', 'bc3-rgba-unorm', 'bc3-rgba-unorm-srgb', 'bc5-rg-unorm', 'bc5-rg-snorm', 'bc6h-rgb-ufloat', 'bc6h-rgb-float', 'bc7-rgba-unorm', 'bc7-rgba-unorm-srgb', 'etc2-rgba8unorm', 'etc2-rgba8unorm-srgb', 'eac-rg11unorm', 'eac-rg11snorm', 'astc-4x4-unorm', 'astc-4x4-unorm-srgb']);
  const unknown = new Set<string>();
  // The WebGPU types are not in the tools' type set: the descriptor's fields read here, typed by hand.
  type Extent = { width: number; height?: number; depthOrArrayLayers?: number } | number[];
  type Descriptor = { format: string; size: Extent; mipLevelCount?: number; sampleCount?: number; dimension?: string; label?: string };
  type Proto = { prototype: Record<string, (this: object, ...a: unknown[]) => unknown> };
  const g = globalThis as unknown as { GPUDevice?: Proto; GPUTexture?: Proto };
  type Entry = { format: string; width: number; height: number; layers: number; levels: number; dimension: string; label: string; bytes: number };
  const live = new Map<object, Entry>();
  const w = window as unknown as { __tlTextureTally?: () => unknown };
  let liveBytes = 0;
  let peakLiveBytes = 0;
  let peakHeapBytes = 0;
  const bytesOf = (d: Descriptor): Entry => {
    const size = d.size;
    const width = Array.isArray(size) ? (size[0] ?? 1) : size.width;
    const height = Array.isArray(size) ? (size[1] ?? 1) : (size.height ?? 1);
    const depth = Array.isArray(size) ? (size[2] ?? 1) : (size.depthOrArrayLayers ?? 1);
    const levels = d.mipLevelCount ?? 1;
    const dimension = d.dimension ?? '2d';
    const s = sizes[d.format];
    if (s === undefined) unknown.add(d.format);
    const [bytes, block] = s ?? [0, 1];
    let total = 0;
    for (let l = 0; l < levels; l++) {
      const lw = Math.max(1, width >> l);
      const lh = Math.max(1, height >> l);
      const ld = dimension === '3d' ? Math.max(1, depth >> l) : depth;
      total += Math.ceil(lw / block) * Math.ceil(lh / block) * bytes * ld;
    }
    return { format: d.format, width, height, layers: depth, levels, dimension, label: String(d.label ?? ''), bytes: total * (d.sampleCount ?? 1) };
  };
  if (g.GPUDevice !== undefined && g.GPUTexture !== undefined) {
    const create = g.GPUDevice.prototype['createTexture']!;
    g.GPUDevice.prototype['createTexture'] = function (this: object, d: unknown): unknown {
      const t = create.call(this, d) as object;
      const e = bytesOf(d as Descriptor);
      live.set(t, e);
      liveBytes += e.bytes;
      peakLiveBytes = Math.max(peakLiveBytes, liveBytes);
      return t;
    };
    const destroy = g.GPUTexture.prototype['destroy']!;
    g.GPUTexture.prototype['destroy'] = function (this: object): unknown {
      const e = live.get(this);
      if (e !== undefined) {
        live.delete(this);
        liveBytes -= e.bytes;
      }
      return destroy.call(this);
    };
  }
  const heap = (): number => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
  setInterval(() => {
    peakHeapBytes = Math.max(peakHeapBytes, heap());
  }, 250);
  w.__tlTextureTally = () => ({
    liveBytes,
    peakLiveBytes,
    live: live.size,
    unknownFormats: [...unknown],
    peakHeapBytes: Math.max(peakHeapBytes, heap()),
    textures: [...live.values()].sort((a, b) => b.bytes - a.bytes),
  });
}
