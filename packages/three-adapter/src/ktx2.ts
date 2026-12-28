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
 * same browser (three's `detectSupport` rules), for both backends: the formats
 * it can pick (BC7 on every GPU that has it, else BC1-3, or ASTC and ETC2 on
 * mobile) are the ones WebGPU exposes on the same GPU,
 * with an uncompressed RGBA fallback when none is there, and for a texture
 * whose sides end inside a block where the GPU refuses it compressed
 * (`takesPartBlocks`): four times the memory, and drawn.
 */
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { DataTexture, RGBAFormat, type CompressedTexture, type Texture } from 'three';

import { ktx2LevelSize, readKtx2Layout } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';
import { pageThreads } from '@thirdlight/voxel';

import { decoderFiles } from './decoder-files';
import { takesPartBlocks } from './page-gpu';
import { TranscoderWorkers } from './transcoder-workers';

/** A texture's size (texels). */
export interface TexelSize {
  readonly width: number;
  readonly height: number;
}

/** The sides of a block, in every compressed format the transcoder writes (texels). */
const BLOCK_TEXELS = 4;

/** The extensions of the formats phones have. */
const PHONE_FORMATS = /^WEBGL_compressed_texture_(astc|etc1?)$/;

/**
 * KTX2Loader picks the GPU format to transcode to from the renderer's
 * compressed-texture extensions. The loader does not own the game's renderer,
 * so it asks a small WebGL2 context of its own (same browser and GPU).
 *
 * A GPU with BC7 takes every picture as BC7. Some have the phones' formats as
 * well (Apple's chips in a Mac), and the loader likes those better: a colour
 * picture would come as one of two, by its alpha, and any other as a third,
 * where pictures that share an array (a voxel map's slots) must have one.
 *
 * `letGo` once everything was asked: a context left to the garbage collector
 * is let go in the middle of a collection, which then waits for all the
 * graphics process was asked before (at a start its programs: seconds, with
 * the page standing still).
 */
export function textureSupport(): { isWebGPURenderer: false; extensions: { has(name: string): boolean; get(name: string): unknown }; letGo(): void } {
  const doc = (globalThis as { document?: { createElement(tag: string): { getContext(kind: string): unknown } } }).document;
  // A worker (the editor's thumbnails) has no document: an OffscreenCanvas asks the same GPU.
  const Offscreen = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => { getContext(kind: string): unknown } }).OffscreenCanvas;
  const canvas = doc !== undefined ? doc.createElement('canvas') : Offscreen !== undefined ? new Offscreen(1, 1) : undefined;
  const gl = canvas?.getContext('webgl2') as { getExtension(name: string): unknown } | null | undefined;
  const get = (name: string): unknown => (gl ? gl.getExtension(name) : null);
  const bc7 = get('EXT_texture_compression_bptc') !== null;
  return {
    isWebGPURenderer: false,
    extensions: { has: (name) => !(bc7 && PHONE_FORMATS.test(name)) && get(name) !== null, get },
    letGo: () => (get('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext(),
  };
}

/** three's loader on workers of ours. */
interface Decoder {
  readonly base: string;
  readonly loader: KTX2Loader;
  readonly workers: TranscoderWorkers;
  /** What the loader makes of a KTX2's bytes, in the formats it was told of (the buffer is given away). */
  transcode(buffer: ArrayBuffer): Promise<Texture>;
}

let base: string | null = null;
/** The page's decoder for its GPU's formats, and the one that writes plain RGBA. */
let shared: Decoder | null = null;
let plain: Decoder | null = null;
/** Textures the page draws come from the plain one too. */
let plainIsDrawn = false;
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
  plain?.workers.trim();
}

/** Frames nobody sees (`FrameArbiter.unseen`) are drawn for nobody: what is waited for then is the scene, its textures in it. */
const workersNow = (): number => ktx2WorkerCount(pageThreads(), pacing?.live === true && !frameArbiter.unseen);

/** The loader's own steps this module stands in for, or calls. */
interface LoaderSteps {
  workerPool: TranscoderWorkers;
  _createTexture(buffer: ArrayBuffer): Promise<Texture>;
  _createTextureFrom(result: unknown, container: unknown): Texture | Promise<Texture>;
}

/** A loader of the transcoder under `decoderBase` that writes the formats of `support`, on as many workers as `limit` says when a texture comes. */
function openDecoder(decoderBase: string, support: unknown, limit: () => number): Decoder {
  const loader = new KTX2Loader();
  loader.setTranscoderPath(`${decoderBase}basis/`);
  loader.detectSupport(support as Parameters<KTX2Loader['detectSupport']>[0]);
  const steps = loader as unknown as LoaderSteps;
  const workers = (steps.workerPool = new TranscoderWorkers(limit));
  // Every texture made from a transcode is handed over uploadable: see `uploadableKtx2Texture`.
  const createFrom = steps._createTextureFrom.bind(loader);
  steps._createTextureFrom = (result, container) => {
    const made = createFrom(result, container);
    return made instanceof Promise ? made : uploadableKtx2Texture(made);
  };
  const create = steps._createTexture.bind(loader);
  return { base: decoderBase, loader, workers, transcode: (buffer) => transcoderReady(loader).then(() => create(buffer)) };
}

