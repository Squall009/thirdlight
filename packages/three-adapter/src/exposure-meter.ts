/**
 * The auto-exposure meter: the frame's luminance on a small grid, read back
 * without a stall.
 *
 * Two small passes after the frame, one TSL program each, the same on
 * WebGPU and WebGL 2:
 *
 * 1. a 128 × 64 grid across the scene colour (linear, before exposure,
 *    bloom and tone mapping; with the background laid under it when the
 *    stack draws that apart, `MeterSource`): each texel the mean log2 luminance of 4 × 4
 *    filtered taps spread over its share of the frame;
 * 2. that grid down to `METER_WIDTH × METER_HEIGHT`: each texel the mean of
 *    an 8 × 8 block (texel loads: both grids are full float, which need not
 *    be filterable).
 *
 * The small grid (128 texels) is read back asynchronously (three's
 * `readRenderTargetPixelsAsync`: a mapped buffer on WebGPU, a pixel-pack
 * buffer and a fence on WebGL 2); one read is in flight at a time, and the
 * passes are drawn only when a read starts, so the exposure follows the
 * frame a few frames late and the main thread never waits. The weighting (centre or average) is
 * applied on the CPU (runtime `meteredLogLuminance`), so a blend of metering
 * modes changes no program.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { METER_MIN_LUMINANCE } from '@thirdlight/runtime';

import type { N } from './effects-tsl';
import { readbackOwner } from './frame-parts';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { partTexture, PicturePart } from './picture-part';
import { type SeenPart, WHOLE_CORNERS } from './seen-part';
import { rehearse } from './stack-rehearsal';

const TSL = TSLTyped as unknown as Record<string, N>;
const { Fn, clamp, float, ivec2, log2, luminance, mix, screenCoordinate, texture, uniform, uv, vec2, vec4 } = TSL;

/**
 * What a frame meters: the scene pass's colour and, where the stack lays the background under the picture
 * afterwards (a colour or an image sky without post effects), that background: the scene pass then draws on
 * transparent black and its alpha says where the sky shows, so the sky is metered as it is shown.
 */
export interface MeterSource {
  readonly scene: THREE.Texture;
  readonly background: THREE.Texture | THREE.Color | null;
  /** The part of both textures the frame took (absent or null: all of them). */
  readonly part?: PicturePart | null;
  /** What is seen of the picture (absent or null: all of it): the grid lies over that alone, its middle in the middle of it. */
  readonly seen?: Pick<SeenPart, 'corners'> | null;
}

/** The metered grid read back (texels across and down). */
export const METER_WIDTH = 16;
export const METER_HEIGHT = 8;
/** The first pass's grid: this many of the read-back texels' width and height each. */
const BLOCK = 8;
/** Filtered taps across (and down) a texel of the first pass. */
const TAPS = 4;
/** Half-float's largest value: a hotter pixel (a sun disc, an overflow) meters as this. */
const MAX_LUMINANCE = 65504;
/** Minimum gap between meter reads (ms): 20 Hz max for an adaptation curve that spans ~0.5–2 s. */
const MIN_MEASURE_INTERVAL_MS = 50;

/** WebGPU buffer usage/map bits (`MAP_READ | COPY_DST`, `MAP_READ`). */
const [GPU_MAP_READ, GPU_COPY_DST] = [0x1, 0x8];

/** A picture that takes all of its texture. */
const WHOLE = new PicturePart();

interface GpuReadBuffer {
  mapAsync(mode: number, offset?: number, size?: number): Promise<unknown>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface WebGpuBackendLike {
  readonly isWebGPUBackend?: boolean;
  readonly device?: {
    createBuffer?(d: { label: string; size: number; usage: number }): GpuReadBuffer;
    createCommandEncoder?(): {
      copyTextureToBuffer(src: { texture: object; origin: { x: number; y: number; z: number } }, dst: { buffer: GpuReadBuffer; bytesPerRow: number }, size: { width: number; height: number }): void;
      finish(): unknown;
    };
    readonly queue?: { submit?(work: unknown[]): void };
  };
  get?(o: object): { readonly texture?: object };
}

interface ReadingRenderer extends OwnTargetRenderer {
  readRenderTargetPixelsAsync(t: THREE.RenderTarget, x: number, y: number, w: number, h: number): Promise<ArrayBufferView>;
  readonly backend?: WebGpuBackendLike;
}

/** The place of a picture under `on` (0 … 1 across and down) of a grid that lies between four corners: two above (x, y each), and two below. */
export const betweenCorners = (upper: N, lower: N, on: N): N => mix(mix(upper.xy, upper.zw, on.x), mix(lower.xy, lower.zw, on.x), on.y);

/** A pass whose texels are the mean of `n` × `n` samples `f(i, j)`, written to red. */
function meanPass(name: string, n: number, f: (i: number, j: number) => N): THREE.QuadMesh {
  const material = new THREE.NodeMaterial();
  material.name = name;
  material.outputNode = Fn(() => {
    let sum: N = float(0);
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) sum = sum.add(f(i, j));
    return vec4(sum.div(n * n), 0, 0, 1);
  })();
  material.depthTest = false;
  material.depthWrite = false;
  return new THREE.QuadMesh(material);
}

