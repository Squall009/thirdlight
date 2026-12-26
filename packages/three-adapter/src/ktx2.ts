/**
 * KTX2 (Basis Universal) textures on the page — one shared
 * KTX2Loader per page (three warns about several: each loads the transcoder
 * and starts its own workers), used by GLBs with KHR_texture_basisu and by
 * KTX2 texture assets alike.
 *
 * The transcoder files (`basis_transcoder.js/.wasm`, from the pinned three)
 * are served next to the page: the editor and the export under
 * `./decoders/basis/`, Play under `/decoders/basis/`. The page names that
 * base once (`setKtx2DecoderBase`) before a KTX2 texture is decoded.
 *
 * The GPU format the transcoder writes is picked from a WebGL 2 probe of the
 * same browser (three's `detectSupport` rules, the Linux/Mesa emulation filter
 * included), for both backends: the formats it can pick (BC7/BC1-3 on
 * desktop, ASTC/ETC2 on mobile) are the ones WebGPU exposes on the same GPU,
 * with an uncompressed RGBA fallback when none is there.
 */
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { DataTexture, RGBAFormat, type CompressedTexture, type Texture } from 'three';

import { pageThreads } from '@thirdlight/voxel';

import { decoderFiles } from './decoder-files';
import { TranscoderWorkers } from './transcoder-workers';

/**
 * KTX2Loader picks the GPU format to transcode to from the renderer's
 * compressed-texture extensions. The loader does not own the game's renderer,
 * so it asks a small WebGL2 context of its own (same browser and GPU).
 */
export function textureSupport(): { isWebGPURenderer: false; extensions: { has(name: string): boolean; get(name: string): unknown } } {
  const doc = (globalThis as { document?: { createElement(tag: string): { getContext(kind: string): unknown } } }).document;
  // A worker (the editor's thumbnails) has no document: an OffscreenCanvas asks the same GPU.
  const Offscreen = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => { getContext(kind: string): unknown } }).OffscreenCanvas;
  const canvas = doc !== undefined ? doc.createElement('canvas') : Offscreen !== undefined ? new Offscreen(1, 1) : undefined;
  const gl = canvas?.getContext('webgl2') as { getExtension(name: string): unknown } | null | undefined;
  const get = (name: string): unknown => (gl ? gl.getExtension(name) : null);
  return { isWebGPURenderer: false, extensions: { has: (name) => get(name) !== null, get } };
}

let base: string | null = null;
let shared: { base: string; loader: KTX2Loader; workers: TranscoderWorkers } | null = null;
/** The pacer of the renderer that drew last (null: no frame yet). */
let pacing: { readonly live: boolean } | null = null;

/** Where this page serves three's decoder files (`<base>basis/…`, a URL ending in `/`). */
export function setKtx2DecoderBase(decoderBase: string): void {
  base = decoderBase;
}

/** Transcoder workers three's loader runs by default, and the most a page asks for. */
const KTX2_WORKERS_MIN = 4;
const KTX2_WORKERS_MAX = 8;
/** The most while frames are drawn, and how many then where the browser does not say how many threads there are. */
const KTX2_WORKERS_DRAWING_MAX = 4;
const KTX2_WORKERS_DRAWING_UNKNOWN = 2;

/**
 * The transcoder workers of a machine of `threads` threads (undefined: the browser does not say): all but the page's
 * own, between three's default and {@link KTX2_WORKERS_MAX}. A start waits on them more than on anything else: its
 * models' own textures stand in the same queue as every material's.
 *
 * While frames are drawn (`drawing`) a quarter of the threads, at most {@link KTX2_WORKERS_DRAWING_MAX}: the voxel
 * workers hold all the others but the page's, the simulation's and the browser's own (`voxelWorkerCount`), and a frame
 * whose thread has to wait for a texture's comes late. A texture that arrives a moment later shows nobody anything.
 */
export function ktx2WorkerCount(threads: number | undefined, drawing = false): number {
  const known = threads !== undefined && Number.isFinite(threads);
  if (drawing) return known ? Math.max(1, Math.min(KTX2_WORKERS_DRAWING_MAX, Math.round(threads / 4))) : KTX2_WORKERS_DRAWING_UNKNOWN;
  return known ? Math.max(KTX2_WORKERS_MIN, Math.min(KTX2_WORKERS_MAX, Math.floor(threads) - 1)) : KTX2_WORKERS_MIN;
}

/** A frame was drawn, paced by `pacer`: while it says that frames come, the transcoder leaves them the threads. */
export function ktx2FrameDrawn(pacer: { readonly live: boolean }): void {
  pacing = pacer;
  shared?.workers.trim();
}

/** Has `loader` transcode on workers of ours, as many as `limit` says when a texture comes. */
function transcodesOn(loader: KTX2Loader, limit: () => number): TranscoderWorkers {
  const workers = new TranscoderWorkers(limit);
  (loader as unknown as { workerPool: TranscoderWorkers }).workerPool = workers;
  return workers;
}

/** Settles once `loader` has its transcoder's files. */
export function transcoderReady(loader: KTX2Loader): Promise<void> {
  return decoderFiles(loader, () => loader.init(), () => (loader.transcoderPending = null));
}

