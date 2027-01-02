/**
 * Writing part of a texture or a buffer three owns, and growing one by copy, in one place
 * for every store that keeps a texture on the GPU and changes it a region at a
 * time (the voxel grids and far bricks, probe tiles, spot cookies, the light
 * clusters' rows). three has no public call that writes a sub-box of a texture
 * from CPU bytes without re-uploading the whole image, so the private hooks it
 * takes are here alone (docs/three-upgrade-checklist.md names this module):
 * on WebGPU `backend.device.queue.writeTexture` into `backend.get(texture).texture`,
 * on WebGL 2 `backend.copyTextureToTexture` from a staging texture three never
 * uploaded, which its WebGL texture utils write with `texSubImage2D/3D` of the
 * staging image's data. A grow makes the larger texture on the GPU and copies
 * the old one's texels in there (`renderer.copyTextureToTexture`), so nothing
 * is sent from the CPU again.
 */
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';

/** What a region upload calls on three's renderer (either backend). */
export interface RegionUploadRenderer {
  readonly backend: {
    readonly isWebGLBackend?: boolean;
    readonly device?: unknown;
    get(object: object): { texture?: unknown };
    copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture, region: null, at: THREE.Vector3): void;
  };
  initTexture(texture: THREE.Texture): void;
}

/** What a grow by copy calls as well. */
export interface RegionTextureRenderer extends RegionUploadRenderer {
  copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture, region: THREE.Box3 | null, at: THREE.Vector3 | null): void;
}