/** Settles once `loader` has its transcoder's files. */
export function transcoderReady(loader: KTX2Loader): Promise<void> {
  return decoderFiles(loader, () => loader.init(), () => (loader.transcoderPending = null));
}

function sharedDecoder(decoderBase: string): Decoder {
  if (shared !== null && shared.base === decoderBase) return shared;
  shared?.loader.dispose();
  const support = textureSupport();
  const made = (shared = openDecoder(decoderBase, support, workersNow));
  support.letGo();
  // A model's images come to the loader itself: each is a texture of the size its file says.
  (made.loader as unknown as LoaderSteps)._createTexture = (buffer) => decoded(made, buffer, [ktx2Size(new Uint8Array(buffer))]);
  return made;
}

/** The page's KTX2Loader for `decoderBase` (made on first need). */
export function sharedKtx2Loader(decoderBase: string): KTX2Loader {
  return sharedDecoder(decoderBase).loader;
}

/** One told that no compressed format is there: a single worker while it only serves what reads texels on the CPU. */
function plainDecoder(decoderBase: string): Decoder {
  if (plain !== null && plain.base === decoderBase) return plain;
  plain?.loader.dispose();
  plain = openDecoder(decoderBase, { isWebGPURenderer: false, extensions: { has: () => false, get: () => null } }, () => (plainIsDrawn ? workersNow() : 1));
  return plain;
}

/** The size a KTX2 says it has (0 × 0: not one, which the loader says of it then). */
function ktx2Size(bytes: Uint8Array): TexelSize {
  const r = readKtx2Layout(bytes);
  return r.ok ? ktx2LevelSize(r.layout, 0) : { width: 0, height: 0 };
}

const endsInBlock = (s: TexelSize): boolean => s.width % BLOCK_TEXELS !== 0 || s.height % BLOCK_TEXELS !== 0;

/** A KTX2 as the page's GPU takes it for textures of these `sizes`: of `d`, or plain where one of them is refused compressed. */
async function decoded(d: Decoder, buffer: ArrayBuffer, sizes: readonly TexelSize[]): Promise<Texture> {
  if (!sizes.some(endsInBlock) || (await takesPartBlocks())) return d.transcode(buffer);
  plainIsDrawn = true;
  return plainDecoder(d.base).transcode(buffer);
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
  // The largest level is as large as the file says: the loader rounds a single one up to whole blocks, its pixels are not.
  const { width, height } = c.image as { width: number; height: number };
  const d = new DataTexture(top.data, width, height, RGBAFormat, c.type);
  // Every level, the single one too: what reads the texture's levels (mip streaming) finds them where a compressed texture keeps them.
  d.mipmaps = mips.map((m, i) => (i === 0 ? { data: m.data, width, height } : { data: m.data, width: m.width, height: m.height }));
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

const noBase = (): Error => new Error('a KTX2 texture needs the Basis transcoder, and this page names no decoder path');

/**
 * Decode a KTX2 texture asset's bytes (the base set by `setKtx2DecoderBase`). `give`: the bytes are the caller's to
 * give away (a whole buffer nothing reads again), so they go to the worker without a copy: a level of an array of
 * many layers is tens of megabytes. `sizes`: those of the GPU textures its levels go to, when these are not the file's
 * own size: a texture whose levels stream is made at each of them and keeps one format; none where the levels go into
 * textures of the caller's.
 */
export async function decodeKtx2(bytes: ArrayBuffer | Uint8Array, o: { readonly give?: boolean; readonly sizes?: readonly TexelSize[] } = {}): Promise<CompressedTexture | DataTexture> {
  if (base === null) throw noBase();
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sizes = o.sizes ?? [ktx2Size(view)];
  // A fresh buffer: the loader hands it to a worker (transferred) and caches tasks by buffer.
  const whole = o.give === true && view.byteLength === view.buffer.byteLength && view.buffer instanceof ArrayBuffer;
  return (await decoded(sharedDecoder(base), whole ? (view.buffer as ArrayBuffer) : view.slice().buffer, sizes)) as CompressedTexture | DataTexture;
}

/**
 * Decode a KTX2's bytes to plain RGBA (8 bits a channel, every level), whatever GPU formats the page has: what reads
 * texels on the CPU (a voxel texture's mean colour from its smallest levels) asks.
 */
export async function decodeKtx2Rgba(bytes: ArrayBuffer | Uint8Array): Promise<CompressedTexture | DataTexture> {
  if (base === null) throw noBase();
  return (await plainDecoder(base).transcode((bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).slice().buffer)) as CompressedTexture | DataTexture;
}