/** What `loader` makes of a KTX2's bytes (the buffer is given away). */
async function parsed(loader: KTX2Loader, buffer: ArrayBuffer): Promise<CompressedTexture | DataTexture> {
  await transcoderReady(loader);
  return new Promise((resolve, reject) => {
    void loader.parse(buffer, (t: CompressedTexture | DataTexture) => resolve(t), (e: unknown) => reject(e instanceof Error ? e : new Error(String(e))));
  });
}

/** The page's KTX2Loader for `decoderBase` (made on first need). */
export function sharedKtx2Loader(decoderBase: string): KTX2Loader {
  if (shared !== null && shared.base === decoderBase) return shared.loader;
  shared?.loader.dispose();
  const loader = new KTX2Loader();
  loader.setTranscoderPath(`${decoderBase}basis/`);
  const workers = transcodesOn(loader, () => ktx2WorkerCount(pageThreads(), pacing?.live === true));
  loader.detectSupport(textureSupport() as unknown as Parameters<KTX2Loader['detectSupport']>[0]);
  // Every texture the loader makes from a transcode (texture assets and model images alike) is
  // handed over uploadable: see `uploadableKtx2Texture`.
  const internal = loader as unknown as { _createTextureFrom: (result: unknown, container: unknown) => Texture | Promise<Texture> };
  const createFrom = internal._createTextureFrom.bind(loader);
  internal._createTextureFrom = (result, container) => {
    const made = createFrom(result, container);
    return made instanceof Promise ? made : uploadableKtx2Texture(made);
  };
  shared = { base: decoderBase, loader, workers };
  return loader;
}

/**
 * A transcoded texture the renderers can upload. On a GPU without a
 * compressed format the transcoder writes plain RGBA, which three's loader
 * still wraps as a `CompressedTexture` of `RGBAFormat`: the WebGPU backend
 * has no block size for an uncompressed format and throws inside the draw
 * (its renderer draws nothing from then on: an editor worker's thumbnails
 * stopped at the first such model), and the WebGL backend sends it as a
 * compressed upload, which GL refuses. The same pixels and mip levels as a
 * `DataTexture` are an ordinary upload on both. Anything else is returned
 * as it is.
 */
export function uploadableKtx2Texture(texture: Texture): Texture {
  const c = texture as CompressedTexture & { isCompressedArrayTexture?: boolean; isCompressedCubeTexture?: boolean };
  if (c.isCompressedTexture !== true || c.isCompressedArrayTexture === true || c.isCompressedCubeTexture === true || (c.format as number) !== RGBAFormat) return texture;
  const mips = c.mipmaps as unknown as { data: Uint8Array; width: number; height: number }[];
  const top = mips[0];
  if (top === undefined) return texture;
  const d = new DataTexture(top.data, top.width, top.height, RGBAFormat, c.type);
  // Every level, the single one too: what reads the texture's levels (mip streaming) finds them where a compressed texture keeps them.
  d.mipmaps = mips.map((m) => ({ data: m.data, width: m.width, height: m.height }));
  d.minFilter = c.minFilter;
  d.magFilter = c.magFilter;
  d.generateMipmaps = false;
  d.colorSpace = c.colorSpace;
  d.premultiplyAlpha = c.premultiplyAlpha;
  d.flipY = false;
  d.wrapS = c.wrapS;
  d.wrapT = c.wrapT;
  d.anisotropy = c.anisotropy;
  d.name = c.name;
  d.userData = c.userData;
  d.needsUpdate = true;
  c.dispose();
  return d;
}

/**
 * Decode a KTX2 texture asset's bytes (the base set by `setKtx2DecoderBase`). `give`: the bytes are the caller's to
 * give away (a whole buffer nothing reads again), so they go to the worker without a copy: a level of an array of
 * many layers is tens of megabytes.
 */
export function decodeKtx2(bytes: ArrayBuffer | Uint8Array, give = false): Promise<CompressedTexture | DataTexture> {
  if (base === null) return Promise.reject(new Error('a KTX2 texture needs the Basis transcoder, and this page names no decoder path'));
  const loader = sharedKtx2Loader(base);
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // A fresh buffer: the loader hands it to a worker (transferred) and caches tasks by buffer.
  const whole = give && view.byteLength === view.buffer.byteLength && view.buffer instanceof ArrayBuffer;
  return parsed(loader, whole ? (view.buffer as ArrayBuffer) : view.slice().buffer);
}

let rgba: { base: string; loader: KTX2Loader } | null = null;

/**
 * Decode a KTX2's bytes to plain RGBA (8 bits a channel, every level), whatever GPU formats the page has: what reads
 * texels on the CPU (a voxel texture's mean colour from its smallest levels) asks. Its own loader, told no compressed
 * format is there, with one worker: the page's shared loader keeps the GPU format its uploads need.
 */
export function decodeKtx2Rgba(bytes: ArrayBuffer | Uint8Array): Promise<CompressedTexture | DataTexture> {
  if (base === null) return Promise.reject(new Error('a KTX2 texture needs the Basis transcoder, and this page names no decoder path'));
  if (rgba === null || rgba.base !== base) {
    rgba?.loader.dispose();
    const loader = new KTX2Loader();
    loader.setTranscoderPath(`${base}basis/`);
    transcodesOn(loader, () => 1);
    loader.detectSupport({ isWebGPURenderer: false, extensions: { has: () => false, get: () => null } } as unknown as Parameters<KTX2Loader['detectSupport']>[0]);
    rgba = { base, loader };
  }
  return parsed(rgba.loader, (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).slice().buffer);
}