/** A box of texels: its first texel and its size (a 2D texture's is one deep at z 0). */
export interface TexelBox {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

type GpuQueue = {
  writeTexture(dst: { texture: unknown; mipLevel?: number; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number; depthOrArrayLayers: number }): void;
};

type BufferQueue = { writeBuffer(to: unknown, at: number, data: ArrayBufferView, from: number, count: number): void };

// Reused synchronously per WebGPU writeTexture call to avoid wrapper allocations on every region upload.
const writeOrigin = { x: 0, y: 0, z: 0 };
const writeDst: { texture: unknown; mipLevel: number; origin: typeof writeOrigin } = { texture: null, mipLevel: 0, origin: writeOrigin };
const writeLayout = { bytesPerRow: 0, rowsPerImage: 0 };
const writeSize = { width: 0, height: 0, depthOrArrayLayers: 0 };

/**
 * Each texture made through {@link freshTexture} gets a version no earlier one
 * had: three's WebGL 2 backend rebinds a texture node's new texture only when
 * its version differs from the old one's (two fresh textures both at 1 keep
 * the old, deleted one bound). It starts far above the versions textures made
 * elsewhere reach by their own updates.
 */
let textureVersion = 1_000_000;

/** `tex` marked for upload with a version no texture made here had before. */
export function freshTexture<T extends THREE.Texture>(tex: T): T {
  tex.needsUpdate = true;
  tex.version = Math.max(tex.version, ++textureVersion);
  return tex;
}

/**
 * The staging textures of WebGL 2 uploads (a 2D and a 3D one: three picks the
 * copy by the source's kind). Never given to the GPU, so three's copy writes
 * their image straight into the destination; the image is swapped per upload.
 */
let staging2d: THREE.DataTexture | null = null;
let staging3d: THREE.Data3DTexture | null = null;

function stagingFor(texture: THREE.Texture, data: ArrayBufferView, box: TexelBox): THREE.Texture {
  const deep = (texture as { isData3DTexture?: boolean }).isData3DTexture === true || (texture as { isDataArrayTexture?: boolean }).isDataArrayTexture === true;
  const t: THREE.Texture = deep ? (staging3d ??= new THREE.Data3DTexture(null, 1, 1, 1)) : (staging2d ??= new THREE.DataTexture(null, 1, 1));
  t.image = { data, width: box.width, height: box.height, depth: box.depth } as unknown as typeof t.image;
  return t;
}

/** A block-compressed format's block: texels a side and bytes a block (BC7: 4 × 4, 16 bytes). */
export interface TexelBlock {
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

/**
 * Writes `data` (the box's texels in row order, `bytesPerTexel` each, rows and
 * layers packed with no padding; a longer array is read from its start) into
 * `texture` at `box`. Returns the bytes the box holds. With `level`, into that
 * mip level; with `block`, the data is a compressed format's blocks in row
 * order (the box's corner on a block's, its size whole blocks or the level's
 * edge): WebGPU only, for a texture made with no data on the CPU and written a
 * level and a layer at a time.
 */
export function uploadTextureRegion(renderer: RegionUploadRenderer, texture: THREE.Texture, data: ArrayBufferView, box: TexelBox, bytesPerTexel: number, level = 0, block: TexelBlock | null = null): number {
  const bw = block === null ? box.width : Math.ceil(box.width / block.width);
  const bh = block === null ? box.height : Math.ceil(box.height / block.height);
  const rowBytes = block === null ? box.width * bytesPerTexel : bw * block.bytes;
  if (renderer.backend.isWebGLBackend === true) {
    renderer.initTexture(texture);
    if (level !== 0 || block !== null) throw new Error('a mip level or compressed region upload is WebGPU only');
    renderer.backend.copyTextureToTexture(stagingFor(texture, data, box), texture, null, new THREE.Vector3(box.x, box.y, box.z));
  } else {
    const device = renderer.backend.device as { queue: GpuQueue } | undefined;
    let gpu = renderer.backend.get(texture).texture;
    if (gpu === undefined) {
      renderer.initTexture(texture);
      gpu = renderer.backend.get(texture).texture;
    }
    if (device === undefined || gpu === undefined) throw new Error(`texture ${texture.name || texture.uuid} is not on the GPU`);
    writeOrigin.x = box.x;
    writeOrigin.y = box.y;
    writeOrigin.z = box.z;
    writeDst.texture = gpu;
    writeDst.mipLevel = level;
    writeLayout.bytesPerRow = rowBytes;
    writeLayout.rowsPerImage = bh;
    // A compressed level smaller than a block is written as one whole block (WebGPU's copy size of such a level).
    writeSize.width = block === null ? box.width : bw * block.width;
    writeSize.height = block === null ? box.height : bh * block.height;
    writeSize.depthOrArrayLayers = box.depth;
    device.queue.writeTexture(writeDst, data, writeLayout, writeSize);
    writeDst.texture = null;
  }
  return rowBytes * bh * box.depth;
}

/** What a buffer region's upload calls on three's renderer (either backend). */
export interface RegionBufferRenderer {
  readonly backend: { readonly isWebGLBackend?: boolean; readonly device?: unknown; get(object: object): { buffer?: unknown } };
}

/**
 * Writes `count` elements of `buffer`'s array from `from` on into the buffer three made of it, at once and without a new
 * version: a draw that is kept as it is (a recording of it among them) draws them with no word of it. A buffer three has
 * not made yet is made of the whole array at its first draw, and on WebGL 2 the part goes with the next draw of it.
 */
export function uploadBufferRegion(renderer: RegionBufferRenderer, buffer: THREE.InterleavedBuffer, from: number, count: number): void {
  const { backend } = renderer;
  if (backend.isWebGLBackend === true) {
    buffer.addUpdateRange(from, count);
    buffer.needsUpdate = true;
    return;
  }
  const gpu = backend.get(buffer).buffer;
  const { array } = buffer;
  if (gpu !== undefined) (backend.device as { queue: BufferQueue }).queue.writeBuffer(gpu, from * array.BYTES_PER_ELEMENT, array, from, count);
}

/**
 * The `GPUTexture` three made for `texture` (made now if it was not yet; WebGPU only, else null), for a compute pass
 * of the engine's own that writes a texture lit programs read (the voxel light volume's pool).
 */
export function gpuTextureOf(renderer: RegionUploadRenderer, texture: THREE.Texture): unknown {
  if (renderer.backend.isWebGLBackend === true) return null;
  renderer.initTexture(texture);
  return renderer.backend.get(texture).texture ?? null;
}

/**
 * Makes `next` on the GPU and copies the texels of `from` inside `keep`
 * (texels from the origin, an empty box copying nothing) to the same places
 * in it: a texture grown, or shrunk to a part that holds everything in use.
 * With `z` only the layers from there on, `depth` of them: a copy made in
 * parts, a few layers a frame.
 */
export function copyTextureInto(renderer: RegionTextureRenderer, from: THREE.Texture, next: THREE.Texture, keep: { readonly z?: number; readonly width: number; readonly height: number; readonly depth: number }): void {
  renderer.initTexture(next);
  if (keep.width <= 0 || keep.height <= 0 || keep.depth <= 0) return;
  const at = new THREE.Vector3(0, 0, keep.z ?? 0);
  renderer.copyTextureToTexture(from, next, new THREE.Box3(at, new THREE.Vector3(keep.width, keep.height, at.z + keep.depth)), at.clone());
}

/**
 * Makes `texture` on the GPU inside a WebGPU `out-of-memory` error scope: `refused` is called when the device could not
 * allocate it, `allocated` when it could (the scope answers a frame or so later; without scopes, at once). A stop signal only, never a probe: nothing is allocated to learn
 * the room. Without error scopes (WebGL 2, a counting renderer) it is a plain `initTexture`.
 */
export function initTextureGuarded(renderer: RegionUploadRenderer, texture: THREE.Texture, refused: () => void, allocated?: () => void): void {
  const device = renderer.backend.isWebGLBackend === true ? undefined : (renderer.backend.device as { pushErrorScope?(filter: string): void; popErrorScope?(): Promise<unknown> } | undefined);
  if (device?.pushErrorScope === undefined || device.popErrorScope === undefined) {
    renderer.initTexture(texture);
    allocated?.();
    return;
  }
  device.pushErrorScope('out-of-memory');
  try {
    renderer.initTexture(texture);
  } finally {
    void device.popErrorScope().then(
      (error) => {
        if (error !== null && error !== undefined) refused();
        else allocated?.();
      },
      () => undefined,
    );
  }
}

/** What a copy of an array's levels calls on three's renderer (WebGPU). */
export interface LevelCopyRenderer extends RegionUploadRenderer {
  copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture, region: THREE.Box3 | null, at: THREE.Vector3 | null, srcLevel?: number, dstLevel?: number): void;
}

/**
 * Makes the array `next` on the GPU and copies `layers` layers of `from` from layer `first` into the same layers of
 * it, every level of both (`levels`, the larger side `edge` at level 0, a compressed level's size rounded up to whole
 * `block`s): an array of slots grown with nothing sent from the CPU again, all at once or a range of layers a frame.
 */
export function copyArrayLayers(renderer: LevelCopyRenderer, from: THREE.Texture, next: THREE.Texture, layers: number, edge: number, levels: number, block: TexelBlock | null, first = 0): void {
  renderer.initTexture(next);
  if (layers <= 0) return;
  for (let k = 0; k < levels; k++) {
    const e = Math.max(1, edge >>> k);
    const side = block === null ? e : Math.ceil(e / block.width) * block.width;
    renderer.copyTextureToTexture(from, next, new THREE.Box3(new THREE.Vector3(0, 0, first), new THREE.Vector3(side, side, first + layers)), new THREE.Vector3(0, 0, first), k, k);
  }
}

/** A cube of texels copied from one place in a texture to another place in a second texture (a store's region moved). */
export interface RegionMove {
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
}

type GpuCopyPlace = { texture: unknown; mipLevel?: number; origin: { x: number; y: number; z: number } };
type GpuCopyEncoder = { copyTextureToTexture(src: GpuCopyPlace, dst: GpuCopyPlace, size: { width: number; height: number; depthOrArrayLayers: number }): void; finish(): unknown };
type GpuCopyDevice = { createCommandEncoder(): GpuCopyEncoder; queue: { submit(buffers: unknown[]): void } };

/**
 * Copies cubes of `side` texels from `from` into `next` (both on the GPU already): on WebGPU in one command
 * encoder and one submit, as a store moving thousands of regions at once needs (three's own copy submits each one
 * alone); elsewhere one renderer copy a cube.
 */
export function copyTextureCubes(renderer: RegionTextureRenderer, from: THREE.Texture, next: THREE.Texture, side: number, cubes: readonly RegionMove[]): void {
  if (cubes.length === 0) return;
  if (renderer.backend.isWebGLBackend === true) {
    for (const c of cubes) renderer.copyTextureToTexture(from, next, new THREE.Box3(c.from.clone(), c.from.clone().addScalar(side)), c.to);
    return;
  }
  const device = renderer.backend.device as GpuCopyDevice | undefined;
  const src = renderer.backend.get(from).texture;
  const dst = renderer.backend.get(next).texture;
  if (device === undefined || src === undefined || dst === undefined) throw new Error('a cube copy: the textures are not on the GPU');
  const encoder = device.createCommandEncoder();
  const size = { width: side, height: side, depthOrArrayLayers: side };
  for (const c of cubes) encoder.copyTextureToTexture({ texture: src, origin: { x: c.from.x, y: c.from.y, z: c.from.z } }, { texture: dst, origin: { x: c.to.x, y: c.to.y, z: c.to.z } }, size);
  device.queue.submit([encoder.finish()]);
}

/**
 * Copies of mip levels between GPU textures, gathered and sent in one encoder. WebGPU only; three hears nothing of it,
 * which may be in the middle of making one of them (`THREE.Texture.onUpdate`).
 */
export class LevelCopies {
  private encoder: GpuCopyEncoder | null = null;