// Both grids alike (full float RGBA, no depth): three draws them in one render context, timed as one pass.
const target = (w: number, h: number): THREE.RenderTarget =>
  new THREE.RenderTarget(w, h, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });

export class ExposureMeter {
  /** The newest metered grid (mean log2 luminance per texel, RGBA floats: red read) and how many readings came. */
  latest: Float32Array | null = null;
  readings = 0;
  private readonly part = new PicturePart();
  private readonly source: N = partTexture(new THREE.Texture(), this.part);
  // The background under the scene's alpha: an image's texture or a colour, weighted 0 when the scene has none.
  private readonly backTexture: N = partTexture(new THREE.Texture(), this.part);
  private readonly backColor: N = uniform(new THREE.Color());
  private readonly backFromTexture: N = uniform(0);
  private readonly backWeight: N = uniform(0);
  /** The corners of what is metered (x, y): the upper two, and the lower two under them. */
  private readonly upper: N = uniform(new THREE.Vector4(0, 0, 1, 0));
  private readonly lower: N = uniform(new THREE.Vector4(0, 1, 1, 1));
  private readonly fine = target(METER_WIDTH * BLOCK, METER_HEIGHT * BLOCK);
  private readonly coarse = target(METER_WIDTH, METER_HEIGHT);
  // Taps spread over each texel's share of the frame (filtered: each a 2 × 2 pixel mean of the scene colour).
  private readonly finePass = meanPass('exposure-meter', TAPS, (i, j) => {
    const on = uv().add(vec2(((i + 0.5) / TAPS - 0.5) / (METER_WIDTH * BLOCK), ((j + 0.5) / TAPS - 0.5) / (METER_HEIGHT * BLOCK)));
    const at = betweenCorners(this.upper, this.lower, on);
    const front: N = this.source.sample(at);
    const back: N = mix(this.backColor, this.backTexture.sample(at).rgb, this.backFromTexture);
    // (An alpha above 1 is a sprite's mark, sprite-mark.ts.)
    const rgb: N = front.rgb.add(back.mul(float(1).sub(front.a).max(0)).mul(this.backWeight));
    return log2(clamp(luminance(rgb), METER_MIN_LUMINANCE, MAX_LUMINANCE));
  });
  // The block of the fine grid under each texel (rows may come mirrored on one backend: a whole block either way).
  private readonly coarsePass = meanPass('exposure-reduce', BLOCK, (i, j) => texture(this.fine.texture).load(ivec2(screenCoordinate.xy).mul(BLOCK).add(ivec2(i, j))).r);
  private busy = false;
  private disposed = false;
  private lastMeasureMs = Number.NEGATIVE_INFINITY;
  private readBuf: GpuReadBuffer | null = null;
  private readDevice: unknown = null;
  private readonly pixels = new Float32Array(METER_WIDTH * METER_HEIGHT * 4);
  /** Its passes have their programs. */
  private made = false;

  /**
   * Meter `scene` (the scene pass's colour, just drawn) and start its read-back — unless a read-back is in
   * flight: a grid that would never be read is not drawn, so the meter runs once per read-back (every few frames).
   */
  measure(renderer: unknown, source: MeterSource): void {
    if (this.disposed || this.busy) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastMeasureMs < MIN_MEASURE_INTERVAL_MS) return;
    const r = renderer as ReadingRenderer;
    this.draw(r, source);
    this.lastMeasureMs = now;
    this.busy = true;
    if (this.readGpu(r)) return;
    readbackOwner('exposure', () => r.readRenderTargetPixelsAsync(this.coarse, 0, 0, METER_WIDTH, METER_HEIGHT)).then(
      (px) => {
        this.busy = false;
        if (this.disposed) return;
        this.latest = px instanceof Float32Array ? px : new Float32Array((px as Float32Array).buffer);
        this.readings += 1;
      },
      () => {
        this.busy = false;
      },
    );
  }

  /** Read the coarse target into a persistent WebGPU staging buffer (false: fall back to three's helper). */
  private readGpu(r: ReadingRenderer): boolean {
    const backend = r.backend;
    const device = backend?.isWebGPUBackend === true ? backend.device : undefined;
    const tex = device !== undefined && typeof backend?.get === 'function' ? backend.get(this.coarse.texture).texture : undefined;
    if (device === undefined || tex === undefined || typeof device.createBuffer !== 'function' || typeof device.createCommandEncoder !== 'function' || typeof device.queue?.submit !== 'function') return false;
    const rowBytes = METER_WIDTH * 16;
    const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
    const size = bytesPerRow * METER_HEIGHT;
    if (this.readDevice !== device) {
      this.readBuf?.destroy();
      this.readBuf = null;
      this.readDevice = device;
    }
    const buf = (this.readBuf ??= device.createBuffer({ label: 'exposure-meter-read', size, usage: GPU_MAP_READ | GPU_COPY_DST }));
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex, origin: { x: 0, y: 0, z: 0 } }, { buffer: buf, bytesPerRow }, { width: METER_WIDTH, height: METER_HEIGHT });
    device.queue.submit([enc.finish()]);
    readbackOwner('exposure', () => buf.mapAsync(GPU_MAP_READ, 0, size)).then(
      () => {
        const mapped = new Float32Array(buf.getMappedRange(0, size));
        if (bytesPerRow === rowBytes) this.pixels.set(mapped.subarray(0, this.pixels.length));
        else {
          const rowFloats = rowBytes / 4;
          const strideFloats = bytesPerRow / 4;
          for (let y = 0; y < METER_HEIGHT; y += 1) {
            this.pixels.set(mapped.subarray(y * strideFloats, y * strideFloats + rowFloats), y * rowFloats);
          }
        }
        buf.unmap();
        this.busy = false;
        if (this.disposed) {
          buf.destroy();
          return;
        }
        this.latest = this.pixels;
        this.readings += 1;
      },
      () => {
        this.busy = false;
        buf.destroy();
        if (this.readBuf === buf) this.readBuf = null;
      },
    );
    return true;
  }

  /** Make what its passes draw with, before there is a picture to meter: what the driver has yet to make for it. */
  makeOwn(renderer: unknown, source: MeterSource): readonly Promise<void>[] {
    const pipelines: Promise<void>[] = [];
    if (this.made || this.disposed) return pipelines;
    rehearse(renderer as object, () => this.draw(renderer as ReadingRenderer, source), Infinity, pipelines);
    return pipelines;
  }

  /** The two passes over a frame. */
  private draw(r: ReadingRenderer, { scene, background, part, seen }: MeterSource): void {
    this.made = true;
    this.part.copy(part ?? WHOLE);
    // (In turn: the second of the lower two comes before the first.)
    const at = seen?.corners ?? WHOLE_CORNERS;
    (this.upper.value as THREE.Vector4).set(at[0]!, at[1]!, at[2]!, at[3]!);
    (this.lower.value as THREE.Vector4).set(at[6]!, at[7]!, at[4]!, at[5]!);
    this.source.value = scene;
    const image = background !== null && (background as THREE.Texture).isTexture === true ? (background as THREE.Texture) : null;
    // Without an image the texture slot still binds a live texture (the scene's), weighted out.
    this.backTexture.value = image ?? scene;
    this.backFromTexture.value = image !== null ? 1 : 0;
    if (background !== null && image === null) (this.backColor.value as THREE.Color).copy(background as THREE.Color);
    this.backWeight.value = background !== null ? 1 : 0;
    const renderer = r as unknown as THREE.Renderer;
    drawIntoOwnTarget(r, this.fine, () => this.finePass.render(renderer));
    drawIntoOwnTarget(r, this.coarse, () => this.coarsePass.render(renderer));
  }

  dispose(): void {
    this.disposed = true;
    if (!this.busy) this.readBuf?.destroy();
    this.readBuf = null;
    this.readDevice = null;
    this.fine.dispose();
    this.coarse.dispose();
    (this.finePass.material as THREE.Material).dispose();
    (this.coarsePass.material as THREE.Material).dispose();
  }
}