  /** `layers` layers from `layer` on of level `level` of `from` into the same layers of level `into` of `to`: `width` by `height` texels, a compressed level's in whole blocks. */
  add(renderer: RegionUploadRenderer, from: object, level: number, to: object, into: number, width: number, height: number, layer: number, layers: number): void {
    const origin = { x: 0, y: 0, z: layer };
    this.encoder ??= (renderer.backend.device as GpuCopyDevice).createCommandEncoder();
    this.encoder.copyTextureToTexture({ texture: from, mipLevel: level, origin }, { texture: to, mipLevel: into, origin }, { width, height, depthOrArrayLayers: layers });
  }

  /** What was gathered goes to the GPU: before any texture named in it is let go. */
  send(renderer: RegionUploadRenderer): void {
    const { encoder } = this;
    if (encoder === null) return;
    this.encoder = null;
    (renderer.backend.device as GpuCopyDevice).queue.submit([encoder.finish()]);
  }
}

/** What {@link takeGpuTexture} reads and writes of three's WebGPU backend: the record it keeps for a texture. */
export interface TakeTextureRenderer extends LevelCopyRenderer {
  readonly backend: Omit<LevelCopyRenderer['backend'], 'get'> & { has(object: object): boolean; get(object: object): { texture?: unknown; textureDescriptorGPU?: unknown; format?: unknown } };
  /** three's own record of its textures: the version it has sent. */
  readonly _textures?: { has(t: THREE.Texture): boolean; get(t: THREE.Texture): { initialized?: boolean; version?: number } } | null;
}

/** Whether three holds a GPU texture for `t`. */
export function isOnGpu(renderer: TakeTextureRenderer, t: THREE.Texture): boolean {
  return renderer.backend.has(t) && renderer.backend.get(t).texture !== undefined;
}

/**
 * Gives `texture` the GPU texture made for `next` (its size and levels too) and lets both the old one and `next` go:
 * what draws with `texture` draws from the new one from the next frame, with nothing copied or sent. Every
 * one of its draws is made anew (`texture-exchange.ts` spares them that where it can): three makes a texture's storage
 * once, so `texture` is let go (its bind groups with it) and made again one block large, and that
 * stand-in is exchanged before anything binds it. WebGPU only; the caller gives `texture` its real image and levels
 * afterwards, without marking it changed (three would send them), and its source not ready where nothing backs it.
 */
export function takeGpuTexture(renderer: TakeTextureRenderer, texture: THREE.Texture, next: THREE.Texture): void {
  texture.dispatchEvent({ type: 'dispose' });
  texture.source.dataReady = false;
  texture.image = { ...(next.image as object), width: 4, height: 4 };
  texture.mipmaps = [{ data: new Uint8Array(0), width: 4, height: 4 }] as unknown as THREE.CompressedTexture['mipmaps'];
  texture.needsUpdate = true;
  renderer.initTexture(texture);
  const own = renderer.backend.get(texture);
  const made = renderer.backend.get(next);
  (own.texture as { destroy?(): void } | undefined)?.destroy?.();
  own.texture = made.texture;
  own.textureDescriptorGPU = made.textureDescriptorGPU;
  own.format = made.format;
  // Taken out of its record, the texture outlives `next`.
  made.texture = undefined;
  next.dispose();
}

interface FrameUploadState {
  frame: number;
  voxel: number;
  stages: number;
  first: number;
  voxelPending: boolean;
  stagesPending: boolean;
  prevVoxelPending: boolean;
  prevStagesPending: boolean;
}

const frameUploads = new WeakMap<object, FrameUploadState>();

function frameUploadState(renderer: object): FrameUploadState | null {
  const frame = frameArbiter.frames;
  if (frame <= 0) return null;
  let rec = frameUploads.get(renderer);
  if (rec === undefined) {
    rec = { frame, voxel: 0, stages: 0, first: 0, voxelPending: false, stagesPending: false, prevVoxelPending: false, prevStagesPending: false };
    frameUploads.set(renderer, rec);
    return rec;
  }
  if (rec.frame !== frame) {
    rec.prevVoxelPending = rec.voxelPending;
    rec.prevStagesPending = rec.stagesPending;
    rec.voxelPending = false;
    rec.stagesPending = false;
    rec.voxel = 0;
    rec.stages = 0;
    rec.first = 0;
    rec.frame = frame;
  }
  return rec;
}

/** Shared live-frame GPU texture upload budget across voxel pool and staged texture upgrades. */
export function frameTextureBudget(renderer: object, who: 'voxel' | 'stages', ownBudget: number, ceiling: number): number {
  if (ownBudget <= 0 || frameArbiter.unseen) return ownBudget;
  const rec = frameUploadState(renderer);
  if (rec === null) return ownBudget;
  if (who === 'voxel') rec.voxelPending = true;
  else rec.stagesPending = true;
  const otherWritten = who === 'voxel' ? rec.stages + rec.first : rec.voxel + rec.first;
  const otherActive = who === 'voxel' ? rec.prevStagesPending || rec.stages > 0 : rec.prevVoxelPending || rec.voxel > 0;
  if (otherWritten > 0) return Math.max(0, Math.min(ownBudget, ceiling - otherWritten));
  if (otherActive) return Math.min(ownBudget, Math.floor(ceiling / 2));
  return ownBudget;
}

/** Record GPU texture upload bytes written on the current live frame by `who`. */
export function noteFrameTextureUpload(renderer: object, who: 'voxel' | 'stages' | 'first', bytes: number): void {
  if (bytes <= 0) return;
  const rec = frameUploadState(renderer);
  if (rec === null) return;
  rec[who] += bytes;
}
